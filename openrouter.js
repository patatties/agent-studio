// OpenRouter-statusbord: kosten van de laatste 30 dagen en het tegoed dat over is.
// De sleutel komt alleen uit de omgeving (OPENROUTER_API_KEY) en gaat nooit naar de browser.
//
// OpenRouter geeft met een gewone sleutel (GET /api/v1/key) het totale verbruik en dat van
// vandaag, deze week en deze maand (UTC). Een echt venster van 30 dagen bestaat daar niet, dus
// bewaren we elke dag het totaal en rekenen we zelf terug. Het tegoed (GET /api/v1/credits) mag
// alleen een management-sleutel opvragen; zonder die tonen we de limiet van de sleutel als die er is.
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

function makeOpenRouter({ file, key = process.env.OPENROUTER_API_KEY, mgmtKey = process.env.OPENROUTER_MANAGEMENT_KEY, fetchImpl = globalThis.fetch, onChange = () => {} } = {}) {
  let history = {};
  try { history = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* nog niets */ }
  let state = null;

  async function get(pathname, k) {
    const r = await fetchImpl(API + pathname, { headers: { Authorization: `Bearer ${k}` }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) { const e = new Error(`OpenRouter ${pathname}: HTTP ${r.status}`); e.status = r.status; throw e; }
    return ((await r.json()) || {}).data || {};
  }

  async function refresh(now = Date.now()) {
    if (!key) return null;
    try {
      const k = await get('/key', key);
      const usage = num(k.usage);
      let credits = null;
      try {
        const c = await get('/credits', mgmtKey || key);
        if (num(c.total_credits) != null) credits = { total: num(c.total_credits), used: num(c.total_usage), left: num(c.total_credits) - (num(c.total_usage) || 0) };
      } catch { /* alleen met een management-sleutel */ }
      if (usage != null) {
        history[dayOf(now)] = usage;
        const old = dayOf(now - 60 * DAY);
        for (const d of Object.keys(history)) if (d < old) delete history[d];
        try { fs.writeFileSync(file, JSON.stringify(history)); } catch { /* niets */ }
      }
      const s = summarize(history, usage, now);
      state = {
        at: now, label: k.label || '', usage,
        today: num(k.usage_daily), week: num(k.usage_weekly), month: num(k.usage_monthly),
        last30: s.last30, full30: s.full, since: s.since, daily: s.daily,
        credits,
        limit: num(k.limit), limitLeft: num(k.limit_remaining), limitReset: k.limit_reset || null,
        free: !!k.is_free_tier, error: null,
      };
    } catch (e) {
      state = { ...(state || {}), at: now, error: e.status === 401 ? 'Sleutel geweigerd (401): controleer OPENROUTER_API_KEY.' : `Niet bereikbaar: ${e.message}` };
    }
    onChange(state);
    return state;
  }

  function start(every = 5 * 60000) {
    if (!key) return;
    refresh();
    setInterval(refresh, every).unref();
  }

  return { refresh, start, get state() { return state; }, enabled: !!key };
}

module.exports = { makeOpenRouter, summarize };
