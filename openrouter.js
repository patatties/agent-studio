// OpenRouter-statusbord: kosten van de laatste 30 dagen en het tegoed dat over is.
// De sleutel komt uit de omgeving (OPENROUTER_API_KEY) of uit het dashboard, en gaat nooit terug naar de browser.
//
// OpenRouter geeft met een gewone sleutel (GET /api/v1/key) het totale verbruik en dat van
// vandaag, deze week en deze maand (UTC). Een echt venster van 30 dagen bestaat daar niet, dus
// bewaren we elke dag het totaal en rekenen we zelf terug. Het tegoed (GET /api/v1/credits) mag
// en de tokens per dag (GET /api/v1/activity) mag alleen een management-sleutel opvragen; zonder die
// tonen we de limiet van de sleutel als die er is.
const fs = require('fs');

const API = 'https://openrouter.ai/api/v1';
const DAY = 864e5;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

// Puur: verbruik van de laatste 30 dagen en per dag, uit de bewaarde dagtotalen.
// history: { 'YYYY-MM-DD': totaal verbruik aan het eind van (of laatst gezien op) die dag }
function summarize(history, usage, now = Date.now()) {
  const days = Object.keys(history).sort();
  const from = dayOf(now - 30 * DAY);
  // Het totaal op of vlak vóór de dag van 30 dagen terug is het beginpunt.
  let base = null, since = null;
  for (const d of days) if (d <= from) { base = history[d]; since = d; }
  const full = base != null;
  if (!full && days.length) { base = history[days[0]]; since = days[0]; }
  const last30 = base != null && usage != null ? Math.max(0, usage - base) : null;
  // Kosten per dag: verschil met de vorige bekende dag, de laatste 30 dagen.
  const daily = [];
  for (let i = 29; i >= 0; i--) {
    const d = dayOf(now - i * DAY);
    const prev = days.filter((x) => x < d).pop();
    const cur = d === dayOf(now) ? usage : history[d];
    daily.push({ day: d, cost: cur != null && prev != null ? Math.max(0, cur - history[prev]) : null });
  }
  return { last30, full, since, daily };
}

// Puur: kosten en tokens van de laatste 30 dagen uit /api/v1/activity (alleen met een management-sleutel).
// Die geeft de laatste 30 afgeronde UTC-dagen per model; vandaag komt uit /key (usage_daily).
function fromActivity(rows, todayCost, now = Date.now()) {
  const byDay = new Map(), byModel = new Map();
  let cost = 0, tokens = 0, requests = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    const c = num(r.usage) || 0, t = (num(r.prompt_tokens) || 0) + (num(r.completion_tokens) || 0);
    cost += c; tokens += t; requests += num(r.requests) || 0;
    const d = byDay.get(r.date) || { cost: 0, tokens: 0 };
    d.cost += c; d.tokens += t; byDay.set(r.date, d);
    if (r.model) byModel.set(r.model, (byModel.get(r.model) || 0) + c);
  }
  const daily = [];
  for (let i = 29; i >= 0; i--) {
    const day = dayOf(now - i * DAY);
    const d = byDay.get(day);
    daily.push({ day, cost: i === 0 ? todayCost : d ? d.cost : 0, tokens: d ? d.tokens : null });
  }
  const top = [...byModel].sort((x, y) => y[1] - x[1])[0];
  return { last30: cost + (todayCost || 0), tokens30: tokens, requests30: requests, daily, topModel: top ? top[0] : null };
}

// De sleutels komen uit de omgeving, of uit het dashboard (bewaard in keyFile naast de data, nooit terug naar de browser).
function makeOpenRouter({ file, keyFile, key, mgmtKey, fetchImpl = globalThis.fetch, onChange = () => {} } = {}) {
  let history = {};
  try { history = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* nog niets */ }
  let saved = {};
  try { saved = keyFile ? JSON.parse(fs.readFileSync(keyFile, 'utf8')) || {} : {}; } catch { /* nog niets */ }
  const keys = () => ({
    key: key !== undefined ? key : (process.env.OPENROUTER_API_KEY || saved.key || ''),
    mgmt: mgmtKey !== undefined ? mgmtKey : (process.env.OPENROUTER_MANAGEMENT_KEY || saved.mgmt || ''),
  });
  const from = () => ({ env: !!process.env.OPENROUTER_API_KEY });
  let state = null, timer = null;

  async function get(pathname, k) {
    const r = await fetchImpl(API + pathname, { headers: { Authorization: `Bearer ${k}` }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) { const e = new Error(`OpenRouter ${pathname}: HTTP ${r.status}`); e.status = r.status; throw e; }
    return ((await r.json()) || {}).data;
  }

  async function refresh(now = Date.now()) {
    const { key: k1, mgmt } = keys();
    if (!k1 && !mgmt) { state = { configured: false, ...from() }; onChange(state); return state; }
    try {
      // Een management-sleutel kan zelf geen /key opvragen voor verbruik; dan rekenen we alles uit /activity.
      const k = k1 ? (await get('/key', k1)) || {} : {};
      const usage = num(k.usage);
      let credits = null, act = null, mgmtError = null;
      if (mgmt || k1) {
        try {
          const c = (await get('/credits', mgmt || k1)) || {};
          if (num(c.total_credits) != null) credits = { total: num(c.total_credits), used: num(c.total_usage), left: num(c.total_credits) - (num(c.total_usage) || 0) };
        } catch (e) { if (mgmt) mgmtError = e.status === 401 || e.status === 403 ? 'Management-sleutel geweigerd.' : e.message; }
      }
      if (mgmt) {
        try { act = fromActivity(await get('/activity', mgmt), num(k.usage_daily), now); } catch (e) { mgmtError = mgmtError || (e.status === 401 || e.status === 403 ? 'Management-sleutel geweigerd.' : e.message); }
      }
      if (usage != null) {
        history[dayOf(now)] = usage;
        const old = dayOf(now - 60 * DAY);
        for (const d of Object.keys(history)) if (d < old) delete history[d];
        try { fs.writeFileSync(file, JSON.stringify(history)); } catch { /* niets */ }
      }
      const s = summarize(history, usage, now);
      state = {
        configured: true, ...from(), hasMgmt: !!mgmt, at: now, label: k.label || '', usage,
        today: num(k.usage_daily), week: num(k.usage_weekly), month: num(k.usage_monthly),
        last30: act ? act.last30 : s.last30, full30: act ? true : s.full, since: s.since, daily: act ? act.daily : s.daily,
        tokens30: act ? act.tokens30 : null, requests30: act ? act.requests30 : null, topModel: act ? act.topModel : null,
        credits,
        limit: num(k.limit), limitLeft: num(k.limit_remaining), limitReset: k.limit_reset || null,
        free: !!k.is_free_tier, error: mgmtError,
      };
    } catch (e) {
      state = { ...(state || {}), configured: true, ...from(), at: now, error: e.status === 401 ? 'Sleutel geweigerd (401): controleer je OpenRouter-sleutel.' : `Niet bereikbaar: ${e.message}` };
    }
    onChange(state);
    return state;
  }

  function start(every = 5 * 60000) {
    refresh();
    if (!timer) timer = setInterval(refresh, every).unref();
  }

  // Vanuit het dashboard: lege waarde laat de bestaande sleutel staan, "-" haalt hem weg.
  function setKeys(body) {
    const pick = (v, old) => (v === '-' ? '' : typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : old || '');
    saved = { key: pick(body && body.key, saved.key), mgmt: pick(body && body.mgmt, saved.mgmt) };
    if (keyFile) try { fs.writeFileSync(keyFile, JSON.stringify(saved), { mode: 0o600 }); } catch { /* niets */ }
    return refresh();
  }

  return { refresh, start, setKeys, get state() { return state; } };
}

module.exports = { makeOpenRouter, summarize, fromActivity };
