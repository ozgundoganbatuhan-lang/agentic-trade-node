// Northgate's sourcing round, decided in code: discover exporter nodes from their signed A2A Agent
// Cards, verify each one's signed CBAM evidence, negotiate with each over A2A with signed messages,
// rank the deals by landed cost (price + CBAM per tonne), and turn the best one into a purchase
// intent that both parties sign. No model chooses a number here.
//
// Runs in the browser (and in Node tests with an injected fetch). The buyer's private key is not
// here: each buyer message is signed by Northgate's signing service, which re-checks the mandate.
import { didKeyResolver, verifyAgentCard, verifyCompact } from '../lib/jws.js';
import { didWebFromOrigin } from '../lib/evidence.js';
import {
  BUNDLE_FORMAT, TERMINAL, auditIntent, buyerMove, buyerReservation, eur, intentPayload, landedCost, messagePayload, sessionExpiry, sessionNonce, verifyTranscript,
} from '../lib/negotiation.js';
import { negotiationData, sendMessageRequest, textOf } from '../lib/a2a-node.js';
import { BuyerCore } from './buyer-core.js';
import { OFFICIAL_REGISTRY_URL, parseRegistry } from '../lib/registry.js';
import { BUYER, NEGOTIATION_BRIEF, rfqByLine } from './buyer-data.js';

const round2 = (n) => Math.round(n * 100) / 100;

async function getJson(fetchImpl, url, { timeoutMs = 5000 } = {}) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, { credentials: 'omit', cache: 'no-store', ...(ctl ? { signal: ctl.signal } : {}) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally { if (timer) clearTimeout(timer); }
}

export class Sourcing {
  /**
   * @param {object} o
   * @param {string} o.buyerOrigin
   * @param {Function} [o.fetchImpl]
   * @param {(e:object)=>void} [o.onEvent]   progress events for the page
   * @param {()=>Date} [o.now]
   */
  constructor({ buyerOrigin, fetchImpl = (...a) => fetch(...a), onEvent = () => {}, now = () => new Date() }) {
    this.fetch = fetchImpl;
    this.buyerOrigin = buyerOrigin;
    this.buyerDid = didWebFromOrigin(buyerOrigin);
    this.signUrl = `${buyerOrigin}/api/negotiation/sign`;
    this.seedsUrl = `${buyerOrigin}/discovery/seeds.json`;
    this.emit = onEvent;
    this.now = now;
    this.keyFor = didKeyResolver(fetchImpl);
    this.rpcId = 0;
  }

  // ---------------------------------------------------------------- 1. discovery
  /** Check one candidate domain. Never throws: a failed candidate is reported, not hidden. */
  async inspect(origin, cn) {
    const out = { origin, host: new URL(origin).host, ok: false };
    let card;
    try { card = await getJson(this.fetch, `${origin}/.well-known/agent-card.json`); } catch (e) {
      return { ...out, reason: `No agent card at /.well-known/agent-card.json (${e.name === 'AbortError' ? 'timeout' : e.message || 'unreachable'}).` };
    }
    out.name = card.name;
    const did = didWebFromOrigin(origin);
    const ext = (card.capabilities?.extensions || []).find((x) => /atn-negotiation\/v1$/.test(x.uri || ''));
    const iface = (card.supportedInterfaces || []).find((i) => i.protocolBinding === 'JSONRPC');
    const skill = (card.skills || []).find((s) => s.id === 'rfq-negotiation');
    if (!iface || !skill || !ext) return { ...out, reason: 'Its agent card offers no rfq-negotiation skill over A2A JSON-RPC.' };
    if (!(skill.tags || []).includes(`cn:${cn}`)) return { ...out, reason: `Its rfq-negotiation skill does not list CN ${cn}.` };
    if (new URL(iface.url).origin !== origin || ext.params?.did !== did) return { ...out, reason: 'The card points to an endpoint or identity on another origin.' };
    const sig = await verifyAgentCard(card, this.keyFor);
    if (!sig.ok || !sig.kid.startsWith(`${did}#`)) return { ...out, reason: `Card signature: ${sig.reason || `signed by ${sig.kid}, not by ${did}`}.` };
    return {
      ...out, ok: true, did, kid: sig.kid, a2aUrl: iface.url, protocolVersion: iface.protocolVersion,
      evidenceIndex: ext.params.evidenceIndex, company: card.provider?.organization || card.name, shortName: card.name.replace(/ Export Desk$/, ''),
    };
  }

  /**
   * Candidates come from the buyer's own seed list and, when `registry` is set, from the
   * challenge's official list of agentic websites. Both are only leads: a candidate is kept
   * only if it publishes a signed agent card that negotiates the CN code.
   */
  async discover(rfqLine, { registry = false, registryUrl = OFFICIAL_REGISTRY_URL } = {}) {
    const line = rfqByLine(rfqLine);
    const seeds = await getJson(this.fetch, this.seedsUrl);
    const seedOrigins = (seeds.candidates || []).map((o) => new URL(o).origin);
    const candidates = (await Promise.all(seedOrigins.map((o) => this.inspect(o, line.cn)))).map((c) => ({ ...c, source: 'seeds' }));
    let listed = null;
    if (registry) {
      try {
        const res = await this.fetch(registryUrl, { credentials: 'omit', cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const entries = parseRegistry(await res.text()).filter((e) => !seedOrigins.includes(e.origin)).slice(0, 120);
        const checked = await Promise.all(entries.map((e) => this.inspect(e.origin, line.cn)));
        listed = { ok: true, url: registryUrl, sites: entries.length, nodes: checked.filter((c) => c.ok).length };
        candidates.push(...checked.map((c) => ({ ...c, source: 'registry' })));
      } catch (e) {
        listed = { ok: false, url: registryUrl, reason: String(e.message || e) };
      }
    }
    await this.emit({ type: 'discovery', candidates, registry: listed });
    return candidates;
  }

  // ---------------------------------------------------------------- 2. evidence
  /** Verify the supplier's signed CBAM packet; its CBAM cost per tonne feeds our reservation price. */
  async assess(supplier, rfqLine) {
    const line = rfqByLine(rfqLine);
    let result;
    try {
      const index = await getJson(this.fetch, supplier.evidenceIndex);
      const entry = (index.packets || []).find((p) => String(p.cn || '').startsWith(line.cn) || p.id.includes('RB-B500C'));
      if (!entry || new URL(entry.url).origin !== supplier.origin) throw new Error('no signed packet for this CN on the supplier\'s own origin');
      result = await BuyerCore.verifyAndAssess({ packetUrl: entry.url, rfqLine, fetchImpl: this.fetch });
    } catch (e) {
      result = { ok: false, reason: String(e.message || e) };
    }
    const a = result.assessment || {};
    const cbamPerTonne = a.ok ? round2((a.costEur ?? a.defaultCostEur) / line.tonnes) : null;
    const defaultPerTonne = a.ok ? round2(a.defaultCostEur / line.tonnes) : null;
    const evidence = {
      ok: !!result.ok,
      verdict: result.verdict || 'missing',
      packet_id: result.packet_id || null,
      digest: result.digest || null,
      failed: (result.checks || []).filter((c) => !c.ok).map((c) => ({ id: c.id, detail: c.detail })),
      basis: a.basis || 'default',
      seePerTonne: a.seePerTonne ?? null,
      cbamPerTonne: cbamPerTonne ?? null,
      defaultPerTonne,
      reason: result.reason || null,
      raw: result,
    };
    await this.emit({ type: 'evidence', origin: supplier.origin, evidence });
    return evidence;
  }

  // ---------------------------------------------------------------- 3. negotiation
  async sign(kind, transcript, payload) {
    const res = await this.fetch(this.signUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, transcript, payload }), credentials: 'same-origin' });
    const out = await res.json().catch(() => ({ ok: false, reason: `Signing service answered HTTP ${res.status}.` }));
    if (!out.ok) throw new Error(`Northgate's signing service refused: ${out.reason}`);
    return out;
  }

  async a2a(supplier, session, data) {
    const body = sendMessageRequest({ id: ++this.rpcId, session, data });
    const res = await this.fetch(supplier.a2aUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0' }, body: JSON.stringify(body), credentials: 'omit' });
    const out = await res.json();
    if (out.error) throw new Error(`${supplier.shortName} answered with an error: ${out.error.message}`);
    const message = out.result?.message;
    const reply = negotiationData(message);
    if (!reply) throw new Error(`${supplier.shortName} answered without a negotiation data part.`);
    return { reply, text: textOf(message), metadata: message.metadata || {} };
  }

  /** Our private parameters for one supplier. */
  brief(rfqLine, evidence) {
    const b = NEGOTIATION_BRIEF[rfqLine];
    const cbam = evidence.cbamPerTonne ?? evidence.defaultPerTonne ?? 0;
    const reservation = buyerReservation({ landedCeilingEurPerTonne: b.landedCeilingEurPerTonne, cbamEurPerTonne: cbam, mandateMaxEurPerTonne: b.mandateMaxEurPerTonne });
    return { initial: Math.min(b.openingEurPerTonne, reservation), reservation, beta: b.beta, cbamPerTonne: cbam };
  }

  async negotiate(supplier, rfqLine, evidence) {
    const line = rfqByLine(rfqLine);
    const b = NEGOTIATION_BRIEF[rfqLine];
    const params = this.brief(rfqLine, evidence);
    const session = `${rfqLine}-${globalThis.crypto.randomUUID().slice(0, 8)}`;
    const transcript = [];
    const log = (entry) => this.emit({ type: 'message', origin: supplier.origin, entry });
    const push = async (jws, side, text) => {
      transcript.push(jws);
      const t = await verifyTranscript(transcript, this.keyFor);
      if (!t.ok) throw new Error(`Transcript check failed: ${t.reason}`);
      const m = t.messages[t.messages.length - 1];
      await log({ seq: m.seq, act: m.act, side, price: m.price, kid: m.kid, digest: m.digest, signatureOk: m.signatureOk, chained: m.chained, text, reason: m.payload.reason || null });
      return t;
    };
    const cfpTerms = { rfqLine, cn: line.cn, product: line.product, tonnes: line.tonnes, incoterm: b.incoterm, currency: 'EUR', deliveryBy: b.deliveryBy };
    const opened = this.now().toISOString();
    const cfp = messagePayload({ session, seq: 0, act: 'cfp', from: this.buyerDid, to: supplier.did, terms: cfpTerms, prev: null, at: opened, nonce: sessionNonce(), expiresAt: sessionExpiry(opened) });
    let t = await push((await this.sign('message', [], cfp)).jws, 'buyer', `Northgate requests a quotation for ${line.tonnes} t ${line.product}.`);
    while (!TERMINAL.has(t.state)) {
      if (t.state === 'awaiting_offer' || t.state === 'seller_turn') {
        const { reply, text } = await this.a2a(supplier, session, { kind: 'message', transcript });
        const check = await verifyCompact(reply.jws, await this.keyFor(`${supplier.did}#key-1`));
        if (!check.ok) throw new Error(`${supplier.shortName}'s reply is not signed by ${supplier.did}.`);
        t = await push(reply.jws, 'seller', text);
      } else {
        const move = buyerMove(params, t);
        const payload = messagePayload({ session, seq: t.messages.length, act: move.act, from: this.buyerDid, to: supplier.did, terms: move.terms, prev: t.head, at: this.now().toISOString(), reason: move.reason });
        const words = move.act === 'accept' ? `Northgate accepts ${eur(move.terms.priceEurPerTonne)}/t.` : move.act === 'withdraw' ? `Northgate withdraws. ${move.reason}` : `Northgate counters at ${eur(move.terms.priceEurPerTonne)}/t.`;
        t = await push((await this.sign('message', transcript, payload)).jws, 'buyer', words);
      }
    }
    const agreed = t.state === 'agreed' ? t.agreed : null;
    const lastSeller = t.offers.seller[t.offers.seller.length - 1] ?? null;
    const outcome = {
      origin: supplier.origin, session, state: t.state, transcript: [...transcript], head: t.head, params,
      agreed, price: agreed?.priceEurPerTonne ?? null, landed: agreed ? landedCost(agreed.priceEurPerTonne, params.cbamPerTonne) : null,
      lastAsk: lastSeller, firstAsk: t.offers.seller[0] ?? null, bids: [...t.offers.buyer], asks: [...t.offers.seller],
    };
    await this.emit({ type: 'outcome', origin: supplier.origin, outcome });
    return outcome;
  }

  /** Rank deals by landed cost; the cheapest agreed deal wins. */
  static rank(rows) {
    return [...rows].sort((a, b) => (a.outcome?.landed ?? Infinity) - (b.outcome?.landed ?? Infinity));
  }

  /** The whole round: discover, verify, negotiate in parallel, rank. `consent` gates every outside contact. */
  async run(rfqLine, { consent = async () => true, registry = false } = {}) {
    const candidates = await this.discover(rfqLine, { registry });
    const nodes = candidates.filter((c) => c.ok);
    if (!nodes.length) return { candidates, rows: [], winner: null };
    if (!await consent(nodes)) { await this.emit({ type: 'declined' }); return { candidates, rows: [], winner: null, declined: true }; }
    const rows = await Promise.all(nodes.map(async (supplier) => {
      try {
        const evidence = await this.assess(supplier, rfqLine);
        const outcome = await this.negotiate(supplier, rfqLine, evidence);
        return { supplier, evidence, outcome };
      } catch (e) {
        await this.emit({ type: 'error', origin: supplier.origin, error: String(e.message || e) });
        return { supplier, error: String(e.message || e) };
      }
    }));
    const ranked = Sourcing.rank(rows);
    const winner = ranked.find((r) => r.outcome?.state === 'agreed') || null;
    await this.emit({ type: 'ranked', rows: ranked, winner });
    return { candidates, rows: ranked, winner };
  }

  // ---------------------------------------------------------------- 4. dual-signed intent
  async issueIntent(row, { reference }) {
    const { supplier, evidence, outcome } = row;
    const at = this.now();
    const payload = intentPayload({
      id: reference,
      session: outcome.session,
      buyer: { did: this.buyerDid, name: `${BUYER.name} (fictional)` },
      seller: { did: supplier.did, name: supplier.company },
      terms: outcome.agreed,
      landed: { cbamEurPerTonne: outcome.params.cbamPerTonne, landedEurPerTonne: outcome.landed, basis: evidence.basis === 'actual' ? 'verified actual emissions' : 'EU default values + mark-up' },
      evidence: { packet_id: evidence.packet_id, digest: evidence.digest, verdict: evidence.verdict },
      transcriptHead: outcome.head,
      messages: outcome.transcript.length,
      at: at.toISOString(),
      validUntil: new Date(at.getTime() + 14 * 86400000).toISOString().slice(0, 10),
    });
    const { intent: buyerSigned } = await this.sign('intent', outcome.transcript, payload);
    const { reply } = await this.a2a(supplier, outcome.session, { kind: 'intent', transcript: outcome.transcript, intent: buyerSigned });
    const bundle = { format: BUNDLE_FORMAT, intent: reply.intent, transcript: outcome.transcript };
    const audit = await auditIntent(bundle, this.keyFor);
    await this.emit({ type: 'intent', bundle, audit });
    return { bundle, audit };
  }
}
