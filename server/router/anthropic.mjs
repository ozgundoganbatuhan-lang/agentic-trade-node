// Translates the browser runtime's OpenAI-style chat request into one Anthropic Messages API
// call (official @anthropic-ai/sdk) and back. The browser never sees the publisher key.
import Anthropic from '@anthropic-ai/sdk';

export const ANTHROPIC_MODEL = 'claude-haiku-5-5';

const TOOL_NOTE = 'When you use a tool, you may say a brief sentence first. If no tool can express what the user asked for, say so instead of guessing. Do not include internal or system XML tags in your response.';

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('');
  return content == null ? '' : JSON.stringify(content);
}

function parseArgs(s) {
  try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

/** OpenAI chat messages -> {system, messages} for the Messages API. */
export function toAnthropic(messages = []) {
  const system = [];
  const out = [];
  const push = (role, blocks) => {
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: [...blocks] });
  };
  for (const m of messages) {
    if (!m) continue;
    if (m.role === 'system' || m.role === 'developer') { system.push(textOf(m.content)); continue; }
    if (m.role === 'user') { const t = textOf(m.content); if (t) push('user', [{ type: 'text', text: t }]); continue; }
    if (m.role === 'assistant') {
      const blocks = [];
      const t = textOf(m.content);
      if (t.trim()) blocks.push({ type: 'text', text: t });
      for (const tc of m.tool_calls || []) blocks.push({ type: 'tool_use', id: tc.id, name: tc.function?.name, input: parseArgs(tc.function?.arguments) });
      if (blocks.length) push('assistant', blocks);
      continue;
    }
    if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: textOf(m.content) || '(empty)' }]);
    }
  }
  if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', content: [{ type: 'text', text: '(start)' }] });
  return { system: [...system, TOOL_NOTE].join('\n\n'), messages: out };
}

export function toolsToAnthropic(tools = []) {
  return (tools || []).filter((t) => t?.function?.name).map((t) => ({
    name: t.function.name.slice(0, 128),
    description: (t.function.description || '').slice(0, 4000),
    input_schema: t.function.parameters && t.function.parameters.type === 'object' ? t.function.parameters : { type: 'object', properties: {} },
  }));
}

let client = null;
function getClient(apiKey) {
  if (!client || client.apiKey !== apiKey) client = new Anthropic({ apiKey, maxRetries: 1, timeout: 45_000 });
  return client;
}

/**
 * One model step. Returns {content, toolCalls, finishReason, model, usage}.
 * Throws on API errors so the caller can fall back.
 */
export async function anthropicStep({ messages, tools, apiKey, maxTokens = 1500 }) {
  const { system, messages: msgs } = toAnthropic(messages);
  const params = {
    model: ANTHROPIC_MODEL,
    max_tokens: maxTokens,
    system,
    messages: msgs,
    // Haiku 5.5 runs adaptive thinking by default; this hop is a short tool-routing step,
    // so thinking is off (allowed at effort "high" or below) and effort is low.
    thinking: { type: 'disabled' },
    output_config: { effort: 'low' },
  };
  const t = toolsToAnthropic(tools);
  if (t.length) { params.tools = t; params.tool_choice = { type: 'auto' }; }
  const resp = await getClient(apiKey).messages.create(params);
  if (resp.stop_reason === 'refusal') {
    return { content: 'The model declined this request.', toolCalls: [], finishReason: 'stop', model: resp.model, usage: resp.usage };
  }
  let content = '';
  const toolCalls = [];
  for (const b of resp.content || []) {
    if (b.type === 'text') content += b.text;
    else if (b.type === 'tool_use') toolCalls.push({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } });
  }
  return { content, toolCalls, finishReason: toolCalls.length ? 'tool_calls' : 'stop', model: resp.model, usage: resp.usage };
}
