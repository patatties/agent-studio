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

// ── Jouw beurt: de echte hook (hook.js) tegen een draaiende server ──
const { spawn } = require('child_process');
const http = require('http');
function runHook(input, args = [], port) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(__dirname, '..', 'hook.js'), ...args], { env: { ...process.env, AGENT_STUDIO_URL: `http://127.0.0.1:${port}`, CLAUDE_PLUGIN_DATA: '' } });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (code) => resolve({ code, out, err }));
    p.stdin.end(JSON.stringify(input));
  });
}
const postJson = (port, url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.status);
const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); } throw new Error('time-out'); };

test('jouw beurt: toestaan, altijd toestaan, weigeren, vraag beantwoorden en wekken via hook.js', async () => {
  await new Promise((r) => S.server.listen(0, '127.0.0.1', r));
  const port = S.server.address().port;
  const sse = http.get(`http://127.0.0.1:${port}/events`); // een open dashboard
  const L = { session_id: 'b1', cwd: '/home/dev/webshop', transcript_path: '' };
  try {
    await runHook({ ...L, hook_event_name: 'UserPromptSubmit', prompt: 'Maak de checkout sneller.' }, [], port);

    // 1. Uit: de hook wacht niet en beslist niets.
    S.settings.remoteApprove = false;
    let r = await runHook({ ...L, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm install left-pad' } }, [], port);
    assert.strictEqual(r.out, ''); assert.strictEqual(r.code, 0);

    // 2. Aan: toestaan.
    assert.strictEqual(await postJson(port, '/settings', { remoteApprove: true }), 200);
    let hook = runHook({ ...L, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm install left-pad' },
      permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm install:*' }], behavior: 'allow', destination: 'localSettings' }] }, [], port);
    let q = await until(() => [...S.asks.values()].find((x) => x.status === 'open'));
    assert.strictEqual(q.kind, 'akkoord'); assert.strictEqual(q.command, 'npm install left-pad'); assert.strictEqual(q.always.length, 1);
    assert.strictEqual(JSON.parse(S.snapshot()).agents.find((a) => a.id === 'b1').status, 'waiting');
    assert.strictEqual(await postJson(port, '/answer', { id: q.id, behavior: 'allow', always: true }), 200);
    r = await hook;
    let d = JSON.parse(r.out).hookSpecificOutput;
    assert.strictEqual(d.hookEventName, 'PermissionRequest');
    assert.strictEqual(d.decision.behavior, 'allow');
    assert.strictEqual(d.decision.updatedPermissions[0].rules[0].ruleContent, 'npm install:*');
    assert.strictEqual(d.decision.updatedInput, undefined);
    assert.strictEqual(await postJson(port, '/answer', { id: q.id, behavior: 'allow' }), 409, 'tweede antwoord telt niet');

    // 3. Weigeren met een reden.
    hook = runHook({ ...L, hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: { file_path: '/home/dev/webshop/.env', content: 'X=1' } }, [], port);
    q = await until(() => [...S.asks.values()].find((x) => x.status === 'open'));
    await postJson(port, '/answer', { id: q.id, behavior: 'deny', message: 'Niet aan .env komen' });
    d = JSON.parse((await hook).out).hookSpecificOutput.decision;
    assert.deepStrictEqual(d, { behavior: 'deny', message: 'Niet aan .env komen' });

    // 4. Meerkeuzevraag: de volledige vragen gaan terug, met het antwoord erbij.
    const questions = [{ question: 'Welke betaalprovider?', header: 'Betalen', multiSelect: false, options: [{ label: 'Mollie', description: 'NL' }, { label: 'Stripe', description: 'VS' }] }];
    hook = runHook({ ...L, hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: { questions } }, [], port);
    q = await until(() => [...S.asks.values()].find((x) => x.status === 'open'));
    assert.strictEqual(q.kind, 'vraag'); assert.strictEqual(q.questions[0].options[0].label, 'Mollie');
    await postJson(port, '/answer', { id: q.id, behavior: 'allow', answers: { 'Welke betaalprovider?': 'Mollie' } });
    d = JSON.parse((await hook).out).hookSpecificOutput.decision;
    assert.deepStrictEqual(d.updatedInput, { questions, answers: { 'Welke betaalprovider?': 'Mollie' } });

    // 5. Plan goedkeuren: de volledige (lange) invoer gaat ongewijzigd terug.
    const plan = 'Stap '.repeat(800);
    hook = runHook({ ...L, hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: { plan, planFilePath: '/tmp/plan.md' } }, [], port);
    q = await until(() => [...S.asks.values()].find((x) => x.status === 'open'));
    assert.strictEqual(q.kind, 'plan');
    await postJson(port, '/answer', { id: q.id, behavior: 'allow' });
    d = JSON.parse((await hook).out).hookSpecificOutput.decision;
    assert.strictEqual(d.updatedInput.plan, plan);

    // 6. Zelf beantwoord in Claude: de stap gaat door, de vraag in het kantoor vervalt en de hook beslist niets.
    hook = runHook({ ...L, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf dist' } }, [], port);
    q = await until(() => [...S.asks.values()].find((x) => x.status === 'open'));
    await runHook({ ...L, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf dist' } }, [], port);
    r = await hook;
    assert.strictEqual(r.out, ''); assert.strictEqual(q.status, 'elders');

    // 7. Wekken: na Stop luistert de hook; een bericht uit het kantoor maakt Claude wakker (exitcode 2, tekst op stderr).
    await runHook({ ...L, hook_event_name: 'Stop', last_assistant_message: 'Klaar.' }, [], port);
    let listener = runHook({ ...L, hook_event_name: 'Stop' }, ['--listen'], port);
    await until(() => S.listeners.has('b1'));
    assert.strictEqual(JSON.parse(S.snapshot()).agents.find((a) => a.id === 'b1').listening, true);
    await postJson(port, '/message', { agent: 'b1', text: 'Voeg ook iDEAL toe.' });
    r = await listener;
    assert.strictEqual(r.code, 2); assert.match(r.err, /Voeg ook iDEAL toe\./);
    assert.strictEqual(JSON.parse(S.snapshot()).agents.find((a) => a.id === 'b1').label, 'Pakt je bericht op');

    // 8. Een nieuwe beurt stopt het luisteren stil.
    listener = runHook({ ...L, hook_event_name: 'Stop' }, ['--listen'], port);
    await until(() => S.listeners.has('b1'));
    await runHook({ ...L, hook_event_name: 'UserPromptSubmit', prompt: 'Nog iets anders.' }, [], port);
    r = await listener;
    assert.strictEqual(r.code, 0); assert.strictEqual(r.err, '');

    // 9. Fouten en resultaat.
    await runHook({ ...L, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/home/dev/webshop/src/cart.ts', old_string: 'a', new_string: 'b' } }, [], port);
    await runHook({ ...L, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1\nFAIL cart.test.ts' }, [], port);
    await runHook({ ...L, hook_event_name: 'Stop', last_assistant_message: 'Klaar. Zie https://github.com/acme/webshop/pull/12' }, [], port);
    const a = JSON.parse(S.snapshot()).agents.find((x) => x.id === 'b1');
    assert.strictEqual(a.errors, 1); assert.match(a.lastError.text, /Exit code 1/);
    assert.match(a.resultText, /1 bestand aangepast/); assert.match(a.resultText, /PR #12/);
    await runHook({ ...L, hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message: 'API Error: Rate limit reached' }, [], port);
    assert.strictEqual(JSON.parse(S.snapshot()).agents.find((x) => x.id === 'b1').apiError.kind, 'rate_limit');

    // 10. "Klaar sinds een minuut" is geen wachten op jou.
    await runHook({ ...L, hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' }, [], port);
    assert.strictEqual(JSON.parse(S.snapshot()).agents.find((x) => x.id === 'b1').status, 'idle');
  } finally { sse.destroy(); S.server.close(); S.server.closeAllConnections && S.server.closeAllConnections(); }
});

// ── Hermes Agent (bijvoorbeeld met DeepSeek) via zijn outbound webhooks ──
test('hermes: een beurt met helper komt als gewone agent in het kantoor', () => {
  const H = require('../hermes.js');
  let n = 0;
  const hermes = (event, extra = {}, top = {}) => S.onHermes({ hook_event_name: event, profile: 'default', session_id: 'h1', cwd: '/home/dev/platformer', tool_name: null, tool_input: null, extra, delivery_id: `d${++n}`, ...top });
  hermes('on_session_start', { model: 'deepseek-chat', platform: 'cli' });
  hermes('pre_llm_call', { user_message: 'Voeg een dubbele sprong toe aan de speler.', is_first_turn: true, model: 'deepseek-chat' });
  hermes('post_api_request', { api_request_id: 'r1', model: 'deepseek-chat', usage: { prompt_tokens: 1200, completion_tokens: 80, prompt_cache_hit_tokens: 200 }, assistant_message: { role: 'assistant', content: 'Ik bekijk eerst hoe de speler nu springt.' } });
  hermes('pre_tool_call', { tool_call_id: 't1' }, { tool_name: 'read_file', tool_input: { path: '/home/dev/platformer/player.gd' } });
  hermes('pre_tool_call', { tool_call_id: 't2' }, { tool_name: 'patch', tool_input: { path: '/home/dev/platformer/player.gd', old_string: 'jumps = 1', new_string: 'jumps = 2' } });
  hermes('post_tool_call', { status: 'error', error_message: 'old_string not found' }, { tool_name: 'patch', tool_input: { path: '/home/dev/platformer/player.gd' } });
  hermes('pre_tool_call', {}, { tool_name: 'terminal', tool_input: { command: 'npm test' } });
  hermes('subagent_start', { child_session_id: 'c1', child_role: 'leaf', child_goal: 'Schrijf tests voor de dubbele sprong' }, { session_id: '', parent_session_id: 'h1' });
  hermes('pre_tool_call', {}, { session_id: 'c1', tool_name: 'write_file', tool_input: { path: '/home/dev/platformer/test/test_jump.gd', content: 'a\nb' } });
  hermes('subagent_stop', { child_session_id: 'c1', child_summary: 'Twee tests geschreven.', child_status: 'completed' }, { session_id: '', parent_session_id: 'h1' });
  hermes('post_llm_call', { assistant_response: 'Klaar: de speler kan nu twee keer springen.' });
  hermes('on_session_end', { completed: true, failed: false, interrupted: false, model: 'deepseek-chat' });
  // Hermes probeert een mislukte bezorging één keer opnieuw: dezelfde delivery_id telt niet dubbel.
  S.onHermes({ hook_event_name: 'pre_tool_call', session_id: 'h1', cwd: '/home/dev/platformer', tool_name: 'patch', tool_input: { path: '/home/dev/platformer/x.gd' }, extra: {}, delivery_id: 'd5' });

  const lead = S.agents.get('hermes:h1');
  assert.ok(lead, 'Hermes-lead staat in het kantoor');
  assert.strictEqual(lead.engine, 'hermes');
  assert.strictEqual(lead.model, 'deepseek-chat');
  assert.strictEqual(lead.status, 'idle');
  assert.strictEqual(lead.errors, 1);
  assert.ok(lead.tokTotal > 1000, `tokens geteld: ${lead.tokTotal}`);
  assert.strictEqual(lead.ctxMax, 128000);
  assert.ok(lead.history.some((x) => /hoe de speler nu springt/.test(x.thought)), 'gedachte uit het modelantwoord');
  const helper = S.agents.get('hermes:h1:c1');
  assert.ok(helper && helper.sub && helper.status === 'gone', 'helper zat aan tafel en leverde in');

  const room = JSON.parse(S.snapshot()).projects.find((p) => p.name === 'platformer');
  assert.ok(room, 'kamer platformer bestaat');
  assert.strictEqual(room.stats.opdrachten, 1);
  assert.strictEqual(room.stats.wijzigingen, 2);
  assert.strictEqual(room.stats.tests, 1);
  assert.strictEqual(room.stats.jobs, 1);
  const kinds = S.feed.filter((f) => f.agent.startsWith('hermes:')).map((f) => f.kind);
  for (const k of ['opdracht', 'collega', 'ingeleverd', 'klaar']) assert.ok(kinds.includes(k), `logboek mist ${k}: ${kinds}`);

  // Handtekening zoals Hermes die zet (HMAC-SHA256 van de ruwe body).
  const raw = Buffer.from('{"a":1}');
  const sig = 'sha256=' + require('crypto').createHmac('sha256', 'geheim').update(raw).digest('hex');
  assert.ok(H.signed(raw, sig, 'geheim'));
  assert.ok(!H.signed(raw, sig, 'ander'));
  assert.ok(!H.signed(raw, undefined, 'geheim'));
  assert.ok(H.signed(raw, undefined, ''));
});

test('hermes: /hermes neemt events aan over http', async () => {
  await new Promise((r) => S.server.listen(0, '127.0.0.1', r));
  const port = S.server.address().port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/hermes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hermes-Event': 'pre_llm_call' },
      body: JSON.stringify({ hook_event_name: 'pre_llm_call', session_id: 'h2', cwd: '/home/dev/rpg', extra: { user_message: 'Maak een inventaris.' }, delivery_id: 'x1' }) });
    assert.strictEqual(r.status, 204);
    assert.ok(S.agents.get('hermes:h2'));
  } finally { S.server.close(); }
});
