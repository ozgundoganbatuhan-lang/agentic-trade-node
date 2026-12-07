// Verifiable trade evidence: canonical JSON, SHA-256 digests, Ed25519 signatures and
// did:web key resolution. Runs unchanged in the browser and in Node 20+ (WebCrypto only,
// no dependencies). Pure functions except resolveDidWeb/fetchPacket, which take a fetch.

export const FORMAT = 'atn-evidence/v1';

const enc = new TextEncoder();
const subtle = () => {
  const c = globalThis.crypto;
  if (!c || !c.subtle) throw new Error('WebCrypto is not available in this environment.');
  return c.subtle;
};

/** Canonical JSON (RFC 8785 style for the value space we use): sorted keys, no whitespace. */
export function canonicalize(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Non-finite number in claim.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64url(text) {
  const s = String(text).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export async function sha256Hex(text) {
  return hex(await subtle().digest('SHA-256', enc.encode(text)));
}

/** Digest of a claim, as written in packet.digest. */
export async function claimDigest(claim) {
  return `sha256:${await sha256Hex(canonicalize(claim))}`;
}

/** did:web identifier for an origin ("https://a.example:8443" -> "did:web:a.example%3A8443"). */
export function didWebFromOrigin(origin) {
  const u = new URL(origin);
  return `did:web:${u.port ? `${u.hostname}%3A${u.port}` : u.hostname}`;
}

/** The did.json URL for a did:web identifier. Loopback hosts resolve over http for local runs. */
export function didWebUrl(did) {
  const m = /^did:web:([^:#]+)$/.exec(String(did).split('#')[0]);
  if (!m) throw new Error(`Not a host-level did:web identifier: ${did}`);
  const host = decodeURIComponent(m[1]);
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(hostname);
  return `${loopback ? 'http' : 'https'}://${host}/.well-known/did.json`;
}

export async function generateSigningKey() {
  return subtle().generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
}
export async function exportPublicJwk(key) {
  const jwk = await subtle().exportKey('jwk', key);
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x };
}
export async function importPublicJwk(jwk) {
  if (!jwk || jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string') throw new Error('Unsupported public key (Ed25519 OKP JWK expected).');
  return subtle().importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, { name: 'Ed25519' }, true, ['verify']);
}
export async function importPrivateJwk(jwk) {
  return subtle().importKey('jwk', jwk, { name: 'Ed25519' }, true, ['sign']);
}

/** Short, human-checkable fingerprint of a public key. */
export async function keyFingerprint(jwk) {
  return (await sha256Hex(canonicalize({ crv: jwk.crv, kty: jwk.kty, x: jwk.x }))).slice(0, 16).replace(/(.{4})(?=.)/g, '$1:');
}

/**
 * Sign a claim. Each signer signs the UTF-8 bytes of the digest string.
 * @param {object} claim
 * @param {{role:string, kid:string, privateKey:CryptoKey}[]} signers
 */
export async function signPacket({ id, kind, claim, signers }) {
  const digest = await claimDigest(claim);
  const proofs = [];
  for (const s of signers) {
    const sig = await subtle().sign({ name: 'Ed25519' }, s.privateKey, enc.encode(digest));
    proofs.push({ role: s.role, kid: s.kid, alg: 'EdDSA', crv: 'Ed25519', signature: b64url(sig) });
  }
  return { format: FORMAT, id, kind, claim, digest, proofs };
}

/** Fetch and parse a did:web document. Fails closed on any mismatch. */
export async function resolveDidWeb(did, fetchImpl = fetch) {
  const url = didWebUrl(did);
  const res = await fetchImpl(url, { credentials: 'omit', cache: 'no-store' });
  if (!res.ok) throw new Error(`DID document ${url} answered HTTP ${res.status}.`);
  const doc = await res.json();
  if (doc.id !== did) throw new Error(`DID document id ${doc.id} does not match ${did}.`);
  return doc;
}

function methodFor(doc, kid) {
  const methods = Array.isArray(doc?.verificationMethod) ? doc.verificationMethod : [];
  const m = methods.find((v) => v.id === kid);
  if (!m) return null;
  const allowed = [...(doc.assertionMethod || [])];
  if (!allowed.includes(kid)) return null;
  return m.publicKeyJwk || null;
}

const DAY = 86400000;

/**
 * Verify an evidence packet.
 * Checks: format, digest recomputation, issuer signature against the did:web document
 * served by the issuer's own origin, verifier signature against a pinned trust list,
 * validity window, and (optionally) that the packet was served from the issuer origin.
 *
 * @param {object} packet
 * @param {object} opts
 * @param {object} opts.issuerDoc        resolved DID document of claim.issuer
 * @param {object[]} opts.trustedVerifiers  [{kid, name, accreditation, publicKeyJwk, sectors}]
 * @param {string} [opts.servedFrom]     origin the packet was fetched from
 * @param {string} [opts.asOf]           ISO date for the validity check (default today)
 */
export async function verifyPacket(packet, { issuerDoc, trustedVerifiers = [], servedFrom, asOf } = {}) {
  const checks = [];
  const add = (id, ok, detail) => checks.push({ id, ok: !!ok, detail });
  const fail = () => ({ ok: false, checks, verdict: 'rejected' });

  add('format', packet?.format === FORMAT && packet?.claim && Array.isArray(packet?.proofs), `Format ${packet?.format || 'missing'}`);
  if (!checks[0].ok) return fail();

  const recomputed = await claimDigest(packet.claim);
  add('digest', recomputed === packet.digest, recomputed === packet.digest ? `Digest matches ${recomputed.slice(0, 23)}…` : 'Claim content does not match its digest (tampered or corrupted).');

  const issuer = packet.claim.issuer;
  if (servedFrom) {
    let match = false;
    try { match = didWebFromOrigin(servedFrom) === issuer; } catch { match = false; }
    add('origin_binding', match, match ? `Served by the issuer's own origin (${new URL(servedFrom).host})` : `Packet served from ${servedFrom}, but the issuer is ${issuer}.`);
  }

  const issuerProof = packet.proofs.find((p) => p.role === 'issuer');
  let issuerOk = false;
  if (!issuerProof || !issuerDoc) {
    add('issuer_signature', false, 'No issuer proof or no DID document.');
  } else if (issuerDoc.id !== issuer || !issuerProof.kid.startsWith(`${issuer}#`)) {
    add('issuer_signature', false, `Key ${issuerProof.kid} is not controlled by ${issuer}.`);
  } else {
    const jwk = methodFor(issuerDoc, issuerProof.kid);
    if (!jwk) add('issuer_signature', false, `Key ${issuerProof.kid} is not an assertion method in the DID document.`);
    else {
      try {
        const key = await importPublicJwk(jwk);
        issuerOk = await subtle().verify({ name: 'Ed25519' }, key, fromB64url(issuerProof.signature), enc.encode(packet.digest));
      } catch { issuerOk = false; }
      add('issuer_signature', issuerOk, issuerOk ? `Ed25519 signature by ${issuerProof.kid} (fingerprint ${await keyFingerprint(jwk)})` : 'Issuer signature does not verify.');
    }
  }

  const verifierProof = packet.proofs.find((p) => p.role === 'verifier');
  let verifierOk = false;
  let verifierName = null;
  if (!verifierProof) {
    add('verifier_signature', false, 'No verifier signature.');
  } else {
    const anchor = trustedVerifiers.find((v) => v.kid === verifierProof.kid);
    if (!anchor) add('verifier_signature', false, `Verifier ${verifierProof.kid} is not on this buyer's trusted-verifier list.`);
    else {
      try {
        const key = await importPublicJwk(anchor.publicKeyJwk);
        verifierOk = await subtle().verify({ name: 'Ed25519' }, key, fromB64url(verifierProof.signature), enc.encode(packet.digest));
      } catch { verifierOk = false; }
      verifierName = anchor.name;
      add('verifier_signature', verifierOk, verifierOk ? `Attested by ${anchor.name} (${anchor.accreditation})` : 'Verifier signature does not verify.');
    }
  }

  const now = asOf ? Date.parse(asOf) : Date.now();
  const from = Date.parse(packet.claim.validFrom);
  const until = Date.parse(packet.claim.validUntil);
  const inWindow = Number.isFinite(from) && Number.isFinite(until) && now >= from && now <= until + DAY - 1;
  add('validity', inWindow, inWindow ? `Valid ${packet.claim.validFrom} to ${packet.claim.validUntil}` : `Outside its validity window (${packet.claim.validFrom} to ${packet.claim.validUntil}).`);

  const ok = checks.every((c) => c.ok);
  return { ok, verdict: ok ? 'verified' : 'rejected', checks, issuer, verifier: verifierName, digest: packet.digest };
}
