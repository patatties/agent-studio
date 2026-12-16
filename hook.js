#!/usr/bin/env node
// Agent Studio hook: een dunne doorgeefluik. Hij verzamelt alleen ruwe gegevens die het dashboard zelf
// niet kan zien (het hook-event, het einde van het transcript, mapinhoud, je recente projecten) en
// stuurt die door. Alle logica zit in de server, zodat nieuwe functies via de Docker-image binnenkomen
// en je Claude Code niet opnieuw hoeft te starten.
// Faalt altijd stil, zodat een sessie er nooit last van heeft. Alleen als je in het dashboard een bericht
// voor deze agent hebt geschreven, geeft hij dat via stdout aan Claude door.
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.AGENT_STUDIO_PORT || 4711);
// Omgevingsvariabelen (bijvoorbeeld via "env" in ~/.claude/settings.json) gaan voor; daarna de plugin-instellingen.
const SERVER = process.env.AGENT_STUDIO_URL || process.env.CLAUDE_PLUGIN_OPTION_SERVER_URL || `http://127.0.0.1:${PORT}`;
const TOKEN = process.env.AGENT_STUDIO_TOKEN || process.env.CLAUDE_PLUGIN_OPTION_TOKEN || '';
const MAX_FIELD = 1500;

function done() { process.exit(0); }
// Gewone events: binnen anderhalve seconde klaar. Een vraag om toestemming of het luisteren na een beurt mag langer duren.
const LISTEN = process.argv.includes('--listen');
let guard = setTimeout(done, LISTEN ? 3590 * 1000 : 1500);
guard.unref();

function tail(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, bytes), buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}
function head(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try { const buf = Buffer.alloc(bytes); return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, bytes, 0)); }
  finally { fs.closeSync(fd); }
}

// Welk transcript hoort bij deze agent? Voor een subagent nooit dat van de hoofdagent.
function transcriptFile(input) {
  const t = input.transcript_path, list = [];
  if (input.agent_transcript_path) list.push(input.agent_transcript_path);
  if (input.agent_id && t) {
    const dir = path.dirname(t), base = path.basename(t, '.jsonl');
    list.push(path.join(dir, base, 'subagents', `agent-${input.agent_id}.jsonl`),
      path.join(dir, 'subagents', `agent-${input.agent_id}.jsonl`), path.join(dir, `agent-${input.agent_id}.jsonl`));
  } else if (t) list.push(t);
  return list.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } });
}

// De laatste regels van het transcript, ruw. Het dashboard haalt er zelf de gedachte uit.
function transcriptLines(input) {
  const file = transcriptFile(input);
  if (!file) return [];
  let lines = [];
  // Het transcript loopt soms een fractie achter op de hook: wacht kort tot deze tool-aanroep erin staat.
  for (let n = 0; n < 3; n++) {
    try { lines = tail(file, 128 * 1024).split('\n').filter(Boolean).slice(-60); } catch { return []; }
    if (!input.tool_use_id || lines.some((l) => l.includes(input.tool_use_id))) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  return lines.map((l) => (l.length > 12000 ? '' : l)).filter(Boolean);
}

// De eerste echte opdracht in het transcript: waarom deze agent bestaat. Voor een subagent is dat zijn klus.
function firstPrompt(input) {
  const file = transcriptFile(input);
  if (!file) return '';
  try {
    for (const l of head(file, 256 * 1024).split('\n')) {
      if (!l.includes('"user"')) continue;
      let row; try { row = JSON.parse(l); } catch { continue; }
      if (row.type !== 'user' || !row.message || row.isMeta) continue;
      const c = row.message.content;
      const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '';
      if (text.trim() && !/^\s*<(command-|local-command|system-reminder)/.test(text)) return text.slice(0, MAX_FIELD);
    }
  } catch { /* niets */ }
  return '';
}

// Mapinhoud (alleen namen) van de werkmap en van elke map op weg naar het bestand dat de tool aanraakt.
function dirs(input) {
  const out = [];
  const list = (dir) => { try { out.push({ path: dir, names: fs.readdirSync(dir).slice(0, 200) }); } catch { /* geen map */ } };
  try {
    const cwd = input.cwd && path.resolve(input.cwd);
    if (!cwd) return out;
    list(cwd);
    const i = input.tool_input || {};
    const p = i.file_path || i.notebook_path || i.path;
    if (typeof p !== 'string' || !p) return out;
    const rel = path.relative(cwd, path.resolve(cwd, p));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return out;
    let dir = cwd;
    for (const part of rel.split(path.sep).slice(0, 4)) { dir = path.join(dir, part); list(dir); }
  } catch { /* niets */ }
  return out;
}

// De git-repo waar een bestand of map in zit, ook buiten de werkmap: zo weet het dashboard aan welk project iemand werkt.
function repoOf(input) {
  try {
    const i = input.tool_input || {};
    let p = i.file_path || i.notebook_path || i.path;
    if (typeof p !== 'string' && typeof i.command === 'string') {
      const m = i.command.match(/(?:^|[\s"'])((?:[A-Za-z]:[\\/]|\/)[^\s"';&|]+)/);
      if (m) p = m[1].replace(/^\/([a-zA-Z])\//, '$1:/');
    }
    if (typeof p !== 'string' || !p) return '';
    let dir = path.resolve(input.cwd || '.', p);
    for (let n = 0; n < 8; n++) {
      if (fs.existsSync(path.join(dir, '.git'))) return dir;
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  } catch { /* niets */ }
  return '';
}

// Alle mappen waarin je met Claude Code werkte, met de laatste activiteit. Het dashboard kiest zelf welke het toont.
function projects() {
  const found = [];
  try {
    const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
    for (const dir of fs.readdirSync(root).slice(0, 500)) {
      let newest = null;
      for (const f of fs.readdirSync(path.join(root, dir))) {
        if (!f.endsWith('.jsonl')) continue;
        const t = fs.statSync(path.join(root, dir, f)).mtimeMs;
        if (!newest || t > newest.t) newest = { f, t };
      }
      if (!newest) continue;
      const m = head(path.join(root, dir, newest.f), 64 * 1024).match(/"cwd":"((?:[^"\\]|\\.)*)"/);
      if (m) found.push({ cwd: JSON.parse(`"${m[1]}"`), lastActive: Math.round(newest.t) });
    }
  } catch { /* geen projectenmap */ }
  return found;
}

function shrink(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v.length > MAX_FIELD) { out[k] = v.slice(0, MAX_FIELD); out[`_${k}_lines`] = v.split('\n').length; }
    else if (v && typeof v === 'object') out[k] = shrink(v);
    else out[k] = v;
  }
  return out;
}

// Berichten uit het dashboard aan Claude geven: als extra context, of bij Stop als reden om door te gaan.
let EVENT = '';
function deliver(data) {
  let out;
  try { out = JSON.parse(data); } catch { return done(); }
  const text = out && typeof out.context === 'string' && out.context.slice(0, 4000);
  if (!text) return done();
  const json = EVENT === 'Stop' || EVENT === 'SubagentStop' ? { decision: 'block', reason: text }
    : { hookSpecificOutput: { hookEventName: EVENT, additionalContext: text } };
  process.stdout.write(JSON.stringify(json), done);
}

function post(pathname, body, wait = 800, then = deliver, fail = done) {
  let url;
  try { url = new URL(pathname, SERVER); } catch { return fail(); }
  const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) };
  if (TOKEN) headers['X-Studio-Token'] = TOKEN;
  const req = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', timeout: wait, headers },
    (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { data += d; });
      res.on('end', () => then(data, res.statusCode));
    });
  req.on('error', () => fail());
  req.on('timeout', () => { req.destroy(); fail(); });
  req.end(body);
}

// Toestemming, een meerkeuzevraag of een plan: het dashboard mag antwoorden. Geen antwoord = Claude vraagt het je zelf.
// Het antwoord bouwen we hier, met de volledige oorspronkelijke invoer (het dashboard krijgt alleen een ingekorte versie).
function decide(input, data) {
  let d;
  try { d = JSON.parse(data).decision; } catch { return done(); }
  if (!d || (d.behavior !== 'allow' && d.behavior !== 'deny')) return done();
  const decision = { behavior: d.behavior };
  if (d.behavior === 'allow') {
    if (d.answers && typeof d.answers === 'object') decision.updatedInput = { ...(input.tool_input || {}), answers: d.answers };
    else if (d.echo) decision.updatedInput = { ...(input.tool_input || {}) };
    if (Array.isArray(d.permissions) && d.permissions.length) decision.updatedPermissions = d.permissions;
  } else {
    decision.message = String(d.message || 'De gebruiker weigerde dit via Agent Studio.').slice(0, 1000);
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }), done);
}

// Na een beurt: op de achtergrond luisteren (asyncRewake). Een bericht uit het kantoor maakt Claude meteen wakker:
// exitcode 2 en de tekst op stderr. Een nieuwe beurt of een uur stilte: stil stoppen.
function listen(input) {
  const until = Date.now() + 3540 * 1000;
  const body = JSON.stringify({ v: 6, hook: { session_id: input.session_id, hook_event_name: 'Listen', cwd: input.cwd } });
  const again = (ms) => (Date.now() + ms < until ? setTimeout(round, ms) : done());
  function round() {
    post('/listen', body, 60000, (data, code) => {
      if (code === 204) return again(200);
      let out = {};
      try { out = JSON.parse(data); } catch { return again(10000); }
      if (out.stop) return done();
      if (typeof out.message === 'string' && out.message) { process.stderr.write(out.message.slice(0, 4000), () => process.exit(2)); return; }
      again(10000);
    }, () => again(15000));
  }
  round();
}

// Zet de statusregel en zijn instellingen in de vaste datamap van de plugin. Het pad van de plugin zelf
// verandert bij elke update; dit pad niet, dus /agent-studio:quota hoeft maar één keer.
function installStatusline() {
  const dir = process.env.CLAUDE_PLUGIN_DATA;
  if (!dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(__dirname, 'statusline.js'), path.join(dir, 'statusline.js'));
    const file = path.join(dir, 'config.json');
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* nieuw */ }
    if (cfg.server !== SERVER || cfg.token !== TOKEN) {
      cfg.server = SERVER; cfg.token = TOKEN;
      fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
    }
  } catch { /* niets */ }
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  let input;
  try { input = JSON.parse(raw); } catch { return done(); }
  delete input.tool_response;
  EVENT = input.hook_event_name || '';
  if (LISTEN) return EVENT === 'Stop' && !input.agent_id ? listen(input) : done();
  if (EVENT === 'SessionStart') installStatusline();
  const body = { v: 6, hook: shrink(input), transcript: transcriptLines(input), dirs: dirs(input), repo: repoOf(input), first: firstPrompt(input) };
  if (input.hook_event_name === 'SessionStart') body.projects = projects();
  if (EVENT === 'PermissionRequest') {
    clearTimeout(guard);
    guard = setTimeout(done, 590 * 1000); guard.unref();
    return post('/ask', JSON.stringify(body), 590 * 1000, (data, code) => (code === 200 ? decide(input, data) : done()));
  }
  post('/event', JSON.stringify(body));
});
process.stdin.on('error', done);
