#!/usr/bin/env node
// Speelt een verzonnen werkdag af, zodat je het kantoor kunt bekijken zonder echte sessies.
//   node demo.js          rustig tempo
//   node demo.js --fast   alles in één keer (handig voor een screenshot)
//   node demo.js --end    demo-medewerkers weer naar huis sturen
const http = require('http');
const PORT = Number(process.env.AGENT_STUDIO_PORT || 4711);

function send(hook, mind = '') {
  return new Promise((resolve) => {
    const body = JSON.stringify({ hook, mind });
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/event', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
    (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', () => { console.error('Server niet bereikbaar. Start eerst: node server.js'); process.exit(1); });
    req.end(body);
  });
}
const fast = process.argv.includes('--fast');
const pause = (f = 1) => new Promise((r) => setTimeout(r, fast ? 15 : (900 + Math.random() * 900) * f));

const P = (name) => ({ cwd: '/home/dev/' + name });
const A = { session_id: 'demo-a', ...P('ruimteschip-remake') };
const B = { session_id: 'demo-b', ...P('webshop') };
const C = { session_id: 'demo-c', ...P('kerker-kruiper') };
const QUIET = ['oude-website', 'notitie-app', 'boekhouding', 'weerstation'].map((n, i) => ({ session_id: 'demo-q' + i, ...P(n) }));
const tool = (s, name, input, sub) => ({ ...s, ...(sub ? { agent_id: sub[0], agent_type: sub[1] } : {}), hook_event_name: 'PreToolUse', tool_name: name, tool_input: input });
const ev = (s, name, extra = {}) => ({ ...s, hook_event_name: name, ...extra });
const X1 = ['x1', 'Explore'], X2 = ['x2', 'general-purpose'], X3 = ['x3', 'Plan'], X4 = ['x4', 'Explore'], X5 = ['x5', 'code-reviewer'];

const steps = [
  ...QUIET.flatMap((q) => [[ev(q, 'SessionStart')], [ev(q, 'SessionEnd')]]),
  [ev(A, 'SessionStart')],
  [ev(A, 'UserPromptSubmit', { prompt: 'De vijanden blijven hangen in de muur bij level 3. Zoek uit waarom en los het op.' })],
  [tool(A, 'Grep', { pattern: 'resolveCollision', path: A.cwd + '/src' }),
    'Vastlopen in een muur ruikt naar botsingsafhandeling. Eerst kijken waar vijanden hun positie corrigeren.'],
  [ev(B, 'SessionStart')],
  [ev(B, 'UserPromptSubmit', { prompt: 'Voeg kortingscodes toe aan de checkout.' })],
  [tool(B, 'TodoWrite', { todos: [
    { content: 'DiscountCode-tabel toevoegen', status: 'in_progress' },
    { content: 'Kortingscode toepassen in totaal', status: 'pending' },
    { content: 'Invoerveld in checkout', status: 'pending' },
    { content: 'Tests voor verlopen codes', status: 'pending' }] })],
  [tool(A, 'TodoWrite', { todos: [
    { content: 'Botsing in hoeken reproduceren', status: 'completed' },
    { content: 'resolveCollision repareren', status: 'in_progress' },
    { content: 'Level 3 naspelen', status: 'pending' }] })],
  [tool(A, 'Read', { file_path: A.cwd + '/src/physics/collision.ts', offset: 120, limit: 60 }),
    'resolveCollision staat in collision.ts. Ik wil zien wat er gebeurt als een vijand twee tegels tegelijk raakt.'],
  [tool(B, 'Agent', { subagent_type: 'Explore', description: 'Checkout-flow in kaart brengen', prompt: 'Zoek uit waar het totaalbedrag wordt berekend en welke tests dat afdekken.' }),
    'Ik ken deze checkout nog niet. Ik laat iemand uitzoeken waar het totaalbedrag vandaan komt terwijl ik het datamodel bekijk.'],
  [ev(B, 'SubagentStart', { agent_id: 'x1', agent_type: 'Explore' })],
  [tool(B, 'Grep', { pattern: 'calculateTotal', glob: '**/*.ts' }, X1)],
  [tool(B, 'Read', { file_path: B.cwd + '/prisma/schema.prisma' }),
    'Er is nog geen tabel voor codes. Ik heb een DiscountCode nodig met percentage, vervaldatum en maximaal aantal keer gebruiken.'],
  [ev(C, 'SessionStart')],
  [ev(C, 'UserPromptSubmit', { prompt: 'Maak het inventaris-scherm bruikbaar met een controller.' })],
  [tool(A, 'Edit', { file_path: A.cwd + '/src/physics/collision.ts', old_string: 'pos.x -= overlap.x; pos.y -= overlap.y;', new_string: 'if (overlap.x < overlap.y) pos.x -= overlap.x; else pos.y -= overlap.y;' }),
    'Gevonden: bij een hoek wordt op beide assen tegelijk teruggeduwd, waardoor de vijand in de naastgelegen tegel belandt. Ik corrigeer alleen de as met de kleinste overlap.'],
  [tool(C, 'Agent', { subagent_type: 'Plan', description: 'Focus-navigatie ontwerpen', prompt: 'Ontwerp hoe de focus tussen inventarisvakken springt met een d-pad.' }),
    'Dit is groter dan het lijkt: elk vak moet weten wie zijn buren zijn. Ik laat de navigatie ontwerpen en zoek zelf uit hoe de invoer nu binnenkomt.'],
  [ev(C, 'SubagentStart', { agent_id: 'x3', agent_type: 'Plan' })],
  [tool(C, 'Agent', { subagent_type: 'Explore', description: 'Invoercode zoeken', prompt: 'Waar worden toetsen en knoppen afgehandeld in het inventaris?' }),
    'En iemand moet uitzoeken waar de muisklikken nu worden afgehandeld.'],
  [ev(C, 'SubagentStart', { agent_id: 'x4', agent_type: 'Explore' })],
  [tool(B, 'Read', { file_path: B.cwd + '/src/cart/total.ts' }, X1)],
  [tool(C, 'Grep', { pattern: 'onMouseDown|onClick', path: C.cwd + '/src/ui/inventory' }, X4)],
  [tool(A, 'Bash', { command: 'npm test -- collision', description: 'Botsingstests draaien' }),
    'Even controleren of de bestaande tests dit nog slikken voordat ik level 3 zelf probeer.'],
  [tool(C, 'Read', { file_path: C.cwd + '/src/ui/inventory/Grid.tsx' }, X3)],
  [ev(B, 'SubagentStop', { agent_id: 'x1', agent_type: 'Explore', last_assistant_message: 'Het totaal wordt berekend in src/cart/total.ts (calculateTotal), afgedekt door total.test.ts. Btw wordt ná korting berekend.' })],
  [tool(B, 'Write', { file_path: B.cwd + '/src/cart/discount.ts', content: 'x\n'.repeat(48) }),
    'Btw komt na de korting, dus de code moet vóór de btw-stap worden toegepast. Ik zet de logica in een eigen bestand.'],
  [tool(C, 'Read', { file_path: C.cwd + '/src/input/gamepad.ts' }),
    'De gamepad wordt al uitgelezen, maar alleen voor lopen en springen. Het menu luistert er niet naar.'],
  [tool(B, 'Agent', { subagent_type: 'general-purpose', description: 'Tests voor kortingscodes schrijven', prompt: 'Schrijf tests voor verlopen codes, dubbel gebruik en een korting groter dan het totaal.' }),
    'Terwijl ik de migratie maak kan iemand alvast de randgevallen in tests vastleggen.'],
  [ev(B, 'SubagentStart', { agent_id: 'x2', agent_type: 'general-purpose' })],
  [ev(A, 'Notification', { message: 'Claude needs your permission to use Bash' })],
  [tool(B, 'Write', { file_path: B.cwd + '/src/cart/discount.test.ts', content: 'x\n'.repeat(72) }, X2)],
  [tool(B, 'Bash', { command: 'npx prisma migrate dev --name discount_codes', description: 'Database-migratie voor kortingscodes aanmaken' }),
    'De logica staat. Nu de tabel zelf nog.'],
  [ev(C, 'SubagentStop', { agent_id: 'x4', agent_type: 'Explore', last_assistant_message: 'Klikken worden afgehandeld in Slot.tsx via onMouseDown; er is geen toetsenbord- of gamepadpad.' })],
  [tool(C, 'Edit', { file_path: C.cwd + '/src/ui/inventory/Slot.tsx', old_string: 'onMouseDown={select}', new_string: 'onMouseDown={select} data-focusable' }),
    'Elk vak krijgt een focus-markering, dan kan de navigatie ze straks vinden.'],
  [tool(A, 'Bash', { command: 'npm test -- collision', description: 'Botsingstests draaien' }), 'Toestemming binnen, daar gaan we.'],
  [tool(B, 'Bash', { command: 'npm test -- discount', description: 'Nieuwe kortingstests draaien' }, X2)],
  [ev(A, 'Stop', { last_assistant_message: 'Opgelost: vijanden werden bij hoeken op beide assen teruggeduwd. Alle 14 botsingstests slagen.' })],
  [ev(C, 'SubagentStop', { agent_id: 'x3', agent_type: 'Plan', last_assistant_message: 'Voorstel: elk vak kent zijn rij en kolom; d-pad verplaatst binnen het raster en springt aan de rand naar het uitrustingspaneel.' })],
  [tool(C, 'Write', { file_path: C.cwd + '/src/ui/inventory/useGridFocus.ts', content: 'x\n'.repeat(64) }),
    'Het plan is helder: rij en kolom per vak, en aan de rand doorspringen naar de uitrusting. Ik schrijf de hook.'],
  [ev(B, 'SubagentStop', { agent_id: 'x2', agent_type: 'general-purpose', last_assistant_message: 'Zes tests geschreven, vijf slagen. De test voor korting groter dan het totaal faalt: het totaal wordt negatief.' })],
  [tool(B, 'Edit', { file_path: B.cwd + '/src/cart/discount.ts', old_string: 'return total - discount;', new_string: 'return Math.max(0, total - discount);' }),
    'Goed gevonden: een korting groter dan het totaal gaf een negatief bedrag. Ik zet er een ondergrens op.'],
  [tool(B, 'Agent', { subagent_type: 'code-reviewer', description: 'Kortingscode-wijziging nalopen', prompt: 'Controleer de wijzigingen op fouten en gemiste randgevallen.' }), 'Voordat ik dit inlever laat ik er iemand kritisch naar kijken.'],
  [ev(B, 'SubagentStart', { agent_id: 'x5', agent_type: 'code-reviewer' })],
  [tool(B, 'Bash', { command: 'git diff main', description: 'Wijzigingen bekijken' }, X5)],
  [tool(C, 'Bash', { command: 'npm run typecheck', description: 'Typecontrole draaien' }), 'Eerst zien of de types kloppen.'],
];

(async () => {
  if (process.argv.includes('--end')) {
    await Promise.all([A, B, C].map((s) => send(ev(s, 'SessionEnd'))));
    return;
  }
  for (const [hook, mind] of steps) { await send(hook, mind); await pause(hook.hook_event_name === 'SessionEnd' ? 0.05 : 1); }
  console.log('Demo afgespeeld. Stuur iedereen naar huis met: node demo.js --end');
})();
