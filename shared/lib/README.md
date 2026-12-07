# evidence.js

Signed, checkable trade evidence in one file: canonical JSON, SHA-256 digests, Ed25519
signatures and `did:web` key lookup. It uses WebCrypto only, has no dependencies, and runs
unchanged in a browser and in Node.js 20 or later. It is independent of the rest of this
repository (MIT licence): copy `evidence.js` and import it.

## What a packet is

```json
{
  "format": "atn-evidence/v1",
  "id": "DEMO-0001",
  "kind": "cbam.emissions_declaration",
  "claim": { "issuer": "did:web:supplier.example", "validFrom": "2026-01-01", "validUntil": "2026-12-31" },
  "digest": "sha256:<hex of the canonical claim>",
  "proofs": [
    { "role": "issuer", "kid": "did:web:supplier.example#key-1", "alg": "EdDSA", "signature": "<base64url>" },
    { "role": "verifier", "kid": "verifier:demo-lab#2026", "alg": "EdDSA", "signature": "<base64url>" }
  ]
}
```

The claim can hold any JSON. Each proof is an Ed25519 signature over the digest string.

## What `verifyPacket` checks

| Check | Passes when |
| --- | --- |
| `format` | the packet has the expected format, a claim and proofs |
| `digest` | the SHA-256 of the canonical claim equals `digest` |
| `origin_binding` | the packet was fetched from the origin that `claim.issuer` (a `did:web`) names; only when `servedFrom` is given |
| `issuer_signature` | the issuer proof verifies with a key that the issuer's DID document lists under `assertionMethod` |
| `verifier_signature` | the verifier proof verifies with a key on the caller's own pinned list |
| `validity` | the check date is inside `validFrom` to `validUntil` |

It returns `{ ok, verdict: "verified" | "rejected", checks: [{ id, ok, detail }], issuer, verifier, digest }`.
Any failed check gives `rejected`; the caller should then ignore the claim.

## Example

This is the body of [`examples/evidence-example.mjs`](examples/evidence-example.mjs). Run it with
`node shared/lib/examples/evidence-example.mjs`. `tests/evidence-readme.test.mjs` runs the same
function and fails if this block and the file differ.

<!-- example:start -->
```js
import {
  didWebFromOrigin, exportPublicJwk, generateSigningKey, signPacket, verifyPacket,
} from './evidence.js';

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
```
<!-- example:end -->

Output:

```
genuine : verified format=ok digest=ok origin_binding=ok issuer_signature=ok verifier_signature=ok validity=ok
tampered: rejected digest: Claim content does not match its digest (tampered or corrupted).
```

In a real flow the buyer does not build `issuerDoc` by hand. It calls
`resolveDidWeb(packet.claim.issuer)`, which fetches `https://<host>/.well-known/did.json` and
refuses a document whose `id` differs.

## Functions

| Function | Use |
| --- | --- |
| `canonicalize(value)` | canonical JSON text: sorted keys, no whitespace, `undefined` dropped |
| `claimDigest(claim)` | `"sha256:" + hex` of the canonical claim |
| `generateSigningKey()` | a new Ed25519 key pair |
| `exportPublicJwk(key)`, `importPublicJwk(jwk)`, `importPrivateJwk(jwk)` | key conversion |
| `keyFingerprint(jwk)` | short fingerprint a person can compare |
| `didWebFromOrigin(origin)`, `didWebUrl(did)` | `did:web` identifier of an origin and the URL of its `did.json` |
| `resolveDidWeb(did, fetch?)` | fetch and check a DID document |
| `signPacket({ id, kind, claim, signers })` | build a signed packet |
| `verifyPacket(packet, { issuerDoc, trustedVerifiers, servedFrom?, asOf? })` | run the checks above |

## Limits

- Signatures prove who signed and that nothing changed. They do not prove the numbers are true.
  That depends on who the verifier is and why you trust its key.
- A second signature is only as independent as the key holder. In this repository's demo both
  keys are generated by the same build script, so the verifier there is a stand-in.
- No revocation, key rotation or timestamping. `did:web` trust rests on DNS and TLS of the issuer's host.
- The canonical form covers the JSON values used here (objects, arrays, strings, finite numbers,
  booleans, null). It is not a full RFC 8785 implementation for every number format.
