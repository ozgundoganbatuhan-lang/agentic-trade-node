// Signed B2B negotiation, decided in code: a protocol state machine, time-dependent concession
// curves (Faratin, Sierra & Jennings 1998) with private reservation prices, and the audit of the
// resulting dual-signed purchase intent. No model is involved in any number here; an optional
// phrasing layer (phrasing.js) may only describe a message that this file already decided.
//
// Every message is a compact JWS (jws.js) whose payload names the previous message's hash, so a
// session is a hash chain both parties signed. The same rules run in the buyer's browser, on the
// buyer's signing service, on each exporter's A2A node and on the independent auditor page.
import { decodeCompact, decodeGeneral, jwsDigest, verifyCompact, verifyGeneral } from './jws.js';
import { canonicalize } from './evidence.js';

export const PROTOCOL = 'atn-negotiation/v1';
export const MSG_TYP = 'atn-negotiation+jws';
export const INTENT_TYP = 'atn-purchase-intent+jws';
export const BUNDLE_FORMAT = 'atn-intent-bundle/v1';
/** Offers per side (the seller's first offer counts as one). */
export const MAX_ROUNDS = 4;
export const MAX_MESSAGES = 2 + 2 * MAX_ROUNDS;
/** A session is open for this long after its call for proposals; the nodes refuse it afterwards. */
export const SESSION_TTL_MS = 15 * 60 * 1000;
const NONCE_RE = /^[0-9a-f]{32}$/;

/** A fresh session nonce (128 random bits, hex). */
export function sessionNonce() {
  return [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The expiry a call for proposals carries: issue time + SESSION_TTL_MS. */
export const sessionExpiry = (at) => new Date(new Date(at).getTime() + SESSION_TTL_MS).toISOString();

/**
 * Is the session still open at `now`? Used by the live nodes (the auditor checks a finished
 * transcript, so it only checks that every message was sent inside the window, in replay()).
 */
export function sessionOpen(state, now) {
  const exp = Date.parse(state?.parties?.expiresAt);
  return Number.isFinite(exp) && now.getTime() <= exp;
}

/** state -> sender role -> act -> next state. Anything else is a protocol violation. */
export const TRANSITIONS = {
  start: { buyer: { cfp: 'awaiting_offer' } },
  awaiting_offer: { seller: { offer: 'buyer_turn', reject: 'no_deal' } },
  buyer_turn: { buyer: { counter: 'seller_turn', accept: 'agreed', withdraw: 'no_deal' } },
  seller_turn: { seller: { counter: 'buyer_turn', accept: 'agreed', reject: 'no_deal' } },
  agreed: {},
  no_deal: {},
};
export const TERMINAL = new Set(['agreed', 'no_deal']);
const FIXED_TERMS = ['rfqLine', 'cn', 'product', 'tonnes', 'incoterm', 'currency'];

const same = (a, b) => canonicalize(a) === canonicalize(b);
export const eur = (n) => `€${Number(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Prices move in €0.50 steps. The buyer rounds down, the seller up, so neither crosses its reservation. */
export const snap = (n, dir) => (dir === 'up' ? Math.ceil(n * 2 - 1e-9) / 2 : Math.floor(n * 2 + 1e-9) / 2);

/**
 * Time-dependent concession: initial + (reservation - initial) * (step/steps)^(1/beta).
 * beta < 1 concedes late (Boulware), beta = 1 linearly, beta > 1 early (Conceder).
 */
export function concession({ initial, reservation, step, steps, beta = 1 }) {
  if (steps <= 0) return reservation;
  const t = Math.min(1, Math.max(0, step / steps));
  return initial + (reservation - initial) * t ** (1 / beta);
}

/** The price a side would name at its k-th offer (k = 0 .. MAX_ROUNDS-1). */
export function plannedPrice(role, params, k) {
  const raw = concession({ initial: params.initial, reservation: params.reservation, step: k, steps: MAX_ROUNDS - 1, beta: params.beta });
  const p = snap(raw, role === 'buyer' ? 'down' : 'up');
  // Snapping never crosses the reservation price.
  return role === 'buyer' ? Math.min(p, params.reservation) : Math.max(p, params.reservation);
}

/** The buyer's private reservation price for one supplier: what keeps the landed cost under the ceiling. */
export function buyerReservation({ landedCeilingEurPerTonne, cbamEurPerTonne, mandateMaxEurPerTonne }) {
  const byLanded = landedCeilingEurPerTonne - cbamEurPerTonne;
  return Math.floor(Math.min(byLanded, mandateMaxEurPerTonne ?? Infinity) * 100) / 100;
}

export const landedCost = (priceEurPerTonne, cbamEurPerTonne) => Math.round((priceEurPerTonne + cbamEurPerTonne) * 100) / 100;

/**
 * Pure replay of a transcript's payloads. Checks the protocol, the chain fields it can see and the
 * terms; signature and hash checks are in verifyTranscript.
 * @returns {{ok:boolean, state:string, reason?:string, cfp?:object, last?:object, agreed?:object, offers:{buyer:number[], seller:number[]}}}
 */
export function replay(payloads) {
  const out = { ok: true, state: 'start', offers: { buyer: [], seller: [] }, cfp: null, last: null, agreed: null, parties: null };
  const fail = (i, reason) => ({ ...out, ok: false, reason: `Message ${i}: ${reason}` });
  for (let i = 0; i < payloads.length; i++) {
    const m = payloads[i];
    if (!m || m.protocol !== PROTOCOL) return fail(i, `not an ${PROTOCOL} message.`);
    if (m.seq !== i) return fail(i, `sequence number ${m.seq}, expected ${i}.`);
    if (i === 0) {
      if (!m.session || !m.from || !m.to || m.from === m.to) return fail(i, 'session, from and to are required.');
      if (!NONCE_RE.test(String(m.nonce || ''))) return fail(i, 'a call for proposals needs a 128-bit hex nonce.');
      const exp = Date.parse(m.expiresAt);
      if (!Number.isFinite(exp)) return fail(i, 'a call for proposals needs an expiresAt time.');
      const issued = Date.parse(m.at);
      if (Number.isFinite(issued) && (exp <= issued || exp - issued > SESSION_TTL_MS)) return fail(i, `expiresAt must be within ${SESSION_TTL_MS / 60000} minutes after the call for proposals.`);
      out.parties = { buyer: m.from, seller: m.to, session: m.session, nonce: m.nonce, expiresAt: m.expiresAt };
    } else if (m.session !== out.parties.session) return fail(i, 'belongs to another session.');
    if (i > 0 && Number.isFinite(Date.parse(m.at)) && Date.parse(m.at) > Date.parse(out.parties.expiresAt)) return fail(i, 'sent after the session expired.');
    const role = m.from === out.parties.buyer && m.to === out.parties.seller ? 'buyer'
      : m.from === out.parties.seller && m.to === out.parties.buyer ? 'seller' : null;
    if (!role) return fail(i, 'sender or recipient is not a party to this session.');
    const next = TRANSITIONS[out.state]?.[role]?.[m.act];
    if (!next) return fail(i, `"${m.act}" by the ${role} is not allowed in state ${out.state}.`);
    if (i === 0) {
      if (!m.terms || m.terms.priceEurPerTonne !== undefined || !(m.terms.tonnes > 0)) return fail(i, 'a call for proposals names the goods and tonnes, not a price.');
      out.cfp = m.terms;
    } else if (m.act === 'offer' || m.act === 'counter') {
      const p = m.terms?.priceEurPerTonne;
      if (!(typeof p === 'number' && p > 0 && Number.isFinite(p))) return fail(i, 'an offer needs a positive price.');
      for (const k of FIXED_TERMS) if (!same(m.terms[k], out.cfp[k])) return fail(i, `${k} differs from the call for proposals.`);
      const mine = out.offers[role];
      if (mine.length >= MAX_ROUNDS) return fail(i, `the ${role} has used all ${MAX_ROUNDS} offers.`);
      const prev = mine[mine.length - 1];
      if (prev !== undefined && (role === 'buyer' ? p < prev : p > prev)) return fail(i, `the ${role} walked back an earlier offer (${eur(prev)} → ${eur(p)}).`);
      mine.push(p);
    } else if (m.act === 'accept') {
      if (!out.last || !same(m.terms, out.last.terms)) return fail(i, 'an acceptance must repeat the other party\'s last offer exactly.');
      out.agreed = m.terms;
    }
    out.last = m;
    out.state = next;
  }
  return out;
}

/**
 * Verify a transcript of compact JWS messages: each signature against the sender's did:web key,
 * the hash chain (prev = sha256 of the previous compact JWS), and the protocol (replay).
 */
export async function verifyTranscript(compacts, keyFor) {
  if (!Array.isArray(compacts) || !compacts.length) return { ok: false, reason: 'Empty transcript.', messages: [] };
  if (compacts.length > MAX_MESSAGES) return { ok: false, reason: `More than ${MAX_MESSAGES} messages.`, messages: [] };
  const messages = [];
  let prevDigest = null;
  for (let i = 0; i < compacts.length; i++) {
    let d;
    try { d = decodeCompact(compacts[i]); } catch (e) { return { ok: false, reason: `Message ${i}: ${e.message}`, messages }; }
    const { header, payload } = d;
    const signerDid = String(header.kid || '').split('#')[0];
    if (signerDid !== payload.from) return { ok: false, reason: `Message ${i}: signed by ${signerDid}, but sent as ${payload.from}.`, messages };
    const jwk = await keyFor(header.kid).catch(() => null);
    const v = jwk ? await verifyCompact(compacts[i], jwk) : { ok: false };
    const digest = await jwsDigest(compacts[i]);
    const chained = payload.prev === prevDigest;
    messages.push({ seq: i, act: payload.act, from: payload.from, kid: header.kid, price: payload.terms?.priceEurPerTonne ?? null, signatureOk: v.ok, chained, digest, payload });
    if (!v.ok) return { ok: false, reason: `Message ${i} (${payload.act}): signature does not verify against ${header.kid}.`, messages };
    if (!chained) return { ok: false, reason: `Message ${i} (${payload.act}): hash chain broken (prev does not match message ${i - 1}).`, messages };
    prevDigest = digest;
  }
  const r = replay(messages.map((m) => m.payload));
  return { ...r, ok: r.ok, messages, head: prevDigest };
}

// ------------------------------------------------------------------------------------------
// Strategies. Deterministic: the same history always gives the same move.

/**
 * The seller's reply to the newest buyer message.
 * @param {{initial:number, reservation:number, beta:number, capacityTonnes?:number}} params private to the seller
 * @param {object} state replay() of the transcript so far
 */
export function sellerMove(params, state) {
  const k = state.offers.seller.length;
  const terms = state.cfp;
  if (state.state === 'awaiting_offer') {
    if (params.cn && terms.cn !== params.cn) return { act: 'reject', terms: null, reason: `We do not make CN ${terms.cn}.` };
    if (params.capacityTonnes && terms.tonnes > params.capacityTonnes) return { act: 'reject', terms: null, reason: `${terms.tonnes} t exceeds our capacity.` };
    return { act: 'offer', terms: { ...terms, priceEurPerTonne: plannedPrice('seller', params, 0) } };
  }
  if (state.state !== 'seller_turn') return null;
  const bid = state.last.terms.priceEurPerTonne;
  if (k >= MAX_ROUNDS) {
    return bid >= params.reservation
      ? { act: 'accept', terms: state.last.terms }
      : { act: 'reject', terms: null, reason: `Final: we cannot go below our last offer of ${eur(state.offers.seller[k - 1])}.` };
  }
  const next = plannedPrice('seller', params, k);
  if (bid >= next) return { act: 'accept', terms: state.last.terms };
  return { act: 'counter', terms: { ...terms, priceEurPerTonne: next } };
}

/**
 * The buyer's reply to the newest seller message.
 * @param {{initial:number, reservation:number, beta:number}} params private to the buyer
 */
export function buyerMove(params, state) {
  if (state.state !== 'buyer_turn') return null;
  const j = state.offers.buyer.length;
  const ask = state.last.terms.priceEurPerTonne;
  if (j >= MAX_ROUNDS) {
    return ask <= params.reservation
      ? { act: 'accept', terms: state.last.terms }
      : { act: 'withdraw', terms: null, reason: `Above our limit for this supplier; its last offer was ${eur(ask)}.` };
  }
  const next = Math.min(plannedPrice('buyer', params, j), params.reservation);
  if (ask <= next) return { act: 'accept', terms: state.last.terms };
  // Never bid below an earlier bid (the protocol forbids walking back).
  const floor = state.offers.buyer[j - 1] ?? -Infinity;
  return { act: 'counter', terms: { ...state.cfp, priceEurPerTonne: Math.max(next, floor) } };
}

/** Build the next message payload. */
export function messagePayload({ session, seq, act, from, to, terms, prev, at, reason, nonce, expiresAt }) {
  return { protocol: PROTOCOL, session, seq, act, from, to, terms: terms ?? null, prev: prev ?? null, at, ...(nonce ? { nonce } : {}), ...(expiresAt ? { expiresAt } : {}), ...(reason ? { reason } : {}) };
}

// ------------------------------------------------------------------------------------------
// The purchase intent: one payload, two signatures (buyer, then exporter), plus the transcript.

export function intentPayload({ id, session, buyer, seller, terms, landed, evidence, transcriptHead, messages, at, validUntil }) {
  return {
    protocol: PROTOCOL,
    type: 'ConditionalPurchaseIntent',
    id,
    session,
    buyer,
    seller,
    terms,
    landedCost: landed,
    evidence,
    transcript: { messages, head: transcriptHead },
    condition: 'Conditional on the shipped goods matching the verified evidence digest at customs release. Demo between fictional companies; not a contract.',
    issuedAt: at,
    validUntil,
  };
}

/**
 * Independent audit of a dual-signed purchase intent bundle {format, intent, transcript}.
 * Needs nothing but the bundle and the parties' public did:web documents.
 */
export async function auditIntent(bundle, keyFor) {
  const checks = [];
  const add = (id, ok, detail) => { checks.push({ id, ok: !!ok, detail }); return !!ok; };
  if (!add('format', bundle?.format === BUNDLE_FORMAT && bundle?.intent && Array.isArray(bundle?.transcript), `Format ${bundle?.format || 'missing'}`)) return { ok: false, checks };
  let decoded;
  try { decoded = decodeGeneral(bundle.intent); } catch (e) { add('payload', false, e.message); return { ok: false, checks }; }
  const p = decoded.payload;
  const sigs = await verifyGeneral(bundle.intent, keyFor);
  const by = (did) => sigs.signatures.find((s) => String(s.kid).split('#')[0] === did);
  const b = by(p?.buyer?.did);
  const s = by(p?.seller?.did);
  add('buyer_signature', b?.ok, b?.ok ? `Signed by the buyer, ${b.kid}` : b ? `Buyer signature fails: ${b.reason}` : `No signature by the buyer ${p?.buyer?.did}.`);
  add('exporter_signature', s?.ok, s?.ok ? `Countersigned by the exporter, ${s.kid}` : s ? `Exporter signature fails: ${s.reason}` : `No signature by the exporter ${p?.seller?.did}.`);
  const t = await verifyTranscript(bundle.transcript, keyFor);
  add('transcript', t.ok && t.state === 'agreed', t.ok ? `${t.messages.length} signed messages, hash chain intact, protocol state ${t.state}` : t.reason);
  if (t.ok) {
    const partiesOk = t.parties?.buyer === p.buyer?.did && t.parties?.seller === p.seller?.did && t.parties?.session === p.session;
    add('parties', partiesOk, partiesOk ? 'Same buyer, exporter and session as the negotiation' : 'The intent names other parties or another session than the transcript.');
    const termsOk = same(p.terms, t.agreed);
    add('terms_match', termsOk, termsOk ? `Terms equal the accepted offer: ${p.terms?.tonnes} t at ${eur(p.terms?.priceEurPerTonne)}/t` : `Intent terms differ from the accepted offer (${eur(t.agreed?.priceEurPerTonne)}/t accepted, ${eur(p.terms?.priceEurPerTonne)}/t in the intent).`);
    const headOk = p.transcript?.head === t.head && p.transcript?.messages === t.messages.length;
    add('transcript_head', headOk, headOk ? `Intent is bound to transcript head ${t.head.slice(0, 19)}…` : 'The intent points to another transcript.');
  }
  return { ok: checks.every((c) => c.ok), checks, payload: p, signatures: sigs.signatures, transcript: t };
}
