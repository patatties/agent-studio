// ChatGPT-quotum (Codex): de rate_limits uit de sessiebestanden van Codex omzetten naar 5 uur en week.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { toChatGpt, fromRollout, collect } = require('../chatgpt-quota.js');

test('Codex-limieten: vensterlengte bepaalt 5 uur of week', () => {
  assert.deepStrictEqual(toChatGpt({ primary: { used_percent: 4, window_minutes: 10080, resets_at: 1798376403 }, secondary: null }),
    { week: { used: 4, resets: 1798376403 } });
  assert.deepStrictEqual(toChatGpt({
    primary: { used_percent: 10.5, window_minutes: 300, resets_at: 1798000000 },
    secondary: { used_percent: 150, window_minutes: 10080, resets_at: 1798376403 },
  }), { five: { used: 10.5, resets: 1798000000 }, week: { used: 100, resets: 1798376403 } });
  assert.deepStrictEqual(toChatGpt({ primary: { used_percent: 0, window_minutes: 10080, resets_at: 1798376403 } }), { week: { used: 0, resets: 1798376403 } });
  assert.strictEqual(toChatGpt(null), null);
  assert.strictEqual(toChatGpt({ primary: { used_percent: 'x' } }), null);
  assert.strictEqual(toChatGpt({}), null);
});

test('Codex-sessiebestand: de laatste rate_limits-regel telt', () => {
  const line = (ts, pct, mins) => JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: pct, window_minutes: mins, resets_at: 1798376403 }, secondary: null } } });
  const text = ['rommel', line('2026-12-20T13:32:23.253Z', 3, 10080), line('2026-12-20T14:00:00.000Z', 7, 10080), '{half'].join('\n');
  const r = fromRollout(text);
  assert.deepStrictEqual(r, { t: Date.parse('2026-12-20T14:00:00.000Z'), week: { used: 7, resets: 1798376403 } });
  assert.strictEqual(fromRollout('geen limieten hier\n'), null);
});

test('collect: nieuwste sessiebestand onder sessions/jaar/maand/dag wint', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-'));
  const day = path.join(dir, 'sessions', '2026', '12', '20');
  fs.mkdirSync(day, { recursive: true });
  const mk = (name, pct, mtime) => {
    const f = path.join(day, name);
    fs.writeFileSync(f, JSON.stringify({ timestamp: '2026-12-20T10:00:00.000Z', payload: { rate_limits: { primary: { used_percent: pct, window_minutes: 10080, resets_at: 1798376403 } } } }) + '\n');
    fs.utimesSync(f, mtime, mtime);
  };
  mk('oud.jsonl', 1, new Date('2026-12-20T09:00:00Z'));
  mk('nieuw.jsonl', 9, new Date('2026-12-20T11:00:00Z'));
  const q = collect(dir);
  assert.strictEqual(q.week.used, 9);
  assert.strictEqual(q.five, null);
  assert.strictEqual(collect(fs.mkdtempSync(path.join(os.tmpdir(), 'leeg-'))), null);
});

test('het inladen van de quotumhelper zet geen afsluitklok op de server', () => {
  const { execFileSync } = require('node:child_process');
  const helper = require.resolve('../chatgpt-quota.js');
  const script = `
    global.setTimeout = () => { throw Error('Onverwachte timer bij inladen'); };
    require(process.argv[1]);
  `;
  execFileSync(process.execPath, ['-e', script, helper]);
});
