#!/usr/bin/env node
// Agent Studio hook: stuurt elke Claude Code-gebeurtenis door naar het lokale dashboard.
// Schrijft nooit iets naar stdout en faalt altijd stil, zodat een sessie er nooit last van heeft.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.AGENT_STUDIO_PORT || 4711);
// Omgevingsvariabelen (bijvoorbeeld via "env" in ~/.claude/settings.json) gaan voor; daarna de plugin-instellingen.
const SERVER = process.env.AGENT_STUDIO_URL || process.env.CLAUDE_PLUGIN_OPTION_SERVER_URL || `http://127.0.0.1:${PORT}`;
const TOKEN = process.env.AGENT_STUDIO_TOKEN || process.env.CLAUDE_PLUGIN_OPTION_TOKEN || '';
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
  const body = JSON.stringify({ hook: shrink(input), mind, root: projectRoot(input) });
  let pending = 1;
  const finish = () => { if (--pending <= 0) done(); };
  if (input.hook_event_name === 'SessionStart') {
    const list = knownProjects();
    if (list.length) { pending++; post('/projects', JSON.stringify({ projects: list }), finish); }
  }
  post('/event', body, finish);
});

// In welk project werkt de agent echt? Is de map zelf een git-repository, dan die. Anders kan het een
// verzamelmap zijn (zoals GamesDev met losse projecten erin): dan telt het project rond het bestand dat de
// tool aanraakt, herkend aan .git, README, package.json, .sln en dergelijke. Niets gevonden: de kamer blijft.
const MARKER = /^(\.git|package\.json|readme(\.md|\.txt)?|claude\.md|cargo\.toml|go\.mod|pyproject\.toml|project\.godot|.*\.(sln|csproj|uproject|xcodeproj))$/i;
function isProject(dir) {
  try { return fs.readdirSync(dir).some((n) => MARKER.test(n)); } catch { return false; }
}
function projectRoot(input) {
  try {
    const cwd = input.cwd && path.resolve(input.cwd);
    if (!cwd) return '';
    if (input.hook_event_name === 'SessionStart' || fs.existsSync(path.join(cwd, '.git'))) return cwd;
    const i = input.tool_input || {};
    let p = i.file_path || i.notebook_path || i.path;
    if (!p || typeof p !== 'string') return '';
    p = path.resolve(cwd, p);
    const rel = path.relative(cwd, p);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return '';
    // Verzamelmap: het dichtstbijzijnde project rond het aangeraakte bestand (hooguit 4 niveaus diep).
    const parts = rel.split(path.sep);
    let dir = cwd;
    for (let k = 0; k < parts.length && k < 4; k++) {
      dir = path.join(dir, parts[k]);
      if (isProject(dir)) return dir;
    }
    return '';
  } catch { return ''; }
}

// Stuurt een JSON-body naar het dashboard; roept cb altijd precies één keer aan.
function post(pathname, body, cb) {
  let called = false;
  const once = () => { if (!called) { called = true; cb(); } };
  let url;
  try { url = new URL(pathname, SERVER); } catch { return once(); }
  const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) };
  if (TOKEN) headers['X-Studio-Token'] = TOKEN;
  const req = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', timeout: 800, headers,
  }, (res) => { res.resume(); res.on('end', once); });
  req.on('error', once);
  req.on('timeout', () => { req.destroy(); once(); });
  req.end(body);
}

// Bij de start van een sessie (hooguit eens per zes uur): alle projecten waar je de afgelopen
// 30 dagen met Claude Code aan werkte, zodat ze meteen als kamer in het kantoor staan.
function knownProjects() {
  try {
    const home = require('os').homedir();
    const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');
    const marker = path.join(require('os').tmpdir(), 'agent-studio-projects-sent');
    try { if (Date.now() - fs.statSync(marker).mtimeMs < 6 * 3600 * 1000) return []; } catch { /* nooit gestuurd */ }
    fs.writeFileSync(marker, '');
    const since = Date.now() - 30 * 24 * 3600 * 1000;
    const found = [];
    for (const dir of fs.readdirSync(root).slice(0, 500)) {
      let newest = null;
      for (const f of fs.readdirSync(path.join(root, dir))) {
        if (!f.endsWith('.jsonl')) continue;
        const st = fs.statSync(path.join(root, dir, f));
        if (st.mtimeMs > since && (!newest || st.mtimeMs > newest.t)) newest = { f, t: st.mtimeMs };
      }
      if (!newest) continue;
      // De map heet naar het pad met streepjes; het echte pad staat als "cwd" in het transcript.
      const head = readHead(path.join(root, dir, newest.f), 64 * 1024);
      const m = head.match(/"cwd":"((?:[^"\\]|\\.)*)"/);
      if (m) found.push({ cwd: JSON.parse(`"${m[1]}"`), lastActive: Math.round(newest.t) });
    }
    return found.sort((a, b) => b.lastActive - a.lastActive).slice(0, 40);
  } catch { return []; }
}

function readHead(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, bytes, 0));
  } finally { fs.closeSync(fd); }
}
process.stdin.on('error', done);
