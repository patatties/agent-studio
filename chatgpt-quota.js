#!/usr/bin/env node
// Agent Studio: haalt je ChatGPT-quotum op (het plan van Codex: 5 uur en week) uit de sessiebestanden van Codex
// op deze computer. Codex schrijft na elke beurt de limieten van je ChatGPT-abonnement in zijn sessiebestand
// (~/.codex/sessions/...): het primaire venster en soms een tweede. Dit script pakt de laatste en stuurt alleen
// de percentages en resettijden naar het dashboard; er gaat geen inhoud mee.
// Wordt door hook.js los op de achtergrond gestart, hooguit eens per 2 minuten. Faalt altijd stil.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');

const SERVER = process.env.AGENT_STUDIO_URL || process.env.CLAUDE_PLUGIN_OPTION_SERVER_URL || `http://127.0.0.1:${Number(process.env.AGENT_STUDIO_PORT || 4711)}`;
const TOKEN = process.env.AGENT_STUDIO_TOKEN || process.env.CLAUDE_PLUGIN_OPTION_TOKEN || '';

function codexDir() { return process.env.CODEX_HOME || path.join(os.homedir(), '.codex'); }

// Puur: een rate_limits-blok van Codex omzetten naar dezelfde vensters als het Claude-quotum ({ used, resets }).
// Codex noemt zijn vensters primair en secundair; welk venster waarin past, zie je aan de lengte in minuten:
// tot 10 uur is het 5-uursvenster, alles daarboven (meestal 10080 = een week) is het weekvenster.
function toChatGpt(rl) {
  if (!rl || typeof rl !== 'object') return null;
  const win = (w) => {
    if (!w || !Number.isFinite(Number(w.used_percent))) return null;
    const r = Number(w.resets_at);
    return { used: Math.max(0, Math.min(100, Number(w.used_percent))), resets: Number.isFinite(r) && r > 0 ? Math.round(r) : null, mins: Number(w.window_minutes) || 0 };
  };
  const out = {};
  for (const w of [win(rl.primary), win(rl.secondary)]) {
    if (!w) continue;
    const slot = w.mins > 0 && w.mins <= 600 ? 'five' : 'week';
    if (!out[slot]) out[slot] = { used: w.used, resets: w.resets };
  }
  return out.five || out.week ? out : null;
}

// De nieuwste sessiebestanden van Codex (onder sessions/jaar/maand/dag), jongste eerst.
function newestFiles(dir, limit = 5) {
  const found = [];
  const walk = (d, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 6) walk(p, depth + 1); }
      else if (e.name.endsWith('.jsonl')) { try { found.push({ p, m: fs.statSync(p).mtimeMs }); } catch { /* weg */ } }
    }
  };
  walk(path.join(dir, 'sessions'), 0);
  return found.sort((a, b) => b.m - a.m).slice(0, limit).map((f) => f.p);
}

function tail(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, bytes), buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}

// Puur: de laatste rate_limits onderaan een sessiebestand van Codex. Geeft ook het tijdstip van die regel terug.
function fromRollout(text) {
  let best = null;
  for (const line of text.split('\n')) {
    if (!line.includes('rate_limits')) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    const conv = j && j.payload && j.payload.rate_limits ? toChatGpt(j.payload.rate_limits) : null;
    if (!conv) continue;
    const t = Date.parse(j.timestamp || '') || 0;
    if (!best || t >= best.t) best = { t, ...conv };
  }
  return best && (best.five || best.week) ? best : null;
}

// Zoek het ChatGPT-quotum: het nieuwste sessiebestand met een rate_limits-regel.
function collect(dir = codexDir()) {
  for (const f of newestFiles(dir, 5)) {
    let text = '';
    try { text = tail(f, 1024 * 1024); } catch { continue; }
    const hit = fromRollout(text);
    if (hit) return { five: hit.five || null, week: hit.week || null, measured: hit.t || null };
  }
  return null;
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
  // Alleen het losse hulpscript mag zichzelf stoppen. De server importeert collect().
  setTimeout(() => process.exit(0), 15000).unref();
  const q = collect();
  if (q) await post({ chatgpt: { five: q.five, week: q.week } });
}

if (require.main === module) main().catch(() => {}).finally(() => process.exit(0));
module.exports = { toChatGpt, fromRollout, collect, newestFiles };
