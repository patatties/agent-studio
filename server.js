#!/usr/bin/env node
// Agent Studio server: verzamelt hook-events en streamt de kantoorstatus naar de browser.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.AGENT_STUDIO_PORT || 4711);
const HOST = process.env.AGENT_STUDIO_HOST || '127.0.0.1';
const TOKEN = process.env.AGENT_STUDIO_TOKEN || '';
const { makeHermes, signed: hermesSigned } = require('./hermes');
const hermes = makeHermes();
const agents = new Map();
const clients = new Set();

// Projecten blijven bewaard, zodat rustige projecten als leeg kamertje zichtbaar blijven.
const DATA = path.join(process.env.AGENT_STUDIO_DATA || path.join(__dirname, 'data'), 'projects.json');
const projects = new Map();
try { for (const p of JSON.parse(fs.readFileSync(DATA, 'utf8'))) projects.set(p.id, p); } catch { /* eerste start */ }
let saveTimer = null;
function saveProjects() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(DATA), { recursive: true });
      fs.writeFileSync(DATA, JSON.stringify([...projects.values()], null, 2));
    } catch (e) { console.error('Projecten bewaren mislukt:', e.message); }
  }, 500);
}
// Weergavenamen: de projectnamen uit je Claude-app. Mapnamen worden er los aan gekoppeld
// (half-life → Half Life), en project-names.json kan een map ook expliciet koppelen (velvet-table → PKR).
let PNAMES = { names: [], aliases: {} };
for (const f of [path.join(__dirname, 'project-names.json'), path.join(path.dirname(DATA), 'project-names.json')]) {
  try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); PNAMES = { names: [...PNAMES.names, ...(j.names || [])], aliases: { ...PNAMES.aliases, ...(j.aliases || {}) } }; } catch { /* geen bestand */ }
}
const squash = (s) => String(s || '').toLowerCase().replace(/\bonline\b/g, '').replace(/[^a-z0-9]/g, '');
function matchName(folder) {
  const k = squash(folder);
  if (!k) return null;
  for (const [from, to] of Object.entries(PNAMES.aliases)) if (squash(from) === k) return to;
  return PNAMES.names.find((n) => squash(n) === k) || (k.length >= 5 && PNAMES.names.find((n) => { const m = squash(n); return m.length >= 5 && (m.startsWith(k) || k.startsWith(m)); })) || null;
}
// Het project uit een pad: de eerste map van boven die bij een van je projecten hoort.
// C:/DEV/GamesDev/velvet-table/work/logs -> C:/DEV/GamesDev/velvet-table (PKR).
function projectFromPaths(list) {
  for (const raw of list) {
    if (typeof raw !== 'string' || !raw) continue;
    const segs = raw.replace(/\\/g, '/').replace(/^\/([a-zA-Z])\//, '$1:/').split('/');
    for (let n = 1; n < segs.length; n++) if (segs[n] && matchName(segs[n])) return segs.slice(0, n + 1).join('/');
  }
  return '';
}
function pathsOf(h) {
  const i = h.tool_input || {};
  const out = [i.file_path, i.notebook_path, i.path];
  if (typeof i.command === 'string') for (const m of i.command.matchAll(/(?:^|[\s"'=])((?:[A-Za-z]:[\\/]|\/[a-zA-Z]\/)[^\s"';&|]+)/g)) out.push(m[1]);
  out.push(h.cwd);
  return out;
}
function displayName(folder) {
  const k = squash(folder);
  if (!k) return folder;
  for (const [from, to] of Object.entries(PNAMES.aliases)) if (squash(from) === k) return to;
  const hit = PNAMES.names.find((n) => squash(n) === k) || (k.length >= 4 && PNAMES.names.find((n) => { const m = squash(n); return m.length >= 4 && (m.startsWith(k) || k.startsWith(m)); }));
  return hit || folder;
}

// Gewone codemappen (scripts, src, tools…) zijn nooit een project: dan telt de map erboven.
const CODE_DIRS = /^(src|lib|app|apps|packages|test|tests|spec|docs|scripts|public|assets|build|dist|bin|config|server|client|web|api|prisma|components|pages|node_modules|vendor|tools|work|tmp)$/i;
// Tijdelijke mappen (_vt_voices_test, scratch-2026-12-…, tmp) horen bij het project erboven.
const JUNK = /^([_.].*|(scratch|tmp|temp|sandbox|playground)([-_ ].*)?|.*[-_](tmp|temp|test|scratch|old|bak))$/i;
function lift(id) {
  let p = String(id || '').replace(/\\/g, '/').replace(/\/$/, '');
  while ((CODE_DIRS.test(path.posix.basename(p)) || JUNK.test(path.posix.basename(p))) && p.split('/').filter(Boolean).length > 2) p = path.posix.dirname(p);
  return p;
}
function touchProject(cwd) {
  const id = lift(cwd) || 'onbekend';
  let p = projects.get(id);
  if (!p) { p = { id, name: path.basename(id) || id, lastActive: Date.now() }; projects.set(id, p); saveProjects(); }
  else if (Date.now() - p.lastActive > 60000) { p.lastActive = Date.now(); saveProjects(); }
  return p;
}

const NAMES = ['Sanne', 'Daan', 'Lotte', 'Bram', 'Fleur', 'Jesse', 'Noor', 'Thijs', 'Eva', 'Ruben',
  'Iris', 'Stijn', 'Maud', 'Luuk', 'Femke', 'Niels', 'Anouk', 'Joris', 'Lisa', 'Sem', 'Roos', 'Koen',
  'Jasmijn', 'Wouter', 'Merel', 'Pim', 'Sophie', 'Hugo', 'Yara', 'Floris', 'Esmee', 'Gijs', 'Nina',
  'Teun', 'Vera', 'Mees', 'Zoë', 'Casper', 'Isa', 'Olivier'];

const ROLES = {
  Explore: 'Verkenner', Plan: 'Architect', 'general-purpose': 'Allrounder', claude: 'Allrounder',
  'claude-code-guide': 'Documentalist', 'web-fetch': 'Researcher', 'statusline-setup': 'Inrichter',
};

// Een collega van het standaardtype heet geen 'Allrounder' als zijn klus laat zien wat hij is.
// Volgorde telt: de eerste rol waarvan een trefwoord in de opdracht staat, wint.
const ROLE_RULES = [
  ['Tester', /\b(test(s|en|er|ing)?|qa|regressie|e2e|playwright|jest|vitest|pytest|verifi(eer|y|catie)|valideer|validate)\b/i],
  ['Reviewer', /\b(review(en|t)?|beoordeel|nakijken|audit|code ?check|kijk .* na)\b/i],
  ['Bugfixer', /\b(bug(s)?|crash(es|t)?|fix(en|t)?|repareer|herstel|debug(gen)?|fout(en|melding)?|error(s)?|kapot|broken)\b/i],
  ['Onderzoeker', /\b(onderzo(ek|eken|ekt)|research|uitzoeken|zoek uit|investigat\w*|analy[sz]\w*|verken\w*|explore|diagnos\w*|find out|waarom)\b/i],
  ['UI-bouwer', /\b(ui|ux|css|layout|scherm(en)?|knop(pen)?|button(s)?|interface|frontend|weergave|menu|hud|lobby|dashboard|styling|pagina)\b/i],
  ['Artiest', /\b(textures?|sprites?|modell?(en)?|animati\w*|afbeelding\w*|art|audio|geluid(en)?|voices?|stemmen|metahuman|shader\w*|graphics)\b/i],
  ['Schrijver', /\b(docs?|documentatie|readme|rapport|handleiding|vertaal\w*|translat\w*|changelog|copy|teksten)\b/i],
  ['Bouwmeester', /\b(build|bouwproces|docker|deploy\w*|release|ci|pipeline|installer|packag\w*|repack|compose)\b/i],
  ['Datakenner', /\b(data|database|sql|query|csv|schema|migrati\w*|excel)\b/i],
  ['Architect', /\b(plan(nen)?|ontwerp|architect\w*|spec(ificatie)?|structuur|refactor\w*)\b/i],
  ['Ontwikkelaar', /\b(implementeer|bouw|maak|schrijf|voeg .* toe|add|implement|create|build out|feature|logica|logic|netcode|multiplayer)\b/i],
];
function roleFor(a) {
  if (!a.sub) return 'Lead developer';
  if (a.roleAi) return a.roleAi;
  const fixed = ROLES[a.agentType];
  if (fixed && fixed !== 'Allrounder') return fixed;
  if (a.agentType && !fixed && !/^(general-purpose|claude|fork)$/.test(a.agentType)) return a.agentType; // eigen agenttype: zijn eigen naam
  const text = [a.task, a.prompt].filter(Boolean).join(' ');
  for (const [role, re] of ROLE_RULES) if (re.test(text)) return role;
  const done = (a.recent || []).join(' ');
  if (/Draait tests/.test(done)) return 'Tester';
  if (/Bewerkt|Schrijft/.test(done)) return 'Ontwikkelaar';
  if (/Leest|Zoekt/.test(done)) return 'Onderzoeker';
  return 'Allrounder';
}

// ── Statistieken per kamer per dag, voor het scorebord aan de muur. Alleen wat het dashboard echt ziet. ──
const STATS_FILE = path.join(path.dirname(DATA), 'stats.json');
let stats = {};
try { stats = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8')) || {}; } catch { /* eerste start */ }
// Eerdere versies telden testrondes en afgeronde jobs te ruim: die cijfers zetten we eenmalig recht.
if (!stats._v) {
  for (const [d, day] of Object.entries(stats)) if (d !== '_v') for (const r of Object.values(day)) { delete r.tests; if ((r.klaar || 0) > (r.jobs || 0)) r.klaar = r.jobs || 0; }
  stats._v = 2;
}
const TZ = process.env.AGENT_STUDIO_TZ || process.env.TZ || 'Europe/Amsterdam';
function today() {
  try { return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(new Date()); } catch { return new Date().toISOString().slice(0, 10); }
}
let statsTimer = null;
function saveStats() {
  clearTimeout(statsTimer);
  statsTimer = setTimeout(() => {
    const keep = Object.keys(stats).sort().slice(-14);
    for (const d of Object.keys(stats)) if (!keep.includes(d)) delete stats[d];
    try { fs.mkdirSync(path.dirname(STATS_FILE), { recursive: true }); fs.writeFileSync(STATS_FILE, JSON.stringify(stats)); } catch (e) { console.error('Stats opslaan:', e.message); }
  }, 2000);
}
function statRoom(a) { return roomKey(projects.get(a.project)) || a.project; }
function bump(room, key, n = 1) {
  if (!room || !n) return;
  const d = today(), day = stats[d] || (stats[d] = {}), r = day[room] || (day[room] = {});
  r[key] = (r[key] || 0) + n;
  saveStats();
}
// Tokens uit de meegestuurde transcriptregels, per bericht-id; een bericht dat groeit telt alleen het verschil.
const msgTokens = new Map();
function countTokens(a, lines) {
  if (!Array.isArray(lines)) return;
  const room = statRoom(a);
  for (const l of lines) {
    if (!l.includes('"usage"')) continue;
    let row; try { row = JSON.parse(l); } catch { continue; }
    const m = row && row.type === 'assistant' && row.message, u = m && m.usage;
    if (!u || !m.id) continue;
    const total = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
    // Contextmeter: hoeveel het laatste antwoord meestuurde (invoer + cache); boven 200k is het een 1M-model.
    const ctxNow = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    if (ctxNow > 0) { a.ctx = ctxNow; a.ctxMax = ctxNow > 200000 || (a.ctxMax || 0) > 200000 ? 1000000 : 200000; }
    const before = msgTokens.get(m.id) || 0;
    if (total > before) { bump(room, 'tokens', total - before); msgTokens.set(m.id, total); burnAdd(a, room, total - before); }
    if (msgTokens.size > 20000) msgTokens.delete(msgTokens.keys().next().value);
  }
  const d = today(), day = stats[d] || (stats[d] = {}), r = day[room] || (day[room] = {});
  if (!r.tokenBron) { r.tokenBron = 1; saveStats(); }
}
// Token-burn: tokens per minuut over de laatste 5 minuten, per agent en per kamer.
const BURN_WINDOW = 5 * 60 * 1000;
const roomBurn = new Map();
function burnAdd(a, room, n) {
  const now = Date.now();
  a.tokTotal = (a.tokTotal || 0) + n;
  (a.tokLog || (a.tokLog = [])).push([now, n]);
  if (!roomBurn.has(room)) roomBurn.set(room, []);
  roomBurn.get(room).push([now, n]);
  hourLog.push([now, n]);
}
// Alle tokens van het afgelopen uur, voor de quotumring.
const hourLog = [];
function hourTokens() {
  const from = Date.now() - 3600000;
  while (hourLog.length && hourLog[0][0] < from) hourLog.shift();
  return hourLog.reduce((s, [, n]) => s + n, 0);
}
// Plan-quotum (Pro/Max/Ultra): komt van de statusregel van Claude Code, want hooks krijgen het niet.
const QUOTA_FILE = path.join(path.dirname(DATA), 'quota.json');
let quota = null;
try { quota = JSON.parse(fs.readFileSync(QUOTA_FILE, 'utf8')); } catch { /* nog niets */ }
function onQuota(body) {
  const rl = body && body.rate_limits;
  if (!rl || typeof rl !== 'object') return;
  const win = (w) => w && Number.isFinite(Number(w.used_percentage))
    ? { used: Math.max(0, Math.min(100, Number(w.used_percentage))), resets: Number(w.resets_at) || null } : null;
  const next = { five: win(rl.five_hour), week: win(rl.seven_day), at: Date.now() };
  if (!next.five && !next.week) return;
  quota = { five: next.five || (quota && quota.five) || null, week: next.week || (quota && quota.week) || null, at: next.at };
  try { fs.writeFileSync(QUOTA_FILE, JSON.stringify(quota)); } catch { /* niets */ }
}
function burnOf(log) {
  if (!log || !log.length) return 0;
  const from = Date.now() - BURN_WINDOW;
  while (log.length && log[0][0] < from) log.shift();
  return Math.round(log.reduce((s, [, n]) => s + n, 0) / (BURN_WINDOW / 60000));
}
// Elke collega telt één keer als job en één keer als klaar, ook als hij verdwijnt en terugkomt.
// Alleen echte testrunners tellen, niet elk commando met 'test' in een map- of bestandsnaam.
const TEST_RUN = /(^|[;&|]\s*|\s)((npm|pnpm|yarn|bun)\s+(run\s+)?test\b|npx\s+(jest|vitest|playwright\s+test|mocha)\b|(jest|vitest|pytest|mocha)(\s|$)|python3?\s+-m\s+(pytest|unittest)\b|go\s+test\b|cargo\s+test\b|dotnet\s+test\b|node\s+--test\b|playwright\s+test\b)/;
const jobSeen = new Set(), jobFinished = new Set();
function jobStart(o) { if (o.sub && !jobSeen.has(o.id)) { jobSeen.add(o.id); bump(statRoom(o), 'jobs'); } }
function jobDone(o) { if (o.sub && !jobFinished.has(o.id)) { jobFinished.add(o.id); jobStart(o); bump(statRoom(o), 'klaar'); } }

function hash(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function clip(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
// Maakt van ruwe prompt- of modeltekst een korte, leesbare zin: geen XML-omhulsels, codeblokken of opmaak.
function tidy(s) {
  s = String(s || '');
  // Doorgestuurde berichten (<note>, <message>, <cited>): neem de inhoud van het laatste blok.
  const blocks = [...s.matchAll(/<(note|message|cited)\b[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => m[2].trim()).filter(Boolean);
  if (blocks.length) s = blocks[blocks.length - 1];
  s = s
    .replace(/<(system-[\w-]+|untrusted[\w-]*|session-context|wake)\b[\s\S]*?<\/\1>/g, ' ')
    .replace(/```[\s\S]*?(```|$)/g, ' [code] ')
    .replace(/<\/?[a-zA-Z][\w:-]*(\s[^<>]*)?\/?>/g, ' ')
    .replace(/`([^`\n]{1,60})`/g, '$1').replace(/`+/g, '')
    .replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\s*\[code\]\s*)+/g, ' [code] ');
  // Regels die vooral uit code bestaan weglaten.
  s = s.split('\n').filter((l) => { const t = l.trim(); if (!t) return false;
    const sym = (t.match(/[{}();=<>\[\]$|\\]/g) || []).length; return sym < 6 || sym / t.length < 0.12; }).join(' ');
  return s.replace(/\s+/g, ' ').trim();
}
// Een titel voor een opdracht: liefst de eigen woorden van de gebruiker, zonder ids, paden en labels.
function promptTitle(prompt) {
  const raw = String(prompt || '');
  const mine = [...raw.matchAll(/<cited\b[^>]*author="user"[^>]*>([\s\S]*?)<\/cited>/g)].map((m) => m[1].trim()).filter(Boolean);
  let t = tidy(mine.length ? mine[mine.length - 1] : raw)
    .replace(/^(\s*\[[^\]]{1,40}\]\s*)+/, '')
    .replace(/\btoolu_\w+/g, '').replace(/\b(?=\w*\d)[a-z0-9]{8,}\b/gi, '')
    .replace(/[A-Za-z]:\\[^\s]+|\/[\w.-]+(\/[\w.-]+){2,}/g, '').replace(/\s+/g, ' ').trim();
  const first = t.split(/(?<=[.!?])\s/)[0];
  return clip(first.length >= 12 ? first : t, 90);
}
// Automatische berichten (achtergrondtaken, terugmeldingen van collega's) zijn geen nieuwe opdracht.
function isSystemPrompt(prompt) {
  const s = String(prompt || '');
  return /<task-notification|<(coordinator-)?relay\b|^\s*\[(Subagent|SYSTEM|Request interrupted)|\btoolu_[A-Za-z0-9]{10,}/i.test(s)
    || REPORT.test(tidy(s));
}
// Doorgestuurde verslagen en rapporten zijn geen opdracht.
const REPORT = /^\s*(the (text|message|output) below|below is (the|a)|here is (the|a) (final )?(report|summary|result)|this is the (final )?report|final report|hieronder (staat|volgt|het))\b/i;
// Eigen vertelling van een agent ("I'm planning…") is geen doel; alleen een echte opdracht of klus telt.
const NARRATION = /^\s*(i'm|i am|i'll|i will|i've|let me|now i|ok(ay)?,? (so|now|i)|great|perfect|ik ga|laat me)\b/i;
const badGoal = (a) => !a.task || REPORT.test(a.task) || (!a.taskSrc && NARRATION.test(a.task));

// Maakt van een opdracht een kort doel van een paar woorden: zonder beleefdheden, aanloop of bijzin.
const FILLER = /^(hoi|hey|hi|hallo|ok(é|ay)?|top|prima|mooi|goed|graag|please|pls|alsjeblieft|nu|now|also|ook|en|and|so|dus|kun je( even| nog)?|kan je( even| nog)?|kunnen we|kun jij|could you|can you|would you|will you|i want you to|i'd like you to|i want to|i need you to|ik wil( graag)?( dat( je)?)?|wil je( even)?|zou je( even)?|je moet|we moeten|let'?s|laten we|go ahead and|ga|even)\b[\s,:!.-]*/i;
function shortGoal(t) {
  t = tidy(String(t || '')).replace(/^["“'‘]+|["”'’]+$/g, '').trim();
  const strip = (x) => { for (let n = 0; n < 5 && FILLER.test(x); n++) x = x.replace(FILLER, ''); return x.replace(/^(de|het|een|the|a|an)\s+/i, ''); };
  const sentences = t.split(/(?<=[.!?])\s/).map((x) => strip(x.replace(/[.!?]+$/, '')).trim()).filter(Boolean);
  t = sentences.find((x) => x.split(/\s+/).length >= 3) || sentences[0] || '';
  const parts = t.split(/\s*(?:[,;:–—(]|\s-\s|\s(?:zodat|omdat|want|maar|als|zodra|so that|because|but|which|when|wanneer|if|waarbij|en dan|and then)\s)\s*/i);
  if (parts[0] && parts[0].split(/\s+/).length >= 3) t = parts[0];
  t = t.trim();
  // Te lang voor de ballon? Laat een bijzaak aan het eind weg ("... voor nieuwe spelers"), de kern blijft staan.
  if (t.length > 40) { const m = t.match(/^((?:\S+\s+){2,}?\S+?)\s+(voor|for|bij|met|with|tijdens|during|zonder|without|zodat)\s.+$/i); if (m && m[1].length >= 16) t = m[1]; }
  if (t.length > 64) t = t.slice(0, 64).replace(/\s+\S*$/, '') + '…';
  return t ? t[0].toUpperCase() + t.slice(1) : '';
}
// Wat staat er boven het hoofd: het eigen doel, anders dat van de lead, anders het project.
function goalOf(a) {
  if (!badGoal(a)) return shortGoal(a.task);
  const parent = a.sub ? agents.get(a.parent) : null;
  if (parent && !badGoal(parent)) return shortGoal(`Helpt ${parent.name}: ${shortGoal(parent.task)}`);
  // Geen opdracht bekend. Een oude plugin (v1-v3) kan hem na een herstart niet terughalen: zeg dat eerlijk.
  const old = ((parent || a).hookV || 1) < 4 && !(parent || a).engine;
  if (parent) return old ? `Helpt ${parent.name} · klus onbekend` : `Helpt ${parent.name}`;
  return old ? 'Opdracht onbekend · werk de plugin bij' : `Werkt aan ${displayName(a.projectName)}`;
}

function firstLine(s) { return String(s || '').split('\n').map((l) => l.trim()).find(Boolean) || ''; }

function pickName(id) {
  const used = new Set([...agents.values()].map((a) => a.name));
  const start = hash(id) % NAMES.length;
  for (let i = 0; i < NAMES.length; i++) {
    const n = NAMES[(start + i) % NAMES.length];
    if (!used.has(n)) return n;
  }
  return NAMES[start] + ' ' + (agents.size + 1);
}

function shortPath(p, cwd) {
  if (!p) return '';
  p = String(p).replace(/\\/g, '/');
  const c = String(cwd || '').replace(/\\/g, '/');
  if (c && p.startsWith(c + '/')) return p.slice(c.length + 1);
  const parts = p.split('/').filter(Boolean);
  return parts.length > 2 ? '…/' + parts.slice(-2).join('/') : p;
}

// Eén concrete zin in de ik-vorm over wat deze tool-aanroep doet.
function describe(tool, i, cwd) {
  i = i || {};
  const f = shortPath(i.file_path || i.notebook_path || i.path, cwd);
  switch (tool) {
    case 'Read': {
      const range = i.offset ? ` vanaf regel ${i.offset}` + (i.limit ? ` (${i.limit} regels)` : '') : '';
      return `Ik lees ${f}${range}`;
    }
    case 'Edit': case 'MultiEdit': {
      const o = clip(firstLine(i.old_string), 60), n = clip(firstLine(i.new_string), 60);
      return o || n ? `Ik pas ${f} aan: “${o}” wordt “${n}”` : `Ik pas ${f} aan`;
    }
    case 'Write': {
      const lines = i._content_lines || String(i.content || '').split('\n').length;
      return `Ik schrijf ${f} (${lines} regels)`;
    }
    case 'NotebookEdit': return `Ik bewerk een cel in notebook ${f}`;
    case 'Bash': {
      const cmd = clip(i.command, 110);
      return i.description ? `${clip(i.description, 110)} — $ ${cmd}` : `Ik draai: $ ${cmd}`;
    }
    case 'Grep': return `Ik zoek naar “${clip(i.pattern, 60)}” in ${f || i.glob || 'het hele project'}`;
    case 'Glob': return `Ik zoek bestanden die lijken op ${i.pattern}${f ? ' in ' + f : ''}`;
    case 'WebSearch': return `Ik zoek op internet: “${clip(i.query, 90)}”`;
    case 'WebFetch': return `Ik lees de pagina ${clip(i.url, 90)}`;
    case 'Agent': case 'Task':
      return `Ik zet een ${ROLES[i.subagent_type] || i.subagent_type || 'collega'} aan het werk: ${clip(i.description || i.prompt, 110)}`;
    case 'TodoWrite': {
      const cur = (i.todos || []).find((t) => t.status === 'in_progress');
      const left = (i.todos || []).filter((t) => t.status === 'pending').length;
      return cur ? `Takenlijst bijgewerkt: nu “${clip(cur.activeForm || cur.content, 80)}”, nog ${left} te gaan`
        : 'Ik werk mijn takenlijst bij';
    }
    case 'TaskCreate': return `Nieuwe taak op mijn lijst: “${clip(i.subject || i.description, 90)}”`;
    case 'TaskUpdate': return `Taak ${i.taskId || ''} zet ik op ${i.status || 'bijgewerkt'}`;
    case 'AskUserQuestion': {
      const q = (i.questions || [])[0];
      return `Ik heb een vraag voor je: “${clip(q && q.question, 120)}”`;
    }
    case 'ExitPlanMode': return 'Mijn plan is klaar; ik leg het ter goedkeuring voor';
    case 'Skill': return `Ik pak de werkwijze “${i.skill}” erbij`;
    case 'ToolSearch': return `Ik zoek het juiste gereedschap: “${clip(i.query, 80)}”`;
  }
  if (tool && tool.startsWith('mcp__')) {
    const [, server, ...rest] = tool.split('__');
    const arg = Object.values(i).find((v) => typeof v === 'string' && v.length < 200);
    return `Ik gebruik ${server.replace(/_/g, ' ')}: ${rest.join(' ').replace(/_/g, ' ')}${arg ? ` (“${clip(arg, 70)}”)` : ''}`;
  }
  return `Ik gebruik ${tool}: ${clip(JSON.stringify(i), 100)}`;
}

// Noemt een agent een pad in een bekend project (ook buiten zijn werkmap), dan hoort hij bij dat project.
function normPaths(text) {
  return String(text || '').replace(/\\/g, '/').replace(/(^|[\s"'=(])\/([a-zA-Z])\//g, '$1$2:/').toLowerCase();
}
function knownRoot(h) {
  const i = h.tool_input || {};
  const text = normPaths([i.file_path, i.notebook_path, i.path, i.command, i.pattern && i.path].filter((v) => typeof v === 'string').join(' '));
  if (!text) return '';
  let best = '';
  for (const p of projects.values()) {
    if (p.collection || CODE_DIRS.test(path.posix.basename(p.id)) || JUNK.test(path.posix.basename(p.id))) continue;
    const id = p.id.toLowerCase();
    if (id.split('/').filter(Boolean).length < 3) continue; // te algemeen, zoals C:/DEV
    const k = text.indexOf(id);
    if (k >= 0 && /^($|[\/\s"';&|])/.test(text.slice(k + id.length)) && p.id.length > best.length) best = p.id;
  }
  return best;
}

function getAgent(h, root) {
  const key = h.agent_id ? `${h.session_id}:${h.agent_id}` : h.session_id;
  let a = agents.get(key);
  // Een collega werkt altijd voor een lead: is die (nog) niet bekend, dan komt hij er gewoon bij.
  if (!a && h.agent_id && !agents.get(h.session_id)) getAgent({ session_id: h.session_id, cwd: h.cwd }, root);
  if (!a) {
    const parent = h.agent_id ? agents.get(h.session_id) : null;
    const cwd = parent ? parent.cwd : (h.cwd || '');
    const proj = touchProject(parent ? parent.project : (root || cwd));
    a = {
      id: key, session: h.session_id, sub: !!h.agent_id, agentType: h.agent_type || '',
      parent: h.agent_id ? h.session_id : null, boss: parent ? parent.name : '',
      name: pickName(key), role: h.agent_id ? (ROLES[h.agent_type] || h.agent_type || 'Collega') : 'Lead developer',
      cwd, project: proj.id, projectName: proj.name,
      status: 'thinking', thought: '', action: '', task: '', since: Date.now(), lastSeen: Date.now(),
      history: [], pending: [],
    };
    agents.set(key, a);
  }
  // Werkt de agent in een project binnen zijn map (bijvoorbeeld GamesDev/PKR), dan verhuist hij naar die kamer.
  if (root && lift(root) !== a.project) {
    const proj = touchProject(root);
    a.project = proj.id; a.projectName = proj.name;
  } else touchProject(a.project);
  a.lastSeen = Date.now();
  return a;
}

// ── Takenbord: opdrachten, takenlijsten en ingeschakelde collega's als kaarten. ──
const tasks = new Map();
function card(id, fields) {
  let t = tasks.get(id);
  if (!t) { t = { id, status: 'todo', parent: null, blockedBy: [], blocks: [], comments: [], created: Date.now(), ...fields }; tasks.set(id, t); }
  else Object.assign(t, fields);
  t.updated = Date.now();
  if (tasks.size > 400) { // oudste afgeronde kaarten eerst weg
    const old = [...tasks.values()].filter((x) => x.status === 'done').sort((x, y) => x.updated - y.updated);
    for (const x of old.slice(0, tasks.size - 400)) tasks.delete(x.id);
  }
  return t;
}
function comment(id, text) {
  const t = id && tasks.get(id);
  if (!t || !text) return;
  const last = t.comments[t.comments.length - 1];
  if (last && last.text === text) return;
  t.comments.push({ t: Date.now(), text: clip(text, 400) });
  if (t.comments.length > 30) t.comments.shift();
}
const TODO_STATUS = { pending: 'todo', in_progress: 'doing', completed: 'done', deleted: 'done' };
function whoFields(a) { return { session: a.session, project: a.project, projectName: a.projectName, agent: a.name }; }
function taskEvent(a, h, ev) {
  const i = h.tool_input || {};
  if (!a.sub && !a.mainTask && ev === 'PreToolUse') { // sessie liep al voordat het dashboard meekeek
    a.taskCount = (a.taskCount || 0) + 1; a.mainTask = `${a.session}:o${a.taskCount}`;
    card(a.mainTask, { ...whoFields(a), kind: 'opdracht', title: a.task || `Lopend werk in ${a.projectName}`, status: 'doing' });
  }
  const main = a.sub ? (agents.get(a.parent) || {}).mainTask : a.mainTask;
  if (ev === 'UserPromptSubmit' && !a.sub && isSystemPrompt(h.prompt) && a.mainTask) {
    card(a.mainTask, { status: 'doing' });
  } else if (ev === 'UserPromptSubmit' && !a.sub) {
    if (a.mainTask && tasks.get(a.mainTask) && tasks.get(a.mainTask).status !== 'done') card(a.mainTask, { status: 'done' });
    a.taskCount = (a.taskCount || 0) + 1;
    a.mainTask = `${a.session}:o${a.taskCount}`;
    card(a.mainTask, { ...whoFields(a), kind: 'opdracht', title: promptTitle(h.prompt) || 'Nieuwe opdracht', status: 'doing' });
  } else if (ev === 'PreToolUse' && h.tool_name === 'TodoWrite' && main) {
    (i.todos || []).forEach((td, n) => {
      const title = clip(td.content || td.activeForm, 140);
      if (!title) return;
      const id = `${main}:t:${title.toLowerCase().slice(0, 60)}`;
      card(id, { ...whoFields(a), kind: 'taak', title, parent: main, status: TODO_STATUS[td.status] || 'todo', order: n });
    });
  } else if (ev === 'PostToolUse' && h.tool_name === 'TaskCreate') {
    const m = JSON.stringify(h.tool_response || '').match(/#?(\d+)/);
    a.taskSeq = m ? Number(m[1]) : (a.taskSeq || 0) + 1;
    const id = `${a.session}:k${a.taskSeq}`;
    card(id, { ...whoFields(a), kind: 'taak', title: clip(i.subject || i.description, 140), parent: main || null, status: 'todo', desc: clip(i.description, 400), num: a.taskSeq });
  } else if (ev === 'PreToolUse' && h.tool_name === 'TaskUpdate' && i.taskId) {
    const id = `${a.session}:k${i.taskId}`;
    const ref = (x) => `${a.session}:k${x}`;
    const t = card(id, { ...whoFields(a), kind: 'taak', parent: (tasks.get(id) || {}).parent || main || null });
    if (!t.title) t.title = clip(i.subject, 140) || `Taak ${i.taskId}`;
    if (i.subject) t.title = clip(i.subject, 140);
    if (i.status) t.status = TODO_STATUS[i.status] || t.status;
    for (const b of [].concat(i.addBlockedBy || [])) if (!t.blockedBy.includes(ref(b))) t.blockedBy.push(ref(b));
    for (const b of [].concat(i.addBlocks || [])) {
      if (!t.blocks.includes(ref(b))) t.blocks.push(ref(b));
      const o = tasks.get(ref(b)); if (o && !o.blockedBy.includes(id)) o.blockedBy.push(id);
    }
  } else if (ev === 'PreToolUse' && (h.tool_name === 'Agent' || h.tool_name === 'Task') && main) {
    a.jobCount = (a.jobCount || 0) + 1;
    card(`${a.session}:c${a.jobCount}`, { ...whoFields(a), kind: 'collega', title: clip(i.description || i.prompt, 140), parent: main, status: 'todo', job: i.description || '' });
  } else if (ev === 'SubagentStart' && a.sub) {
    const c = [...tasks.values()].find((t) => t.kind === 'collega' && t.session === a.session && t.status === 'todo' && (!a.task || clip(t.job, 160) === a.task || t.title === a.task));
    if (c) { a.card = c.id; card(c.id, { status: 'doing', agent: a.name }); }
  } else if (ev === 'SubagentStop' && a.card) {
    card(a.card, { status: 'done' });
  } else if (ev === 'PreToolUse' && !a.sub && a.mainTask && tasks.get(a.mainTask) && tasks.get(a.mainTask).status === 'done') {
    card(a.mainTask, { status: 'doing' }); // werkt toch weer verder
  } else if (ev === 'Stop' && !a.sub && a.mainTask) {
    card(a.mainTask, { status: 'done' });
  }
  // Wat de agent denkt, komt als opmerking bij zijn kaart.
  comment(a.sub ? a.card : a.mainTask, a.thought);
  const t = tasks.get(a.sub ? a.card : a.mainTask);
  if (t) t.updated = Date.now();
}

function think(a, status, thought, action) {
  a.status = status;
  if (thought === a.thought && action === a.action) return;
  a.thought = thought; a.action = action; a.changed = Date.now();
  a.history.push({ t: Date.now(), thought, action, status });
  if (a.history.length > 40) a.history.shift();
}

// Eén korte zin voor de tekstballon: de eerste zin(nen) tot ~80 tekens, zonder commando's.
function shortLine(text) {
  let t = String(text || '').split(' — $ ')[0].replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const parts = t.split(/(?<=[.!?])\s+/).filter((p, i, all) => p !== all[i - 1]);
  let out = '';
  for (const p of parts) { if (out && (out + ' ' + p).length > 80) break; out += (out ? ' ' : '') + p; if (out.length >= 24) break; }
  return clip(out.trim(), 85);
}

// Aan welk project werkt de agent binnen zijn map? Kijkt naar paden in de tool-aanroep (ook in shell-commando's).
// Alleen als de werkmap zelf geen git-repository is: dan is het een verzamelmap met losse projecten.
function norm(p) { return String(p || '').replace(/\\/g, '/').replace(/^\/([a-zA-Z])\//, '$1:/').replace(/\/+$/, '').toLowerCase(); }
// Gewone codemappen zijn geen project: dan staat de projectnaam zelf op het bordje.
function deskProject(a, h) {
  if (a.cwdIsRepo) return '';
  const i = h.tool_input || {};
  const cwd = norm(a.cwd);
  if (!cwd) return '';
  const texts = [i.file_path, i.notebook_path, i.path, i.command].filter((v) => typeof v === 'string');
  for (const raw of texts) {
    const t = raw.replace(/\\/g, '/').replace(/(^|[\s"'=])\/([a-zA-Z])\//g, '$1$2:/');
    const low = t.toLowerCase();
    let k = low.indexOf(cwd + '/');
    if (k >= 0) {
      const seg = t.slice(k + cwd.length + 1).split(/[\/\s"';&|]/)[0];
      if (seg && !/\.[a-z0-9]{1,5}$/i.test(seg) && !seg.startsWith('.') && !CODE_DIRS.test(seg)) return seg;
    }
    const cd = t.match(/(?:^|&&|;)\s*cd\s+["']?([\w.-]+)(?:[\/"'\s]|$)/);
    if (cd && cd[1] !== '..' && cd[1] !== '.' && !CODE_DIRS.test(cd[1])) return cd[1];
  }
  return '';
}

// ── Wat de dunne hook ruw meestuurt, wordt hier uitgelegd. Zo komen verbeteringen via de image binnen. ──

// De laatste gedachte of tekst van de agent in deze beurt, uit de ruwe transcriptregels.
function mindFrom(lines) {
  if (!Array.isArray(lines)) return '';
  for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 40; i--, seen++) {
    let row;
    try { row = JSON.parse(lines[i]); } catch { continue; }
    const msg = row && row.message;
    if (!msg) continue;
    if (row.type === 'user') {
      // Een echte prompt (geen tool-resultaat) is het begin van de beurt: niet verder terugkijken.
      const c = msg.content;
      if (typeof c === 'string' || (Array.isArray(c) && c.some((b) => b.type === 'text'))) break;
      continue;
    }
    if (row.type !== 'assistant' || !Array.isArray(msg.content)) continue;
    for (let j = msg.content.length - 1; j >= 0; j--) {
      const b = msg.content[j];
      const text = b.type === 'text' ? b.text : b.type === 'thinking' ? b.thinking : '';
      if (text && text.trim()) return text.trim().slice(0, 1200);
    }
  }
  return '';
}

// De laatste echte opdracht (geen tool-resultaat of systeembericht) in de ruwe transcriptregels.
function promptFrom(lines) {
  if (!Array.isArray(lines)) return '';
  for (let i = lines.length - 1; i >= 0; i--) {
    let row;
    try { row = JSON.parse(lines[i]); } catch { continue; }
    const c = row && row.type === 'user' && row.message && row.message.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '';
    if (text.trim() && !isSystemPrompt(text)) return text;
  }
  return '';
}

// Waarom bestaat deze agent? Altijd iets tonen: de opdracht, anders de klus van de lead, anders zijn eerste gedachte.
function fillGoal(a, body, mind) {
  if (!badGoal(a)) return;
  a.task = '';
  const first = typeof body.first === 'string' && !isSystemPrompt(body.first) ? body.first : '';
  const parent = a.sub ? agents.get(a.parent) : null;
  const t = (first && promptTitle(first))
    || (parent && parent.lastJob && clip(parent.lastJob, 160))
    || (body.v >= 2 && promptTitle(promptFrom(body.transcript)));
  if (t) { a.task = t; a.taskSrc = 'afgeleid'; a.prompt = first ? clip(tidy(first), 800) : (parent && parent.lastJobPrompt) || ''; }
}

// In welk project werkt de agent echt? Is de werkmap een git-repository, dan die. Anders kan het een
// verzamelmap zijn (zoals GamesDev met losse projecten erin): dan telt het dichtstbijzijnde project rond
// het aangeraakte bestand, herkend aan .git, README, package.json, .sln en dergelijke. Niets gevonden: ''.
const MARKER = /^(\.git|package\.json|readme(\.md|\.txt)?|claude\.md|cargo\.toml|go\.mod|pyproject\.toml|project\.godot|.*\.(sln|csproj|uproject|xcodeproj))$/i;
function rootFrom(h, dirs) {
  if (!Array.isArray(dirs) || !dirs.length) return '';
  const [cwd, ...below] = dirs;
  if (h.hook_event_name === 'SessionStart' || (cwd.names || []).includes('.git')) return cwd.path;
  // Alleen een echte git-repo onder de werkmap telt als ander project; een losse package.json of README niet.
  for (const d of below) if ((d.names || []).includes('.git')) return d.path;
  return '';
}

// Projecten van een computer: alleen de afgelopen 30 dagen, de 40 meest recente.
function mergeProjects(list) {
  const since = Date.now() - 30 * 24 * 3600 * 1000;
  const recent = (Array.isArray(list) ? list : []).filter((p) => p && p.cwd && Number(p.lastActive) > since)
    .sort((a, b) => b.lastActive - a.lastActive).slice(0, 40);
  let changed = false;
  for (const { cwd, lastActive } of recent) {
    const id = lift(cwd);
    const t = Math.min(Number(lastActive) || 0, Date.now());
    const p = projects.get(id);
    if (!p) { projects.set(id, { id, name: path.basename(id) || id, lastActive: t }); changed = true; }
    else if (t > p.lastActive) { p.lastActive = t; changed = true; }
  }
  if (changed) saveProjects();
}

// ── Berichten vanuit het kantoor naar een agent. De hook haalt ze op bij de volgende stap van die agent. ──
const messages = [];
let msgSeq = 0;
const DELIVER_ON = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SubagentStop', 'SessionStart', 'SubagentStart']);
function addMessage({ agent, card, text }) {
  text = String(text || '').trim().slice(0, 2000);
  if (!text) return null;
  const t = card && tasks.get(card);
  const target = agent ? agents.get(agent) : t ? agents.get(t.session) : null;
  if (!target && !t) return null;
  const m = {
    id: ++msgSeq, t: Date.now(), text, card: t ? t.id : null, cardTitle: t ? t.title : '',
    target: target ? target.id : t.session, session: target ? target.session : t.session,
    agentName: target ? target.name : t.agent || '', status: 'wacht',
  };
  messages.push(m);
  if (messages.length > 200) messages.shift();
  if (t) { t.comments.push({ t: m.t, text, from: 'jij', msg: m.id }); t.updated = Date.now(); }
  return m;
}
// Welke berichten mag deze agent nu lezen? Ook berichten voor een collega die al weg is, gaan naar de lead.
function takeMessages(a, ev) {
  if (!DELIVER_ON.has(ev)) return [];
  const out = [];
  for (const m of messages) {
    if (m.status !== 'wacht' || m.session !== a.session) continue;
    const forMe = m.target === a.id || (!a.sub && !agents.has(m.target));
    if (!forMe) continue;
    m.status = 'afgeleverd'; m.deliveredAt = Date.now(); m.deliveredTo = a.name;
    out.push(m);
  }
  return out;
}
function inboxText(list) {
  return 'Berichten van je gebruiker via Agent Studio (het dashboard dat meekijkt). Neem ze mee in je werk:\n' +
    list.map((m) => `- ${m.cardTitle ? `Over de taak "${m.cardTitle}": ` : ''}${m.text}`).join('\n');
}

function onEvent(body) {
  const h = body && body.hook;
  if (!h || !h.session_id) return;
  if (body.projects) mergeProjects(body.projects);
  // Nieuwe hook (v2) stuurt ruwe gegevens; een oude hook stuurt mind en root zelf al mee.
  const mind = clip(tidy(body.v >= 2 ? mindFrom(body.transcript) : body.mind), 420);
  const rawRoot = body.v >= 2 ? rootFrom(h, body.dirs) : body.root;
  const ev = h.hook_event_name;

  if (ev === 'SessionEnd') {
    for (const [k, a] of agents) if (a.session === h.session_id) agents.delete(k);
    return;
  }
  // Kamer: eerst het project dat in de paden zelf staat (werkt ook met oude plugins), dan de git-repo, dan de rest.
  const named = projectFromPaths(pathsOf(h).concat(typeof body.root === 'string' ? [body.root] : []));
  const a = getAgent(h, named || body.repo || knownRoot(h) || (typeof rawRoot === 'string' ? rawRoot.replace(/\\/g, '/').replace(/\/$/, '') : ''));
  if (!named && a.cwd) { const fromCwd = projectFromPaths([a.cwd]); if (fromCwd && lift(fromCwd) !== a.project) { const proj = touchProject(fromCwd); a.project = proj.id; a.projectName = proj.name; } }
  a.hookV = Number(body.v) || 1;
  // Een andere agent dan Claude Code (Hermes): welk model hij gebruikt staat op zijn kaartje.
  if (body.engine) { a.engine = body.engine; if (body.model) a.model = body.model; if (body.provider) a.provider = body.provider; }
  if (a.engine && a.sub && !a.model) a.model = (agents.get(a.parent) || {}).model || '';
  jobStart(a);
  if (body.v >= 2) countTokens(a, body.transcript);
  if (body.v >= 2 && Array.isArray(body.dirs) && body.dirs[0] && !a.sub) a.cwdIsRepo = (body.dirs[0].names || []).includes('.git');
  const desk = deskProject(a, h);
  if (desk) a.desk = desk;
  // Start je Claude in een verzamelmap (zoals GamesDev), dan hoort de agent bij het project in die map waar hij werkt.
  const inCollection = a.sub ? (agents.get(a.parent) || {}).cwdIsRepo === false : a.cwdIsRepo === false;
  if (desk && inCollection) {
    const top = lift(a.cwd);
    const sub = lift(`${top}/${desk}`);
    if (sub !== top && (a.project === top || a.project.startsWith(top + '/'))) {
      const holder = projects.get(top);
      if (holder && !holder.collection) { holder.collection = true; saveProjects(); }
      if (a.project !== sub) { const proj = touchProject(sub); a.project = proj.id; a.projectName = proj.name; }
    }
  }

  if (ev !== 'PermissionRequest' && ev !== 'Notification') settleAsks(a, ev, h);
  if (ev !== 'Stop' && ev !== 'Notification' && !a.sub) endListen(a.session, ev);
  if (ev === 'UserPromptSubmit' || ev === 'PreToolUse') a.apiError = null;
  switch (ev) {
    case 'SessionStart':
      if (!a.thought) think(a, 'idle', 'Ik ben binnen. Even kijken wat er vandaag ligt.', '');
      break;
    case 'UserPromptSubmit':
      if (!isSystemPrompt(h.prompt)) { newTurn(a); bump(statRoom(a), 'opdrachten'); a.task = promptTitle(h.prompt); a.taskSrc = 'prompt'; a.prompt = clip(tidy(h.prompt), 800); a.mission = ''; wantSummary(a); }
      a.label = 'Denkt na';
      think(a, 'thinking', `Nieuwe opdracht: “${clip(tidy(h.prompt), 260)}” Even bedenken hoe ik dit aanpak.`, '');
      break;
    case 'PreToolUse': {
      const action = describe(h.tool_name, h.tool_input, a.cwd);
      if (h.tool_name === 'Agent' || h.tool_name === 'Task') {
        const i = h.tool_input || {};
        a.pending.push({ type: i.subagent_type || '', description: i.description || '', prompt: i.prompt || '' });
        a.lastJob = i.description || promptTitle(i.prompt) || a.lastJob;
        a.lastJobPrompt = clip(tidy(`${i.description || ''}. ${i.prompt || ''}`), 800);
      }
      const waiting = h.tool_name === 'AskUserQuestion' || h.tool_name === 'ExitPlanMode';
      a.tech = toolLabel(h.tool_name, h.tool_input, a);
      {
        const tn = h.tool_name, room = statRoom(a);
        if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(tn)) bump(room, 'wijzigingen');
        if (tn === 'Bash' && TEST_RUN.test(String((h.tool_input || {}).command || ''))) bump(room, 'tests');
      }
      trackTurn(a, h);
      a.label = workLabel(h.tool_name, h.tool_input, a);
      a.recent = (a.recent || []).concat(a.tech).slice(-8);
      if (mind) a.lastMind = clip(mind, 300);
      wantSummary(a);
      think(a, waiting ? 'waiting' : 'working', mind || action, mind ? action : '');
      break;
    }
    case 'PostToolUse':
      if (a.status !== 'gone') a.status = 'thinking';
      break;
    case 'Notification':
      // "Klaar sinds een minuut" (idle_prompt) en andere mededelingen zijn geen wachten op jou.
      if (h.notification_type && !/^(permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input)$/.test(h.notification_type)) break;
      if (a.status === 'idle' && h.notification_type !== 'permission_prompt') break;
      think(a, 'waiting', `Ik kan niet verder zonder jou: ${clip(tidy(h.message), 220)}`, '');
      break;
    case 'PermissionRequest': {
      const i = h.tool_input || {};
      const kind = h.tool_name === 'AskUserQuestion' ? 'vraag' : h.tool_name === 'ExitPlanMode' ? 'plan' : 'akkoord';
      a.label = kind === 'vraag' ? 'Heeft een vraag voor je' : kind === 'plan' ? 'Plan klaar, wacht op jou' : 'Wacht op jouw akkoord';
      think(a, 'waiting', kind === 'akkoord' ? `Mag ik dit doen? ${describe(h.tool_name, i, a.cwd)}` : describe(h.tool_name, i, a.cwd), '');
      break;
    }
    case 'PostToolUseFailure': {
      if (h.is_interrupt) break;
      a.errors = (a.errors || 0) + 1;
      a.lastError = { t: Date.now(), tool: h.tool_name, text: clip(String(h.error || '').split('\n').slice(0, 3).join(' · '), 200) };
      if (a.turn) a.turn.fails = (a.turn.fails || 0) + 1;
      if (a.status !== 'gone') a.status = 'thinking';
      break;
    }
    case 'StopFailure':
      a.apiError = { t: Date.now(), kind: String(h.error || 'unknown'), text: clip(tidy(h.last_assistant_message || h.error_details || ''), 200) };
      think(a, 'idle', `Gestopt door een fout bij ${a.engine ? a.model || 'het model' : 'Claude'}: ${API_ERRORS[a.apiError.kind] || a.apiError.kind}. ${a.apiError.text}`, '');
      break;
    case 'Interrupt':
      think(a, 'idle', 'Je hebt me onderbroken. Ik wacht op wat je wilt.', '');
      break;
    case 'PreCompact':
      a.label = 'Vat het werk tot nu toe samen';
      think(a, 'thinking', 'Mijn hoofd zit vol. Ik vat even samen wat ik tot nu toe weet.', '');
      break;
    case 'Stop':
      // Klaar met de beurt: collega's die al even niets doen, zijn dan ook klaar (oude plugins melden dat niet altijd).
      if (!a.sub) for (const o of agents.values()) if (o.parent === a.id && o.status !== 'gone' && Date.now() - o.lastSeen > 15000) { o.status = 'gone'; o.goneAt = Date.now(); jobDone(o); }
      think(a, 'idle', `Klaar. ${clip(tidy(h.last_assistant_message) || mind || 'Ik wacht op de volgende opdracht.', 380)}`, '');
      if (!a.sub) finishTurn(a, [...(Array.isArray(body.transcript) ? body.transcript : []), String(h.last_assistant_message || '')]);
      a.apiError = null;
      break;
    case 'SubagentStart': {
      const parent = agents.get(h.session_id);
      let job = null;
      if (parent) {
        const idx = parent.pending.findIndex((p) => !p.type || p.type === h.agent_type);
        if (idx >= 0) job = parent.pending.splice(idx, 1)[0];
      }
      if (job) { a.task = clip(job.description || promptTitle(job.prompt), 160); a.taskSrc = 'klus'; a.prompt = clip(tidy(`${job.description}. ${job.prompt}`), 800); a.mission = ''; wantSummary(a); }
      think(a, 'thinking', job
        ? `${a.boss || 'De lead'} haalt me erbij voor: “${clip(tidy(job.description), 100)}”. ${clip(tidy(job.prompt), 260)}`
        : 'Ik ben erbij gehaald. Even inlezen wat de bedoeling is.', '');
      break;
    }
    case 'SubagentStop':
      jobDone(a);
      think(a, 'gone', `Klaar, ik lever in. ${clip(tidy(h.last_assistant_message) || mind, 300)}`, '');
      a.goneAt = Date.now();
      break;
  }
  fillGoal(a, body, mind);
  saveAgents();
  try { taskEvent(a, h, ev); } catch (e) { console.error('Takenbord:', e.message); }
  if (body.v >= 3 && !a.engine) {
    const inbox = takeMessages(a, ev);
    if (inbox.length) { think(a, a.status, `Ik lees je bericht: “${clip(inbox.map((m) => m.text).join(' / '), 200)}”`, ''); return { context: inboxText(inbox) }; }
  }
}

// ── Logboek: wat er gebeurde, als korte regels. Kijkt alleen naar de toestand voor en na een event. ──
const feed = [];
let feedSeq = 0;
function logFeed(kind, a, text) {
  feed.push({ id: ++feedSeq, t: Date.now(), kind, agent: a.id, name: a.name, sub: a.sub, project: roomKey(projects.get(a.project)) || a.project,
    projectName: (projects.get(a.project) || {}).alias || displayName(a.projectName), text: clip(text, 160) });
  if (feed.length > 300) feed.shift();
}
function onEventLogged(body) {
  const h = (body && body.hook) || {};
  const before = new Map([...agents.values()].map((a) => [a.id, a.status]));
  const out = onEvent(body);
  const key = h.agent_id ? `${h.session_id}:${h.agent_id}` : h.session_id;
  const a = agents.get(key);
  if (!a) return out;
  const was = before.get(a.id);
  if (h.hook_event_name === 'UserPromptSubmit' && !a.sub && !isSystemPrompt(h.prompt)) logFeed('opdracht', a, a.task || 'Nieuwe opdracht');
  if (!before.has(a.id) && a.sub) logFeed('collega', a, `${a.boss || 'De lead'} zet ${a.name} in${a.task ? ': ' + a.task : ''}`);
  if (h.hook_event_name === 'PostToolUseFailure' && !h.is_interrupt && a.lastError) logFeed('mislukt', a, `${a.name}: ${a.lastError.tool} mislukte (${clip(a.lastError.text, 90)})`);
  if (a.status !== was) {
    if (a.status === 'waiting') logFeed('wacht', a, `${a.name} wacht op jou`);
    else if (a.status === 'idle' && !a.sub && was && was !== 'idle' && a.apiError) logFeed('fout', a, `${a.name} stopte door een fout bij ${a.engine ? a.model || 'het model' : 'Claude'}: ${API_ERRORS[a.apiError.kind] || a.apiError.kind}`);
    else if (a.status === 'idle' && !a.sub && was && was !== 'idle' && h.hook_event_name === 'Stop') logFeed('klaar', a, `${a.name} is klaar${a.task ? ' met: ' + a.task : ''}${a.result && resultText(a.result) ? ` (${resultText(a.result)})` : ''}`);
    else if (a.status === 'gone' && a.sub) logFeed('ingeleverd', a, `${a.name} levert in bij ${a.boss || 'de lead'}`);
  }
  return out;
}

// Cijfers van de afgelopen 14 dagen per kamer, voor het weekoverzicht.
function history() {
  const names = {};
  for (const p of projects.values()) { const k = roomKey(p); if (k && !names[k]) names[k] = p.alias || displayName(p.name); }
  const days = Object.keys(stats).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().map((d) => {
    const rooms = {};
    for (const [k, v] of Object.entries(stats[d])) if (!k.startsWith('_')) rooms[k] = v;
    return { day: d, rooms };
  });
  return { today: today(), days, names };
}

// ── Jouw beurt: toestemming geven, vragen beantwoorden en klare agents wekken, vanuit het kantoor. ──
const API_ERRORS = { rate_limit: 'limiet bereikt', authentication_failed: 'niet ingelogd', billing_error: 'betaling', server_error: 'Claude is overbelast',
  max_output_tokens: 'antwoord te lang', invalid_request: 'ongeldig verzoek', model_not_found: 'model niet gevonden', account_on_hold: 'account geblokkeerd', unknown: 'onbekende fout' };
const SETTINGS_FILE = path.join(path.dirname(DATA), 'settings.json');
let settings = { remoteApprove: false };
try { settings = { ...settings, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) }; } catch { /* standaard */ }
function saveSettings() { try { fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true }); fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings)); } catch (e) { console.error('Instellingen:', e.message); } }
const ASK_WAIT = Math.min(580, Math.max(10, Number(process.env.AGENT_STUDIO_APPROVE_WAIT) || 300)) * 1000; // de hook zelf stopt na 590 s

// Een open vraag van een agent aan jou. De hook wacht op het antwoord (res), tot hij het zelf aan je vraagt.
const asks = new Map();
let askSeq = 0;
function askKey(h) { return h.agent_id ? `${h.session_id}:${h.agent_id}` : h.session_id; }
function publicAsk(q) { const { res, timer, ...rest } = q; return rest; }
function openAsk(body, res) {
  const h = body.hook || {}, key = askKey(h), a = agents.get(key);
  for (const q of asks.values()) if (q.agent === key && q.status === 'open') closeAsk(q, 'vervangen');
  const i = h.tool_input || {};
  const q = {
    id: ++askSeq, t: Date.now(), agent: key, session: h.session_id, name: a ? a.name : '', status: 'open',
    kind: h.tool_name === 'AskUserQuestion' ? 'vraag' : h.tool_name === 'ExitPlanMode' ? 'plan' : 'akkoord',
    tool: h.tool_name, what: describe(h.tool_name, i, a ? a.cwd : ''),
    command: typeof i.command === 'string' ? clip(i.command, 600) : '', file: i.file_path || i.notebook_path || '',
    questions: Array.isArray(i.questions) ? i.questions.slice(0, 4).map((x) => ({ question: clip(x.question, 300), header: clip(x.header, 40), multiSelect: !!x.multiSelect,
      options: (x.options || []).slice(0, 6).map((o) => ({ label: clip(o.label, 80), description: clip(o.description, 160) })) })) : [],
    plan: typeof i.plan === 'string' ? i.plan.slice(0, 1500) : '',
    always: (Array.isArray(h.permission_suggestions) ? h.permission_suggestions : []).filter((x) => x && x.type === 'addRules' && x.behavior === 'allow').slice(0, 3),
    res,
  };
  q.timer = setTimeout(() => closeAsk(q, 'verlopen'), ASK_WAIT);
  asks.set(q.id, q);
  if (asks.size > 100) for (const [id, x] of asks) { if (x.status !== 'open') asks.delete(id); if (asks.size <= 100) break; }
  if (a) logFeed('vraag', a, `${a.name} vraagt: ${q.kind === 'vraag' ? clip((q.questions[0] || {}).question, 120) : q.kind === 'plan' ? 'keur je mijn plan goed?' : q.what}`);
  return q;
}
// Sluit een vraag. Met een besluit krijgt de hook dat mee; zonder besluit vraagt Claude het je gewoon zelf.
function closeAsk(q, status, decision) {
  if (!q || q.status !== 'open') return;
  clearTimeout(q.timer);
  q.status = status; q.closedAt = Date.now();
  if (decision) q.decision = { behavior: decision.behavior, always: !!decision.always, answers: decision.answers || null };
  const res = q.res; q.res = null;
  if (res && !res.writableEnded) {
    if (decision) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ decision }));
    else res.writeHead(204).end();
  }
}
// Gaat de agent verder (zelf beantwoord in Claude, of een nieuwe stap), dan is de open vraag voorbij.
// Een stap die klaar is, sluit alleen de vraag over diezelfde stap (parallelle stappen lopen door elkaar).
function settleAsks(a, ev, h) {
  const post = ev === 'PostToolUse' || ev === 'PostToolUseFailure';
  if (!post && !/^(Stop|SubagentStop|UserPromptSubmit|StopFailure|Interrupt)$/.test(ev)) return;
  const i = (h && h.tool_input) || {};
  for (const q of asks.values()) {
    if (q.agent !== a.id || q.status !== 'open') continue;
    if (post && (q.tool !== h.tool_name || (q.command && clip(String(i.command || ''), 600) !== q.command) || (q.file && (i.file_path || i.notebook_path || '') !== q.file))) continue;
    closeAsk(q, 'elders');
  }
}
function answerAsk({ id, behavior, answers, message, always }) {
  const q = asks.get(Number(id));
  if (!q || q.status !== 'open') return null;
  const a = agents.get(q.agent);
  if (q.kind === 'vraag' && behavior === 'allow') {
    const clean = {};
    for (const [k, v] of Object.entries(answers || {})) if (typeof v === 'string' && v.trim()) clean[String(k)] = v.trim().slice(0, 500);
    if (!Object.keys(clean).length) return null;
    closeAsk(q, 'beantwoord', { behavior: 'allow', answers: clean });
    if (a) { logFeed('antwoord', a, `Jij antwoordde ${a.name}: ${Object.values(clean).join(', ')}`); think(a, 'thinking', `Je antwoord: “${clip(Object.values(clean).join(', '), 200)}”. Ik ga verder.`, ''); }
  } else if (behavior === 'allow') {
    closeAsk(q, 'toegestaan', { behavior: 'allow', always: !!always && q.always.length > 0, permissions: always ? q.always : undefined, echo: q.kind === 'plan' });
    if (a) { logFeed('antwoord', a, `Jij gaf ${a.name} toestemming${always ? ' (altijd)' : ''}: ${q.kind === 'plan' ? 'plan goedgekeurd' : clip(q.what, 120)}`); think(a, 'working', q.kind === 'plan' ? 'Plan goedgekeurd. Aan de slag.' : 'Toestemming gekregen. Ik ga door.', ''); }
  } else {
    const msg = clip(String(message || ''), 500) || (q.kind === 'plan' ? 'De gebruiker keurde het plan niet goed via Agent Studio. Vraag wat er anders moet.' : 'De gebruiker weigerde dit via Agent Studio.');
    closeAsk(q, 'geweigerd', { behavior: 'deny', message: msg });
    if (a) { logFeed('antwoord', a, `Jij weigerde ${a.name}: ${q.kind === 'plan' ? 'plan afgekeurd' : clip(q.what, 120)}`); think(a, 'thinking', `Niet toegestaan${message ? `: “${clip(message, 160)}”` : ''}. Ik zoek een andere weg.`, ''); }
  }
  return q;
}

// Wekken: na elke beurt luistert de plugin op de achtergrond (asyncRewake). Een bericht maakt Claude meteen wakker.
const listeners = new Map(); // sessie -> { res, t, timer }
function endListen(session, why) {
  const l = listeners.get(session);
  if (!l) return;
  listeners.delete(session);
  clearTimeout(l.timer);
  if (!l.res.writableEnded) l.res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ stop: true, why }));
  const a = agents.get(session); if (a) a.listening = false;
}
function listen(session, res) {
  endListen(session, 'nieuw');
  const a = agents.get(session);
  if (!a || a.sub) return res.writeHead(204).end();
  // Lag er al een bericht klaar? Dan meteen wekken.
  const ready = messages.filter((m) => m.status === 'wacht' && m.session === session && (m.target === session || !agents.has(m.target)));
  if (ready.length) return wake(a, ready, res);
  const l = { res, t: Date.now() };
  l.timer = setTimeout(() => { if (listeners.get(session) === l) { listeners.delete(session); a.listening = false; } if (!res.writableEnded) res.writeHead(204).end(); }, 50000);
  res.on('close', () => { if (listeners.get(session) === l) { listeners.delete(session); clearTimeout(l.timer); a.listening = false; } });
  listeners.set(session, l);
  a.listening = true; a.listenSince = a.listenSince || Date.now();
}
function wake(a, list, res) {
  for (const m of list) { m.status = 'afgeleverd'; m.deliveredAt = Date.now(); m.deliveredTo = a.name; m.woke = true; }
  a.listening = false;
  const text = 'Je gebruiker stuurde je via Agent Studio (het dashboard) een nieuw bericht terwijl je klaar was. Pak het nu op:\n'
    + list.map((m) => `- ${m.cardTitle ? `Over de taak "${m.cardTitle}": ` : ''}${m.text}`).join('\n');
  a.label = 'Pakt je bericht op'; newTurn(a);
  think(a, 'thinking', `Wakker gemaakt door je bericht: “${clip(list.map((m) => m.text).join(' / '), 200)}”`, '');
  logFeed('gewekt', a, `${a.name} pakt je bericht op: ${clip(list[0].text, 120)}`);
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ message: text }));
}
// Nieuw bericht voor een klare, luisterende lead? Dan direct wekken.
function wakeIfListening(m) {
  const l = listeners.get(m.session), a = agents.get(m.session);
  if (!l || !a || (m.target !== m.session && agents.has(m.target))) return;
  listeners.delete(m.session); clearTimeout(l.timer);
  if (l.res.writableEnded) return;
  wake(a, [m], l.res);
}

// Resultaat per opdracht: wat er is opgeleverd, zonder het gesprek terug te lezen.
function newTurn(a) { a.turn = { start: Date.now(), files: [], edits: 0, tests: 0, commits: 0, fails: 0, prs: [], helpers: 0 }; a.result = null; }
function turnOf(a) { const lead = a.sub ? agents.get(a.parent) : a; if (lead && !lead.turn) newTurn(lead); return lead && lead.turn; }
function trackTurn(a, h) {
  const t = turnOf(a), i = h.tool_input || {};
  if (!t) return;
  const f = i.file_path || i.notebook_path;
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(h.tool_name)) { t.edits++; if (f) { const b = base(f); if (!t.files.includes(b)) t.files.push(b); if (t.files.length > 40) t.files.shift(); } }
  if (h.tool_name === 'Bash') {
    const c = String(i.command || '');
    if (TEST_RUN.test(c)) t.tests++;
    if (/\bgit\s+commit\b/.test(c)) t.commits++;
  }
  if (h.tool_name === 'Agent' || h.tool_name === 'Task') t.helpers++;
}
const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
function finishTurn(a, lines) {
  const t = a.turn;
  if (!t) return;
  if (Array.isArray(lines)) for (const l of lines) for (const u of l.match(PR_URL) || []) if (!t.prs.includes(u)) t.prs.push(u);
  a.result = { ...t, end: Date.now(), files: t.files.slice(-12), prs: t.prs.slice(-5) };
}
function resultText(r) {
  if (!r) return '';
  const parts = [];
  if (r.edits) parts.push(`${r.files.length || r.edits} ${r.files.length === 1 ? 'bestand' : 'bestanden'} aangepast`);
  if (r.tests) parts.push(`${r.tests} testronde${r.tests === 1 ? '' : 's'}`);
  if (r.commits) parts.push(`${r.commits} commit${r.commits === 1 ? '' : 's'}`);
  if (r.prs.length) parts.push(r.prs.map((u) => 'PR #' + u.split('/').pop()).join(', '));
  if (r.helpers) parts.push(`${r.helpers} collega${r.helpers === 1 ? '' : "'s"} ingezet`);
  return parts.join(' · ');
}

// Een paar woorden voor in de ballon: in één oogopslag zien wat een agent doet.
function base(p) { return String(p || '').split(/[\\/]/).filter(Boolean).pop() || ''; }
// Kort maar specifiek: wat en waaraan, zodat je in één oogopslag ziet wat iemand doet.
function words(t, n) { t = tidy(String(t || '')).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t; }
// Wat iemand doet in de taal van een projectleider: geen bestandsnamen, paden of commando's.
// De technische versie (toolLabel) staat in het detailpaneel.
// Waar gaat het over? Eén of twee gewone woorden uit de bestandsnaam, map of zoekterm: "stemmen", "checkout flow".
const GENERIC = /^(index|main|app|apps|src|source|lib|libs|util|utils|helpers?|common|core|shared|misc|types?|init|__init__|mod|mods|module|modules|test|tests|spec|specs|__tests__|scripts?|tmp|temp|data|assets|public|dist|build|out|bin|obj|js|ts|py|cs|cpp|h|md|json|txt|readme|claude|default|new|old|v\d+|\d+|the|a|an|and|of|for|in|to|vt|x|file|files|code)$/i;
function splitWords(s) {
  return String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').toLowerCase().split(/\s+/).filter((w) => w.length > 1 && !GENERIC.test(w));
}
function topicOf(tool, i, cwd) {
  i = i || {};
  // Alleen het deel binnen het project telt: de projectmap zelf is geen onderwerp.
  let f = String(i.file_path || i.notebook_path || i.path || '').replace(/\\/g, '/');
  const c = String(cwd || '').replace(/\\/g, '/').replace(/\/$/, '');
  if (c && f.toLowerCase().startsWith(c.toLowerCase() + '/')) f = f.slice(c.length + 1);
  else if (f.includes('/')) f = f.split('/').slice(-2).join('/');
  let w = [];
  if (tool === 'Grep' && i.pattern && /^[\w\s|-]{3,40}$/.test(i.pattern)) w = splitWords(i.pattern.split('|')[0]);
  else if (tool === 'Glob' && i.pattern) w = splitWords(String(i.pattern).replace(/\*+|\{.*?\}|\.\w+$/g, ' ').split('/').pop());
  if (!w.length && f) {
    const parts = f.split('/').filter(Boolean);
    for (let k = parts.length - 1; k >= Math.max(0, parts.length - 3) && !w.length; k--) w = splitWords(parts[k].replace(/\.[^.]+$/, ''));
  }
  return w.slice(0, 2).join(' ').slice(0, 24);
}
function workLabel(tool, i, a) {
  const base0 = workLabel0(tool, i, a), topic = topicOf(tool, i, a && a.cwd);
  if (!topic) return base0;
  switch (base0) {
    case 'Bestudeert de code': return `Bestudeert de code van ${topic}`;
    case 'Bestudeert de tests': return `Bestudeert de tests van ${topic}`;
    case 'Zoekt uit hoe het nu werkt': return `Zoekt uit hoe ${topic} werkt`;
    case 'Voert wijzigingen door': return `Past ${topic} aan`;
    case 'Past de tests aan': return `Past de tests van ${topic} aan`;
    case 'Bouwt een nieuw onderdeel': return `Bouwt ${topic}`;
    case 'Schrijft nieuwe tests': return `Schrijft tests voor ${topic}`;
    case 'Werkt documentatie bij': return `Werkt de uitleg over ${topic} bij`;
  }
  return base0;
}
function workLabel0(tool, i, a) {
  i = i || {};
  const f = String(i.file_path || i.notebook_path || '');
  const img = /\.(png|jpe?g|gif|webp|bmp|tga|dds)$/i.test(f);
  const doc = /\.(md|txt|pdf|docx?|rst)$/i.test(f);
  const test = /(^|[\\/._-])(test|tests|spec|__tests__)([\\/._-]|$)/i.test(f);
  switch (tool) {
    case 'Read': case 'NotebookRead': return img ? 'Bekijkt beeldmateriaal' : doc ? 'Leest documentatie' : test ? 'Bestudeert de tests' : 'Bestudeert de code';
    case 'Grep': case 'Glob': case 'LS': return 'Zoekt uit hoe het nu werkt';
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return doc ? 'Werkt documentatie bij' : test ? 'Past de tests aan' : 'Voert wijzigingen door';
    case 'Write': return doc ? 'Schrijft documentatie' : test ? 'Schrijft nieuwe tests' : 'Bouwt een nieuw onderdeel';
    case 'WebSearch': case 'WebFetch': return 'Zoekt informatie op';
    case 'Agent': case 'Task': return i.description ? `Delegeert: ${words(i.description, 36)}` : 'Delegeert werk aan een collega';
    case 'TodoWrite': {
      const cur = (i.todos || []).find((t) => t.status === 'in_progress');
      return cur ? words(cur.activeForm || cur.content, 44) : 'Plant de volgende stappen';
    }
    case 'TaskCreate': case 'TaskUpdate': return 'Plant de volgende stappen';
    case 'AskUserQuestion': return 'Heeft een vraag voor je';
    case 'ExitPlanMode': return 'Plan klaar, wacht op jou';
    case 'Skill': case 'ToolSearch': return 'Bereidt de aanpak voor';
    case 'Bash': {
      const c = String(i.command || '');
      if (TEST_RUN.test(c)) return 'Test de wijzigingen';
      if (/\b(build|tsc|webpack|vite|compile|make|cargo|dotnet|gradle|msbuild)\b/i.test(c)) return 'Bouwt het project';
      if (/\bgit\s+(commit|push)\b/.test(c)) return 'Legt het werk vast';
      if (/\bgh\s+(pr|api\b.*pulls)/.test(c)) return 'Regelt de oplevering';
      if (/\b(git\s+(log|diff|status|show)|grep|rg|find|ls|cat|head|tail)\b/.test(c)) return 'Zoekt uit hoe het nu werkt';
      if (/\b(npm|pip|yarn|pnpm)\s+(i|install|add)\b/.test(c)) return 'Installeert benodigdheden';
      if (/\b(docker|compose|kubectl|ssh|scp)\b/.test(c)) return 'Werkt aan de server';
      return i.description ? words(i.description, 44) : 'Voert een controle uit';
    }
  }
  if (tool && tool.startsWith('mcp__')) return 'Raadpleegt een gekoppelde dienst';
  return 'Aan het werk';
}
function toolLabel(tool, i, a) {
  i = i || {};
  const f = base(i.file_path || i.notebook_path);
  const where = base(i.path) || (a && a.desk) || '';
  switch (tool) {
    case 'Read': return f ? `Leest ${f}` : 'Leest code';
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return f ? `Bewerkt ${f}` : 'Bewerkt code';
    case 'Write': return f ? `Schrijft ${f}` : 'Schrijft een bestand';
    case 'Grep': return `Zoekt “${words(i.pattern, 24)}”${where ? ` in ${where}` : ''}`;
    case 'Glob': return `Zoekt bestanden ${words(i.pattern, 30)}`;
    case 'LS': return `Bekijkt map ${where || ''}`.trim();
    case 'WebSearch': return `Zoekt online: ${words(i.query, 36)}`;
    case 'WebFetch': { let h = ''; try { h = new URL(i.url).hostname.replace(/^www\./, ''); } catch { /* geen url */ } return `Leest webpagina ${h}`.trim(); }
    case 'Agent': case 'Task': return `Zet collega in: ${words(i.description, 34)}`;
    case 'TodoWrite': {
      const cur = (i.todos || []).find((t) => t.status === 'in_progress');
      return cur ? `Werkt aan: ${words(cur.activeForm || cur.content, 40)}` : 'Werkt takenlijst bij';
    }
    case 'TaskCreate': return `Plant: ${words(i.subject || i.description, 40)}`;
    case 'TaskUpdate': return i.status === 'completed' ? `Taak ${i.taskId || ''} afgerond` : `Werkt aan taak ${i.taskId || ''}`.trim();
    case 'AskUserQuestion': return 'Heeft een vraag voor je';
    case 'ExitPlanMode': return 'Plan klaar, wacht op jou';
    case 'Skill': return `Gebruikt werkwijze ${i.skill || ''}`.trim();
    case 'ToolSearch': return 'Zoekt gereedschap';
    case 'Bash': {
      if (i.description) return words(i.description, 48);
      const c = String(i.command || '').replace(/^\s*cd\s+\S+\s*(&&|;)\s*/, '');
      // Bevat het commando vooral code, dan laat tidy niets over: toon dan de kale opdracht of een nette zin.
      const cmd = (n) => words(c, n) || clip(c.split('\n')[0], n);
      if (/\b(test|tests|jest|vitest|pytest|mocha|playwright|spec)\b/i.test(c)) return cmd(34) ? `Draait tests: ${cmd(34)}` : 'Draait tests';
      if (/\b(build|tsc|webpack|vite|compile|make|cargo|dotnet|gradle)\b/i.test(c)) return cmd(40) ? `Bouwt: ${cmd(40)}` : 'Bouwt';
      if (/\bgit\s+(commit|push)\b/.test(c)) return 'Slaat werk op in git';
      return cmd(40) ? `Draait: ${cmd(40)}` : 'Draait een commando';
    }
  }
  if (tool && tool.startsWith('mcp__')) { const [, srv, ...rest] = tool.split('__'); return `Gebruikt ${srv.replace(/[_-]/g, ' ')}: ${rest.join(' ').replace(/[_-]/g, ' ')}`; }
  return tool ? `Gebruikt ${tool}` : 'Aan het werk';
}
function label(a) {
  if (a.status === 'waiting') {
    if (a.label && /vraag|plan/i.test(a.label)) return a.label;
    const m = String(a.thought || '').match(/permission to use (\w+)/i);
    return m ? 'Wacht op jouw akkoord' : 'Wacht op jou';
  }
  if (a.status === 'idle') return /^Ik ben binnen/.test(a.thought) ? 'Net binnen' : 'Klaar, wacht op een nieuwe opdracht';
  if (a.status === 'gone') return 'Levert het resultaat op';
  return a.label || 'Denkt na over de aanpak';
}

// Versie van deze server: verandert bij elke nieuwe image, zodat open browsers zichzelf verversen.
const VERSION = require('crypto').createHash('sha1')
  .update(fs.readFileSync(__filename)).update(fs.readFileSync(path.join(__dirname, 'index.html'))).digest('hex').slice(0, 12);

// Kamers met dezelfde zelfgekozen naam worden één kamer, ook als ze uit verschillende mappen komen.
const roomKey = (p) => {
  if (!p) return '';
  return 'naam:' + (p.alias || displayName(p.name)).toLowerCase(); // gelijke namen = één kamer
};
function rooms() {
  const out = new Map();
  const busy = new Set([...agents.values()].map((a) => a.project));
  for (const p of projects.values()) {
    // Verzamelmap (zoals GamesDev, met projecten erin): alleen tonen zolang er iemand zit.
    if ((p.collection || [...projects.keys()].some((k) => k.startsWith(p.id + '/'))) && !busy.has(p.id)) continue;
    if (CODE_DIRS.test(path.posix.basename(p.id)) && !busy.has(p.id)) continue; // oude kamer van een codemap
    // Lege kamers alleen voor je echte projecten (uit project-names.json), niet voor losse mappen als logs, mod of scratch.
    if (!busy.has(p.id) && (JUNK.test(path.posix.basename(p.id)) || (PNAMES.names.length && !p.alias && !matchName(path.posix.basename(p.id)) && !matchName(p.name)))) continue;
    const key = roomKey(p), r = out.get(key);
    if (!r) out.set(key, { id: key, name: p.alias || displayName(p.name), lastActive: p.lastActive, folders: [p.id] });
    else { r.lastActive = Math.max(r.lastActive, p.lastActive); r.folders.push(p.id); }
  }
  const day = stats[today()] || {};
  for (const r of out.values()) { r.stats = day[r.id] || {}; r.burn = burnOf(roomBurn.get(r.id)); }
  return [...out.values()];
}
function membersOf(key) { return [...projects.values()].filter((p) => roomKey(p) === key); }

function snapshot() {
  return JSON.stringify({
    now: Date.now(), version: VERSION,
    build: { sha: (process.env.AGENT_STUDIO_SHA || '').slice(0, 7), pr: process.env.AGENT_STUDIO_PR || '', time: process.env.AGENT_STUDIO_BUILT || '' },
    projects: rooms(),
    quota: { ...(quota || {}), hour: hourTokens(), burn: [...roomBurn.values()].reduce((s, l) => s + burnOf(l), 0) },
    statsInfo: { day: today(), budget: Number(process.env.AGENT_STUDIO_TOKEN_BUDGET) || 0, samenvatter: ((stats[today()] || {})._samenvatter || {}).tokens || 0 },
    messages: messages.slice(-100),
    feed: feed.slice(-60),
    asks: [...asks.values()].filter((q) => q.status === 'open' || Date.now() - (q.closedAt || 0) < 15000).map(publicAsk),
    settings: { remoteApprove: !!settings.remoteApprove, approveWait: ASK_WAIT / 1000 },
    tasks: [...tasks.values()].sort((x, y) => y.updated - x.updated).slice(0, 300).map((t) => ({ ...t, projectName: displayName(t.projectName) })),
    agents: [...agents.values()].map(({ pending, tokLog, ...rest }) => ({
      ...rest,
      project: roomKey(projects.get(rest.project)) || rest.project,
      projectName: (projects.get(rest.project) || {}).alias || displayName(rest.projectName),
      short: rest.doing && (rest.status === 'working' || rest.status === 'thinking') && Date.now() - rest.doingAt < 60000 ? rest.doing : label(rest),
      tech: rest.tech || '',
      role: roleFor(rest),
      burn: burnOf(tokLog), tokSrc: (rest.hookV || 1) >= 2 || (rest.sub && ((agents.get(rest.parent) || {}).hookV || 1) >= 2),
      goal: rest.mission || goalOf(rest),
      deskLabel: (projects.get(rest.project) || {}).alias || displayName(rest.projectName),
      resultText: resultText(rest.result), turn: undefined,
      ctxPct: rest.ctx ? Math.min(100, Math.round(100 * rest.ctx / (rest.ctxMax || 200000))) : null,
    })),
  });
}

// ── Samenvatten met Claude: opdracht en actuele werkzaamheden in projecttaal. ──
// Alleen als er een API-sleutel is (ANTHROPIC_API_KEY in .env); anders blijven de vaste omschrijvingen staan.
let claude = null;
try {
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) {
    const Anthropic = require('@anthropic-ai/sdk').default || require('@anthropic-ai/sdk');
    claude = new Anthropic();
  }
} catch (e) { console.error('Samenvatten staat uit:', e.message); }
const MODEL = process.env.AGENT_STUDIO_MODEL || 'claude-opus-5-5';
const SUMMARY_EVERY = 20 * 1000; // per agent hooguit elke 20 seconden een nieuwe omschrijving
const wanted = new Set();
function wantSummary(a) { if (claude) wanted.add(a.id); }
const SUMMARY_PROMPT = `Je beschrijft voor een opdrachtgever wat AI-agents in een softwareproject doen, vanuit het perspectief van een projectmanager.
Geef per agent twee korte Nederlandse omschrijvingen:
- "opdracht": waarvoor de agent is ingezet en welk resultaat hij moet opleveren. Een functionele zin van 2 tot 6 woorden die begint met een werkwoord in de derde persoon, zoals "Ontwikkelt de pokerlogica" of "Onderzoekt visuele problemen". Deze blijft stabiel: staat er al een vorige opdracht en is de opdrachtcontext niet wezenlijk veranderd, geef dan exact die terug.
- "nu": waar de agent op dit moment mee bezig is om dat doel te bereiken, 2 tot 6 woorden, zoals "Implementeert de inzetregels" of "Test uitzonderingen bij all-ins".
- "rol": één woord uit deze lijst dat het best past bij wat de agent doet: Tester, Reviewer, Bugfixer, Onderzoeker, UI-bouwer, Artiest, Schrijver, Bouwmeester, Datakenner, Architect, Ontwikkelaar, Allrounder. Voor een lead: "Lead developer".
Regels: noem nooit bestandsnamen, paden, commando's, functienamen of tools. Vertaal technische handelingen naar hun functionele betekenis. Baseer je alleen op de gegeven context en verzin geen verantwoordelijkheden; is de context mager, kies dan een voorzichtige maar inhoudelijke omschrijving op basis van wat er wel staat. Maak de omschrijvingen van collega's in hetzelfde team onderscheidend.`;
const SUMMARY_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['agents'],
  properties: { agents: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'opdracht', 'nu', 'rol'],
    properties: { id: { type: 'string' }, opdracht: { type: 'string' }, nu: { type: 'string' },
      rol: { type: 'string', enum: ['Lead developer', 'Tester', 'Reviewer', 'Bugfixer', 'Onderzoeker', 'UI-bouwer', 'Artiest', 'Schrijver', 'Bouwmeester', 'Datakenner', 'Architect', 'Ontwikkelaar', 'Allrounder'] } } } } },
};
let summarizing = false;
async function summarize() {
  if (!claude || summarizing || !wanted.size) return;
  const now = Date.now();
  const due = [...wanted].map((id) => agents.get(id)).filter((a) => a && a.status !== 'gone' && now - (a.summaryAt || 0) > SUMMARY_EVERY).slice(0, 12);
  if (!due.length) return;
  for (const a of due) { wanted.delete(a.id); a.summaryAt = now; }
  const ctx = due.map((a) => {
    const lead = a.sub ? agents.get(a.parent) : null;
    return {
      id: a.id, rol: a.role, project: displayName(a.projectName),
      vorige_opdracht: a.mission || undefined,
      opdrachtcontext: a.prompt || a.task || undefined,
      lead: lead ? { naam: lead.name, opdracht: lead.mission || lead.task || undefined } : undefined,
      teamgenoten: lead ? [...agents.values()].filter((o) => o.parent === lead.id && o.id !== a.id).map((o) => o.mission || o.task).filter(Boolean) : undefined,
      recente_handelingen: a.recent || [],
      laatste_gedachte: a.lastMind || undefined,
    };
  });
  summarizing = true;
  try {
    const res = await claude.beta.messages.create({
      model: MODEL, max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SUMMARY_SCHEMA } },
      system: SUMMARY_PROMPT,
      messages: [{ role: 'user', content: JSON.stringify(ctx) }],
    });
    if (res.usage) bump('_samenvatter', 'tokens', (res.usage.input_tokens || 0) + (res.usage.output_tokens || 0));
    if (res.stop_reason === 'refusal') return;
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const out = JSON.parse(text);
    for (const r of out.agents || []) {
      const a = agents.get(r.id);
      if (!a) continue;
      if (r.opdracht) a.mission = clip(r.opdracht, 60);
      if (r.nu) { a.doing = clip(r.nu, 60); a.doingAt = Date.now(); }
      if (a.sub && r.rol && r.rol !== 'Allrounder' && r.rol !== 'Lead developer') a.roleAi = r.rol;
    }
    broadcast();
  } catch (e) {
    if (e instanceof SyntaxError) console.error('Samenvatten: onleesbaar antwoord');
    else console.error('Samenvatten mislukt:', e.status || '', e.message);
  } finally { summarizing = false; }
}
if (claude) setInterval(summarize, 5000).unref();

function broadcast() {
  const data = `data: ${snapshot()}\n\n`;
  for (const res of clients) res.write(data);
}

setInterval(() => {
  const now = Date.now();
  let dirty = false;
  for (const [k, a] of agents) {
    const stale = a.status === 'gone' ? now - a.goneAt > 4000 : now - a.lastSeen > (a.sub ? 10 * 60 * 1000 : 3 * 3600 * 1000);
    if (stale) { agents.delete(k); dirty = true; }
  }
  if (dirty) { broadcast(); saveAgents(); }
}, 1000).unref();

// ── Agents bewaren: een update of herstart van het dashboard mag niemand zijn opdracht laten vergeten. ──
const AGENTS_FILE = path.join(path.dirname(DATA), 'agents.json');
let agentTimer = null;
function agentsJson() {
  return JSON.stringify({
    saved: Date.now(),
    agents: [...agents.values()].filter((a) => a.status !== 'gone').map(({ tokLog, ...a }) => ({ ...a, history: (a.history || []).slice(-20) })),
    jobs: [...jobSeen], finished: [...jobFinished],
    msgTokens: [...msgTokens].slice(-3000),
  });
}
function saveAgents(now) {
  clearTimeout(agentTimer);
  const write = () => {
    try { fs.mkdirSync(path.dirname(AGENTS_FILE), { recursive: true }); fs.writeFileSync(AGENTS_FILE + '.tmp', agentsJson()); fs.renameSync(AGENTS_FILE + '.tmp', AGENTS_FILE); }
    catch (e) { console.error('Agents bewaren mislukt:', e.message); }
  };
  if (now) write(); else agentTimer = setTimeout(write, 2000);
}
try {
  const saved = JSON.parse(fs.readFileSync(AGENTS_FILE, 'utf8'));
  const now = Date.now();
  for (const a of saved.agents || []) {
    if (!a || !a.id || now - a.lastSeen > (a.sub ? 10 * 60 * 1000 : 3 * 3600 * 1000)) continue;
    a.pending = Array.isArray(a.pending) ? a.pending : [];
    a.history = Array.isArray(a.history) ? a.history : [];
    agents.set(a.id, a);
  }
  for (const id of saved.jobs || []) jobSeen.add(id);
  for (const id of saved.finished || []) jobFinished.add(id);
  for (const [k, v] of saved.msgTokens || []) msgTokens.set(k, v);
  if (agents.size) console.log(`${agents.size} agents teruggezet van de vorige keer.`);
} catch { /* eerste start */ }
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { saveAgents(true); process.exit(0); });
// De burn zakt ook als er niets gebeurt: ververs elke 15 seconden zolang er recent tokens waren.
setInterval(() => { for (const log of roomBurn.values()) if (burnOf(log)) return broadcast(); }, 15000).unref();

// ── Hermes Agent: zijn outbound webhooks komen binnen op /hermes en worden vertaald naar hook-events. ──
function hermesModelCtx(model) { return /deepseek/i.test(model || '') ? 128000 : 0; }
function onHermes(p) {
  for (const body of hermes.translate(p)) {
    const h = body.hook;
    if (body.quiet) { // alleen tokens tellen bij een agent die er al is
      const a = agents.get(h.agent_id ? `${h.session_id}:${h.agent_id}` : h.session_id);
      if (a) { if (body.model) a.model = body.model; countTokens(a, body.transcript); }
    } else onEventLogged(body);
    const a = agents.get(h.agent_id ? `${h.session_id}:${h.agent_id}` : h.session_id);
    // countTokens gaat uit van Claude (200k of 1M); DeepSeek heeft 128k context.
    if (a && a.ctx && hermesModelCtx(a.model)) a.ctxMax = Math.max(hermesModelCtx(a.model), a.ctx);
  }
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  // Gezondheidscontrole voor Docker: zonder toegangscode, en verraadt alleen aantallen.
  if (url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      .end(JSON.stringify({ ok: true, version: VERSION, uptime: Math.round(process.uptime()), agents: agents.size, projects: projects.size, browsers: clients.size }));
    return;
  }
  // Hermes kan geen eigen header meesturen: met een toegangscode tekent hij elk bericht ermee (secret_env).
  if (req.method === 'POST' && url === '/hermes') {
    const chunks = [];
    let size = 0;
    req.on('data', (d) => { size += d.length; if (size > 16e6) req.destroy(); else chunks.push(d); });
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      if (!hermesSigned(raw, req.headers['x-hermes-signature-256'], TOKEN)) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Ongeldige handtekening: zet secret_env op de variabele met je toegangscode.');
        return;
      }
      try { onHermes(JSON.parse(raw.toString('utf8'))); broadcast(); } catch (e) { console.error('Ongeldig Hermes-event:', e.message); }
      res.writeHead(204).end();
    });
    return;
  }
  // Alleen de eigen pagina en lokale scripts mogen iets sturen, geen willekeurige websites.
  const origin = req.headers.origin;
  if (req.method === 'POST' && origin && origin.replace(/^https?:\/\//, '') !== req.headers.host) {
    res.writeHead(403).end();
    return;
  }
  // Met een toegangscode: hooks sturen hem als header mee, de browser krijgt hem eenmalig via ?token=... als cookie.
  if (TOKEN) {
    const given = new URLSearchParams(req.url.split('?')[1] || '').get('token');
    if (given === TOKEN) {
      res.writeHead(302, { 'Set-Cookie': `studio_token=${encodeURIComponent(TOKEN)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`, Location: '/' }).end();
      return;
    }
    const cookie = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith('studio_token='));
    const ok = req.headers['x-studio-token'] === TOKEN || (cookie && decodeURIComponent(cookie.slice(13)) === TOKEN);
    if (!ok) {
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Toegangscode nodig: open deze pagina met ?token=JOUWCODE erachter.');
      return;
    }
  }
  if (req.method === 'POST' && (url === '/ask' || url === '/listen')) {
    let raw = '';
    req.on('data', (d) => { raw += d; if (raw.length > 2e6) req.destroy(); });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { /* negeren */ }
      const h = body && body.hook;
      if (!h || !h.session_id) return res.writeHead(400).end();
      if (url === '/listen') { listen(h.session_id, res); broadcast(); return; }
      try { onEventLogged(body); } catch (e) { console.error('Ongeldig event:', e.message); }
      // Alleen wachten als je goedkeuren-via-kantoor aanzette en er een dashboard openstaat; anders vraagt Claude het zelf.
      if (!settings.remoteApprove || !clients.size) { broadcast(); return res.writeHead(204).end(); }
      openAsk(body, res);
      res.on('close', () => { for (const q of asks.values()) if (q.res === res) closeAsk(q, 'elders'); broadcast(); });
      broadcast();
    });
    return;
  }
  if (req.method === 'POST' && (url === '/answer' || url === '/settings')) {
    let raw = '';
    req.on('data', (d) => { raw += d; if (raw.length > 20000) req.destroy(); });
    req.on('end', () => {
      let out = null;
      try {
        const b = JSON.parse(raw);
        if (url === '/answer') out = answerAsk(b);
        else { if (typeof b.remoteApprove === 'boolean') settings.remoteApprove = b.remoteApprove; saveSettings(); out = settings;
          if (!settings.remoteApprove) for (const q of asks.values()) closeAsk(q, 'uitgezet'); }
      } catch { /* negeren */ }
      broadcast();
      res.writeHead(out ? 200 : 409, { 'Content-Type': 'application/json' }).end(JSON.stringify(out ? (url === '/answer' ? publicAsk(out) : out) : { error: 'deze vraag is al voorbij' }));
    });
    return;
  }
  if (req.method === 'POST' && url === '/message') {
    let raw = '';
    req.on('data', (d) => { raw += d; if (raw.length > 8000) req.destroy(); });
    req.on('end', () => {
      let m = null;
      try { m = addMessage(JSON.parse(raw)); if (m) wakeIfListening(m); } catch { /* negeren */ }
      if (m) broadcast();
      res.writeHead(m ? 200 : 400, { 'Content-Type': 'application/json' }).end(JSON.stringify(m || { error: 'onbekende agent of kaart' }));
    });
    return;
  }
  if (req.method === 'POST' && url === '/rename') {
    let raw = '';
    req.on('data', (d) => { raw += d; if (raw.length > 4000) req.destroy(); });
    req.on('end', () => {
      try {
        const { id, name } = JSON.parse(raw);
        const alias = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        for (const p of membersOf(id)) { if (alias && alias.toLowerCase() !== p.name.toLowerCase()) p.alias = alias; else delete p.alias; }
        saveProjects(); broadcast();
      } catch { /* negeren */ }
      res.writeHead(204).end();
    });
    return;
  }
  if (req.method === 'POST' && (url === '/approve' || url === '/forget')) {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      try {
        const { id } = JSON.parse(raw);
        if (url === '/approve') {
          // Goedgekeurd: de lead en diens helpers verdwijnen. Een nieuw event laat hem vanzelf terugkomen.
          for (const [k, a] of agents) if (id === '*' ? a.status === 'idle' : (k === id || a.parent === id)) agents.delete(k);
        } else {
          for (const p of membersOf(id)) if (![...agents.values()].some((a) => a.project === p.id)) projects.delete(p.id);
          saveProjects();
        }
        broadcast();
      } catch { /* negeren */ }
      res.writeHead(204).end();
    });
    return;
  }
  if (req.method === 'POST' && url === '/projects') {
    // Oudere hooks sturen de projectlijst apart.
    let raw = '';
    req.on('data', (d) => { raw += d; if (raw.length > 2e5) req.destroy(); });
    req.on('end', () => {
      try { mergeProjects(JSON.parse(raw).projects); broadcast(); } catch (e) { console.error('Ongeldige projectlijst:', e.message); }
      res.writeHead(204).end();
    });
    return;
  }
  if (req.method === 'POST' && url === '/quota') {
    let raw = '';
    req.on('data', (d) => { raw += d; if (raw.length > 2e5) req.destroy(); });
    req.on('end', () => {
      try { onQuota(JSON.parse(raw)); broadcast(); } catch (e) { console.error('Ongeldig quotum:', e.message); }
      res.writeHead(204).end();
    });
    return;
  }
  if (req.method === 'POST' && url === '/event') {
    let raw = '';
    req.on('data', (d) => { raw += d; if (raw.length > 2e6) req.destroy(); });
    req.on('end', () => {
      if (process.env.AGENT_STUDIO_LOG) fs.appendFileSync(process.env.AGENT_STUDIO_LOG, raw + '\n');
      let out = null;
      try { out = onEventLogged(JSON.parse(raw)); broadcast(); } catch (e) { console.error('Ongeldig event:', e.message); }
      if (out) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
      else res.writeHead(204).end();
    });
    return;
  }
  if (url === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${snapshot()}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url === '/stats') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(history()));
    return;
  }
  if (url === '/state') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(snapshot());
    return;
  }
  if (url === '/' || url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
    return;
  }
  res.writeHead(404).end();
});

if (require.main === module) server.listen(PORT, HOST, () => {
  console.log(`Agent Studio draait op http://localhost:${PORT}`);
  if (HOST !== '127.0.0.1' && !TOKEN) console.log('Luistert op alle netwerkadressen zonder toegangscode. Stel AGENT_STUDIO_TOKEN in als de poort buiten deze computer bereikbaar is.');
});

// Voor de tests (node --test): de server luistert dan niet.
module.exports = { asks, settings, listeners, onEvent: onEventLogged, onHermes, snapshot, history, projectFromPaths, lift, roleFor, TEST_RUN, agents, projects, stats, feed, server };
