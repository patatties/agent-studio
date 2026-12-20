#!/usr/bin/env node
// Agent Studio: laat Codex (ChatGPT) meedoen in het kantoor. Codex schrijft elke sessie als jsonl-bestand onder
// ~/.codex/sessions/jaar/maand/dag/rollout-*.jsonl. Dit script kijkt (elke seconde) naar nieuwe regels in die
// bestanden en vertaalt ze naar dezelfde events als de Claude Code-hooks, met engine: 'codex'.
// Wordt door hook.js op de achtergrond gestart (één keer; een slotbestand voorkomt een tweede) en stopt vanzelf
// als Codex een poos stil is. Faalt altijd stil.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');

const SERVER = process.env.AGENT_STUDIO_URL || process.env.CLAUDE_PLUGIN_OPTION_SERVER_URL || `http://127.0.0.1:${Number(process.env.AGENT_STUDIO_PORT || 4711)}`;
const TOKEN = process.env.AGENT_STUDIO_TOKEN || process.env.CLAUDE_PLUGIN_OPTION_TOKEN || '';
const POLL_MS = 1000;
const REPLAY_MS = Number(process.env.CODEX_REPLAY_MS) || 15 * 60 * 1000;    // bij het starten: sessies van de laatste kwartier helemaal teruglezen
const QUIET_MS = 45 * 60 * 1000;     // zolang Codex stil is blijft de wachter lopen; daarna stopt hij

function codexDir() { return process.env.CODEX_HOME || path.join(os.homedir(), '.codex'); }

// ── Een sessie: welke Codex-sessie is dit, waar werkt hij, welk model, welke tools lopen er ──
function makeState() {
  return { sessionId: '', cwd: '', model: '', tools: new Map(), lastAssistant: '' };
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((c) => (c && (c.text || c.input_text || c.output_text)) || '').join('\n');
}

// Codex zet omgevings- en instructieteksten als 'gebruikersbericht' in het bestand; dat zijn geen opdrachten.
function isCodexPrompt(t) {
  const s = String(t || '').trim();
  if (!s) return false;
  if (/^<(environment_context|user_instructions|turn_aborted|environment)\b/i.test(s)) return false;
  if (/^#\s*(AGENTS\.md|Instructions)/i.test(s)) return false;
  if (/^You are Codex\b/i.test(s)) return false;
  return true;
}

// Het 'exec'-gereedschap van Codex is een stukje JavaScript waarin het echte commando verstopt zit.
function execIntent(code) {
  const s = String(code || '');
  let m = s.match(/exec_command\(\s*\{\s*(?:cmd|command)\s*:\s*(["'`])((?:\\.|(?!\1)[\s\S]){1,400}?)\1/);
  if (m) return ['Bash', { command: m[2].replace(/\\[nrt]/g, ' ').slice(0, 240) }];
  const ticks = [...s.matchAll(/`([^`]{1,400})`/g)].map((x) => x[1]).filter((t) => !/=>|tools\.|\bconst\b|\blet\b|\bfunction\b/.test(t) && t.trim());
  if (ticks.length) return ['Bash', { command: ticks[ticks.length - 1].split('\n')[0].slice(0, 240) }];
  if (/apply_patch|\bpatch\b/.test(s)) return ['Edit', { file_path: (String(s).match(/(?:Update|Add|Delete) File: ([^\n"'`\\]+)/) || [])[1] || '' }];
  if (/spawn_agent/.test(s)) return ['Agent', { description: 'Collega', prompt: '' }];
  if (/readFile|read\(|ls\(|statSync|readdir/.test(s)) return ['Read', { file_path: '' }];
  return ['Bash', { command: s.replace(/\s+/g, ' ').trim().slice(0, 160) || 'exec' }];
}

// Codex-gereedschap → het Claude Code-gereedschap dat hetzelfde doet.
function mapTool(name, args) {
  const n = String(name || '').replace(/^[^.]*\./, '');
  if (n === 'exec' || n === 'shell' || n === 'local_shell') return execIntent((args && (args.raw || args.input || args.code)) || '');
  if (n === 'exec_command' || n === 'shell_command') return ['Bash', { command: String((args && (args.cmd || args.command)) || '').slice(0, 240), description: args && args.description }];
  if (n === 'spawn_agent') return ['Agent', { description: String((args && (args.task_name || args.name)) || 'Collega').slice(0, 120), prompt: String((args && args.message) || '').slice(0, 800) }];
  if (n === 'send_message') return ['Agent', { description: 'Bericht aan een collega', prompt: '' }];
  if (/^read/.test(n)) return ['Read', { file_path: (args && (args.file_path || args.path)) || '' }];
  if (/^(write|create_file)/.test(n)) return ['Write', { file_path: (args && (args.file_path || args.path)) || '' }];
  if (/^(edit|str_replace)/.test(n)) return ['Edit', { file_path: (args && (args.file_path || args.path)) || '', old_string: String((args && args.old_string) || '').slice(0, 200), new_string: String((args && args.new_string) || '').slice(0, 200) }];
  if (/plan|todo/.test(n)) return ['TodoWrite', { todos: (args && (args.plan || args.todos)) || [] }];
  if (/search/.test(n)) return ['WebSearch', { query: String((args && (args.query || args.q)) || '').slice(0, 200) }];
  return [n || 'exec', args || {}];
}

// Puur: één regel uit een Codex-sessiebestand → de events die het dashboard kent (of niets).
function translate(rec, st) {
  const out = [];
  if (!rec || typeof rec !== 'object') return out;
  const p = rec.payload || {};
  const base = () => ({ session_id: st.sessionId, cwd: st.cwd || '' });
  const emit = (hook, extra = {}) => out.push({ v: 6, engine: 'codex', model: st.model || '', hook: { ...base(), ...hook }, ...extra });

  if (rec.type === 'session_meta') {
    const id = String(p.session_id || p.id || '');
    if (!id) return out;
    const sid = 'codex:' + id;
    if (st.sessionId !== sid) { st.sessionId = sid; if (p.cwd) st.cwd = p.cwd; emit({ hook_event_name: 'SessionStart' }); }
    return out;
  }
  if (!st.sessionId) return out;

  if (rec.type === 'turn_context') {
    if (p.cwd) st.cwd = p.cwd;
    if (p.model) st.model = p.model;
    return out;
  }
  if (rec.type === 'event_msg') {
    const t = p.type || '';
    if (t === 'thread_settings_applied') { const m = p.thread_settings && p.thread_settings.model; if (m) st.model = m; }
    else if (t === 'task_complete') emit({ hook_event_name: 'Stop', last_assistant_message: String(p.last_agent_message || '').slice(0, 1500) });
    else if (t === 'turn_aborted') emit({ hook_event_name: 'Interrupt' });
    return out;
  }
  if (rec.type === 'token_usage_record') {
    if (p.model) st.model = p.model;
    const u = p.usage || {}, cached = Math.max(0, Number(u.cached_input_tokens) || 0), write = Math.max(0, Number(u.cache_write_input_tokens) || 0);
    const input = Math.max(0, (Number(u.input_tokens) || 0) - cached - write);
    const row = { type: 'assistant', message: { id: String(p.response_id || ''), content: [], usage: {
      input_tokens: input, cache_read_input_tokens: cached, cache_creation_input_tokens: write, output_tokens: Math.max(0, Number(u.output_tokens) || 0) } } };
    // Alleen tokens tellen: het dashboard telt ze uit de transcriptregel, zonder de toestand van de agent te raken.
    if (row.message.id) out.push({ v: 6, engine: 'codex', model: st.model || '', hook: { ...base(), hook_event_name: 'CodexUsage' }, transcript: [JSON.stringify(row)], quiet: true });
    return out;
  }
  if (rec.type !== 'response_item') return out;

  const t = p.type || '';
  if (t === 'message') {
    const text = textOf(p.content);
    if (p.role === 'user') { if (isCodexPrompt(text)) emit({ hook_event_name: 'UserPromptSubmit', prompt: text.slice(0, 4000) }); }
    else if (p.role === 'assistant' && text) st.lastAssistant = text;
    return out;
  }
  if (t === 'function_call' || t === 'custom_tool_call') {
    const raw = p.arguments != null ? p.arguments : p.input;
    let args; try { args = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { args = { raw }; }
    if (!args || typeof args !== 'object') args = { raw: String(raw || '') };
    const [tool, input] = mapTool(p.name, args);
    st.tools.set(String(p.call_id || ''), { tool, input });
    if (st.tools.size > 200) st.tools.delete(st.tools.keys().next().value);
    emit({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: String(p.call_id || '') });
    return out;
  }
  if (t === 'function_call_output' || t === 'custom_tool_call_output') {
    const known = st.tools.get(String(p.call_id || '')) || { tool: 'Bash', input: {} };
    const text = textOf(p.output);
    const failed = /^(Script failed|Script error|Error\b|Command failed|Rejected|failed)/i.test(text.trim()) || /(?:^|\n)\s*(?:Error|error):/.test(text);
    if (failed) emit({ hook_event_name: 'PostToolUseFailure', tool_name: known.tool, tool_input: known.input, error: text.slice(0, 400) || 'mislukt' });
    else emit({ hook_event_name: 'PostToolUse', tool_name: known.tool, tool_input: known.input, tool_response: text.slice(0, 300) });
    return out;
  }
  if (t === 'agent_message') { const text = textOf(p.content); if (text) st.lastAssistant = text; }
  return out;
}

// Alle sessiebestanden onder sessions/jaar/maand/dag, met wijzigingstijd en grootte.
function listRollouts(dir) {
  const out = [];
  const walk = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.jsonl')) { try { const s = fs.statSync(p); out.push({ p, m: s.mtimeMs, size: s.size }); } catch { /* weg */ } }
    }
  };
  walk(path.join(dir, 'sessions'));
  return out;
}

function postTo(body, server, token) {
  return new Promise((resolve) => {
    let url; try { url = new URL('/event', server); } catch { return resolve(false); }
    const data = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) };
    if (token) headers['X-Studio-Token'] = token;
    const req = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', timeout: 4000, headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode < 400)); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end(data);
  });
}

function readRange(file, start, len) {
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, start); return b.subarray(0, n); }
  finally { fs.closeSync(fd); }
}

// Leest nieuwe regels uit de sessiebestanden en vertaalt ze naar events. Puur genoeg om te testen.
// Grote sessiebestanden (Codex schrijft er makkelijk tientallen MB's in) worden in brokken gelezen;
// bij het teruglezen krijgt zo'n bestand eerst de kop (sessie-id) en daarna alleen de laatste paar MB.
const CHUNK = 2 * 1024 * 1024, TAIL = 2 * 1024 * 1024;
function scan({ dir = codexDir(), files = new Map(), now = Date.now(), replayMs = REPLAY_MS } = {}) {
  const queue = [];
  for (const f of listRollouts(dir)) {
    let fs0 = files.get(f.p);
    if (!fs0) {
      if (f.m < now - replayMs) { files.set(f.p, { off: f.size, st: makeState() }); continue; }
      fs0 = { off: 0, st: makeState() };
      files.set(f.p, fs0);
      if (f.size > CHUNK) {
        const head = readRange(f.p, 0, Math.min(64 * 1024, f.size)).toString('utf8');
        for (const line of head.split('\n')) {
          if (!line.trim()) continue;
          let rec; try { rec = JSON.parse(line); } catch { continue; }
          if (rec.type !== 'session_meta') continue;
          for (const ev of translate(rec, fs0.st)) queue.push(ev);
          break;
        }
        const start = Math.max(0, f.size - TAIL);
        const nl = readRange(f.p, start, Math.min(4096, f.size - start)).indexOf(10);
        fs0.off = start + (nl >= 0 ? nl + 1 : 0);
      }
    }
    if (f.size <= fs0.off) continue;
    let buf;
    try { buf = readRange(f.p, fs0.off, Math.min(f.size - fs0.off, CHUNK)); } catch { continue; }
    if (!buf.length) continue;
    let end = buf.lastIndexOf(10);
    if (end < 0) { if (buf.length === CHUNK) { fs0.off += CHUNK; continue; } end = buf.length - 1; }
    const lines = buf.subarray(0, end + 1).toString('utf8').split('\n');
    fs0.off += end + 1;
    for (const line of lines) {
      if (!line.trim()) continue;
      let rec; try { rec = JSON.parse(line); } catch { continue; }
      for (const ev of translate(rec, fs0.st)) queue.push(ev);
    }
  }
  return queue;
}

function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

function main() {
  const once = process.argv.includes('--once');
  const lockDir = process.env.CLAUDE_PLUGIN_DATA || os.tmpdir();
  const lockFile = path.join(lockDir, '.agent-studio-codex.lock');
  if (!once) {
    let pid = 0; try { pid = Number(fs.readFileSync(lockFile, 'utf8').trim()); } catch { /* nog niet */ }
    if (pid && pid !== process.pid && alive(pid)) process.exit(0);
    try { fs.writeFileSync(lockFile, String(process.pid)); } catch { /* niets */ }
    process.on('exit', () => { try { if (Number(fs.readFileSync(lockFile, 'utf8').trim()) === process.pid) fs.unlinkSync(lockFile); } catch { /* niets */ } });
  }
  const files = new Map();
  let lastActivity = Date.now(), chain = Promise.resolve();
  const loop = () => {
    let evs = [];
    try { evs = scan({ files }); } catch { /* niets */ }
    for (const ev of evs) chain = chain.then(() => postTo(ev, SERVER, TOKEN));
    if (evs.length) lastActivity = Date.now();
    if (once) { chain.then(() => process.exit(0), () => process.exit(0)); return; }
    if (Date.now() - lastActivity > QUIET_MS) { chain.then(() => process.exit(0), () => process.exit(0)); return; }
    setTimeout(loop, POLL_MS).unref();
  };
  loop();
}

if (require.main === module) { try { main(); } catch { process.exit(0); } }
module.exports = { translate, mapTool, makeState, scan, listRollouts, isCodexPrompt };
