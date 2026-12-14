#!/usr/bin/env node
// Agent Studio hook: stuurt elke Claude Code-gebeurtenis door naar het lokale dashboard.
// Schrijft nooit iets naar stdout en faalt altijd stil, zodat een sessie er nooit last van heeft.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.AGENT_STUDIO_PORT || 4711);
// Als plugin komen deze waarden uit de plugin-instellingen, anders uit omgevingsvariabelen.
const SERVER = process.env.CLAUDE_PLUGIN_OPTION_SERVER_URL || process.env.AGENT_STUDIO_URL || `http://127.0.0.1:${PORT}`;
const TOKEN = process.env.CLAUDE_PLUGIN_OPTION_TOKEN || process.env.AGENT_STUDIO_TOKEN || '';
const MAX_FIELD = 1500;

function done() { process.exit(0); }
setTimeout(done, 1500).unref();

// Laatste stuk van het transcript lezen: wat de agent zojuist zelf dacht of schreef.
function tail(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}

function transcriptCandidates(input) {
  const list = [];
  const t = input.transcript_path;
  if (input.agent_transcript_path) list.push(input.agent_transcript_path);
  if (input.agent_id && t) {
    const dir = path.dirname(t);
    const base = path.basename(t, '.jsonl');
    list.push(path.join(dir, base, 'subagents', `agent-${input.agent_id}.jsonl`));
    list.push(path.join(dir, 'subagents', `agent-${input.agent_id}.jsonl`));
    list.push(path.join(dir, `agent-${input.agent_id}.jsonl`));
    return list; // nooit de gedachten van de hoofdagent aan een subagent toeschrijven
  }
  if (t) list.push(t);
  return list;
}

function readMind(input) {
  for (const file of transcriptCandidates(input)) {
    try {
      if (!fs.existsSync(file)) continue;
      const lines = tail(file, 96 * 1024).split('\n').filter(Boolean);
      for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 40; i--, seen++) {
        let row;
        try { row = JSON.parse(lines[i]); } catch { continue; }
        const msg = row.message;
        if (!msg) continue;
        if (row.type === 'user') {
          // Een echte prompt (geen tool-resultaat) = begin van de beurt: niet verder terugkijken.
          const c = msg.content;
          const isPrompt = typeof c === 'string' ||
            (Array.isArray(c) && c.some((b) => b.type === 'text'));
          if (isPrompt) break;
          continue;
        }
        if (row.type !== 'assistant' || !Array.isArray(msg.content)) continue;
        for (let j = msg.content.length - 1; j >= 0; j--) {
          const b = msg.content[j];
          const text = b.type === 'text' ? b.text : b.type === 'thinking' ? b.thinking : '';
          if (text && text.trim()) return text.trim().slice(0, 1200);
        }
      }
    } catch { /* volgende kandidaat */ }
  }
  return '';
}

function shrink(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v.length > MAX_FIELD) {
      out[k] = v.slice(0, MAX_FIELD);
      out[`_${k}_lines`] = v.split('\n').length;
    } else if (v && typeof v === 'object') out[k] = shrink(v);
    else out[k] = v;
  }
  return out;
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  let input;
  try { input = JSON.parse(raw); } catch { return done(); }
  delete input.tool_response;
  // Het transcript loopt soms een fractie achter op de hook: kort opnieuw proberen.
  let mind = readMind(input);
  for (let n = 0; !mind && input.hook_event_name === 'PreToolUse' && n < 2; n++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    mind = readMind(input);
  }
  const body = JSON.stringify({ hook: shrink(input), mind });
  let url;
  try { url = new URL('/event', SERVER); } catch { return done(); }
  const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) };
  if (TOKEN) headers['X-Studio-Token'] = TOKEN;
  const req = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', timeout: 800, headers,
  }, (res) => { res.resume(); res.on('end', done); });
  req.on('error', done);
  req.on('timeout', () => { req.destroy(); done(); });
  req.end(body);
});
process.stdin.on('error', done);
