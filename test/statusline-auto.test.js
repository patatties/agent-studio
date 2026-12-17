// De plugin zet bij de start van een sessie zelf de statusregel aan, zodat het quotum zonder extra stap binnenkomt.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function start(settings) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-'));
  const cfgDir = path.join(root, 'claude'), data = path.join(root, 'plugin-data');
  fs.mkdirSync(cfgDir);
  if (settings !== undefined) fs.writeFileSync(path.join(cfgDir, 'settings.json'), typeof settings === 'string' ? settings : JSON.stringify(settings));
  const run = () => spawnSync(process.execPath, [path.join(__dirname, '..', 'hook.js')], {
    input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's', cwd: root }),
    env: { ...process.env, AGENT_STUDIO_NO_QUOTA: '1', CLAUDE_CONFIG_DIR: cfgDir, CLAUDE_PLUGIN_DATA: data, AGENT_STUDIO_URL: 'http://127.0.0.1:9' }, timeout: 10000,
  });
  run();
  const read = () => fs.readFileSync(path.join(cfgDir, 'settings.json'), 'utf8');
  const cfg = () => JSON.parse(fs.readFileSync(path.join(data, 'config.json'), 'utf8'));
  return { read, cfg, run, cfgDir, data };
}

test('geen statusregel: de onze komt erin, de rest blijft staan', () => {
  const s = start({ theme: 'dark' });
  const set = JSON.parse(s.read());
  assert.strictEqual(set.theme, 'dark');
  assert.match(set.statusLine.command, /statusline\.js"$/);
  assert.ok(fs.existsSync(path.join(s.data, 'statusline.js')));
  assert.ok(fs.existsSync(path.join(s.cfgDir, 'settings.json.agent-studio.bak')));
});

test('eigen statusregel: blijft meedraaien via next', () => {
  const s = start({ statusLine: { type: 'command', command: 'echo hoi', padding: 1 } });
  const set = JSON.parse(s.read());
  assert.match(set.statusLine.command, /statusline\.js"$/);
  assert.strictEqual(set.statusLine.padding, 1);
  assert.strictEqual(s.cfg().next, 'echo hoi');
});

test('maar één keer: weggehaald blijft weg; onleesbare settings niet aanraken', () => {
  const s = start({});
  fs.writeFileSync(path.join(s.cfgDir, 'settings.json'), '{}');
  s.run();
  assert.strictEqual(s.read(), '{}');
  const bad = start('{ kapot');
  assert.strictEqual(bad.read(), '{ kapot');
});
