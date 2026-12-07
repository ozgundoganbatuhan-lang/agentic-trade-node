// The exporter's A2A node, the buyer's signing service and the optional phrasing layer, all
// in-process: no server, no network, no key, nothing billed. The LLM phrasing path runs
// against a mocked client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBuyerSigner, createExporterNode, negotiationData, sendMessageRequest } from '../shared/lib/a2a-node.js';
import { decodeCompact, jwsDigest, verifyGeneral } from '../shared/lib/jws.js';
import { exportPublicJwk, generateSigningKey } from '../shared/lib/evidence.js';
import { intentPayload, messagePayload, sessionNonce, verifyTranscript } from '../shared/lib/negotiation.js';
import { amountsIn, createPhraser, templatePhrase } from '../shared/lib/phrasing.js';
import { BUYER_MANDATE, NODES } from '../scripts/exporter-nodes.mjs';

const B = 'did:web:buyer.example';
const S = 'did:web:seller.example';
// Each call for proposals carries a fresh nonce and an expiry 15 minutes after the tests' clock.
const fresh = () => ({ nonce: sessionNonce(), expiresAt: '2026-12-05T10:15:00Z' });
const CFP = { rfqLine: 'RFQ-26-114', cn: '72142000', product: 'B500C', tonnes: 500, incoterm: 'CIF Rotterdam', currency: 'EUR' };

async function setup({ phrase } = {}) {
  const kb = await generateSigningKey();
  const ks = await generateSigningKey();
  const jwks = { [`${B}#key-1`]: await exportPublicJwk(kb.publicKey), [`${S}#key-1`]: await exportPublicJwk(ks.publicKey) };
  const keyFor = async (kid) => jwks[kid] || null;
  const node = createExporterNode({ did: S, kid: `${S}#key-1`, privateKey: ks.privateKey, profile: { shortName: 'Seller', strategy: NODES.aegean.strategy }, keyFor, phrase, now: () => new Date('2026-12-05T10:00:00Z') });
  const signer = createBuyerSigner({ did: B, kid: `${B}#key-1`, privateKey: kb.privateKey, mandate: BUYER_MANDATE, keyFor, now: () => new Date('2026-12-05T10:00:00Z') });
  return { node, signer, keyFor };
}

const rpc = (session, data, id = 1) => sendMessageRequest({ id, session, data });

test('A2A node: answers a signed call for proposals with a signed offer in an A2A Message', async () => {
  const { node, signer, keyFor } = await setup();
  const cfp = messagePayload({ session: 's1', seq: 0, act: 'cfp', ...fresh(), from: B, to: S, terms: CFP, prev: null, at: '2026-12-05T10:00:00Z' });
  const signed = await signer.handle({ kind: 'message', transcript: [], payload: cfp });
  assert.equal(signed.ok, true, signed.reason);
  const out = await node.handle(rpc('s1', { kind: 'message', transcript: [signed.jws] }));
  assert.equal(out.jsonrpc, '2.0');
  const msg = out.result.message;
  assert.equal(msg.role, 'ROLE_AGENT');
  assert.equal(msg.contextId, 's1');
  assert.match(msg.parts[0].text, /Seller offers €558\.00\/t/);
  const reply = negotiationData(msg);
  const t = await verifyTranscript([signed.jws, reply.jws], keyFor);
  assert.equal(t.ok, true, t.reason);
  assert.equal(t.state, 'buyer_turn');
  assert.equal(decodeCompact(reply.jws).payload.prev, await jwsDigest(signed.jws));
});

test('A2A node: JSON-RPC errors for bad requests, and it refuses a forged or foreign transcript', async () => {
  const { node, signer } = await setup();
  assert.equal((await node.handle({ jsonrpc: '2.0', id: 1, method: 'tasks/get', params: {} })).error.code, -32601);
  assert.equal((await node.handle({ id: 1 })).error.code, -32600);
  assert.equal((await node.handle({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params: { message: { parts: [{ text: 'hi' }] } } })).error.code, -32602);
  // Accepted under the A2A 0.3 method name too.
  const cfp = messagePayload({ session: 's1', seq: 0, act: 'cfp', ...fresh(), from: B, to: S, terms: CFP, prev: null, at: 'x' });
  const { jws } = await signer.handle({ kind: 'message', transcript: [], payload: cfp });
  const old = rpc('s1', { kind: 'message', transcript: [jws] }); old.method = 'message/send';
  assert.ok((await node.handle(old)).result);
  // A message signed by someone else.
  const mallory = await generateSigningKey();
  const { signCompact } = await import('../shared/lib/jws.js');
  const forged = await signCompact(cfp, { privateKey: mallory.privateKey, kid: `${B}#key-1` });
  assert.match((await node.handle(rpc('s1', { kind: 'message', transcript: [forged] }))).error.message, /signature does not verify/);
  // A session addressed to another seller.
  const other = messagePayload({ ...cfp, ...fresh(), to: 'did:web:other.example' });
  const o = await signer.handle({ kind: 'message', transcript: [], payload: other });
  assert.match((await node.handle(rpc('s1', { kind: 'message', transcript: [o.jws] }))).error.message, /not the seller/);
});

test('full signed round over A2A, then the node countersigns only the intent that matches the agreement', async () => {
  const { node, signer, keyFor } = await setup();
  const buyer = { initial: 488, reservation: 561.38, beta: 0.7 };
  const { buyerMove } = await import('../shared/lib/negotiation.js');
  const transcript = [];
  let t = { state: 'start', head: null, messages: [] };
  const push = async (jws) => { transcript.push(jws); t = await verifyTranscript(transcript, keyFor); assert.ok(t.ok, t.reason); };
  await push((await signer.handle({ kind: 'message', transcript: [], payload: messagePayload({ session: 's2', seq: 0, act: 'cfp', ...fresh(), from: B, to: S, terms: CFP, prev: null, at: 'x' }) })).jws);
  while (!['agreed', 'no_deal'].includes(t.state)) {
    if (t.state === 'buyer_turn') {
      const mv = buyerMove(buyer, t);
      const r = await signer.handle({ kind: 'message', transcript, payload: messagePayload({ session: 's2', seq: transcript.length, act: mv.act, from: B, to: S, terms: mv.terms, prev: t.head, at: 'x' }) });
      assert.ok(r.ok, r.reason);
      await push(r.jws);
    } else {
      await push(negotiationData((await node.handle(rpc('s2', { kind: 'message', transcript }))).result.message).jws);
    }
  }
  assert.equal(t.state, 'agreed');
  assert.equal(t.agreed.priceEurPerTonne, 529);
  const payload = intentPayload({ id: 'PI-X', session: 's2', buyer: { did: B }, seller: { did: S }, terms: t.agreed, landed: {}, evidence: {}, transcriptHead: t.head, messages: transcript.length, at: 'x', validUntil: 'y' });
  // The signing service refuses an intent with other terms than the accepted offer.
  assert.match((await signer.handle({ kind: 'intent', transcript, payload: { ...payload, terms: { ...payload.terms, priceEurPerTonne: 520 } } })).reason, /differ from the accepted offer/);
  const one = await signer.handle({ kind: 'intent', transcript, payload });
  assert.ok(one.ok, one.reason);
  // The node refuses a cheaper intent even if the buyer signed it.
  const out = await node.handle(rpc('s2', { kind: 'intent', transcript, intent: one.intent }));
  const both = negotiationData(out.result.message).intent;
  const v = await verifyGeneral(both, keyFor);
  assert.equal(v.ok, true);
  assert.deepEqual(v.signatures.map((s) => s.role), ['buyer', 'exporter']);
  assert.match((await node.handle(rpc('s2', { kind: 'intent', transcript, intent: both }))).error.message, /already signed/);
});

test('buyer signing service enforces the mandate and the protocol, whatever the page asks', async () => {
  const { signer, node } = await setup();
  const cfp = (terms) => messagePayload({ session: 's', seq: 0, act: 'cfp', ...fresh(), from: B, to: S, terms, prev: null, at: 'x' });
  assert.match((await signer.handle({ kind: 'message', transcript: [], payload: cfp({ ...CFP, tonnes: 900 }) })).reason, /mandate/);
  assert.match((await signer.handle({ kind: 'message', transcript: [], payload: cfp({ ...CFP, rfqLine: 'RFQ-99' }) })).reason, /No signing mandate/);
  assert.match((await signer.handle({ kind: 'message', transcript: [], payload: { ...cfp(CFP), from: S, to: B } })).reason, /only as the buyer/);
  assert.match((await signer.handle({ kind: 'message', transcript: [], payload: { ...cfp(CFP), to: 'https://x' } })).reason, /did:web/);
  assert.match((await signer.handle({ kind: 'message', transcript: [], payload: { ...cfp(CFP), act: 'offer' } })).reason, /does not send "offer"/);
  // Above the cap: the service will not sign a counter or an acceptance over €575/t.
  const ok = await signer.handle({ kind: 'message', transcript: [], payload: cfp(CFP) });
  assert.ok(ok.ok);
  const offer = negotiationData((await node.handle(rpc('s', { kind: 'message', transcript: [ok.jws] }))).result.message).jws;
  const head = await jwsDigest(offer);
  const counter = (price) => messagePayload({ session: 's', seq: 2, act: 'counter', from: B, to: S, terms: { ...CFP, priceEurPerTonne: price }, prev: head, at: 'x' });
  assert.match((await signer.handle({ kind: 'message', transcript: [ok.jws, offer], payload: counter(580) })).reason, /above the mandate's cap of €575/);
  assert.match((await signer.handle({ kind: 'message', transcript: [ok.jws, offer], payload: { ...counter(500), prev: 'sha256:00' } })).reason, /prev does not point/);
  assert.ok((await signer.handle({ kind: 'message', transcript: [ok.jws, offer], payload: counter(500) })).ok);
});

test('phrasing: template by default; LLM wording only behind the flag, guarded and cached (mock client)', async () => {
  const offer = messagePayload({ session: 's', seq: 1, act: 'offer', from: S, to: B, terms: { ...CFP, priceEurPerTonne: 558 } });
  assert.equal(templatePhrase(offer, { fromName: 'Aegean Forge' }), 'Aegean Forge offers €558.00/t for 500 t B500C, CIF Rotterdam.');
  assert.deepEqual(amountsIn('We offer €558.00/t, or 1,250 EUR total; EUR 12'), [558, 1250, 12]);

  let calls = 0;
  const client = (text) => ({ messages: { create: async (req) => { calls += 1; assert.equal(req.model, 'claude-haiku-5-5'); return { content: [{ type: 'text', text }] }; } } });
  const off = createPhraser({ client: client('x') });
  assert.equal((await off(offer)).source, 'template');
  assert.equal(calls, 0, 'no call without the flag');

  const cache = {};
  const good = createPhraser({ enabled: true, client: client('Aegean Forge is pleased to offer €558.00/t for your 500 t.'), cache });
  assert.equal((await good(offer, { fromName: 'Aegean Forge' })).source, 'llm');
  assert.equal((await good(offer, { fromName: 'Aegean Forge' })).source, 'cache');
  assert.equal(calls, 1, 'the second identical message reused the cached wording');
  assert.equal(Object.keys(cache).length, 1);

  const liar = createPhraser({ enabled: true, client: client('We offer €540.00/t, our best price.') });
  const r = await liar(offer, { fromName: 'Aegean Forge' });
  assert.equal(r.source, 'template-guard', 'a changed figure is never shown');
  assert.match(r.text, /€558\.00/);
  const broken = createPhraser({ enabled: true, client: { messages: { create: async () => { throw new Error('529 overloaded'); } } } });
  assert.equal((await broken(offer)).source, 'template-after-error');
});

test('A2A node uses the phraser for its note but never for the signed terms', async () => {
  const phrase = createPhraser({ enabled: true, client: { messages: { create: async () => ({ content: [{ type: 'text', text: 'Delighted to quote €558.00/t.' }] }) } } });
  const { node, signer } = await setup({ phrase });
  const { jws } = await signer.handle({ kind: 'message', transcript: [], payload: messagePayload({ session: 's', seq: 0, act: 'cfp', ...fresh(), from: B, to: S, terms: CFP, prev: null, at: 'x' }) });
  const out = await node.handle(rpc('s', { kind: 'message', transcript: [jws] }));
  assert.equal(out.result.message.parts[0].text, 'Delighted to quote €558.00/t.');
  assert.equal(out.result.message.metadata.phrasing, 'llm');
  assert.equal(decodeCompact(negotiationData(out.result.message).jws).payload.terms.priceEurPerTonne, 558);
});

test('a public node refuses loopback did:web identifiers (no fetches into its own network)', async () => {
  const { makeResolver } = await import('../server/node/http.mjs');
  let fetched = 0;
  const f = async () => { fetched += 1; return { ok: true, json: async () => ({ id: 'did:web:localhost%3A9', assertionMethod: [], verificationMethod: [] }) }; };
  await assert.rejects(makeResolver(f, 'did:web:exporter.example')('did:web:localhost%3A9#key-1'), /Loopback identifier/);
  await assert.rejects(makeResolver(f, 'did:web:exporter.example')('did:web:127.0.0.1%3A8080#key-1'), /Loopback/);
  assert.equal(fetched, 0);
  assert.equal(await makeResolver(f, 'did:web:localhost%3A8081')('did:web:localhost%3A9#key-1'), null, 'a local node may resolve loopback peers');
});

test('sessions carry a nonce and expire: replayed or late requests are refused', async () => {
  const late = () => new Date('2026-12-05T10:20:00Z');
  const kb = await generateSigningKey();
  const ks = await generateSigningKey();
  const jwks = { [`${B}#key-1`]: await exportPublicJwk(kb.publicKey), [`${S}#key-1`]: await exportPublicJwk(ks.publicKey) };
  const keyFor = async (kid) => jwks[kid] || null;
  const { node, signer } = await setup();
  // A call for proposals without a nonce, or with an expiry too far ahead, is not signed.
  const bare = messagePayload({ session: 'n1', seq: 0, act: 'cfp', from: B, to: S, terms: CFP, prev: null, at: '2026-12-05T10:00:00Z' });
  assert.match((await signer.handle({ kind: 'message', transcript: [], payload: bare })).reason, /nonce/);
  const far = messagePayload({ ...bare, nonce: sessionNonce(), expiresAt: '2026-12-05T12:00:00Z' });
  assert.equal((await signer.handle({ kind: 'message', transcript: [], payload: far })).ok, false);
  // The same nonce cannot open a second session.
  const cfp = messagePayload({ ...bare, ...fresh() });
  const first = await signer.handle({ kind: 'message', transcript: [], payload: cfp });
  assert.equal(first.ok, true, first.reason);
  assert.match((await signer.handle({ kind: 'message', transcript: [], payload: { ...cfp, session: 'n2' } })).reason, /nonce was already used/);
  // Within the window the node answers; after expiresAt the same transcript is refused.
  assert.ok((await node.handle(rpc('n1', { kind: 'message', transcript: [first.jws] }))).result);
  const lateNode = createExporterNode({ did: S, kid: `${S}#key-1`, privateKey: ks.privateKey, profile: { shortName: 'Seller', strategy: NODES.aegean.strategy }, keyFor, now: late });
  const lateSigner = createBuyerSigner({ did: B, kid: `${B}#key-1`, privateKey: kb.privateKey, mandate: BUYER_MANDATE, keyFor, now: late });
  const { signCompact } = await import('../shared/lib/jws.js');
  const cfp2 = messagePayload({ ...bare, ...fresh() });
  const jws2 = await signCompact(cfp2, { privateKey: kb.privateKey, kid: `${B}#key-1` });
  assert.match((await lateNode.handle(rpc('n1', { kind: 'message', transcript: [jws2] }))).error.message, /expired/);
  const offer = messagePayload({ session: 'n1', seq: 1, act: 'counter', from: B, to: S, terms: { ...CFP, priceEurPerTonne: 500 }, prev: 'x', at: '2026-12-05T10:20:00Z' });
  assert.equal((await lateSigner.handle({ kind: 'message', transcript: [jws2], payload: offer })).ok, false);
  // A message dated after the expiry breaks the transcript for everyone, the auditor included.
  const r = (await import('../shared/lib/negotiation.js')).replay([cfp2, messagePayload({ session: 'n1', seq: 1, act: 'offer', from: S, to: B, terms: { ...CFP, priceEurPerTonne: 550 }, prev: 'x', at: '2026-12-05T10:16:00Z' })]);
  assert.equal(r.ok, false);
  assert.match(r.reason, /after the session expired/);
});
