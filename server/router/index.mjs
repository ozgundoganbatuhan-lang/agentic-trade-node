// Publisher-funded LLM router (spec section 4, "Default inference"), OpenAI-compatible on the
// wire because that is what the browser runtime speaks:
//   POST <base>/chat/completions  (stream: true)  ->  SSE chunks
//   GET  <base>/models
// Inference: Anthropic (claude-haiku-5-5) when a server-side key is configured, otherwise the
// rule-based model. In live mode, hops that leave the model nothing to decide are answered by
// code under the model id atn-code-route-v1 (see codeRouteStep in deterministic.mjs). If the Anthropic call fails in "auto" mode, the rule-based model answers
// that step under its own model id (atn-deterministic-v1-fallback), so the page can say so:
// a fallback is never presented as an LLM answer. The browser never sends or sees a key.
//
// Limits: the per-IP and per-day counters below live in this process's memory. On a serverless
// host every cold start resets them, so they only slow down casual abuse. The real ceiling on
// what the publisher can be charged is the spend limit set on the API key's workspace in the
// provider console; set one before deploying with a key. ATN_MAX_LIVE_CALLS with ATN_CALL_LOG
// adds a hard cap that survives restarts wherever the log file's disk does (local runs, a VM).
import { appendFileSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { anthropicStep, ANTHROPIC_MODEL } from './anthropic.mjs';
import { codeRouteStep, CODE_ROUTE_MODEL, deterministicStep, DETERMINISTIC_MODEL } from './deterministic.mjs';

export { CODE_ROUTE_MODEL };

/** Model id of a rule-based answer given because the configured LLM failed or was capped. */
export const FALLBACK_MODEL = `${DETERMINISTIC_MODEL}-fallback`;

const LIMITS = {
  maxBodyBytes: 400_000,
  perIpWindowMs: 10 * 60_000,
  perIpMax: 120,
  dailyMax: 3000,
};
const hits = new Map();
let day = new Date().toISOString().slice(0, 10);
let dayCount = 0;

export function resolveKey(env = process.env) {
  if (env.ANTHROPIC_API_KEY) return env.ANTHROPIC_API_KEY.trim();
  // Local development only: the key file the project owner keeps outside the repo.
  if (env.ATN_ALLOW_KEY_FILE !== '0' && !env.VERCEL) {
    const file = env.ATN_ANTHROPIC_KEY_FILE || `${homedir()}/.config/anthropic/key`;
    try { return readFileSync(file, 'utf8').trim() || null; } catch { return null; }
  }
  return null;
}

let publishedMode;
/** The mode this bundle was built for (written by scripts/build.mjs next to this file), or null. */
function builtMode() {
  if (publishedMode === undefined) {
    try { publishedMode = JSON.parse(readFileSync(new URL('./published-mode.json', import.meta.url), 'utf8')).mode || null; } catch { publishedMode = null; }
  }
  return publishedMode;
}

/**
 * auto | anthropic | deterministic. ATN_LLM_MODE wins. Without it, a bundle whose manifest was
 * published as mock (rule-based) stays rule-based even if a key appears later, so the router
 * never contradicts the manifest it is published with.
 */
export function routerMode(env = process.env) {
  const m = (env.ATN_LLM_MODE || '').toLowerCase();
  if (['auto', 'anthropic', 'deterministic'].includes(m)) return m;
  return env.ATN_IGNORE_BUILT_MODE !== '1' && builtMode() === 'deterministic' ? 'deterministic' : 'auto';
}

/** True when requests that name no model are answered by the LLM. */
export function servesLlm(env = process.env) {
  return !!resolveKey(env) && routerMode(env) !== 'deterministic';
}

/** Optional hard cap on live LLM calls, counted in the ATN_CALL_LOG file (one JSON line per call). */
function liveCallsLeft(env) {
  const max = Number(env.ATN_MAX_LIVE_CALLS);
  if (!Number.isFinite(max) || max <= 0 || !env.ATN_CALL_LOG) return Infinity;
  let used = 0;
  try { used = readFileSync(env.ATN_CALL_LOG, 'utf8').split('\n').filter((l) => l.includes('"route":"anthropic"')).length; } catch { /* no log yet */ }
  return max - used;
}

function recordCall(env, entry) {
  if (!env.ATN_CALL_LOG) return;
  try { appendFileSync(env.ATN_CALL_LOG, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`); } catch { /* the log is optional */ }
}

function limited(ip) {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; dayCount = 0; }
  if (++dayCount > LIMITS.dailyMax) return 'Today\'s free allowance on this site is used up. To keep going, add your own key in ⚙ AI model settings.';
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < LIMITS.perIpWindowMs);
  list.push(now);
  hits.set(ip, list);
  if (list.length > LIMITS.perIpMax) return 'Too many requests from your address. Wait a few minutes, or add your own key in ⚙ AI model settings.';
  return null;
}

function sse(step, { chunkSize = 48 } = {}) {
  const id = `chatcmpl-${Math.random().toString(36).slice(2, 12)}`;
  const base = { id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: step.model };
  const frames = [];
  const frame = (delta, finish = null) => frames.push(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  frame({ role: 'assistant' });
  const text = step.content || '';
  for (let i = 0; i < text.length; i += chunkSize) frame({ content: text.slice(i, i + chunkSize) });
  (step.toolCalls || []).forEach((tc, index) => frame({ tool_calls: [{ index, id: tc.id, type: 'function', function: { name: tc.function.name, arguments: tc.function.arguments } }] }));
  frame({}, step.finishReason || 'stop');
  if (step.usage) frames.push(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: step.usage.input_tokens, completion_tokens: step.usage.output_tokens } })}\n\n`);
  frames.push('data: [DONE]\n\n');
  return frames;
}

/**
 * Framework-free handler.
 * @returns {{status:number, headers:object, body:string|string[]}}
 */
export async function handleLlm({ method, path, bodyText, ip = 'unknown', env = process.env, log = () => {}, anthropic = anthropicStep }) {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  };
  if (method === 'OPTIONS') return { status: 204, headers: cors, body: '' };
  const key = resolveKey(env);
  const mode = routerMode(env);
  if (method === 'GET' && /\/models\/?$/.test(path)) {
    const live = servesLlm(env);
    const data = [{ id: DETERMINISTIC_MODEL, object: 'model', owned_by: 'agentic-trade-node' }];
    if (live) data.unshift({ id: ANTHROPIC_MODEL, object: 'model', owned_by: 'anthropic' });
    else data.unshift({ id: ANTHROPIC_MODEL, object: 'model', owned_by: `agentic-trade-node (served by the deterministic fallback: ${key ? 'ATN_LLM_MODE=deterministic' : 'no server key'})` });
    // `serving` names the model that actually answers requests that do not ask for one, so
    // the page can label the settings panel honestly before the first message.
    const serving = live ? ANTHROPIC_MODEL : DETERMINISTIC_MODEL;
    return { status: 200, headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify({ object: 'list', data, serving }) };
  }
  if (method !== 'POST' || !/\/chat\/completions\/?$/.test(path)) {
    return { status: 404, headers: { ...cors, 'Content-Type': 'text/plain' }, body: 'Not found' };
  }
  if ((bodyText || '').length > LIMITS.maxBodyBytes) return { status: 413, headers: { ...cors, 'Content-Type': 'text/plain' }, body: 'This conversation is too long for the free router. Start a new chat, or add your own key in ⚙ AI model settings.' };
  const over = limited(ip);
  if (over) return { status: 429, headers: { ...cors, 'Content-Type': 'text/plain' }, body: over };
  let body;
  try { body = JSON.parse(bodyText || '{}'); } catch { return { status: 400, headers: { ...cors, 'Content-Type': 'text/plain' }, body: 'Invalid JSON.' }; }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const tools = Array.isArray(body.tools) ? body.tools : [];

  let step = null;
  let route = 'deterministic';
  let fallback = null;
  const started = Date.now();
  const wantsDeterministic = mode === 'deterministic' || body.model === DETERMINISTIC_MODEL || !key;
  // Live mode only: hops that code already decides (an internal agent's single tool call, the
  // write-up of its result, an "unchanged" relay) are answered here without a model call and
  // labelled atn-code-route-v1. ATN_CODE_ROUTE=0 sends every step to the model again.
  const routed = !wantsDeterministic && env.ATN_CODE_ROUTE !== '0' ? codeRouteStep({ messages, tools }) : null;
  if (routed) {
    step = routed;
    route = 'code';
    recordCall(env, { route: 'code', hop: routed.hop, offered: tools.length, called: routed.toolCalls.length ? routed.toolCalls.map((t) => t.function.name).join(',') : 'answer' });
  } else if (!wantsDeterministic) {
    if (liveCallsLeft(env) <= 0) {
      fallback = 'live-call cap reached';
      log(`live LLM call cap reached (ATN_MAX_LIVE_CALLS=${env.ATN_MAX_LIVE_CALLS}); rule-based fallback answers`);
    } else {
      try {
        // Reserve the call before it is made, so a crash cannot hide a billed call from the cap.
        recordCall(env, { route: 'anthropic', phase: 'start', tools: tools.length });
        step = await anthropic({ messages, tools, apiKey: key });
        route = 'anthropic';
      } catch (err) {
        fallback = `provider error${err?.status ? ` ${err.status}` : ''}`;
        log(`anthropic error, falling back to rule-based model: ${err?.status || ''} ${String(err?.message || err).slice(0, 200)}`);
        recordCall(env, { route: 'error', ms: Date.now() - started, status: err?.status || null, error: String(err?.message || err).slice(0, 200) });
        if (mode === 'anthropic') return { status: 502, headers: { ...cors, 'Content-Type': 'text/plain' }, body: 'The AI provider failed. Try again, or add your own key in ⚙ AI model settings.' };
      }
    }
  }
  if (!step) {
    step = deterministicStep({ messages, tools });
    // Name a fallback as one, so the page never shows it as an LLM answer.
    if (fallback) step.model = FALLBACK_MODEL;
  }
  const ms = Date.now() - started;
  const called = step.toolCalls.length ? step.toolCalls.map((t) => t.function.name).join(',') : 'answer';
  log(`${route} ${step.model} ${ms}ms tools=${tools.length} -> ${called}${fallback ? ` [fallback: ${fallback}]` : ''}`);
  if (route === 'anthropic') recordCall(env, { route: 'anthropic-done', ms, model: step.model, offered: tools.length, called, usage: step.usage || null });
  return {
    status: 200,
    headers: {
      ...cors,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Nsdeploy-LLM-Route': route,
      'X-ATN-Model': step.model,
      ...(fallback ? { 'X-ATN-Fallback': fallback } : {}),
      'Access-Control-Expose-Headers': 'X-Nsdeploy-LLM-Route, X-ATN-Model, X-ATN-Fallback',
    },
    body: sse(step),
  };
}

/** Adapter for Node http and Vercel Node functions: (req, res). */
export async function nodeHandler(req, res, { env = process.env, log = () => {} } = {}) {
  let bodyText = '';
  if (req.method === 'POST') {
    if (typeof req.body === 'string') bodyText = req.body;
    else if (req.body && typeof req.body === 'object') bodyText = JSON.stringify(req.body);
    else for await (const chunk of req) bodyText += chunk;
  }
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
  const u = new URL(req.url, 'http://x');
  // Hosts that rewrite /api/llm/v1/<route> to one function pass the route as ?route=.
  const path = u.searchParams.get('route') ? `/v1/${u.searchParams.get('route')}` : u.pathname;
  const out = await handleLlm({ method: req.method, path, bodyText, ip, env, log });
  res.writeHead(out.status, out.headers);
  if (Array.isArray(out.body)) for (const f of out.body) res.write(f);
  else res.write(out.body || '');
  res.end();
}
