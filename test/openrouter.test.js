// Tests voor het OpenRouter-statusbord, met een nep-fetch (geen netwerk, geen echte sleutel).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { makeOpenRouter, summarize, fromActivity } = require('../openrouter.js');

const DAY = 864e5;
const now = Date.parse('2026-12-16T12:00:00Z');
const day = (n) => new Date(now - n * DAY).toISOString().slice(0, 10);

test('30 dagen: verschil met het totaal van 30 dagen terug, en kosten per dag', () => {
  const h = { [day(40)]: 1, [day(30)]: 2, [day(1)]: 9 };
  const s = summarize(h, 10, now);
  assert.strictEqual(s.full, true);
  assert.strictEqual(s.last30, 8);
  assert.strictEqual(s.daily.length, 30);
  assert.strictEqual(s.daily.at(-1).cost, 1);           // vandaag: 10 - 9
  assert.strictEqual(s.daily.at(-2).cost, 7);           // gisteren: 9 - 2
  assert.strictEqual(s.daily[0].cost, null);            // geen meting die dag
});

test('minder dan 30 dagen geschiedenis: telt vanaf de eerste meting', () => {
  const s = summarize({ [day(3)]: 5 }, 6.5, now);
  assert.strictEqual(s.full, false);
  assert.strictEqual(s.since, day(3));
  assert.strictEqual(s.last30, 1.5);
});

function fakeFetch(credits) {
  return async (url, opts) => {
    assert.match(opts.headers.Authorization, /^Bearer test-/);
    if (url.endsWith('/key')) return { ok: true, json: async () => ({ data: { label: 'x', usage: 12.5, usage_daily: 0.5, usage_weekly: 2, usage_monthly: 7, limit: 20, limit_remaining: 7.5 } }) };
    if (url.endsWith('/activity')) return { ok: true, json: async () => ({ data: [
      { date: day(1), model: 'deepseek/deepseek-chat', usage: 1.5, prompt_tokens: 1000, completion_tokens: 200, requests: 3 },
      { date: day(2), model: 'anthropic/claude', usage: 2, prompt_tokens: 500, completion_tokens: 100, requests: 1 },
    ] }) };
    if (url.endsWith('/credits')) return credits ? { ok: true, json: async () => ({ data: { total_credits: 50, total_usage: 12.5 } }) } : { ok: false, status: 403 };
    throw new Error('onverwacht ' + url);
  };
}
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'or-')), 'openrouter.json');

test('zonder management-sleutel: limiet van de sleutel, geen tegoed van het account', async () => {
  const file = tmp();
  const or = makeOpenRouter({ file, key: 'test-k', mgmtKey: '', fetchImpl: fakeFetch(false) });
  const s = await or.refresh(now);
  assert.strictEqual(s.credits, null);
  assert.strictEqual(s.limitLeft, 7.5);
  assert.strictEqual(s.month, 7);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8'))[day(0)], 12.5);
  assert.ok(!JSON.stringify(s).includes('test-k'), 'de sleutel komt niet in de toestand');
});

test('met management-sleutel: tegoed over van het account', async () => {
  const or = makeOpenRouter({ file: tmp(), key: 'test-k', mgmtKey: 'test-m', fetchImpl: fakeFetch(true) });
  const s = await or.refresh(now);
  assert.deepStrictEqual(s.credits, { total: 50, used: 12.5, left: 37.5 });
  assert.strictEqual(s.last30, 4);          // 1.5 + 2 + vandaag 0.5
  assert.strictEqual(s.tokens30, 1800);
  assert.strictEqual(s.topModel, 'anthropic/claude');
});

test('activity: per dag, vandaag uit /key', () => {
  const a = fromActivity([{ date: day(3), usage: 1, prompt_tokens: 10, completion_tokens: 5 }], 0.25, now);
  assert.strictEqual(a.daily.length, 30);
  assert.strictEqual(a.daily.at(-1).cost, 0.25);
  assert.strictEqual(a.daily.at(-4).tokens, 15);
});

test('sleutel uit het dashboard: bewaard op de server, leeg houdt hem, "-" haalt hem weg', async () => {
  const file = tmp(), keyFile = file.replace('openrouter.json', 'keys.json');
  const or = makeOpenRouter({ file, keyFile, fetchImpl: fakeFetch(false) });
  const before = process.env.OPENROUTER_API_KEY; delete process.env.OPENROUTER_API_KEY;
  try {
    assert.strictEqual((await or.refresh(now)).configured, false);
    assert.strictEqual((await or.setKeys({ key: 'test-k' })).configured, true);
    assert.strictEqual((await or.setKeys({ key: '' })).configured, true);
    assert.strictEqual(JSON.parse(fs.readFileSync(keyFile, 'utf8')).key, 'test-k');
    assert.strictEqual((await or.setKeys({ key: '-' })).configured, false);
  } finally { if (before !== undefined) process.env.OPENROUTER_API_KEY = before; }
});

test('zonder sleutel: bord zegt "niet ingesteld" en belt niet naar OpenRouter', async () => {
  const or = makeOpenRouter({ file: tmp(), key: '', mgmtKey: '', fetchImpl: () => { throw new Error('mag niet'); } });
  assert.strictEqual((await or.refresh(now)).configured, false);
});
