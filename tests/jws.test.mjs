// JWS (RFC 7515, EdDSA/Ed25519 per RFC 8037) and A2A Agent Card signatures. The interop test
// verifies our objects with node:crypto directly, so any standard JOSE implementation can.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify as nodeVerify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addSignature, decodeCompact, decodeGeneral, didKeyResolver, signAgentCard, signCompact, signGeneral, verifyAgentCard, verifyCompact, verifyGeneral,
} from '../shared/lib/jws.js';
import { canonicalize, exportPublicJwk, generateSigningKey } from '../shared/lib/evidence.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nodeCheck = (jwk, input, sig) => nodeVerify(null, Buffer.from(input), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(sig, 'base64url'));

test('compact JWS: signs canonical JSON, verifies, and any changed byte fails', async () => {
  const k = await generateSigningKey();
  const jwk = await exportPublicJwk(k.publicKey);
  const jws = await signCompact({ b: 2, a: 1 }, { privateKey: k.privateKey, kid: 'did:web:x.example#key-1', typ: 'atn-negotiation+jws' });
  const d = decodeCompact(jws);
  assert.deepEqual(d.header, { alg: 'EdDSA', kid: 'did:web:x.example#key-1', typ: 'atn-negotiation+jws' });
  assert.equal(Buffer.from(jws.split('.')[1], 'base64url').toString(), canonicalize({ a: 1, b: 2 }));
  assert.equal((await verifyCompact(jws, jwk)).ok, true);
  assert.equal(nodeCheck(jwk, d.signingInput, d.signature), true, 'node:crypto verifies it independently');
  const flipped = jws.slice(0, -2) + (jws.at(-2) === 'A' ? 'B' : 'A') + jws.at(-1);
  assert.equal((await verifyCompact(flipped, jwk)).ok, false);
  const other = await exportPublicJwk((await generateSigningKey()).publicKey);
  assert.equal((await verifyCompact(jws, other)).ok, false);
  assert.throws(() => decodeCompact('a.b'));
});

test('general JWS: two signers over one payload, each verifiable on its own (node:crypto too)', async () => {
  const a = await generateSigningKey();
  const b = await generateSigningKey();
  const keys = { 'did:web:a.example#key-1': await exportPublicJwk(a.publicKey), 'did:web:b.example#key-1': await exportPublicJwk(b.publicKey) };
  let g = await signGeneral({ id: 'PI-1', price: 529 }, [{ privateKey: a.privateKey, kid: 'did:web:a.example#key-1', role: 'buyer' }]);
  g = await addSignature(g, { privateKey: b.privateKey, kid: 'did:web:b.example#key-1', role: 'exporter' });
  assert.equal(g.signatures.length, 2);
  const r = await verifyGeneral(g, async (kid) => keys[kid]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.signatures.map((s) => s.role), ['buyer', 'exporter']);
  for (const s of g.signatures) {
    const kid = JSON.parse(Buffer.from(s.protected, 'base64url')).kid;
    assert.equal(nodeCheck(keys[kid], `${s.protected}.${g.payload}`, s.signature), true);
  }
  assert.equal(decodeGeneral(g).payload.price, 529);
  const bad = { ...g, payload: Buffer.from(JSON.stringify({ id: 'PI-1', price: 528 })).toString('base64url') };
  const rb = await verifyGeneral(bad, async (kid) => keys[kid]);
  assert.equal(rb.ok, false);
  assert.ok(rb.signatures.every((s) => !s.ok));
  const unknown = await verifyGeneral(g, async () => null);
  assert.match(unknown.signatures[0].reason, /No published key/);
});

test('A2A Agent Card signature (JCS + detached JWS): verifies, and fails after any edit', async () => {
  const k = await generateSigningKey();
  const jwk = await exportPublicJwk(k.publicKey);
  const card = await signAgentCard({ name: 'Node', skills: [{ id: 'rfq-negotiation' }] }, { privateKey: k.privateKey, kid: 'did:web:n.example#key-1' });
  const keyFor = async (kid) => (kid === 'did:web:n.example#key-1' ? jwk : null);
  assert.deepEqual(await verifyAgentCard(card, keyFor), { ok: true, kid: 'did:web:n.example#key-1' });
  // Key order does not matter (JCS), content does.
  const reordered = { skills: card.skills, signatures: card.signatures, name: card.name };
  assert.equal((await verifyAgentCard(reordered, keyFor)).ok, true);
  assert.equal((await verifyAgentCard({ ...card, name: 'Mallory' }, keyFor)).ok, false);
  assert.equal((await verifyAgentCard({ name: 'x' }, keyFor)).ok, false);
});

test('the built exporter cards are A2A 1.0 cards signed by their did:web key', async () => {
  const origins = JSON.parse(await readFile(path.join(ROOT, 'dist/origins.json'), 'utf8'));
  const files = { exporter: 'exporter', marmara: 'marmara', taurus: 'taurus' };
  for (const [site, dir] of Object.entries(files)) {
    const card = JSON.parse(await readFile(path.join(ROOT, 'dist', dir, '.well-known/agent-card.json'), 'utf8'));
    const did = JSON.parse(await readFile(path.join(ROOT, 'dist', dir, '.well-known/did.json'), 'utf8'));
    assert.equal(card.supportedInterfaces[0].protocolVersion, '1.0');
    assert.equal(card.supportedInterfaces[0].protocolBinding, 'JSONRPC');
    assert.equal(card.supportedInterfaces[0].url, `${origins[site]}/a2a`);
    assert.ok(card.skills.some((s) => s.id === 'rfq-negotiation' && s.tags.includes('cn:72142000')));
    const local = didKeyResolver(async () => ({ ok: true, json: async () => did }));
    assert.equal((await verifyAgentCard(card, local)).ok, true, `${site} card signature`);
  }
});
