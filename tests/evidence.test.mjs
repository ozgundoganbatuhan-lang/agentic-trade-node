import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalize, claimDigest, didWebFromOrigin, didWebUrl, exportPublicJwk, generateSigningKey, signPacket, verifyPacket,
} from '../shared/lib/evidence.js';

const ORIGIN = 'https://exporter.example';
const DID = didWebFromOrigin(ORIGIN);
const CLAIM = { issuer: DID, goods: { cn: '72142000' }, emissions: { specificDirect: 0.412 }, validFrom: '2026-10-20', validUntil: '2027-04-30' };

async function fixture() {
  const issuer = await generateSigningKey();
  const verifier = await generateSigningKey();
  const kid = `${DID}#key-1`;
  const issuerDoc = { id: DID, verificationMethod: [{ id: kid, publicKeyJwk: await exportPublicJwk(issuer.publicKey) }], assertionMethod: [kid] };
  const trustedVerifiers = [{ kid: 'verifier:lab#1', name: 'Lab', accreditation: 'X', publicKeyJwk: await exportPublicJwk(verifier.publicKey) }];
  const packet = await signPacket({ id: 'P1', kind: 'cbam.emissions_declaration', claim: structuredClone(CLAIM), signers: [
    { role: 'issuer', kid, privateKey: issuer.privateKey }, { role: 'verifier', kid: 'verifier:lab#1', privateKey: verifier.privateKey }] });
  return { packet, issuerDoc, trustedVerifiers };
}
const opts = (f) => ({ issuerDoc: f.issuerDoc, trustedVerifiers: f.trustedVerifiers, servedFrom: ORIGIN, asOf: '2026-12-03' });

test('canonical JSON sorts keys at every depth and drops undefined', () => {
  assert.equal(canonicalize({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: undefined } }), '{"a":{"d":[2,{"y":2,"z":1}]},"b":1}');
  assert.throws(() => canonicalize({ x: Infinity }));
});

test('did:web identifiers and URLs, with ports and loopback', () => {
  assert.equal(didWebFromOrigin('http://localhost:8081'), 'did:web:localhost%3A8081');
  assert.equal(didWebUrl('did:web:localhost%3A8081'), 'http://localhost:8081/.well-known/did.json');
  assert.equal(didWebUrl('did:web:exporter.example'), 'https://exporter.example/.well-known/did.json');
  assert.throws(() => didWebUrl('did:key:z6Mk'));
});

test('a genuine packet verifies', async () => {
  const f = await fixture();
  const r = await verifyPacket(f.packet, opts(f));
  assert.equal(r.verdict, 'verified', JSON.stringify(r.checks));
  assert.ok(r.checks.every((c) => c.ok));
  assert.equal(r.digest, await claimDigest(CLAIM));
});

test('changing one value fails the digest check (fail closed)', async () => {
  const f = await fixture();
  f.packet.claim.emissions.specificDirect = 0.411;
  const r = await verifyPacket(f.packet, opts(f));
  assert.equal(r.verdict, 'rejected');
  assert.equal(r.checks.find((c) => c.id === 'digest').ok, false);
});

test('a re-computed digest still fails both signatures', async () => {
  const f = await fixture();
  f.packet.claim.emissions.specificDirect = 0.1;
  f.packet.digest = await claimDigest(f.packet.claim);
  const r = await verifyPacket(f.packet, opts(f));
  assert.equal(r.checks.find((c) => c.id === 'issuer_signature').ok, false);
  assert.equal(r.checks.find((c) => c.id === 'verifier_signature').ok, false);
});

test('an unknown verifier, a foreign origin and an expired packet are rejected', async () => {
  const f = await fixture();
  let r = await verifyPacket(f.packet, { ...opts(f), trustedVerifiers: [] });
  assert.equal(r.checks.find((c) => c.id === 'verifier_signature').ok, false);
  r = await verifyPacket(f.packet, { ...opts(f), servedFrom: 'https://mirror.example' });
  assert.equal(r.checks.find((c) => c.id === 'origin_binding').ok, false);
  r = await verifyPacket(f.packet, { ...opts(f), asOf: '2027-06-01' });
  assert.equal(r.checks.find((c) => c.id === 'validity').ok, false);
  assert.equal(r.verdict, 'rejected');
});

test('a key not listed as assertionMethod, or another DID document, is rejected', async () => {
  const f = await fixture();
  const r1 = await verifyPacket(f.packet, { ...opts(f), issuerDoc: { ...f.issuerDoc, assertionMethod: [] } });
  assert.equal(r1.checks.find((c) => c.id === 'issuer_signature').ok, false);
  const r2 = await verifyPacket(f.packet, { ...opts(f), issuerDoc: { ...f.issuerDoc, id: 'did:web:evil.example' } });
  assert.equal(r2.checks.find((c) => c.id === 'issuer_signature').ok, false);
});
