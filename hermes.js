// Hermes Agent (Nous Research) in het kantoor. Hermes stuurt met "outbound webhooks" zijn eigen
// gebeurtenissen naar /hermes (zie README). Hier worden die vertaald naar dezelfde vorm als de
// Claude Code-hooks, zodat een Hermes-agent (bijvoorbeeld met DeepSeek) net zo aan een bureau zit.
// Puur een vertaler: geen eigen toestand behalve welke sessie bij welke lead hoort.
const crypto = require('crypto');

const MAX = 1500;
const cut = (s, n = MAX) => (typeof s === 'string' ? s.slice(0, n) : s);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// Hermes-gereedschap → het Claude Code-gereedschap dat hetzelfde doet. Zo werken de labels, de
// tellers (wijzigingen, testrondes) en het takenbord meteen mee.
const TOOLS = {
  terminal: (i) => ['Bash', { command: cut(i.command), description: i.description }],
  execute_code: (i) => ['Bash', { command: cut(String(i.code || '').split('\n').find((l) => l.trim()) || 'python', 200), description: 'Draait een stukje code' }],
  read_file: (i) => ['Read', { file_path: i.path || i.file_path, offset: i.offset, limit: i.limit }],
  write_file: (i) => ['Write', { file_path: i.path || i.file_path, content: cut(i.content), _content_lines: String(i.content || '').split('\n').length }],
  patch: (i) => ['Edit', { file_path: i.path || i.file_path, old_string: cut(i.old_string, 300), new_string: cut(i.new_string, 300) }],
  search_files: (i) => [i.target === 'files' ? 'Glob' : 'Grep', { pattern: i.pattern || i.query, path: i.path }],
  web_search: (i) => ['WebSearch', { query: i.query }],
  web_extract: (i) => ['WebFetch', { url: [].concat(i.urls || i.url || [])[0] }],
  browser_navigate: (i) => ['WebFetch', { url: i.url }],
  todo: (i) => ['TodoWrite', { todos: [].concat(i.todos || []).map((t) => ({ content: t.content, activeForm: t.content, status: t.status === 'cancelled' ? 'completed' : t.status })) }],
  clarify: (i) => ['AskUserQuestion', { questions: [{ question: i.question }] }],
  skill_view: (i) => ['Skill', { skill: i.name }],
};
function tool(name, args) {
  const i = obj(args);
  const map = TOOLS[name];
  return map ? map(i) : [name || 'onbekend', i];
}

// Tokens en gedachte uit één modelantwoord, als transcriptregel in Claude Code-vorm.
function num(u, ...keys) { for (const k of keys) { const v = Number(u[k]); if (v > 0) return v; } return 0; }
function usageOf(raw) {
  let u = raw;
  if (typeof u === 'string') { // soms als tekst doorgegeven: haal de getallen eruit
    u = {};
    for (const m of raw.matchAll(/(\w+)\s*[=:]\s*(\d+)/g)) u[m[1]] = Number(m[2]);
  }
  u = obj(u);
  const input = num(u, 'input_tokens', 'prompt_tokens');
  const cached = num(u, 'cache_read_tokens', 'cache_read_input_tokens', 'prompt_cache_hit_tokens', 'cached_tokens');
  const output = num(u, 'output_tokens', 'completion_tokens');
  const total = num(u, 'total_tokens');
  // Bij OpenAI-achtige API's (zoals DeepSeek) zit de cache al in prompt_tokens.
  const fresh = Math.max(0, input - (u.prompt_tokens ? cached : 0));
  return { input_tokens: fresh || (total && !output ? total : 0), output_tokens: output, cache_read_input_tokens: cached, cache_creation_input_tokens: 0 };
}
function textOf(m) {
  if (typeof m === 'string') return '';
  const o = obj(m);
  const c = o.content;
  const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && (b.text || b.content)) || '').join('\n') : '';
  return String(text || o.reasoning_content || o.reasoning || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

function makeHermes() {
  const children = new Map(); // sessie van een helper → { session, agent } van zijn lead
  const pend = new Map(); // per agent: transcriptregels voor het volgende event
  const stopped = new Set(); // agents die deze beurt al als klaar gemeld zijn
  const seen = new Set(); // delivery_id's: Hermes probeert een mislukte bezorging één keer opnieuw
  let last = '';

  function translate(p) {
    p = obj(p);
    if (p.delivery_id) {
      if (seen.has(p.delivery_id)) return [];
      seen.add(p.delivery_id);
      if (seen.size > 2000) seen.delete(seen.values().next().value);
    }
    const ev = p.hook_event_name, x = obj(p.extra);
    const profile = p.profile && p.profile !== 'default' ? `${p.profile}/` : '';
    const sid = (id) => (id ? `hermes:${profile}${id}` : '');
    let session = sid(p.session_id || x.session_key) || last || `hermes:${profile}cli`;
    let agentId = '';
    const kid = children.get(session);
    if (kid) { session = kid.session; agentId = kid.agent; }
    else last = session;
    const who = agentId ? `${session}:${agentId}` : session;
    const base = { session_id: session, cwd: p.cwd || '', ...(agentId ? { agent_id: agentId, agent_type: '' } : {}) };
    const meta = { model: x.model || x.response_model || '', provider: x.provider || '' };
    const out = [];
    const emit = (hook, extra = {}) => {
      const lines = pend.get(who) || [];
      out.push({ v: 5, engine: 'hermes', ...meta, hook: { ...base, ...hook }, transcript: lines, ...extra });
      // De gedachte blijft staan voor de volgende stappen van hetzelfde antwoord; tokens tellen maar één keer (zelfde id).
    };

    switch (ev) {
      case 'on_session_start': case 'on_session_open':
        if (!agentId) emit({ hook_event_name: 'SessionStart' });
        break;
      case 'pre_llm_call':
        if (agentId) break; // een helper krijgt zijn klus al bij subagent_start
        stopped.delete(who); pend.delete(who);
        emit({ hook_event_name: 'UserPromptSubmit', prompt: cut(String(x.user_message || ''), 4000) }, { first: x.is_first_turn ? cut(String(x.user_message || '')) : undefined });
        break;
      case 'post_api_request': {
        const u = usageOf(x.usage);
        const text = textOf(x.assistant_message) || textOf(x.response);
        const id = `hermes-${x.api_request_id || p.delivery_id || crypto.randomUUID()}`;
        const row = { type: 'assistant', message: { id, content: text ? [{ type: 'text', text: cut(text, 4000) }] : [], usage: u } };
        pend.set(who, [JSON.stringify(row)]);
        // Geen eigen event: de tokens en de gedachte gaan mee met de volgende stap.
        out.push({ v: 5, engine: 'hermes', ...meta, hook: { ...base, hook_event_name: 'HermesUsage' }, transcript: [JSON.stringify(row)], quiet: true });
        break;
      }
      case 'pre_tool_call': {
        if (p.tool_name === 'delegate_task') break; // de helpers verschijnen bij subagent_start
        const [name, input] = tool(p.tool_name, p.tool_input);
        emit({ hook_event_name: 'PreToolUse', tool_name: name, tool_input: input, tool_use_id: x.tool_call_id || '' });
        break;
      }
      case 'post_tool_call': {
        if (p.tool_name === 'delegate_task') break;
        const [name, input] = tool(p.tool_name, p.tool_input);
        const failed = x.error_message || x.error_type || /error|fail/i.test(String(x.status || ''));
        if (failed) emit({ hook_event_name: 'PostToolUseFailure', tool_name: name, tool_input: input, error: cut(String(x.error_message || x.error_type || x.status), 400) });
        else emit({ hook_event_name: 'PostToolUse', tool_name: name, tool_input: input, tool_response: cut(typeof x.result === 'string' ? x.result : JSON.stringify(x.result || ''), 400) });
        break;
      }
      case 'on_human_input_request': {
        const q = cut(String(x.prompt || ''), 300);
        if (x.kind === 'clarify') emit({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: q }] } });
        else emit({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: x.kind === 'sudo' ? 'Hermes vraagt om je sudo-wachtwoord' : `Hermes vraagt toestemming${q ? ': ' + q : ''}` });
        break;
      }
      case 'on_human_input_resolved':
        emit({ hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion' });
        break;
      case 'post_llm_call':
        if (agentId || stopped.has(who)) break;
        stopped.add(who);
        emit({ hook_event_name: 'Stop', last_assistant_message: cut(String(x.assistant_response || ''), 2000) });
        break;
      case 'on_session_end':
        if (agentId) break;
        if (x.failed) { stopped.add(who); emit({ hook_event_name: 'StopFailure', error: errorKind(x), error_details: cut(String(x.failure_class || x.turn_exit_reason || ''), 200) }); }
        else if (x.interrupted) { stopped.add(who); emit({ hook_event_name: 'Interrupt' }); }
        else if (!stopped.has(who)) { stopped.add(who); emit({ hook_event_name: 'Stop', last_assistant_message: '' }); }
        break;
      case 'agent_loop_stopped':
        if (!agentId) emit({ hook_event_name: 'Interrupt' });
        break;
      case 'on_session_finalize': case 'on_session_delete':
        if (!agentId) { emit({ hook_event_name: 'SessionEnd' }); pend.delete(who); stopped.delete(who); }
        break;
      case 'subagent_start': {
        const child = sid(x.child_session_id) || `${session}:h${children.size}`;
        const agent = String(x.child_subagent_id || x.child_session_id || children.size);
        children.set(child, { session, agent });
        if (children.size > 500) children.delete(children.keys().next().value);
        const goal = cut(String(x.child_goal || ''), 800);
        // Eerst de lead die iemand inzet (zoals de Agent-tool bij Claude), dan de helper zelf.
        emit({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: '', description: cut(goal.split('\n')[0], 120), prompt: goal } });
        out.push({ v: 5, engine: 'hermes', ...meta, hook: { ...base, hook_event_name: 'SubagentStart', agent_id: agent, agent_type: '' }, transcript: [] });
        break;
      }
      case 'subagent_stop': {
        const child = sid(x.child_session_id);
        const k = children.get(child);
        const agent = k ? k.agent : String(x.child_subagent_id || x.child_session_id || '');
        if (!agent) break;
        out.push({ v: 5, engine: 'hermes', ...meta, hook: { ...base, session_id: k ? k.session : session, hook_event_name: 'SubagentStop', agent_id: agent, agent_type: '', last_assistant_message: cut(String(x.child_summary || ''), 1500) }, transcript: [] });
        break;
      }
    }
    return out;
  }
  return { translate };
}

// Welke fout? Dezelfde soorten als bij Claude, zodat het kantoor ze herkent.
function errorKind(x) {
  const t = `${x.failure_class || ''} ${x.turn_exit_reason || ''}`.toLowerCase();
  if (/rate|429|quota/.test(t)) return 'rate_limit';
  if (/auth|401|403|key/.test(t)) return 'authentication_failed';
  if (/billing|payment|402|balance|credit/.test(t)) return 'billing_error';
  if (/overload|5\d\d|server|timeout|unavailable/.test(t)) return 'server_error';
  if (/context|length|too.?long|max.?tokens/.test(t)) return 'max_output_tokens';
  if (/model/.test(t)) return 'model_not_found';
  return 'unknown';
}

// Klopt de handtekening? Hermes tekent met het geheim uit secret_env (HMAC-SHA256, zoals GitHub).
function signed(raw, header, secret) {
  if (!secret) return true;
  if (typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  const want = Buffer.from('sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex'));
  const got = Buffer.from(header);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

module.exports = { makeHermes, signed, usageOf };
