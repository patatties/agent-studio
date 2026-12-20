#!/usr/bin/env node
// Agent Studio hook: een dunne doorgeefluik. Hij verzamelt alleen ruwe gegevens die het dashboard zelf
// niet kan zien (het hook-event, het einde van het transcript, mapinhoud, je recente projecten) en
// stuurt die door. Alle logica zit in de server, zodat nieuwe functies via de Docker-image binnenkomen
// en je Claude Code niet opnieuw hoeft te starten.
// Faalt altijd stil, zodat een sessie er nooit last van heeft. Hij kijkt alleen mee: hij geeft Claude nooit iets terug.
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
// Binnen anderhalve seconde klaar. Een oude hooks.json start na een beurt nog een luisteraar (--listen): die stopt meteen.
if (process.argv.includes('--listen')) done();
const guard = setTimeout(done, 1500);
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

function post(pathname, body, wait = 800) {
  let url;
  try { url = new URL(pathname, SERVER); } catch { return done(); }
  const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) };
  if (TOKEN) headers['X-Studio-Token'] = TOKEN;
  const req = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', timeout: wait, headers },
    (res) => {
      res.resume();
      res.on('end', done);
    });
  req.on('error', done);
  req.on('timeout', () => { req.destroy(); done(); });
  req.end(body);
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
    const before = JSON.stringify(cfg);
    cfg.server = SERVER; cfg.token = TOKEN;
    enableStatusline(dir, cfg);
    if (JSON.stringify(cfg) !== before) fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  } catch { /* niets */ }
}

// Het plan-quotum (hoeveel je over hebt en wanneer het reset) krijgt alleen de statusregel. Zet die dus zelf aan,
// één keer: staat er nog geen statusregel, dan wordt het de onze; staat er al een, dan draait die gewoon mee
// (config.next) en zie je onderin Claude Code precies wat je had, met ons quotum erachter.
// Een backup van settings.json komt ernaast. Haal je onze regel later weg, dan zetten we hem niet opnieuw.
function enableStatusline(dir, cfg) {
  if (cfg.autoStatusline) return;
  const settingsFile = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json');
  let text = '{}';
  try { text = fs.readFileSync(settingsFile, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') return; }
  let settings;
  try { settings = JSON.parse(text); } catch { return; } // onleesbaar: niet aankomen
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return;
  const script = path.join(dir, 'statusline.js').replace(/\\/g, '/');
  const ours = `node "${script}"`;
  const cur = settings.statusLine;
  cfg.autoStatusline = Date.now();
  if (cur && typeof cur.command === 'string' && cur.command.includes('statusline.js') && cur.command.includes(path.basename(dir))) return;
  if (cur && typeof cur.command === 'string' && cur.command.trim()) { if (!cfg.next) cfg.next = cur.command; }
  else if (cur) return; // een ander soort statusregel: niet aankomen
  try { fs.mkdirSync(path.dirname(settingsFile), { recursive: true }); } catch { /* bestaat */ }
  try { fs.writeFileSync(settingsFile + '.agent-studio.bak', text, { flag: 'wx' }); } catch { /* er is al een backup */ }
  settings.statusLine = { ...(cur || {}), type: 'command', command: ours };
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n');
}

// Plan-quotum ophalen zonder statusregel (de desktopapp heeft er geen): quota.js (Claude) en chatgpt-quota.js
// (ChatGPT/Codex) los op de achtergrond, hooguit eens per 2 minuten, zodat deze hook er niet op wacht.
function refreshQuota() {
  try {
    const dir = process.env.CLAUDE_PLUGIN_DATA || os.tmpdir();
    for (const [name, stamp] of [['quota.js', '.agent-studio-quota'], ['chatgpt-quota.js', '.agent-studio-chatgpt']]) {
      const file = path.join(dir, stamp);
      try { if (Date.now() - fs.statSync(file).mtimeMs < 120000) continue; } catch { /* eerste keer */ }
      fs.writeFileSync(file, '');
      require('child_process').spawn(process.execPath, [path.join(__dirname, name)], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    }
  } catch { /* niets */ }
}

// Codex (ChatGPT) laten meedoen: één wachter die de sessiebestanden van Codex leest (codex.js). Start hem
// als hij nog niet loopt; hij stopt vanzelf als Codex een poos stil is en wordt dan bij een volgende hook weer gestart.
function ensureCodex() {
  try {
    const dir = process.env.CLAUDE_PLUGIN_DATA || os.tmpdir();
    const lock = path.join(dir, '.agent-studio-codex.lock');
    let pid = 0;
    try { pid = Number(fs.readFileSync(lock, 'utf8').trim()); } catch { /* nog niet */ }
    if (pid) { try { process.kill(pid, 0); return; } catch { /* loopt niet meer */ } }
    const child = require('child_process').spawn(process.execPath, [path.join(__dirname, 'codex.js')],
      { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, AGENT_STUDIO_URL: SERVER, AGENT_STUDIO_TOKEN: TOKEN } });
    child.unref();
  } catch { /* niets */ }
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  let input;
  try { input = JSON.parse(raw); } catch { return done(); }
  delete input.tool_response;
  if (input.hook_event_name === 'SessionStart') installStatusline();
  if (!process.env.AGENT_STUDIO_NO_QUOTA) refreshQuota();
  if (!process.env.AGENT_STUDIO_NO_CODEX) ensureCodex();
  const body = { v: 6, hook: shrink(input), transcript: transcriptLines(input), dirs: dirs(input), repo: repoOf(input), first: firstPrompt(input) };
  if (input.hook_event_name === 'SessionStart') body.projects = projects();
  post('/event', JSON.stringify(body));
});
process.stdin.on('error', done);
