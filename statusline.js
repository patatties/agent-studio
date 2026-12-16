#!/usr/bin/env node
// Agent Studio statusregel. Claude Code geeft alleen aan de statusregel je plan-quotum door
// (rate_limits: 5 uur en 7 dagen). Dit script toont het onderin Claude Code en stuurt het naar het
// dashboard voor de quotumring. Had je al een statusregel, dan draait die gewoon mee (config.next).
// Faalt altijd stil.
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { execSync } = require('child_process');

const HERE = __dirname;
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path.join(HERE, 'config.json'), 'utf8')); } catch { /* standaard */ }
const SERVER = process.env.AGENT_STUDIO_URL || cfg.server || 'http://127.0.0.1:4711';
const TOKEN = process.env.AGENT_STUDIO_TOKEN || cfg.token || '';
const EVERY = 30000; // hooguit eens per 30 seconden naar het dashboard

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  let input = {};
  try { input = JSON.parse(raw); } catch { /* niets */ }
  const rl = input.rate_limits || {};
  const pct = (w) => (w && Number.isFinite(Number(w.used_percentage)) ? Math.round(Number(w.used_percentage)) + '%' : null);
  const parts = [];
  if (pct(rl.seven_day)) parts.push('week ' + pct(rl.seven_day));
  if (pct(rl.five_hour)) parts.push('5u ' + pct(rl.five_hour));
  let line = '';
  if (cfg.next) {
    try { line = execSync(cfg.next, { input: raw, encoding: 'utf8', timeout: 3000, stdio: ['pipe', 'pipe', 'ignore'] }).trimEnd(); } catch { /* eigen regel faalt: negeren */ }
  }
  const ours = parts.length ? 'Agent Studio · ' + parts.join(' · ') : '';
  process.stdout.write([line, ours].filter(Boolean).join('  │  ') + '\n');
  // Ook de kosten van deze sessie (op een abonnement: wat het via de API zou kosten), voor het Claude-bord.
  const usd = Number(input.cost && input.cost.total_cost_usd);
  const cost = input.session_id && Number.isFinite(usd) ? { session: input.session_id, usd } : null;
  if (rl.seven_day || rl.five_hour || cost) send({ rate_limits: rl, cost }, input.session_id);
});
process.stdin.on('error', () => process.exit(0));

function send(body, session) {
  // Hooguit eens per 30 seconden, behalve als een andere sessie iets te melden heeft.
  const stamp = path.join(HERE, '.quota-sent');
  try {
    const st = fs.statSync(stamp);
    if (Date.now() - st.mtimeMs < EVERY && fs.readFileSync(stamp, 'utf8') === String(session || '')) return;
  } catch { /* eerste keer */ }
  try { fs.writeFileSync(stamp, String(session || '')); } catch { /* niets */ }
  let url;
  try { url = new URL('/quota', SERVER); } catch { return; }
  const data = JSON.stringify(body);
  const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) };
  if (TOKEN) headers['X-Studio-Token'] = TOKEN;
  const req = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', timeout: 800, headers }, (res) => res.resume());
  req.on('error', () => {});
  req.on('timeout', () => req.destroy());
  req.end(data);
}
