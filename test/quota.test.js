// Plan-quotum zonder statusregel: de usage-API van Claude omzetten naar wat het dashboard al kent.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { toRateLimits, accessToken } = require('../quota.js');

test('usage-API: utilization en resets_at (tekst of getal) worden percentages en seconden', () => {
  const rl = toRateLimits({ five_hour: { utilization: 42.5, resets_at: '2026-12-17T03:00:00Z' }, seven_day: { utilization: 130, resets_at: 1797000000000 }, seven_day_opus: null });
  assert.deepStrictEqual(rl.five_hour, { used_percentage: 42.5, resets_at: Date.parse('2026-12-17T03:00:00Z') / 1000 });
  assert.deepStrictEqual(rl.seven_day, { used_percentage: 100, resets_at: 1797000000 });
  assert.strictEqual(toRateLimits({}), null);
  assert.strictEqual(toRateLimits(null), null);
});

test('login van Claude Code: alleen een geldige token, verlopen telt niet', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cred-'));
  const before = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    assert.strictEqual(accessToken(), null);
    fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: Date.now() + 60000 } }));
    assert.strictEqual(accessToken(), 'tok');
    assert.strictEqual(accessToken(Date.now() + 120000), null);
  } finally { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; }
});
