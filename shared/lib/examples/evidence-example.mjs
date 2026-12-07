// Runnable example for shared/lib/evidence.js:  node shared/lib/examples/evidence-example.mjs
// tests/evidence-readme.test.mjs runs this file and checks that the README shows the same code.
import {
  didWebFromOrigin, exportPublicJwk, generateSigningKey, signPacket, verifyPacket,
} from '../evidence.js';

export async function example() {
  // 1. The supplier (issuer) and a verifier each hold an Ed25519 key.
  const issuerKey = await generateSigningKey();
  const verifierKey = await generateSigningKey();

  // 2. The supplier's identity is its own web origin: did:web:supplier.example
  const origin = 'https://supplier.example';
  const did = didWebFromOrigin(origin);
  const kid = `${did}#key-1`;

  // 3. The supplier signs a claim; the verifier signs the same digest.
  const packet = await signPacket({
    id: 'DEMO-0001',
    kind: 'cbam.emissions_declaration',
    claim: { issuer: did, goods: { cn: '72142000' }, emissions: { specificDirect: 0.412 }, validFrom: '2026-01-01', validUntil: '2026-12-31' },
    signers: [
      { role: 'issuer', kid, privateKey: issuerKey.privateKey },
      { role: 'verifier', kid: 'verifier:demo-lab#2026', privateKey: verifierKey.privateKey },
    ],
  });

  // 4. The buyer needs two things it does not take from the packet:
  //    the DID document served at https://supplier.example/.well-known/did.json (resolveDidWeb fetches it),
  //    and its own pinned list of verifier keys.
  const issuerDoc = {
    id: did,
    verificationMethod: [{ id: kid, type: 'JsonWebKey2020', controller: did, publicKeyJwk: await exportPublicJwk(issuerKey.publicKey) }],
    assertionMethod: [kid],
  };
  const trustedVerifiers = [{ kid: 'verifier:demo-lab#2026', name: 'Demo Lab', accreditation: 'demo', publicKeyJwk: await exportPublicJwk(verifierKey.publicKey) }];
  const options = { issuerDoc, trustedVerifiers, servedFrom: origin, asOf: '2026-06-01' };

  // 5. Verify. Then change one number and verify again.
  const genuine = await verifyPacket(packet, options);
  const tampered = await verifyPacket({ ...packet, claim: { ...packet.claim, emissions: { specificDirect: 0.411 } } }, options);

  return { genuine, tampered };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { genuine, tampered } = await example();
  console.log('genuine :', genuine.verdict, genuine.checks.map((c) => `${c.id}=${c.ok ? 'ok' : 'FAIL'}`).join(' '));
  console.log('tampered:', tampered.verdict, tampered.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`).join(' | '));
}
