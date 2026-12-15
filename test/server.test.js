// Tests voor de server: draai met `node --test` (Node 18 of nieuwer).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.AGENT_STUDIO_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
delete process.env.ANTHROPIC_API_KEY;
const S = require('../server.js');

const lead = { session_id: 's1', cwd: '/home/dev/webshop' };
const send = (hook, extra = {}) => S.onEvent({ v: 5, hook, ...extra });

test('codemappen en tijdelijke mappen horen bij het project erboven', () => {
  assert.strictEqual(S.lift('/home/dev/webshop/src'), '/home/dev/webshop');
  assert.strictEqual(S.lift('/home/dev/webshop/scratch-2026'), '/home/dev/webshop');
  assert.strictEqual(S.lift('/home/dev/webshop'), '/home/dev/webshop');
});

test('alleen echte testrunners tellen als testronde', () => {
  for (const c of ['npm test', 'npx vitest run', 'pytest -q', 'go test ./...', 'node --test']) assert.ok(S.TEST_RUN.test(c), c);
  for (const c of ['ls tests/', 'cat test_data.json', 'echo latest']) assert.ok(!S.TEST_RUN.test(c), c);
});

test('rol volgt uit de klus van een collega', () => {
  assert.strictEqual(S.roleFor({ sub: false }), 'Lead developer');
  assert.strictEqual(S.roleFor({ sub: true, agentType: 'general-purpose', task: 'Schrijf tests voor de checkout' }), 'Tester');
  assert.strictEqual(S.roleFor({ sub: true, agentType: 'Explore' }), 'Verkenner');
});

test('een werkdag: opdracht, collega, wachten en klaar komen in het logboek en op het scorebord', () => {
  send({ ...lead, hook_event_name: 'SessionStart' });
  send({ ...lead, hook_event_name: 'UserPromptSubmit', prompt: 'Voeg kortingscodes toe aan de checkout.' });
  send({ ...lead, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'Explore', description: 'Checkout in kaart brengen', prompt: 'Zoek uit waar het totaal wordt berekend.' } });
  send({ ...lead, hook_event_name: 'SubagentStart', agent_id: 'x1', agent_type: 'Explore' });
  send({ ...lead, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/home/dev/webshop/src/a.ts', old_string: 'a', new_string: 'b' } });
  send({ ...lead, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } });
  send({ ...lead, hook_event_name: 'SubagentStop', agent_id: 'x1', agent_type: 'Explore' });
  send({ ...lead, hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash' });
  send({ ...lead, hook_event_name: 'Stop', last_assistant_message: 'Klaar.' });

  const kinds = S.feed.map((f) => f.kind);
  for (const k of ['opdracht', 'collega', 'ingeleverd', 'wacht', 'klaar']) assert.ok(kinds.includes(k), `logboek mist ${k}: ${kinds}`);

  const snap = JSON.parse(S.snapshot());
  assert.ok(Array.isArray(snap.feed) && snap.feed.length >= 5);
  const room = snap.projects.find((p) => p.name === 'webshop');
  assert.ok(room, 'kamer webshop bestaat');
  assert.strictEqual(room.stats.opdrachten, 1);
  assert.strictEqual(room.stats.wijzigingen, 1);
  assert.strictEqual(room.stats.tests, 1);
  assert.strictEqual(room.stats.jobs, 1);
  assert.strictEqual(room.stats.klaar, 1);

  const h = S.history();
  assert.ok(h.days.some((d) => d.day === h.today && Object.keys(d.rooms).length));
  assert.ok(Object.values(h.names).includes('webshop'));
});

test('/health en /stats antwoorden', async () => {
  await new Promise((r) => S.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${S.server.address().port}`;
  try {
    const health = await (await fetch(base + '/health')).json();
    assert.strictEqual(health.ok, true);
    assert.ok(health.version);
    const stats = await (await fetch(base + '/stats')).json();
    assert.ok(Array.isArray(stats.days));
  } finally { S.server.close(); }
});
