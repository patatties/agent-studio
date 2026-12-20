// Codex (ChatGPT) in het kantoor: de sessiebestanden van Codex omzetten naar de events die het dashboard kent.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { translate, makeState, scan, mapTool } = require('../codex.js');

const rec = (type, payload) => ({ type, payload });

test('Codex-sessie: sessie, opdracht, gereedschap, tokens en klaar', () => {
  const st = makeState();
  let out = translate(rec('session_meta', { session_id: 'abc', cwd: 'C:/DEV/proj' }), st);
  assert.deepStrictEqual(out[0].hook, { session_id: 'codex:abc', cwd: 'C:/DEV/proj', hook_event_name: 'SessionStart' });
  assert.strictEqual(out[0].engine, 'codex');

  // Een omgevingsbericht van Codex is geen opdracht; een echte vraag wel.
  assert.deepStrictEqual(translate(rec('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>C:\\DEV</cwd>' }] }), st), []);
  out = translate(rec('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Maak de checkout sneller.' }] }), st);
  assert.strictEqual(out[0].hook.hook_event_name, 'UserPromptSubmit');
  assert.strictEqual(out[0].hook.prompt, 'Maak de checkout sneller.');

  // De exec-tool van Codex is JavaScript met daarin het echte commando.
  out = translate(rec('response_item', { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: 'store("sh",`async(cmd)=>tools.exec_command({cmd})`) await eval(load("sh"))(`npm test -- checkout`)' }), st);
  assert.strictEqual(out[0].hook.hook_event_name, 'PreToolUse');
  assert.strictEqual(out[0].hook.tool_name, 'Bash');
  assert.strictEqual(out[0].hook.tool_input.command, 'npm test -- checkout');
  out = translate(rec('response_item', { type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_text', text: '3 passing' }] }), st);
  assert.strictEqual(out[0].hook.hook_event_name, 'PostToolUse');
  assert.strictEqual(out[0].hook.tool_name, 'Bash');
  out = translate(rec('response_item', { type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'Script failed\nWall time 0.0 seconds' }] }), st);
  assert.strictEqual(out[0].hook.hook_event_name, 'PostToolUseFailure');

  // Tokens: als transcriptregel in Claude-vorm, zodat de tellers en de burn meelopen.
  out = translate(rec('token_usage_record', { response_id: 'resp_1', model: 'gpt-6.3-astra', usage: { input_tokens: 45083, cached_input_tokens: 39098, cache_write_input_tokens: 0, output_tokens: 97 } }), st);
  assert.strictEqual(out[0].quiet, true);
  assert.strictEqual(out[0].model, 'gpt-6.3-astra');
  const row = JSON.parse(out[0].transcript[0]);
  assert.strictEqual(row.message.id, 'resp_1');
  assert.deepStrictEqual(row.message.usage, { input_tokens: 5985, cache_read_input_tokens: 39098, cache_creation_input_tokens: 0, output_tokens: 97 });

  out = translate(rec('event_msg', { type: 'task_complete', last_agent_message: 'Klaar.' }), st);
  assert.deepStrictEqual(out[0].hook, { session_id: 'codex:abc', cwd: 'C:/DEV/proj', hook_event_name: 'Stop', last_assistant_message: 'Klaar.' });
  assert.strictEqual(translate(rec('event_msg', { type: 'turn_aborted' }), st)[0].hook.hook_event_name, 'Interrupt');
  // Zonder sessie-id nog niets versturen.
  assert.deepStrictEqual(translate(rec('response_item', { type: 'message', role: 'user', content: 'hoi' }), makeState()), []);
});

test('Codex-gereedschap wordt hetzelfde soort gereedschap als bij Claude', () => {
  assert.deepStrictEqual(mapTool('collaboration.spawn_agent', { task_name: 'review', message: 'Kijk de diff na' }), ['Agent', { description: 'review', prompt: 'Kijk de diff na' }]);
  assert.deepStrictEqual(mapTool('exec_command', { cmd: 'git status' }), ['Bash', { command: 'git status', description: undefined }]);
  assert.deepStrictEqual(mapTool('read_file', { file_path: 'a.ts' }), ['Read', { file_path: 'a.ts' }]);
});

test('scan: leest nieuwe regels uit het nieuwste sessiebestand en slaat oude over', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-scan-'));
  const day = path.join(dir, 'sessions', '2026', '12', '20');
  fs.mkdirSync(day, { recursive: true });
  const f = path.join(day, 'rollout-2026-12-20T10-00-00-abc.jsonl');
  const lines = [
    JSON.stringify({ type: 'session_meta', payload: { session_id: 's1', cwd: '/home/dev/app' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Doe iets' }] } }),
  ];
  fs.writeFileSync(f, lines.join('\n') + '\n');
  const files = new Map();
  let evs = scan({ dir, files, server: '', now: Date.now() });
  assert.deepStrictEqual(evs.map((e) => e.hook.hook_event_name), ['SessionStart', 'UserPromptSubmit']);
  assert.deepStrictEqual(scan({ dir, files, server: '', now: Date.now() }), []);
  fs.appendFileSync(f, JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Klaar' } }) + '\n');
  assert.deepStrictEqual(scan({ dir, files, server: '', now: Date.now() }).map((e) => e.hook.hook_event_name), ['Stop']);
  const oud = path.join(day, 'oud.jsonl');
  fs.writeFileSync(oud, JSON.stringify({ type: 'session_meta', payload: { session_id: 'oud', cwd: '/x' } }) + '\n' + lines.join('\n') + '\n');
  fs.utimesSync(oud, new Date(Date.now() - 3600e3), new Date(Date.now() - 3600e3));
  evs = scan({ dir, files: new Map(), server: '', now: Date.now() });
  assert.strictEqual(evs.length, 3, 'alleen het recente bestand telt');
  assert.ok(evs.every((e) => e.hook.session_id === 'codex:s1'));
});
