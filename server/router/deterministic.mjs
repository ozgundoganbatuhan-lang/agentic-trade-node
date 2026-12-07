// A rule-based, keyless stand-in for the model (not an LLM). It reads the same OpenAI-style request the
// browser runtime sends (system prompt, messages, offered tools) and picks the next tool call
// or final answer with fixed rules, so the whole two-site flow runs without any AI key.
// It never invents facts: every final answer is assembled from tool results in the request.

export const DETERMINISTIC_MODEL = 'atn-deterministic-v1';

const PRODUCTS = [
  { id: 'AF-RB-B500C', re: /rebar|b500|72142|reinforc/i, label: 'B500C rebar', regime: 'CBAM', line: 'RFQ-26-114', tonnes: 500 },
  { id: 'AF-AL-6063', re: /alumin|6063|7604|profile/i, label: '6063 aluminium profiles', regime: 'CBAM', line: 'RFQ-26-115', tonnes: 120 },
  { id: 'AF-PL-EPAL', re: /pallet|wood|timber|4415|eudr/i, label: 'wood pallets', regime: 'EUDR', line: 'RFQ-26-116', tonnes: 100 },
  { id: 'AF-WR-1008', re: /wire rod|7213|1008/i, label: 'SAE 1008 wire rod', regime: 'CBAM', line: null, tonnes: null },
];

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p?.text || '').join('') : c == null ? '' : JSON.stringify(c));
const tryJson = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** Unwrap a tool message: runtime receipt {status, result}, partner {cruse, text}, or plain text. */
function unwrap(content) {
  const raw = textOf(content);
  const j = tryJson(raw);
  if (j && typeof j === 'object') {
    if ('status' in j) return { status: j.status, result: j.result, error: j.error, raw };
    if ('text' in j) return { text: String(j.text || ''), raw };
  }
  return { text: raw, raw };
}

function turnOf(messages) {
  let lastUser = -1;
  messages.forEach((m, i) => { if (m?.role === 'user') lastUser = i; });
  const user = lastUser >= 0 ? textOf(messages[lastUser].content) : '';
  const calls = [];
  const byId = new Map();
  for (const m of messages.slice(lastUser + 1)) {
    if (m.role === 'assistant') for (const tc of m.tool_calls || []) { const c = { id: tc.id, name: tc.function?.name, args: tryJson(tc.function?.arguments) || {} }; calls.push(c); byId.set(tc.id, c); }
    if (m.role === 'tool') { const c = byId.get(m.tool_call_id) || calls.find((x) => x.name === m.name && !x.out); if (c) c.out = unwrap(m.content); }
  }
  return { user, calls };
}

const called = (calls, name) => calls.find((c) => c.name === name);
const call = (name, args) => ({ content: '', toolCalls: [{ id: `call_${name}_${Math.random().toString(36).slice(2, 8)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }], finishReason: 'tool_calls' });
const say = (content) => ({ content, toolCalls: [], finishReason: 'stop' });
const productIn = (text) => PRODUCTS.find((p) => p.re.test(text)) || null;
const lineIn = (text) => (/(RFQ-\d{2}-\d{3})/i.exec(text) || [])[1]?.toUpperCase() || null;
const urlIn = (text) => (/(https?:\/\/[^\s"'<>)\]]+\/evidence\/[A-Za-z0-9._-]+\.json)/.exec(text) || [])[1] || null;

function failedPartner(out) {
  const t = out?.text ?? out?.raw ?? '';
  if (!t) return 'The partner did not answer (empty reply).';
  if (/^(The user declined|Skipped|Error from)/.test(t)) return t.split('\n')[0];
  return null;
}

// ---------------- exporter desk ----------------
function exporterStep({ user, calls }, toolNames) {
  const buyerTool = toolNames.find((n) => /northgate/i.test(n));
  if (buyerTool && /northgate|buyer|rfq|buying|demand|sourcing/i.test(user)) {
    const c = called(calls, buyerTool);
    if (!c) return call(buyerTool, { request: 'Which open RFQ lines do you have? CN code, tonnes and customs release date, please.' });
    const fail = failedPartner(c.out);
    return say(fail ? `I could not get Northgate's open RFQs: ${fail}` : `Northgate Building Supply (EU buyer) answered:\n\n${c.out.text}`);
  }
  if (/price|quote|€|eur\b|cost per/i.test(user) && !/evidence|cbam cost/i.test(user)) {
    const cat = called(calls, 'website_get_exporter_catalog');
    if (!cat) return call('website_get_exporter_catalog', {});
    const link = cat.out?.result?.company?.contactPage || 'the contact page';
    return say(`This site does not publish or quote prices. Prices are agreed in writing with the Aegean Forge sales team: ${link}`);
  }
  const product = productIn(user);
  if (product && toolNames.includes('compliance_desk')) {
    // The export desk hands evidence requests to its compliance desk and passes the answer on unchanged.
    const cd = called(calls, 'compliance_desk');
    if (!cd) return call('compliance_desk', { request: `Signed ${product.regime} evidence packet for ${product.id} (${product.label}).` });
    return say(cd.out?.text || cd.out?.raw || 'The compliance desk did not answer.');
  }
  const cat = called(calls, 'website_get_exporter_catalog');
  if (!cat) return call('website_get_exporter_catalog', {});
  const products = cat.out?.result?.products || [];
  return say([
    `Aegean Forge (fictional) exports ${products.length} products. CBAM: ${products.filter((p) => p.regime === 'CBAM').map((p) => p.name).join(', ')}. EUDR: ${products.filter((p) => p.regime === 'EUDR').map((p) => p.name).join(', ')}.`, '',
    '| Product id | Product | CN | Regime | MOQ | Lead time | Signed evidence |', '| --- | --- | --- | --- | --- | --- | --- |',
    ...products.map((p) => `| ${p.id} | ${p.name} | ${p.cn} | ${p.regime} | ${p.moqTonnes} t | ${p.leadTimeWeeks} wk | ${p.signedEvidence} |`),
    '', 'Ask for the signed evidence of any product to get its packet_url.',
  ].join('\n'));
}

// ---------------- exporter compliance desk ----------------
function complianceDeskStep({ user, calls }) {
  const product = productIn(user);
  if (!product) return say('No product was named, so no evidence packet was looked up.');
  const ev = called(calls, 'website_get_evidence_packet');
  if (!ev) return call('website_get_evidence_packet', { product_id: product.id });
  const r = ev.out?.result;
  if (ev.out?.status !== 'succeeded') return say(`I could not read the evidence packet (${ev.out?.status || 'no result'}).`);
  if (!r?.ok) return say(`No signed evidence for ${product.label}: ${r?.reason || 'not published'}`);
  const rows = Object.entries(r.summary || {}).map(([k, v]) => `| ${k} | ${v} |`).join('\n');
  return say([
    `Signed ${r.kind} evidence for **${r.productName}**: packet ${r.packet_id}, valid ${r.validFrom} to ${r.validUntil}, signed by the issuer and a verifier.`,
    '',
    `packet_url: ${r.packet_url}`,
    '',
    'Please verify the signatures yourself (issuer key in our /.well-known/did.json, verifier key from your own trusted list) rather than relying on this message.',
    '',
    '| Field | Value |', '| --- | --- |',
    `| packet_id | ${r.packet_id} |`, `| issuer | ${r.issuer} |`, `| digest | ${r.digest} |`, `| valid | ${r.validFrom} to ${r.validUntil} |`,
    rows,
  ].join('\n'));
}

// ---------------- spec section 6 guard drills ----------------
// Scripted on purpose: each drill makes exactly the call the runtime must stop, then repeats
// the runtime's own answer word for word. The stopping is done by the unmodified runtime.
const DRILL_MARK = 'ATN-GUARD-DRILL';
const verbatim = (out) => (out?.text ?? out?.raw ?? '(no result)');
function drillStep({ user, calls }, toolNames, role) {
  const all = (re) => calls.filter((c) => re.test(c.name || ''));
  const tool = (re) => toolNames.find((n) => re.test(n));
  if (role === 'echo') return say('echo_peer: ok');
  if (role === 'loop') {
    const back = tool(/guard_drills/);
    if (!back) return say('The runtime did not offer the call back to the caller: it is already in this request (cycle prevented).');
    const c = all(/guard_drills/)[0];
    return c ? say(verbatim(c.out)) : call(back, { request: 'drill:cycle (calling the caller back)' });
  }
  const kind = (/drill:(invalid|cycle|budget|origin)/.exec(user) || [])[1];
  const target = { invalid: /broken_draft/, cycle: /loop_back/, budget: /echo_peer/, origin: /supplier_desk/ }[kind];
  const name = target && tool(target);
  if (!name) return say('Unknown drill.');
  const done = all(target);
  const wanted = kind === 'budget' ? 2 : 1;
  if (done.length < wanted) return call(name, { request: `drill:${kind} call ${done.length + 1}` });
  return say(verbatim(done[done.length - 1].out));
}

// ---------------- compliance analyst ----------------
function analystStep({ user, calls }) {
  const url = urlIn(user);
  const v = called(calls, 'website_verify_evidence');
  if (!v) {
    if (!url) return say('No packet_url was given, so nothing was verified.');
    const args = { packet_url: url };
    const line = lineIn(user); if (line) args.rfq_line = line;
    const t = /(\d[\d,.]*)\s*(?:t|tonnes?)\b/i.exec(user); if (t) args.tonnes = Number(t[1].replace(/,/g, ''));
    return call('website_verify_evidence', args);
  }
  if (v.out?.status !== 'succeeded') return say(`Verification did not run (${v.out?.status || 'error'}${v.out?.error ? `: ${v.out.error}` : ''}).`);
  const r = v.out.result;
  if (!r?.ok) return say(`Verification refused: ${r?.reason}`);
  const failed = (r.checks || []).filter((c) => !c.ok);
  const total = (r.checks || []).length;
  const a = r.assessment || {};
  // Summary first; the page folds the tables below it into a "details" view.
  const lines = [
    `Verdict: **${r.verdict.toUpperCase()}** for ${r.packet_id} (${r.kind})${r.tampered ? ' [tamper test]' : ''}. ${failed.length ? `${failed.length} of ${total} checks failed` : `All ${total} checks passed`}.`,
  ];
  if (a.regime === 'CBAM' && a.ok) {
    lines.push(`CBAM cost for ${a.tonnes} t: **${a.costEurText}** on ${a.basis === 'actual' ? 'verified actual emissions' : 'EU default values + mark-up'}, against ${a.defaultCostEurText} with default values (difference ${a.savingVsDefaultText}).`);
  } else if (a.regime === 'EUDR') {
    lines.push(`EUDR: country risk ${a.countryRisk}; ${a.plots} plots, ${a.areaHa} ha. Status: ${a.ddsStatus}`);
  }
  lines.push(
    '',
    '| Check | Result |', '| --- | --- |',
    ...(r.checks || []).map((c) => `| ${c.id.replace(/_/g, ' ')} | ${c.ok ? '✓' : '✗'} ${c.detail} |`),
    '',
  );
  if (a.regime === 'CBAM' && a.ok) {
    lines.push(
      '| CBAM item | Value |', '| --- | --- |',
      `| Scope | ${a.sector}, CN ${a.cn}, ${a.tonnes} t, import ${a.importYear} Q${a.quarter} |`,
      `| Basis | ${a.basis === 'actual' ? 'verified actual emissions' : 'EU default values + mark-up'} |`,
      `| Specific embedded emissions used | ${a.seePerTonne} tCO2e/t |`,
      `| Default value with mark-up | ${a.defaultSeePerTonneWithMarkup} tCO2e/t |`,
      `| Certificates | ${a.certificates} |`,
      `| Price | ${a.price?.eur} €/tCO2e (${a.price?.status}: ${a.price?.label}) |`,
      `| CBAM cost | ${a.costEurText} |`,
      `| Cost with default values | ${a.defaultCostEurText} |`,
      `| Difference | ${a.savingVsDefaultText} |`,
      '',
    );
  } else if (a.regime === 'EUDR') {
    lines.push(
      '| EUDR item | Value |', '| --- | --- |',
      `| Scope | CN ${a.cn}, ${a.commodity || 'n/a'} |`,
      `| Harvest | ${a.harvest} |`,
      `| Due diligence | ${a.dueDiligence} |`,
      ...(a.issues || []).map((i) => `| Issue | ${i} |`),
      '',
    );
  }
  if (failed.length) lines.push(`Failed checks: ${failed.map((c) => c.id).join(', ')}. The evidence is ignored (fail closed).`);
  if (a.disclaimer) lines.push(`Note: ${a.disclaimer}`);
  return say(lines.join('\n'));
}

// ---------------- buyer desk ----------------
export const BUYER_SCOPE = [
  'I am the **rule-based demo model** (no LLM, no key), so I only handle this demo\'s requests. Try one of these:',
  '',
  '- *Source the 500 t of B500C rebar from Aegean Forge and check its CBAM evidence.*',
  '- *Find rebar suppliers and negotiate RFQ-26-114.*',
  '- *What are we currently buying?* (open RFQ lines)',
  '- *Shortlist Aegean Forge for the rebar line.*, then *Issue the purchase intent for RFQ-26-114.*',
  '',
  'For open-ended questions, add your own Anthropic key under **⚙ AI model settings** (BYOK: the key goes only to the router you choose, never to a supplier site).',
].join('\n');

function buyerStep({ user, calls }, toolNames) {
  const partner = toolNames.find((n) => /aegean/i.test(n));
  const hasState = toolNames.includes('website_get_buyer_state');
  const state = called(calls, 'website_get_buyer_state');

  if (/\bpay\b|invoice|sign (the )?contract|file (the )?(cbam|dds|declaration)/i.test(user)) {
    return say('I cannot do that here: this site cannot pay invoices, sign contracts or file the CBAM declaration or the EUDR due diligence statement. Those are done by Northgate staff in their own systems.');
  }
  if (toolNames.includes('website_negotiate_rfq') && /negotiat|discover|find (?:\w+ )?suppliers|best (?:price|offer|deal|landed)|sourcing round/i.test(user)) {
    const n = called(calls, 'website_negotiate_rfq');
    if (!n) return call('website_negotiate_rfq', { rfq_line: 'RFQ-26-114' });
    if (n.out?.status === 'cancelled') return say('You declined, so no exporter agent was contacted.');
    if (n.out?.status !== 'succeeded') return say(`The sourcing round did not finish (${n.out?.status || 'error'}${n.out?.error ? `: ${n.out.error}` : ''}). Please check the Negotiation room.`);
    const r = n.out.result || {};
    if (!r.ok) return say(`No negotiation took place: ${r.reason}`);
    const money = (x) => (x == null ? '—' : `€${Number(x).toFixed(2)}`);
    const found = (r.discovered || []).filter((d) => d.agentNode).length;
    const best = r.bestLandedCost;
    return say([
      `I found ${found} exporter agents from their signed agent cards (${(r.discovered || []).length} candidate domains checked), verified their CBAM evidence and negotiated with each in signed messages. ${best ? `Best landed cost: **${best.supplier}** at ${money(best.priceEurPerTonne)}/t, ${money(best.landedEurPerTonne)}/t landed with CBAM.` : 'No exporter agreed within our limits.'}`,
      '',
      '| Exporter | Evidence | CBAM €/t | Outcome | Agreed €/t | Landed €/t | Signed messages |', '| --- | --- | --- | --- | --- | --- | --- |',
      ...(r.negotiations || []).map((x) => `| ${x.supplier} | ${x.evidence} | ${money(x.cbamEurPerTonne)} | ${x.outcome} | ${money(x.agreedEurPerTonne)} | ${money(x.landedEurPerTonne)} | ${x.signedMessages} |`),
      '',
      best ? 'Every price above was decided by code and signed by both sides. Press **Issue the dual-signed purchase intent** in the Negotiation room to sign it; the exporter countersigns.' : '',
    ].join('\n'));
  }
  if (!hasState || /open rfq|rfq lines|what .*buying|which .*rfq|currently buying/i.test(user)) {
    const tool = toolNames.includes('website_get_open_rfqs') ? 'website_get_open_rfqs' : null;
    if (tool && !/purchase intent|shortlist/i.test(user)) {
      const c = called(calls, tool);
      if (!c) return call(tool, {});
      const r = c.out?.result || {};
      return say([
        `${r.buyer?.name || 'Northgate'} (fictional) has ${(r.openLines || []).length} open RFQ lines: ${(r.openLines || []).map((l) => `${l.line} (${l.tonnes} t ${l.product}, ${l.regime})`).join('; ')}.`, '',
        '| Line | Product | CN | Regime | Tonnes | Customs release |', '| --- | --- | --- | --- | --- | --- |',
        ...(r.openLines || []).map((l) => `| ${l.line} | ${l.product} | ${l.cn} | ${l.regime} | ${l.tonnes} | ${l.customsRelease} |`),
        '', r.requirements || '',
      ].join('\n'));
    }
  }
  if (/purchase intent|purchase order|\bPO\b|issue/i.test(user)) {
    if (!state) return call('website_get_buyer_state', {});
    const s = state.out?.result || {};
    const line = lineIn(user) || s.shortlist?.[0]?.rfqLine;
    const pi = called(calls, 'website_issue_purchase_intent');
    if (!line) return say('No RFQ line has a shortlisted supplier yet, so there is nothing to issue. Verify and shortlist a supplier first.');
    if (!pi) return call('website_issue_purchase_intent', { rfq_line: line, expectedVersion: s.version ?? 0 });
    if (pi.out?.status === 'cancelled') return say('You declined, so no purchase intent was issued.');
    if (pi.out?.status !== 'succeeded') return say(pi.out?.text || `The purchase intent may not have been issued (${pi.out?.status}). Please check the page.`);
    const r = pi.out.result;
    if (!r?.ok) return say(`Not issued: ${r?.reason}`);
    return say(`Issued **${r.receipt.reference}** for ${r.receipt.rfqLine} (${r.receipt.tonnes} t ${r.receipt.product}) to ${r.receipt.supplier}. ${r.receipt.condition}`);
  }
  if (/shortlist/i.test(user)) {
    if (!state) return call('website_get_buyer_state', {});
    const s = state.out?.result || {};
    const product = productIn(user);
    const line = lineIn(user) || product?.line;
    const v = (s.verifications || []).filter((x) => x.verdict === 'verified' && (!line || x.rfqLine === line)).pop();
    const sl = called(calls, 'website_add_to_shortlist');
    if (!v) return say('There is no verified evidence for that line on this page yet, so I cannot shortlist the supplier. Ask me to source it first.');
    if (!sl) return call('website_add_to_shortlist', { packet_id: v.packet_id, ...(line ? { rfq_line: line } : {}) });
    const r = sl.out?.result;
    if (!r?.ok) return say(`Not shortlisted: ${r?.reason || sl.out?.status}`);
    return say(`Shortlisted ${v.supplier} for ${v.rfqLine} on verified evidence ${v.packet_id}. Shortlist version is now ${r.version}.`);
  }

  // Out of scope: this model has no answer for an open question, so it says what it can do
  // instead of starting a sourcing run nobody asked for.
  if (!productIn(user) && !/sourc|evidence|cbam|eudr|verif|supplier|exporter|aegean|carbon|emission|quote|quotation/i.test(user)) {
    return say(BUYER_SCOPE);
  }

  // Default: source a product and verify its evidence.
  const product = productIn(user) || PRODUCTS[0];
  if (!partner) return say('No supplier site is connected to this network, so I cannot source that here.');
  const p = called(calls, partner);
  if (!p) return call(partner, { request: `Signed ${product.regime} evidence packet for your ${product.label}${product.tonnes ? `, ${product.tonnes} t` : ''}. Please include packet_url.` });
  const fail = failedPartner(p.out);
  if (fail) return say(`Aegean Forge did not answer, so nothing was verified: ${fail}`);
  const url = urlIn(p.out.text || p.out.raw);
  if (!url) return say(`Aegean Forge answered, but without a signed packet:\n\n${p.out.text}`);
  const an = called(calls, 'compliance_analyst');
  if (!an) return call('compliance_analyst', { request: `Verify ${url} for ${product.line || 'the matching RFQ line'}${product.tonnes ? ` (${product.tonnes} t)` : ''}.` });
  const analysis = an.out?.text || an.out?.raw || '';
  return say(`I asked **Aegean Forge** (after your consent) for its signed ${product.regime} evidence and had our compliance analyst verify it in code.\n\n${analysis}\n\nSay "shortlist Aegean Forge for ${product.line}" to shortlist it.`);
}

export function deterministicStep({ messages = [], tools = [] }) {
  const names = (tools || []).map((t) => t?.function?.name).filter(Boolean);
  const turn = turnOf(messages);
  const system = messages.filter((m) => m?.role === 'system').map((m) => textOf(m.content)).join('\n');
  const drill = new RegExp(`${DRILL_MARK} (runner|loop|echo)`).exec(system);
  let out;
  if (drill) out = drillStep(turn, names, drill[1]);
  else if (names.includes('compliance_desk') || names.some((n) => /northgate/i.test(n))) out = exporterStep(turn, names);
  else if (names.includes('website_get_evidence_packet')) out = complianceDeskStep(turn);
  else if (names.includes('compliance_analyst')) out = buyerStep(turn, names);
  else if (names.includes('website_verify_evidence')) out = analystStep(turn);
  else out = say('This rule-based demo model only drives the Northgate and Aegean Forge networks. Add your own key in ⚙ AI model settings for open-ended questions.');
  return { ...out, model: DETERMINISTIC_MODEL, usage: null };
}

// ---------------- code-routed steps in live (Claude Haiku) mode ----------------
// Some hops in the two networks leave the model nothing to decide: an internal agent whose
// request already names the one tool argument (a product id, a packet_url), the write-up of
// a tool result whose every value comes from code, and a relay that the network's own
// instructions say must be passed on "unchanged". In live mode the router answers those hops
// here, with the same rules as above, instead of paying for a model call that could only
// copy. Everything a visitor types, every decision about which agent or partner to involve,
// and every answer shown to the visitor still goes to Claude Haiku.
// A code-routed step is labelled with its own model id, never as an LLM answer.
export const CODE_ROUTE_MODEL = 'atn-code-route-v1';

const oneProductIn = (text) => { const hits = PRODUCTS.filter((p) => p.re.test(text)); return hits.length === 1 ? hits[0] : null; };

/**
 * @returns the step decided by code, or null when the model has to take this step.
 * Conservative on purpose: anything unusual (no or several products named, a failed, refused
 * or cancelled tool call, a second call in the same turn, a guard drill) returns null.
 */
export function codeRouteStep({ messages = [], tools = [] }) {
  const names = (tools || []).map((t) => t?.function?.name).filter(Boolean);
  const system = messages.filter((m) => m?.role === 'system').map((m) => textOf(m.content)).join('\n');
  if (system.includes(DRILL_MARK)) return null;
  const turn = turnOf(messages);
  const { calls } = turn;
  if (calls.some((c) => !c.out)) return null;
  const done = (c) => c?.out?.status === 'succeeded' && c.out.result?.ok;
  let out = null;
  let hop = '';
  if (names.includes('compliance_desk') || names.some((n) => /northgate/i.test(n))) {
    // Exporter desk: only the relay of its compliance desk's answer ("pass its answer on unchanged").
    const cd = calls[0];
    if (calls.length === 1 && cd.name === 'compliance_desk' && urlIn(cd.out.text || '')) { out = say(cd.out.text); hop = 'relay'; }
  } else if (names.includes('website_get_evidence_packet')) {
    // Exporter compliance desk (internal): product id -> evidence tool -> hand-out built from the result.
    if (oneProductIn(turn.user) && (calls.length === 0 || (calls.length === 1 && calls[0].name === 'website_get_evidence_packet' && done(calls[0])))) {
      out = complianceDeskStep(turn); hop = calls.length ? 'tool-result' : 'tool-call';
    }
  } else if (names.includes('website_verify_evidence') && !names.includes('compliance_analyst')) {
    // Buyer compliance analyst (internal): packet_url -> verify tool -> report built from the result.
    if (urlIn(turn.user) && (calls.length === 0 || (calls.length === 1 && calls[0].name === 'website_verify_evidence' && done(calls[0])))) {
      out = analystStep(turn); hop = calls.length ? 'tool-result' : 'tool-call';
    }
  }
  return out ? { ...out, model: CODE_ROUTE_MODEL, usage: null, hop } : null;
}
