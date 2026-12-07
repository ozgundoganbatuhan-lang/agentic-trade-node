// Optional wording for negotiation messages. The signed terms are decided by negotiation.js;
// this layer only writes the human-readable note that travels next to them (an A2A text part,
// never part of the signature).
//
// Default: a fixed template, no model, no key, no cost.
// Opt-in: an LLM client (Anthropic Messages API shape) behind a flag. Its text is used only if
// every amount in it is one of the message's own figures; otherwise the template is used.
// Responses are cached by prompt hash, so a repeated message never pays twice.
import { sha256Hex } from './evidence.js';
import { eur } from './negotiation.js';

const ACT_TEXT = {
  cfp: 'requests a quotation',
  offer: 'offers',
  counter: 'counters at',
  accept: 'accepts',
  reject: 'declines',
  withdraw: 'withdraws',
};

/** Deterministic wording. */
export function templatePhrase(payload, { fromName = 'The sender' } = {}) {
  const t = payload.terms || {};
  const price = t.priceEurPerTonne != null ? ` ${eur(t.priceEurPerTonne)}/t` : '';
  const goods = t.tonnes ? ` for ${t.tonnes} t ${t.product || ''}${t.incoterm ? `, ${t.incoterm}` : ''}`.replace(/\s+/g, ' ').trimEnd() : '';
  const why = payload.reason ? ` ${payload.reason}` : '';
  return `${fromName} ${ACT_TEXT[payload.act] || payload.act}${price}${goods}.${why}`.replace(/\s+\./g, '.');
}

/** Amounts in a text, as numbers ("€529.00", "529 EUR", "€1,250"). */
export function amountsIn(text) {
  const out = [];
  const re = /(?:€\s?|EUR\s?)(\d{1,3}(?:[,.]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)|(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s?(?:€|EUR|euros?)/gi;
  for (const m of String(text).matchAll(re)) {
    const raw = (m[1] || m[2]).replace(/,(?=\d{3}\b)/g, '');
    out.push(Number(raw.replace(',', '.')));
  }
  return out;
}

/**
 * @param {object} opts
 * @param {boolean} [opts.enabled]   the flag (ATN_PHRASING=llm); off by default
 * @param {{messages:{create:Function}}} [opts.client]  Anthropic-SDK-shaped client; injected so tests use a mock
 * @param {Map|object} [opts.cache]  prompt hash -> text; pass a persisted object to reuse responses
 * @param {string} [opts.model]
 * @param {Function} [opts.onStore]  called after a new wording is cached (to persist it)
 */
export function createPhraser({ enabled = false, client = null, cache = new Map(), model = 'claude-haiku-5-5', onStore } = {}) {
  const get = (k) => (cache instanceof Map ? cache.get(k) : cache[k]);
  const set = (k, v) => { if (cache instanceof Map) cache.set(k, v); else cache[k] = v; };
  return async function phrase(payload, ctx = {}) {
    const fallback = templatePhrase(payload, ctx);
    if (!enabled || !client) return { text: fallback, source: 'template' };
    const prompt = `Rewrite as one short, courteous B2B sentence from ${ctx.fromName || 'the sender'}. Keep every figure exactly; add no new figures, dates or promises.\n\n${fallback}`;
    const key = await sha256Hex(`${model}\n${prompt}`);
    let text = get(key);
    let source = 'cache';
    if (!text) {
      try {
        const r = await client.messages.create({ model, max_tokens: 120, messages: [{ role: 'user', content: prompt }] });
        text = (r?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
        source = 'llm';
      } catch {
        return { text: fallback, source: 'template-after-error' };
      }
    }
    // Guard: the wording may not change or add an amount.
    const allowed = new Set(amountsIn(fallback));
    const found = amountsIn(text);
    const priceKept = payload.terms?.priceEurPerTonne == null || found.includes(Number(payload.terms.priceEurPerTonne));
    if (!text || !priceKept || found.some((n) => !allowed.has(n))) return { text: fallback, source: 'template-guard' };
    if (source === 'llm') { set(key, text); onStore?.(key, text); }
    return { text, source };
  };
}
