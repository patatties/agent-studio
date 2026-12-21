const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const deel = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
const {planFloors, MEETING} = new Function('const S=4;' + deel('const SLOTS =', 'let floor =') +
  deel('const MEETING =', 'function assignSlots') + 'return {planFloors, MEETING}')();

function team(projectName, n) {
  return Array.from({length:n}, (_,i) => ({id:projectName+i, a:{projectName}}));
}

test('de zaal opent alleen bij een tekort en blijft bij één team', () => {
  const klein = team('A',3), groot = team('B',5);
  const groep = [...klein,...groot];
  assert.deepEqual(planFloors(groep)[0].meeting, []);
  assert.deepEqual(planFloors([...groep,{lounge:true}])[0].meeting, []);
  assert.deepEqual(planFloors([...groep,...team('C',1)])[0].meeting, groot);
  assert.deepEqual(planFloors([...groep,...team('A',3)])[0].meeting.slice(0,3), klein);
  assert.deepEqual(planFloors(team('A',5).concat(team('B',5)))[0].meeting.map(w=>w.a.projectName), Array(5).fill('A'));
});

test('vier laptops, twee bordplekken en acht bureaus per volledige verdieping', () => {
  assert.equal(MEETING.filter(s => s.board).length,2);
  assert.equal(MEETING.filter(s => !s.board).length,4);
  const list = team('A',14);
  assert.equal(planFloors(list).length,1);
  const agents = [...list,...team('B',17)];
  const pages = planFloors(agents);
  const all = pages.flatMap(p => [...p.meeting,...p.office]);
  assert.equal(all.length,agents.length);
  assert.deepEqual(new Set(all),new Set(agents));
  for (const p of pages) {
    assert.ok(p.office.length<=8 && p.meeting.length<=6);
    assert.ok(new Set(p.meeting.map(w=>w.a.projectName)).size<=1);
  }
});
