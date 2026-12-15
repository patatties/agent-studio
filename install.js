#!/usr/bin/env node
// Zet de Agent Studio-hooks in je gebruikersinstellingen, zodat ze voor al je projecten gelden.
//   node install.js             installeren (of bijwerken)
//   node install.js --uninstall verwijderen
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const file = path.join(dir, 'settings.json');
const hookPath = path.join(__dirname, 'hook.js');
const command = `node "${hookPath}"`;
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification',
  'Stop', 'SubagentStart', 'SubagentStop', 'PreCompact', 'SessionEnd', 'PermissionRequest', 'PostToolUseFailure', 'StopFailure'];
const WITH_MATCHER = new Set(['PreToolUse', 'PostToolUse', 'PermissionRequest', 'PostToolUseFailure']);
// Een toestemmingsvraag mag wachten op je antwoord in het kantoor (alleen als je dat aanzet).
const TIMEOUT = { PermissionRequest: 600 };
const uninstall = process.argv.includes('--uninstall');

let settings = {};
if (fs.existsSync(file)) {
  const raw = fs.readFileSync(file, 'utf8');
  try { settings = JSON.parse(raw); } catch (e) {
    console.error(`${file} is geen geldige JSON; ik verander niets. (${e.message})`);
    process.exit(1);
  }
  fs.writeFileSync(file + '.agent-studio-backup', raw);
}

const isOurs = (h) => typeof h.command === 'string' && /agent-studio[\\/]hook\.js/.test(h.command.replace(/\\\\/g, '\\'));
settings.hooks = settings.hooks || {};
for (const ev of Object.keys(settings.hooks)) {
  settings.hooks[ev] = (settings.hooks[ev] || [])
    .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isOurs(h)) }))
    .filter((g) => g.hooks.length);
  if (!settings.hooks[ev].length) delete settings.hooks[ev];
}
if (!uninstall) {
  for (const ev of EVENTS) {
    const group = { hooks: [{ type: 'command', command, timeout: TIMEOUT[ev] || 5 }] };
    if (WITH_MATCHER.has(ev)) group.matcher = '*';
    // Na Stop blijft een tweede hook luisteren: een bericht uit het kantoor maakt Claude dan meteen wakker.
    if (ev === 'Stop') group.hooks.push({ type: 'command', command: command + ' --listen', asyncRewake: true, timeout: 3600 });
    (settings.hooks[ev] = settings.hooks[ev] || []).push(group);
  }
}
if (!Object.keys(settings.hooks).length) delete settings.hooks;

fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
console.log(uninstall
  ? `Hooks verwijderd uit ${file}`
  : `Hooks geïnstalleerd in ${file}\nStart het dashboard met: node "${path.join(__dirname, 'server.js')}"`);
