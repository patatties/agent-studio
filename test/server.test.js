// Tests voor de server: draai met `node --test` (Node 18 of nieuwer).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.AGENT_STUDIO_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENROUTER_API_KEY;
delete process.env.OPENROUTER_MANAGEMENT_KEY;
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

test('/health, /stats en de kantoorillustratie antwoorden', async () => {
  await new Promise((r) => S.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${S.server.address().port}`;
  try {
    const image = await fetch(base + '/kantoor.png');
    assert.strictEqual(image.headers.get('content-type'), 'image/png');
    const png = Buffer.from(await image.arrayBuffer());
    assert.deepStrictEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1672, 941]);
    const state = await fetch(base + '/state');
    assert.strictEqual(state.headers.get('cache-control'), 'no-store');
    assert.ok(Array.isArray((await state.json()).agents));
    const stream = await fetch(base + '/events');
    assert.strictEqual(stream.headers.get('x-accel-buffering'), 'no');
    assert.match(stream.headers.get('cache-control'), /no-transform/);
    await stream.body.cancel();
    const health = await (await fetch(base + '/health')).json();
    assert.strictEqual(health.ok, true);
    assert.ok(health.version);
    const stats = await (await fetch(base + '/stats')).json();
    assert.ok(Array.isArray(stats.days));
  } finally { S.server.close(); }
});

// ── De echte hook (hook.js) tegen een draaiende server ──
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

test('het kantoor kijkt alleen mee: hook.js geeft Claude nooit iets terug', async () => {
  await new Promise((r) => S.server.listen(0, '127.0.0.1', r));
  const port = S.server.address().port;
  const sse = http.get(`http://127.0.0.1:${port}/events`); // een open dashboard
  const L = { session_id: 'b1', cwd: '/home/dev/webshop', transcript_path: '' };
  try {
    await runHook({ ...L, hook_event_name: 'UserPromptSubmit', prompt: 'Maak de checkout sneller.' }, [], port);

    // 1. Toestemming: het kantoor toont dat hij wacht, maar de hook beslist niets en wacht niet.
    const t0 = Date.now();
    let r = await runHook({ ...L, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm install left-pad' } }, [], port);
    assert.strictEqual(r.out, ''); assert.strictEqual(r.code, 0); assert.ok(Date.now() - t0 < 3000);
    assert.strictEqual(JSON.parse(S.snapshot()).agents.find((a) => a.id === 'b1').status, 'waiting');

    // 2. Berichten, antwoorden en instellingen bestaan niet meer.
    for (const url of ['/message', '/answer', '/settings']) assert.strictEqual(await postJson(port, url, { agent: 'b1', text: 'x' }), 404, url);
    const snap = JSON.parse(S.snapshot());
    assert.strictEqual(snap.messages, undefined); assert.strictEqual(snap.asks, undefined); assert.strictEqual(snap.settings, undefined);

    // 3. Een oude plugin die na een beurt luistert of om toestemming vraagt, krijgt meteen niets terug.
    r = await runHook({ ...L, hook_event_name: 'Stop' }, ['--listen'], port);
    assert.strictEqual(r.code, 0); assert.strictEqual(r.out, ''); assert.strictEqual(r.err, '');
    const listen = await fetch(`http://127.0.0.1:${port}/listen`, { method: 'POST', body: JSON.stringify({ hook: { session_id: 'b1' } }) });
    assert.deepStrictEqual(await listen.json(), { stop: true });
    const ask = await fetch(`http://127.0.0.1:${port}/ask`, { method: 'POST', body: JSON.stringify({ v: 6, hook: { ...L, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } } }) });
    assert.strictEqual(ask.status, 204);

    // 4. Fouten en resultaat.
    await runHook({ ...L, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/home/dev/webshop/src/cart.ts', old_string: 'a', new_string: 'b' } }, [], port);
    await runHook({ ...L, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1\nFAIL cart.test.ts' }, [], port);
    await runHook({ ...L, hook_event_name: 'Stop', last_assistant_message: 'Klaar. Zie https://github.com/acme/webshop/pull/12' }, [], port);
    const a = JSON.parse(S.snapshot()).agents.find((x) => x.id === 'b1');
    assert.strictEqual(a.errors, 1); assert.match(a.lastError.text, /Exit code 1/);
    assert.match(a.resultText, /1 bestand aangepast/); assert.match(a.resultText, /PR #12/);
    await runHook({ ...L, hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message: 'API Error: Rate limit reached' }, [], port);
    assert.strictEqual(JSON.parse(S.snapshot()).agents.find((x) => x.id === 'b1').apiError.kind, 'rate_limit');

    // 5. "Klaar sinds een minuut" is geen wachten op jou.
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

// ── Wie is wie: elke agent en subagent bij naam, en wie voor wie werkt, voor de hele instance ──
test('wie is wie: elke agent en subagent bij naam, met de agent voor wie hij werkt', () => {
  const L = { session_id: 'n1', cwd: '/home/dev/kantoor' };
  send({ ...L, hook_event_name: 'SessionStart' });
  send({ ...L, hook_event_name: 'UserPromptSubmit', prompt: 'Bouw het kantoordashboard uit.' });
  send({ ...L, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'general-purpose', description: 'Menu bouwen', prompt: 'Maak het menu.' } });
  send({ ...L, hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'general-purpose' });

  const snap = JSON.parse(S.snapshot());
  const lead = snap.agents.find((a) => a.id === 'n1');
  const sub = snap.agents.find((a) => a.id === 'n1:a1');
  assert.ok(lead && sub, 'lead en subagent staan er allebei');
  assert.ok(lead.name && sub.name && lead.name !== sub.name, 'allebei een eigen naam');
  assert.strictEqual(lead.kind, 'agent'); assert.strictEqual(lead.parentId, null); assert.strictEqual(lead.parentName, '');
  assert.strictEqual(sub.kind, 'subagent');
  assert.strictEqual(sub.parentId, 'n1');
  assert.strictEqual(sub.parentName, lead.name);
  assert.strictEqual(sub.boss, lead.name);
  assert.strictEqual(sub.label, `${sub.name} (subagent van ${lead.name})`);

  const team = snap.teams.find((t) => t.leadId === 'n1');
  assert.ok(team, 'de lead staat als agent in het organogram');
  assert.strictEqual(team.leadKind, 'agent');
  assert.deepStrictEqual(team.members.map((m) => [m.name, m.kind, m.parentName]), [[sub.name, 'subagent', lead.name]]);

  const col = snap.feed.find((f) => f.kind === 'collega' && f.agent === 'n1:a1');
  assert.ok(col, 'logboekregel van de subagent');
  assert.strictEqual(col.agentKind, 'subagent'); assert.strictEqual(col.parentName, lead.name);
  assert.match(col.text, new RegExp(`^${lead.name} zet subagent ${sub.name} in`));

  const card = snap.tasks.find((x) => x.agentId === 'n1:a1' && x.kind === 'collega');
  assert.ok(card, 'de collegakaart wijst naar de subagent');
  assert.strictEqual(card.agentKind, 'subagent'); assert.strictEqual(card.agentParent, lead.name);

  // Hermes valt in dezelfde structuur: daar ook een agent met zijn subagent(en) eronder.
  const hLead = snap.agents.find((a) => a.id === 'hermes:h1');
  const hSub = snap.agents.find((a) => a.id === 'hermes:h1:c1');
  assert.ok(hLead && hSub, 'Hermes-lead en -helper staan er');
  assert.strictEqual(hLead.kind, 'agent'); assert.strictEqual(hSub.kind, 'subagent');
  assert.strictEqual(hSub.parentName, hLead.name);
  assert.strictEqual(hSub.label, `${hSub.name} (subagent van ${hLead.name})`);
  const hTeam = snap.teams.find((t) => t.leadId === 'hermes:h1');
  assert.ok(hTeam && hTeam.members.some((m) => m.id === 'hermes:h1:c1' && m.parentName === hLead.name));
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

test('Claude-kosten uit de statusregel: per sessie de groei, opgeteld per dag', () => {
  S.onQuota({ cost: { session: 'kost-a', usd: 1.25 } });
  S.onQuota({ cost: { session: 'kost-a', usd: 2 } });
  S.onQuota({ cost: { session: 'kost-b', usd: 0.5 } });
  S.onQuota({ cost: { session: 'kost-b', usd: 0.25 } }); // terug in de tijd telt niet
  const q = JSON.parse(S.snapshot()).quota;
  assert.strictEqual(q.cost.today, 2.5);
  assert.strictEqual(q.cost.month, 2.5);
  assert.ok(Number.isFinite(q.tokensToday));
  assert.strictEqual(JSON.parse(S.snapshot()).openrouter.configured, false);
});

test('meldingen van het systeem tussen blokhaken zijn geen opdracht', () => {
  assert.ok(S.isSystemPrompt('[ASYNC DELEGATION BATCH COMPLETE] 3 taken klaar'));
  assert.ok(S.isSystemPrompt('[ASYNC DELEGATION BATCH COMPLETE'));
  assert.ok(S.isSystemPrompt('[SYSTEM] herstart'));
  assert.ok(!S.isSystemPrompt('Maak het inventaris-scherm bruikbaar'));
  assert.ok(!S.isSystemPrompt('[WIP] knop repareren'));
});

test('elke agent heet naar een eigen tekenfilmfiguur', () => {
  const personages = ['SpongeBob', 'Pikachu', 'Homer Simpson', 'Eric Cartman', 'Patrick Ster', 'Bart Simpson', 'Peter Griffin', 'Kenny McCormick', 'Ash Ketchum', 'Johnny Bravo', 'Shin Chan', 'Stewie Griffin', 'Goku', 'Dexter', 'Octo Tentakel', 'Timmy Turner', 'Scooby-Doo', 'Bugs Bunny', 'Donald Duck', 'Aang', 'Jimmy Neutron', 'Bender', 'Shaggy', 'Dagobert Duck', 'Kyle Broflovski', 'Stan Marsh', 'Clover', 'Alfred Jodocus Kwak', 'Garfield', 'Otto Rocket', 'Kim Possible', 'Vegeta', 'Brian Griffin', 'Perry the Platypus', 'Courage', 'Inspector Gadget', 'Yugi Muto', 'Dee Dee', 'Bubbles', 'Danny Phantom', 'Phineas', 'Ferb', 'Sharon Spitz', 'Cow', 'Meneer Crocker', 'The Brain', 'Eek!', 'Andy Larkin', 'Tito Makani', 'Randy Marsh', 'Cosmo', 'Ed', 'Butters Stotch', 'Wanda', 'Edd (Double D)', 'Mr. Garrison', 'Meneer Krabs', 'Eddy', 'Mr. Mackey', 'Plankton', 'I.R. Baboon', 'Chef', 'Sandy Wang', 'I.M. Weasel', 'Towelie', 'Gerrit de Slak', 'The Red Guy', 'Glenn Quagmire', 'Twister', 'Mad Jack the Pirate', 'Joe Swanson', 'Reggie Rocket', 'Louie Anderson', 'Cleveland Brown', 'Nigel Thornberry', 'Dr. Doofenshmirtz', 'Herbert', 'CatDog', 'Angela Anaconda'];
  for (let i = 0; i < 12; i++) S.onEvent({ v: 5, hook: { session_id: 'sp-t' + i, cwd: '/home/dev/spel', hook_event_name: 'SessionStart' } });
  const nieuw = [...S.agents.values()].filter((a) => a.id.startsWith('sp-t'));
  assert.strictEqual(nieuw.length, 12);
  for (const a of nieuw) assert.ok(personages.includes(a.name), `${a.name} is geen bekende avatar`);
  const namen = [...S.agents.values()].map((a) => a.name);
  assert.strictEqual(new Set(namen).size, namen.length, 'twee agents met dezelfde naam');
});

test('ChatGPT-quotum (Codex) komt in de snapshot, net als Claude-quotum', () => {
  S.onQuota({ chatgpt: { five: { used: 12, resets: 1798000000 }, week: { used: 3, resets: 1798376403 } } });
  let cg = JSON.parse(S.snapshot()).chatgpt;
  assert.strictEqual(cg.five.used, 12);
  assert.strictEqual(cg.five.resets, 1798000000);
  assert.strictEqual(cg.week.used, 3);
  assert.ok(cg.at > 0);
  // Alleen een week meten: het 5-uursvenster van de vorige meting blijft staan.
  S.onQuota({ chatgpt: { week: { used: 5, resets: 1798376403 } } });
  cg = JSON.parse(S.snapshot()).chatgpt;
  assert.strictEqual(cg.week.used, 5);
  assert.strictEqual(cg.five.used, 12);
  // Onzinnige waarden laten alles ongemoeid.
  S.onQuota({ chatgpt: { five: { used: 'x' } } });
  assert.strictEqual(JSON.parse(S.snapshot()).chatgpt.week.used, 5);
});

test('bewaarde agents houden hun nummer bij de wisseling van avatars', () => {
  assert.equal(S.restoredName('Arnold'), 'Perry the Platypus');
  assert.equal(S.restoredName('Samurai Jack 81'), 'Dr. Doofenshmirtz 81');
  assert.equal(S.restoredName('Dommel'), 'Phineas');
  assert.equal(S.restoredName('Boes'), 'Ferb');
  assert.equal(S.restoredName('Mojo Jojo'), null);
  assert.equal(S.restoredName('Mojo Jojo 82'), null);
  assert.equal(S.restoredName('Bender'), 'Bender');
});
