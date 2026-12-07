// JSON Web Signatures (RFC 7515) with Ed25519 (alg "EdDSA", RFC 8037), on WebCrypto only.
// Same code in the browser, in Node tests and in the node servers. No dependencies.
//
//   compact  header.payload.signature            one signer   (negotiation messages)
//   general  {payload, signatures:[...]}         many signers (the purchase intent: buyer + exporter)
//   detached JCS signature                        A2A Agent Card "signatures" (A2A 1.0 §8.4, RFC 8785)
//
// Any standard JOSE library verifies these objects; tests/jws.test.mjs checks that with node:crypto.
import { b64url, canonicalize, fromB64url, importPublicJwk, resolveDidWeb, sha256Hex } from './evidence.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const subtle = () => globalThis.crypto.subtle;
const b64json = (obj) => b64url(enc.encode(JSON.stringify(obj)));
const parseB64json = (s) => JSON.parse(dec.decode(fromB64url(s)));

export const ALG = 'EdDSA';

async function sign(privateKey, signingInput) {
  return b64url(await subtle().sign({ name: 'Ed25519' }, privateKey, enc.encode(signingInput)));
}
async function check(publicJwk, signingInput, signature) {
  try {
    const key = await importPublicJwk(publicJwk);
    return await subtle().verify({ name: 'Ed25519' }, key, fromB64url(signature), enc.encode(signingInput));
  } catch { return false; }
}

/** Compact JWS of a JSON payload (serialised as canonical JSON, so the bytes are reproducible). */
export async function signCompact(payload, { privateKey, kid, typ }) {
  const h = b64json({ alg: ALG, kid, ...(typ ? { typ } : {}) });
  const p = b64url(enc.encode(canonicalize(payload)));
  return `${h}.${p}.${await sign(privateKey, `${h}.${p}`)}`;
}

/** Decode without verifying. Throws on anything that is not a three-part JWS with JSON header and payload. */
export function decodeCompact(jws) {
  const parts = String(jws).split('.');
  if (parts.length !== 3 || parts.some((x) => !/^[A-Za-z0-9_-]*$/.test(x))) throw new Error('Not a compact JWS.');
  const header = parseB64json(parts[0]);
  const payload = parseB64json(parts[1]);
  return { header, payload, signingInput: `${parts[0]}.${parts[1]}`, signature: parts[2] };
}

export async function verifyCompact(jws, publicJwk) {
  let d;
  try { d = decodeCompact(jws); } catch (e) { return { ok: false, reason: e.message }; }
  if (d.header.alg !== ALG) return { ok: false, reason: `Unsupported alg ${d.header.alg}.`, ...d };
  const ok = await check(publicJwk, d.signingInput, d.signature);
  return { ok, reason: ok ? null : 'Signature does not verify.', header: d.header, payload: d.payload };
}

/** General JWS JSON serialisation (RFC 7515 §7.2.1): one payload, one entry per signer. */
export async function signGeneral(payload, signers) {
  let out = { payload: b64url(enc.encode(canonicalize(payload))), signatures: [] };
  for (const s of signers) out = await addSignature(out, s);
  return out;
}

/** Add one more signature over the same payload bytes; the earlier signatures stay valid. */
export async function addSignature(general, { privateKey, kid, typ, role }) {
  const protectedHeader = b64json({ alg: ALG, kid, ...(typ ? { typ } : {}) });
  const signature = await sign(privateKey, `${protectedHeader}.${general.payload}`);
  return { ...general, signatures: [...general.signatures, { protected: protectedHeader, ...(role ? { header: { role } } : {}), signature }] };
}

export function decodeGeneral(general) {
  if (!general || typeof general.payload !== 'string' || !Array.isArray(general.signatures)) throw new Error('Not a general JWS JSON object.');
  return {
    payload: parseB64json(general.payload),
    signatures: general.signatures.map((s) => ({ ...s, header: { ...(s.header || {}), ...parseB64json(s.protected) } })),
  };
}

/**
 * Verify every signature of a general JWS.
 * @param {(kid:string)=>Promise<object|null>} keyFor resolves a kid to a public JWK
 */
export async function verifyGeneral(general, keyFor) {
  let d;
  try { d = decodeGeneral(general); } catch (e) { return { ok: false, reason: e.message, signatures: [] }; }
  const signatures = [];
  for (const s of d.signatures) {
    const kid = s.header.kid;
    let jwk = null;
    let reason = null;
    try { jwk = await keyFor(kid); } catch (e) { reason = String(e.message || e); }
    const ok = !!jwk && s.header.alg === ALG && await check(jwk, `${s.protected}.${general.payload}`, s.signature);
    signatures.push({ kid, role: s.header.role || null, typ: s.header.typ || null, ok, reason: ok ? null : reason || (jwk ? 'Signature does not verify against the published key.' : `No published key for ${kid}.`) });
  }
  return { ok: signatures.length > 0 && signatures.every((s) => s.ok), payload: d.payload, signatures };
}

/**
 * A2A Agent Card signature (A2A 1.0 §8.4): the card without "signatures", canonicalised with
 * JCS (RFC 8785), signed as a JWS with a detached payload.
 */
export async function signAgentCard(card, { privateKey, kid }) {
  const { signatures, ...body } = card;
  const protectedHeader = b64json({ alg: ALG, kid, typ: 'JOSE' });
  const signature = await sign(privateKey, `${protectedHeader}.${b64url(enc.encode(canonicalize(body)))}`);
  return { ...card, signatures: [...(signatures || []), { protected: protectedHeader, signature }] };
}

export async function verifyAgentCard(card, keyFor) {
  const { signatures, ...body } = card || {};
  if (!Array.isArray(signatures) || !signatures.length) return { ok: false, reason: 'The card carries no signature.' };
  const input = b64url(enc.encode(canonicalize(body)));
  for (const s of signatures) {
    let header;
    try { header = parseB64json(s.protected); } catch { continue; }
    const jwk = await keyFor(header.kid).catch(() => null);
    if (jwk && header.alg === ALG && await check(jwk, `${s.protected}.${input}`, s.signature)) return { ok: true, kid: header.kid };
  }
  return { ok: false, reason: 'No card signature verifies against the publisher\'s did:web key.' };
}

/** Hash that links a message to the one before it (the transcript is a hash chain). */
export async function jwsDigest(compact) {
  return `sha256:${await sha256Hex(String(compact))}`;
}

/**
 * Resolves "did:web:host#key-1" to the public JWK in that host's did.json. Only keys listed as
 * assertion methods count. Results are cached per resolver.
 */
export function didKeyResolver(fetchImpl = fetch, { local = {} } = {}) {
  const docs = new Map();
  return async (kid) => {
    const [did] = String(kid || '').split('#');
    if (!did.startsWith('did:web:')) throw new Error(`Only did:web keys are accepted (${kid}).`);
    if (local[kid]) return local[kid];
    if (!docs.has(did)) docs.set(did, resolveDidWeb(did, fetchImpl));
    let doc;
    try { doc = await docs.get(did); } catch (e) { docs.delete(did); throw e; }
    if (!(doc.assertionMethod || []).includes(kid)) return null;
    return (doc.verificationMethod || []).find((m) => m.id === kid)?.publicKeyJwk || null;
  };
}
