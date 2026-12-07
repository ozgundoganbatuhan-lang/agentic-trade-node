// The negotiation protocol and strategies: state machine, concession curves, reservation
// prices, determinism, and the audit of a dual-signed intent (including every tamper case).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ROUNDS, TERMINAL, auditIntent, buyerMove, buyerReservation, concession, intentPayload, landedCost,
  messagePayload, plannedPrice, replay, sellerMove, verifyTranscript, BUNDLE_FORMAT, INTENT_TYP, MSG_TYP,
  sessionNonce,
} from '../shared/lib/negotiation.js';
import { addSignature, jwsDigest, signCompact, signGeneral } from '../shared/lib/jws.js';
import { b64url, exportPublicJwk, fromB64url, generateSigningKey } from '../shared/lib/evidence.js';
import { NODES } from '../scripts/exporter-nodes.mjs';

const CFP = { rfqLine: 'RFQ-26-114', cn: '72142000', product: 'B500C', tonnes: 500, incoterm: 'CIF Rotterdam', currency: 'EUR' };
const B = 'did:web:buyer.example';
const S = 'did:web:seller.example';
// Each call for proposals carries a fresh nonce and an expiry 15 minutes after the tests' clock.
const fresh = () => ({ nonce: sessionNonce(), expiresAt: '2026-12-05T10:15:00Z' });

/** Play a whole negotiation on payloads only (no signatures). */
function play(buyer, seller) {
  const msgs = [messagePayload({ session: 's1', seq: 0, act: 'cfp', nonce: '0'.repeat(32), expiresAt: '2026-12-05T10:15:00Z', from: B, to: S, terms: CFP })];
  let st = replay(msgs);
  while (!TERMINAL.has(st.state)) {
    const buyerTurn = st.state === 'buyer_turn';
    const mv = buyerTurn ? buyerMove(buyer, st) : sellerMove(seller, st);
    msgs.push(messagePayload({ session: 's1', seq: msgs.length, act: mv.act, from: buyerTurn ? B : S, to: buyerTurn ? S : B, terms: mv.terms, reason: mv.reason }));
    st = replay(msgs);
    assert.ok(st.ok, st.reason);
  }
  return { msgs, st };
}

const buyerFor = (cbam) => ({ initial: 488, reservation: buyerReservation({ landedCeilingEurPerTonne: 590, cbamEurPerTonne: cbam, mandateMaxEurPerTonne: 575 }), beta: 0.7 });

test('concession curves: endpoints, monotone, Boulware concedes later than Conceder', () => {
  const base = { initial: 560, reservation: 520, steps: 3 };
  for (const beta of [0.5, 1, 1.4]) {
    assert.equal(concession({ ...base, step: 0, beta }), 560);
    assert.equal(concession({ ...base, step: 3, beta }), 520);
    for (let k = 1; k <= 3; k++) assert.ok(concession({ ...base, step: k, beta }) <= concession({ ...base, step: k - 1, beta }));
  }
  assert.ok(concession({ ...base, step: 1, beta: 0.5 }) > concession({ ...base, step: 1, beta: 1.4 }), 'Boulware holds its price longer');
});

test('planned prices never cross a reservation price (rounding goes the safe way)', () => {
  for (let k = 0; k < MAX_ROUNDS; k++) {
    assert.ok(plannedPrice('buyer', { initial: 488, reservation: 561.38, beta: 0.7 }, k) <= 561.38);
    assert.ok(plannedPrice('seller', { initial: 558, reservation: 521.3, beta: 1 }, k) >= 521.3);
  }
});

test('reservation price = landed ceiling - CBAM per tonne, capped by the mandate', () => {
  assert.equal(buyerReservation({ landedCeilingEurPerTonne: 590, cbamEurPerTonne: 28.62, mandateMaxEurPerTonne: 575 }), 561.38);
  assert.equal(buyerReservation({ landedCeilingEurPerTonne: 700, cbamEurPerTonne: 10, mandateMaxEurPerTonne: 575 }), 575);
  assert.equal(landedCost(529, 28.62), 557.62);
});

test('the demo round is deterministic: Aegean agrees €529, Taurus €516, Marmara no deal', () => {
  const a = play(buyerFor(28.62), NODES.aegean.strategy);
  const t = play(buyerFor(53.15), NODES.taurus.strategy);
  const m = play(buyerFor(99.7), NODES.marmara.strategy);
  assert.equal(a.st.state, 'agreed'); assert.equal(a.st.agreed.priceEurPerTonne, 529);
  assert.equal(t.st.state, 'agreed'); assert.equal(t.st.agreed.priceEurPerTonne, 516);
  assert.equal(m.st.state, 'no_deal'); assert.equal(m.msgs.at(-1).act, 'reject');
  assert.ok(landedCost(529, 28.62) < landedCost(516, 53.15), 'lower price is not lower landed cost');
  // Same inputs, same moves.
  assert.deepEqual(play(buyerFor(28.62), NODES.aegean.strategy).msgs, a.msgs);
});

test('every agreement lies inside both reservation prices (sweep over strategies)', () => {
  for (const sb of [0.4, 0.7, 1, 1.6, 3]) for (const bb of [0.4, 0.7, 1, 2]) for (const floor of [480, 500, 520, 545, 560]) for (const cbam of [10, 40, 99.7]) {
    const buyer = { ...buyerFor(cbam), beta: bb };
    const seller = { initial: 570, reservation: floor, beta: sb };
    const { st, msgs } = play(buyer, seller);
    assert.ok(msgs.length <= 2 + 2 * MAX_ROUNDS);
    if (st.state === 'agreed') {
      assert.ok(st.agreed.priceEurPerTonne <= buyer.reservation, `buyer overpaid ${JSON.stringify({ sb, bb, floor, cbam })}`);
      assert.ok(st.agreed.priceEurPerTonne >= floor, `seller undersold ${JSON.stringify({ sb, bb, floor, cbam })}`);
    } else if (floor <= buyer.reservation - 10) {
      assert.fail(`a wide zone of agreement ended without a deal ${JSON.stringify({ sb, bb, floor, cbam })}`);
    }
  }
});

test('the state machine refuses illegal moves', () => {
  const cfp = messagePayload({ session: 's', seq: 0, act: 'cfp', ...fresh(), from: B, to: S, terms: CFP });
  const offer = messagePayload({ session: 's', seq: 1, act: 'offer', from: S, to: B, terms: { ...CFP, priceEurPerTonne: 550 } });
  const bad = (msgs, re) => { const r = replay(msgs); assert.equal(r.ok, false); assert.match(r.reason, re); };
  bad([{ ...cfp, act: 'offer' }], /not allowed/);
  bad([cfp, { ...offer, from: B, to: S }], /not allowed in state awaiting_offer/);
  bad([cfp, { ...offer, seq: 3 }], /sequence/);
  bad([cfp, { ...offer, session: 'other' }], /another session/);
  bad([cfp, { ...offer, terms: { ...offer.terms, tonnes: 400 } }], /tonnes differs/);
  bad([cfp, offer, messagePayload({ session: 's', seq: 2, act: 'accept', from: B, to: S, terms: { ...CFP, priceEurPerTonne: 540 } })], /repeat the other party's last offer/);
  bad([cfp, offer, messagePayload({ session: 's', seq: 2, act: 'counter', from: B, to: S, terms: { ...CFP, priceEurPerTonne: 500 } }),
    messagePayload({ session: 's', seq: 3, act: 'counter', from: S, to: B, terms: { ...CFP, priceEurPerTonne: 551 } })], /walked back/);
  bad([cfp, { ...offer, from: 'did:web:mallory.example' }], /not a party/);
  bad([{ ...cfp, terms: { ...CFP, priceEurPerTonne: 1 } }], /not a price/);
  bad([{ ...cfp, nonce: undefined }], /nonce/);
  bad([{ ...cfp, expiresAt: 'soon' }], /expiresAt/);
  bad([{ ...cfp, at: '2026-12-05T09:00:00Z' }], /within 15 minutes/);
  const closed = [cfp, offer, messagePayload({ session: 's', seq: 2, act: 'accept', from: B, to: S, terms: offer.terms })];
  assert.equal(replay(closed).state, 'agreed');
  bad([...closed, messagePayload({ session: 's', seq: 3, act: 'counter', from: S, to: B, terms: offer.terms })], /state agreed/);
});

// ---------------------------------------------------------------- signed transcript + intent
async function signedRound() {
  const keys = { [B]: await generateSigningKey(), [S]: await generateSigningKey() };
  const jwks = { [`${B}#key-1`]: await exportPublicJwk(keys[B].publicKey), [`${S}#key-1`]: await exportPublicJwk(keys[S].publicKey) };
  const keyFor = async (kid) => jwks[kid] || null;
  const { msgs } = play(buyerFor(28.62), NODES.aegean.strategy);
  const transcript = [];
  let prev = null;
  for (const m of msgs) {
    const jws = await signCompact({ ...m, prev }, { privateKey: keys[m.from].privateKey, kid: `${m.from}#key-1`, typ: MSG_TYP });
    transcript.push(jws);
    prev = await jwsDigest(jws);
  }
  const t = await verifyTranscript(transcript, keyFor);
  const payload = intentPayload({ id: 'PI-T', session: 's1', buyer: { did: B }, seller: { did: S }, terms: t.agreed, landed: {}, evidence: {}, transcriptHead: t.head, messages: transcript.length, at: '2026-12-05T00:00:00Z', validUntil: '2026-12-19' });
  let intent = await signGeneral(payload, [{ privateKey: keys[B].privateKey, kid: `${B}#key-1`, typ: INTENT_TYP, role: 'buyer' }]);
  intent = await addSignature(intent, { privateKey: keys[S].privateKey, kid: `${S}#key-1`, typ: INTENT_TYP, role: 'exporter' });
  return { keys, keyFor, transcript, bundle: { format: BUNDLE_FORMAT, intent, transcript } };
}

test('a signed transcript verifies; a dual-signed intent passes every audit check', async () => {
  const { bundle, keyFor } = await signedRound();
  const a = await auditIntent(bundle, keyFor);
  assert.equal(a.ok, true, JSON.stringify(a.checks.filter((c) => !c.ok)));
  assert.deepEqual(a.checks.map((c) => c.id), ['format', 'buyer_signature', 'exporter_signature', 'transcript', 'parties', 'terms_match', 'transcript_head']);
});

test('tamper cases fail visibly: price, one signature removed, transcript reordered, message edited, foreign key', async () => {
  const { bundle, keyFor, keys } = await signedRound();
  const failed = async (b) => (await auditIntent(b, keyFor)).checks.filter((c) => !c.ok).map((c) => c.id);
  const enc = new TextEncoder(); const dec = new TextDecoder();
  const edit = (b, f) => { const c = structuredClone(b); const p = JSON.parse(dec.decode(fromB64url(c.intent.payload))); f(p); c.intent.payload = b64url(enc.encode(JSON.stringify(p))); return c; };

  assert.deepEqual(await failed(edit(bundle, (p) => { p.terms.priceEurPerTonne -= 1; })), ['buyer_signature', 'exporter_signature', 'terms_match']);
  const one = structuredClone(bundle); one.intent.signatures.pop();
  assert.deepEqual(await failed(one), ['exporter_signature']);
  const swapped = structuredClone(bundle); [swapped.transcript[2], swapped.transcript[4]] = [swapped.transcript[4], swapped.transcript[2]];
  assert.ok((await failed(swapped)).includes('transcript'));
  const edited = structuredClone(bundle);
  const [h, , s] = edited.transcript[3].split('.');
  const p = JSON.parse(dec.decode(fromB64url(edited.transcript[3].split('.')[1]))); p.terms.priceEurPerTonne += 5;
  edited.transcript[3] = `${h}.${b64url(enc.encode(JSON.stringify(p)))}.${s}`;
  assert.ok((await failed(edited)).includes('transcript'));
  // A forger re-signs the edited intent with a key that is not the exporter's published key.
  const mallory = await generateSigningKey();
  const forged = edit(bundle, (x) => { x.terms.priceEurPerTonne -= 1; });
  forged.intent.signatures = [];
  const resigned = await addSignature(await addSignature(forged.intent, { privateKey: keys[B].privateKey, kid: `${B}#key-1`, typ: INTENT_TYP }), { privateKey: mallory.privateKey, kid: `${S}#key-1`, typ: INTENT_TYP });
  assert.deepEqual(await failed({ ...forged, intent: resigned }), ['exporter_signature', 'terms_match']);
});
