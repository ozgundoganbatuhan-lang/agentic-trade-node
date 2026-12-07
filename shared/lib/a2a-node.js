// An exporter's negotiation node, spoken over A2A 1.0 (JSON-RPC 2.0, method SendMessage; the
// 0.3 name message/send is accepted too). Stateless: every request carries the whole signed
// transcript, which the node verifies (signatures, hash chain, protocol) before it answers, so
// it runs the same on a long-lived server and on a serverless function.
//
// The node holds its own signing key and its private strategy (opening price, floor, curve). It
// never sees the buyer's limits. Its reply is an A2A Message with a text part (wording, not
// signed) and a data part carrying the signed compact JWS.
import { addSignature, decodeGeneral, signCompact, signGeneral, verifyGeneral } from './jws.js';
import { INTENT_TYP, MSG_TYP, PROTOCOL, SESSION_TTL_MS, messagePayload, replay, sellerMove, sessionOpen, verifyTranscript } from './negotiation.js';
import { canonicalize } from './evidence.js';
import { templatePhrase } from './phrasing.js';

export const A2A_VERSION = '1.0';
export const DATA_MEDIA_TYPE = 'application/vnd.atn.negotiation+json';
const METHODS = new Set(['SendMessage', 'message/send']);

const rpcError = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });
const same = (a, b) => canonicalize(a) === canonicalize(b);

/** The data part a client puts in its A2A message. */
export function negotiationPart(data) {
  return { data: { protocol: PROTOCOL, ...data }, mediaType: DATA_MEDIA_TYPE };
}

/** Wrap a negotiation request as an A2A SendMessage JSON-RPC request. */
export function sendMessageRequest({ id, session, data, text }) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'SendMessage',
    params: {
      message: {
        messageId: globalThis.crypto.randomUUID(),
        contextId: session,
        role: 'ROLE_USER',
        parts: [...(text ? [{ text }] : []), negotiationPart(data)],
      },
    },
  };
}

/** Pull the negotiation data part out of an A2A message (1.0 or 0.3 part shape). */
export function negotiationData(message) {
  const parts = Array.isArray(message?.parts) ? message.parts : [];
  const p = parts.find((x) => x && typeof x.data === 'object' && x.data?.protocol === PROTOCOL);
  return p ? p.data : null;
}

export const textOf = (message) => (message?.parts || []).filter((p) => typeof p?.text === 'string').map((p) => p.text).join(' ');

/**
 * @param {object} o
 * @param {string} o.did              did:web of this node's origin
 * @param {string} o.kid
 * @param {CryptoKey} o.privateKey
 * @param {object} o.profile          {shortName, strategy:{initial, reservation, beta, cn, capacityTonnes}}
 * @param {(kid:string)=>Promise<object|null>} o.keyFor  did:web key resolver
 * @param {Function} [o.phrase]       phrasing.js phraser; default is the template
 * @param {()=>Date} [o.now]
 */
export function createExporterNode({ did, kid, privateKey, profile, keyFor, phrase, now = () => new Date() }) {
  const wording = phrase || (async (p, ctx) => ({ text: templatePhrase(p, ctx), source: 'template' }));
  // Session nonces this node has countersigned an intent for. In memory: on a serverless host a
  // cold start forgets them, and the session expiry is then the bound on a replay.
  const countersigned = new Set();

  const reply = (id, session, parts, metadata) => ({
    jsonrpc: '2.0',
    id,
    result: { message: { messageId: globalThis.crypto.randomUUID(), contextId: session, role: 'ROLE_AGENT', parts, metadata } },
  });

  async function answerMessage(id, t) {
    if (t.last.from !== t.parties.buyer) return rpcError(id, -32602, 'It is not the buyer\'s message: nothing to answer.');
    const move = sellerMove(profile.strategy, t);
    if (!move) return rpcError(id, -32602, `The session is in state ${t.state}; there is nothing to answer.`);
    const payload = messagePayload({
      session: t.parties.session, seq: t.messages.length, act: move.act, from: did, to: t.parties.buyer,
      terms: move.terms, prev: t.head, at: now().toISOString(), reason: move.reason,
    });
    const jws = await signCompact(payload, { privateKey, kid, typ: MSG_TYP });
    const note = await wording(payload, { fromName: profile.shortName });
    return reply(id, t.parties.session, [{ text: note.text }, negotiationPart({ kind: 'message', jws })], { phrasing: note.source });
  }

  async function answerIntent(id, t, intent) {
    if (t.state !== 'agreed') return rpcError(id, -32602, `No agreement to countersign (state ${t.state}).`);
    let p;
    try { p = decodeGeneral(intent).payload; } catch (e) { return rpcError(id, -32602, e.message); }
    const sigs = await verifyGeneral(intent, keyFor);
    const buyerSig = sigs.signatures.find((s) => String(s.kid).split('#')[0] === t.parties.buyer);
    const problems = [];
    if (!buyerSig?.ok) problems.push('the buyer\'s signature does not verify');
    if (sigs.signatures.some((s) => String(s.kid).split('#')[0] === did)) problems.push('this node already signed it');
    if (p.seller?.did !== did || p.buyer?.did !== t.parties.buyer || p.session !== t.parties.session) problems.push('the parties or session differ from the negotiation');
    if (!same(p.terms, t.agreed)) problems.push('the terms differ from the accepted offer');
    if (p.transcript?.head !== t.head || p.transcript?.messages !== t.messages.length) problems.push('it is bound to another transcript');
    if (countersigned.has(t.parties.nonce)) problems.push('this node already countersigned an intent for this session');
    if (problems.length) return rpcError(id, -32602, `Not countersigned: ${problems.join('; ')}.`);
    countersigned.add(t.parties.nonce);
    const signed = await addSignature(intent, { privateKey, kid, typ: INTENT_TYP, role: 'exporter' });
    return reply(id, t.parties.session, [{ text: `${profile.shortName} countersigns purchase intent ${p.id}.` }, negotiationPart({ kind: 'intent', intent: signed })], { phrasing: 'template' });
  }

  return {
    did,
    /** Handle one JSON-RPC request body (already parsed). Always resolves to a JSON-RPC response. */
    async handle(body) {
      const id = body?.id ?? null;
      if (body?.jsonrpc !== '2.0' || typeof body?.method !== 'string') return rpcError(id, -32600, 'Invalid JSON-RPC request.');
      if (!METHODS.has(body.method)) return rpcError(id, -32601, `Method ${body.method} is not supported by this node (SendMessage only).`);
      const data = negotiationData(body.params?.message);
      if (!data) return rpcError(id, -32602, `Expected a data part with protocol ${PROTOCOL}.`);
      const t = await verifyTranscript(data.transcript, keyFor);
      if (!t.ok) return rpcError(id, -32602, `Transcript rejected: ${t.reason}`);
      if (t.parties.seller !== did) return rpcError(id, -32602, `This node (${did}) is not the seller in that session.`);
      if (!sessionOpen(t, now())) return rpcError(id, -32602, `Session ${t.parties.session} expired at ${t.parties.expiresAt}; start a new one.`);
      if (data.kind === 'message') return answerMessage(id, t);
      if (data.kind === 'intent') return answerIntent(id, t, data.intent);
      return rpcError(id, -32602, `Unknown kind ${data.kind}.`);
    },
  };
}

/**
 * The buyer's signing service. It holds Northgate's key and signs only what the buyer's mandate
 * and the verified transcript allow: a price above the mandate's cap, a message that breaks the
 * protocol or an intent that differs from the accepted offer is refused, whatever the page asks.
 *
 * @param {object} o
 * @param {Record<string,{maxPriceEurPerTonne:number,tonnes:number,cn:string}>} o.mandate per RFQ line
 */
export function createBuyerSigner({ did, kid, privateKey, mandate, keyFor, now = () => new Date() }) {
  const refuse = (reason) => ({ ok: false, reason });
  // Nonces of the calls for proposals this service signed, and of the intents it signed. In memory,
  // like the exporter node's: the session expiry bounds a replay after a cold start.
  const openedNonces = new Set();
  const intentNonces = new Set();

  function mandateCheck(terms) {
    const m = mandate[terms?.rfqLine];
    if (!m) return `No signing mandate for ${terms?.rfqLine}.`;
    if (terms.tonnes !== m.tonnes || terms.cn !== m.cn) return `The mandate for ${terms.rfqLine} covers ${m.tonnes} t of CN ${m.cn} only.`;
    if (terms.priceEurPerTonne != null && terms.priceEurPerTonne > m.maxPriceEurPerTonne) return `€${terms.priceEurPerTonne}/t is above the mandate's cap of €${m.maxPriceEurPerTonne}/t.`;
    return null;
  }

  return {
    did,
    async handle(body) {
      const { kind, transcript = [], payload } = body || {};
      if (!payload || payload.protocol !== PROTOCOL) return refuse(`Expected an ${PROTOCOL} payload.`);
      if (kind === 'message') {
        if (payload.from !== did) return refuse('This service signs only as the buyer.');
        if (!['cfp', 'counter', 'accept', 'withdraw'].includes(payload.act)) return refuse(`The buyer does not send "${payload.act}".`);
        let payloads = [];
        if (transcript.length) {
          const t = await verifyTranscript(transcript, keyFor);
          if (!t.ok) return refuse(`Transcript rejected: ${t.reason}`);
          if (t.parties.buyer !== did) return refuse('The buyer in that session is someone else.');
          if (payload.prev !== t.head) return refuse('prev does not point to the last message.');
          if (!sessionOpen(t, now())) return refuse(`Session ${t.parties.session} expired at ${t.parties.expiresAt}.`);
          payloads = t.messages.map((m) => m.payload);
        } else if (payload.prev !== null) return refuse('A first message has no prev.');
        else {
          if (openedNonces.has(payload.nonce)) return refuse('That nonce was already used for another call for proposals.');
          const exp = Date.parse(payload.expiresAt);
          if (Number.isFinite(exp) && (exp < now().getTime() || exp - now().getTime() > SESSION_TTL_MS)) return refuse(`expiresAt must lie within the next ${SESSION_TTL_MS / 60000} minutes.`);
        }
        if (!String(payload.to).startsWith('did:web:')) return refuse('The recipient must be a did:web identifier.');
        const r = replay([...payloads, payload]);
        if (!r.ok) return refuse(r.reason);
        const terms = payload.act === 'cfp' ? r.cfp : payload.terms;
        if (terms) { const why = mandateCheck(terms); if (why) return refuse(why); }
        if (!transcript.length) openedNonces.add(payload.nonce);
        return { ok: true, jws: await signCompact({ ...payload, at: payload.at || now().toISOString() }, { privateKey, kid, typ: MSG_TYP }) };
      }
      if (kind === 'intent') {
        const t = await verifyTranscript(transcript, keyFor);
        if (!t.ok) return refuse(`Transcript rejected: ${t.reason}`);
        if (t.state !== 'agreed') return refuse(`No agreement in that transcript (state ${t.state}).`);
        if (t.parties.buyer !== did || payload.buyer?.did !== did || payload.seller?.did !== t.parties.seller || payload.session !== t.parties.session) return refuse('The intent names other parties than the negotiation.');
        if (!same(payload.terms, t.agreed)) return refuse('The intent\'s terms differ from the accepted offer.');
        if (payload.transcript?.head !== t.head || payload.transcript?.messages !== t.messages.length) return refuse('The intent is bound to another transcript.');
        const why = mandateCheck(payload.terms);
        if (why) return refuse(why);
        if (intentNonces.has(t.parties.nonce)) return refuse('An intent was already signed for this session.');
        intentNonces.add(t.parties.nonce);
        return { ok: true, intent: await signGeneral(payload, [{ privateKey, kid, typ: INTENT_TYP, role: 'buyer' }]) };
      }
      return refuse(`Unknown kind ${kind}.`);
    },
  };
}
