#!/usr/bin/env node
// Agent Studio: haalt je plan-quotum op (5 uur en week: hoeveel gebruikt en wanneer het reset), ook als er geen
// statusregel draait, zoals in de Claude-desktopapp. Gebruikt de login die Claude Code al op deze computer heeft
// en vraagt hetzelfde op als /usage in Claude Code. De sleutel gaat alleen naar api.anthropic.com; naar het
// dashboard gaan alleen de percentages en resettijden.
// Wordt door hook.js los op de achtergrond gestart, hooguit eens per 2 minuten. Faalt altijd stil.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const SERVER = process.env.AGENT_STUDIO_URL || process.env.CLAUDE_PLUGIN_OPTION_SERVER_URL || `http://127.0.0.1:${Number(process.env.AGENT_STUDIO_PORT || 4711)}`;
const TOKEN = process.env.AGENT_STUDIO_TOKEN || process.env.CLAUDE_PLUGIN_OPTION_TOKEN || '';
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
setTimeout(() => process.exit(0), 15000).unref();

function configDir() { return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'); }

// De OAuth-login van Claude Code: een bestand in de configmap, op macOS meestal in de sleutelhanger.
function readCredentials() {
  for (const name of ['.credentials.json', 'credentials.json']) {
    try { return JSON.parse(fs.readFileSync(path.join(configDir(), name), 'utf8')); } catch { /* volgende */ }
  }
  if (process.platform === 'darwin') {
    const services = ['Claude Code-credentials'];
    if (process.env.CLAUDE_CONFIG_DIR) services.unshift(`Claude Code-credentials-${crypto.createHash('sha256').update(process.env.CLAUDE_CONFIG_DIR).digest('hex').slice(0, 8)}`);
    for (const s of services) {
      try { return JSON.parse(execFileSync('security', ['find-generic-password', '-s', s, '-w'], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { /* volgende */ }
    }
  }
  return null;
}

function accessToken(now = Date.now()) {
  const o = (readCredentials() || {}).claudeAiOauth || {};
  // Verlopen? Dan niet zelf vernieuwen (dat zou de login van Claude Code kunnen breken): Claude Code doet dat zelf.
  if (!o.accessToken || (o.expiresAt && Number(o.expiresAt) < now)) return null;
  return o.accessToken;
}

// Puur: het antwoord van de usage-API in dezelfde vorm als de statusregel geeft.
function toRateLimits(u) {
  const win = (w) => {
    if (!w || !Number.isFinite(Number(w.utilization))) return undefined;
    let r = w.resets_at;
    r = typeof r === 'number' ? (r < 1e10 ? r : r / 1000) : r ? Date.parse(r) / 1000 : NaN;
    return { used_percentage: Math.max(0, Math.min(100, Number(w.utilization))), resets_at: Number.isFinite(r) ? Math.round(r) : null };
  };
  const out = { five_hour: win(u && u.five_hour), seven_day: win(u && u.seven_day) };
  return out.five_hour || out.seven_day ? out : null;
}

function getJson(url, headers) {
  return new Promise((resolve) => {
    const req = https.get(url, { headers, timeout: 8000 }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => { try { resolve(res.statusCode === 200 ? JSON.parse(d) : null); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

function post(body) {
  return new Promise((resolve) => {
    let url;
    try { url = new URL('/quota', SERVER); } catch { return resolve(); }
    const data = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) };
    if (TOKEN) headers['X-Studio-Token'] = TOKEN;
    const req = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', timeout: 3000, headers }, (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', resolve);
    req.on('timeout', () => { req.destroy(); resolve(); });
    req.end(data);
  });
}

async function main() {
  const token = accessToken();
  if (!token) return;
  const u = await getJson(USAGE_URL, { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', Accept: 'application/json', 'User-Agent': 'agent-studio' });
  const rl = toRateLimits(u);
  if (rl) await post({ rate_limits: rl, source: 'usage' });
}

if (require.main === module) main().catch(() => {}).finally(() => process.exit(0));
module.exports = { toRateLimits, accessToken };
