#!/usr/bin/env node
// Builds the two open agentic websites into dist/buyer and dist/exporter.
//
//   node scripts/build.mjs                       local origins (127.0.0.1:8080 and localhost:8081)
//   node scripts/build.mjs --buyer-origin https://buyer.example --exporter-origin https://exporter.example
//
// Steps per site: copy the source and the shared libraries, copy the agentify-website browser
// runtime unchanged, substitute the origins, sign the exporter's evidence (Ed25519, did:web),
// publish the buyer's trusted-verifier list, then run the official build_network.mjs, which
// writes <network>.network.json, the action bridge and the discovery files and validates them.
//
// LLM mode. The manifest's llm_router.mock must say what the site's router really serves:
//   mock: true   the rule-based model (no LLM)         ATN_LLM_MODE=deterministic, or no key
//   mock: false  Claude Haiku, paid for by the site    ATN_LLM_MODE=anthropic, or a key is found
// A local build looks for a key (ANTHROPIC_API_KEY or ~/.config/anthropic/key). A --prod build
// cannot see the host's secrets, so it publishes mock: true unless ATN_LLM_MODE=anthropic says
// the host will have ANTHROPIC_API_KEY. The mode is also written to api/_router/published-mode.json,
// and a bundle published as mock stays rule-based. The local dev server rewrites the field on
// each request from the mode it actually runs in.
import { cp, mkdir, readFile, rm, writeFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  didWebFromOrigin, exportPublicJwk, generateSigningKey, importPrivateJwk, keyFingerprint, signPacket,
} from '../shared/lib/evidence.js';
import { claims, VERIFIER } from './evidence-claims.mjs';
import { BUYER_MANDATE, NODES } from './exporter-nodes.mjs';
import { signAgentCard } from '../shared/lib/jws.js';
import { resolveKey } from '../server/router/index.mjs';
import { ANTHROPIC_MODEL } from '../server/router/anthropic.mjs';
import { DETERMINISTIC_MODEL } from '../server/router/deterministic.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = path.join(ROOT, 'vendor/agentify-website');

function args(argv) {
  const out = {
    buyer: 'http://127.0.0.1:8080', exporter: 'http://localhost:8081',
    marmara: 'http://localhost:8082', taurus: 'http://localhost:8083', auditor: 'http://localhost:8090',
    out: path.join(ROOT, 'dist'), check: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--buyer-origin') out.buyer = argv[++i];
    else if (a === '--exporter-origin') out.exporter = argv[++i];
    else if (a === '--out') out.out = path.resolve(argv[++i]);
    else if (a === '--prod') {
      out.buyer = process.env.ATN_BUYER_ORIGIN || out.buyer;
      out.exporter = process.env.ATN_EXPORTER_ORIGIN || out.exporter;
      out.marmara = process.env.ATN_MARMARA_ORIGIN || out.marmara;
      out.taurus = process.env.ATN_TAURUS_ORIGIN || out.taurus;
      out.auditor = process.env.ATN_AUDITOR_ORIGIN || out.auditor;
      if (![out.buyer, out.exporter, out.marmara, out.taurus, out.auditor].every((o) => /^https:/.test(o))) {
        throw new Error('--prod needs ATN_BUYER_ORIGIN, ATN_EXPORTER_ORIGIN, ATN_MARMARA_ORIGIN, ATN_TAURUS_ORIGIN and ATN_AUDITOR_ORIGIN set to https:// origins.');
      }
    }
  }
  for (const k of ['buyer', 'exporter', 'marmara', 'taurus', 'auditor']) out[k] = new URL(out[k]).origin;
  const asked = (process.env.ATN_LLM_MODE || '').toLowerCase();
  const prod = argv.includes('--prod');
  if (asked === 'anthropic') out.llm = 'anthropic';
  else if (asked === 'deterministic') out.llm = 'deterministic';
  else out.llm = !prod && resolveKey() ? 'anthropic' : 'deterministic';
  return out;
}

const SITES = {
  buyer: { network: 'northgate_buyer_desk', title: 'Northgate Sourcing Desk' },
  exporter: { network: 'aegean_forge_exporter', title: 'Aegean Forge Export Desk' },
};

async function keyPair(name) {
  const dir = path.join(ROOT, '.keys');
  const file = path.join(dir, `${name}.private.jwk.json`);
  await mkdir(dir, { recursive: true });
  if (!existsSync(file)) {
    const kp = await generateSigningKey();
    const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
    await writeFile(file, JSON.stringify(jwk, null, 2), { mode: 0o600 });
  }
  const jwk = JSON.parse(await readFile(file, 'utf8'));
  const privateKey = await importPrivateJwk(jwk);
  const publicJwk = { kty: jwk.kty, crv: jwk.crv, x: jwk.x };
  return { privateKey, publicJwk };
}

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p));
    else out.push(p);
  }
  return out;
}

async function substitute(dir, vars) {
  for (const f of await walk(dir)) {
    if (!/\.(hocon|json|html|js|css|md|txt)$/.test(f) || f.includes(`${path.sep}runtime${path.sep}`)) continue;
    let s = await readFile(f, 'utf8');
    if (!s.includes('%%')) continue;
    for (const [k, v] of Object.entries(vars)) s = s.split(`%%${k}%%`).join(v);
    await writeFile(f, s);
  }
}

function headersFile(network) {
  const cors = ['/agent-manifest.json', `/${network}.network.json`, '/links.json', '/agent-mcp.json',
    '/.well-known/nsdeploy.json', '/.well-known/nsdeploy-agent.json', '/.well-known/agent-card.json', '/.well-known/did.json',
    '/evidence/*', '/trust/*', '/drills/*', '/discovery/*'];
  return [
    ...cors.flatMap((p) => [p, '  Access-Control-Allow-Origin: *']),
    '/runtime/sandbox-worker.js',
    "  Content-Security-Policy: default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'",
    '/*',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '',
  ].join('\n');
}

function vercelJson(network) {
  const cors = [
    'agent-manifest.json', `${network}.network.json`, 'links.json', 'agent-mcp.json',
    '.well-known/(.*)', 'evidence/(.*)', 'trust/(.*)', 'drills/(.*)', 'discovery/(.*)',
  ];
  return {
    $schema: 'https://openapi.vercel.sh/vercel.json',
    cleanUrls: false,
    headers: [
      ...cors.map((source) => ({ source: `/${source}`, headers: [{ key: 'Access-Control-Allow-Origin', value: '*' }, { key: 'Cache-Control', value: 'no-store' }] })),
      { source: '/runtime/sandbox-worker.js', headers: [{ key: 'Content-Security-Policy', value: "default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'" }] },
      { source: '/(.*)', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' }] },
    ],
    rewrites: [
      { source: '/api/llm/v1/:path*', destination: '/api/llm?route=:path*' },
      { source: '/a2a', destination: '/api/a2a' },
      { source: '/api/negotiation/sign', destination: '/api/negotiation-sign' },
    ],
  };
}

function agentCard({ name, description, origin, network, skills }) {
  return {
    protocolVersion: '0.3.0',
    name,
    description,
    url: `${origin}/${network}`,
    preferredTransport: 'JSONRPC',
    version: '1.0.0',
    provider: { organization: `${name} (fictional demo)`, url: origin },
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain', 'application/json'],
    skills,
    'x-open-agentic-web': {
      note: 'Discovery metadata only. The agent network runs in the caller\'s browser per the Open Agentic Web MVP spec 0.3; this card is not an A2A execution endpoint.',
      manifest: `${origin}/agent-manifest.json`,
      network: `${origin}/${network}.network.json`,
    },
  };
}

/**
 * An A2A 1.0 Agent Card for an exporter's negotiation node, signed with the exporter's did:web
 * key (A2A 1.0 section 8.4: JCS, RFC 8785, detached JWS). Discovery checks this signature.
 */
async function exporterCard({ node, origin, network, evidence, key }) {
  const did = didWebFromOrigin(origin);
  const card = {
    name: node.name,
    description: `${node.company}: fictional Turkish exporter of B500C rebar. Negotiates RFQs over A2A with signed offers (atn-negotiation/v1) and hands out signed CBAM evidence.`,
    version: '1.0.0',
    provider: { organization: `${node.company}`, url: origin },
    supportedInterfaces: [{ url: `${origin}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extensions: [{
        uri: 'urn:x-atn:a2a-extension:atn-negotiation/v1',
        description: 'Signed RFQ negotiation: every message is an Ed25519 compact JWS (kid on the did:web below) chained by SHA-256; the purchase intent is a general JWS signed by both parties.',
        required: true,
        params: { did, evidenceIndex: `${origin}/evidence/index.json`, cn: ['72142000'], maxRounds: 4 },
      }],
    },
    defaultInputModes: ['application/json', 'text/plain'],
    defaultOutputModes: ['application/json', 'text/plain'],
    skills: [
      { id: 'rfq-negotiation', name: 'RFQ negotiation', description: 'Quote and negotiate a steel RFQ (CIF Rotterdam). Offers are signed; accepted terms are countersigned into a purchase intent.', tags: ['trade', 'negotiation', 'cn:72142000', 'rebar'], examples: ['Quote 500 t B500C rebar CIF Rotterdam, delivery December 2026.'], inputModes: ['application/json'], outputModes: ['application/json', 'text/plain'] },
      { id: 'signed-evidence', name: 'Signed CBAM evidence', description: 'Ed25519-signed CBAM emissions declarations: issuer did:web plus a second signature from a verifier key the buyer pins.', tags: ['cbam', 'verifiable-evidence'], examples: ['Signed CBAM declaration for CN 72142000.'], inputModes: ['text/plain'], outputModes: ['application/json'] },
      ...(network ? [{ id: 'open-agentic-web-network', name: 'Open Agentic Web network', description: `Neuro SAN network for the Open Agentic Web MVP 0.3 runtime: ${origin}/${network}.network.json (runs in the caller's browser).`, tags: ['open-agentic-web'], examples: ['What can you export?'], inputModes: ['text/plain'], outputModes: ['text/plain'] }] : []),
    ],
    ...(network ? { 'x-open-agentic-web': { manifest: `${origin}/agent-manifest.json`, network: `${origin}/${network}.network.json` } } : {}),
  };
  void evidence;
  return signAgentCard(card, { privateKey: key.privateKey, kid: `${did}#key-1` });
}

function didDocument(origin, publicJwk, serviceType, serviceEndpoint) {
  const did = didWebFromOrigin(origin);
  const kid = `${did}#key-1`;
  return {
    '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/suites/jws-2020/v1'],
    id: did,
    verificationMethod: [{ id: kid, type: 'JsonWebKey2020', controller: did, publicKeyJwk: publicJwk }],
    assertionMethod: [kid],
    service: [{ id: `${did}#agent`, type: serviceType, serviceEndpoint }],
  };
}

async function signEvidence(dst, origin, list, keys, issuerKey) {
  const did = didWebFromOrigin(origin);
  const kid = `${did}#key-1`;
  await mkdir(path.join(dst, 'evidence'), { recursive: true });
  const index = [];
  for (const c of list) {
    const packet = await signPacket({
      id: c.id, kind: c.kind, claim: c.claim,
      signers: [
        { role: 'issuer', kid, privateKey: issuerKey.privateKey },
        { role: 'verifier', kid: VERIFIER.kid, privateKey: keys.verifier.privateKey },
      ],
    });
    await writeFile(path.join(dst, 'evidence', c.file), JSON.stringify(packet, null, 2));
    index.push({ id: c.id, kind: c.kind, cn: c.claim.goods?.cn, url: `${origin}/evidence/${c.file}`, digest: packet.digest });
  }
  await writeFile(path.join(dst, 'evidence/index.json'), JSON.stringify({ issuer: did, packets: index }, null, 2));
}

/** Server functions for the negotiation endpoints (same code as server/dev.mjs runs). */
async function writeNodeApi(dst, kind, config) {
  await mkdir(path.join(dst, 'api/_node'), { recursive: true });
  const http = (await readFile(path.join(ROOT, 'server/node/http.mjs'), 'utf8')).split('../../shared/lib/').join('../../lib/');
  await writeFile(path.join(dst, 'api/_node/http.mjs'), http);
  await writeFile(path.join(dst, 'api/_node/config.json'), `${JSON.stringify(config, null, 2)}\n`);
  const keyNote = '// The private key comes from the ATN_SIGNING_KEY_JWK environment variable (an Ed25519 private JWK).';
  if (kind === 'a2a') {
    await writeFile(path.join(dst, 'api/a2a.js'), `${keyNote}
import { readFileSync } from 'node:fs';
import { a2aHandler, exporterNode, phraserFromEnv } from './_node/http.mjs';
const config = JSON.parse(readFileSync(new URL('./_node/config.json', import.meta.url), 'utf8'));
const node = (async () => exporterNode({ ...config, privateJwk: JSON.parse(process.env.ATN_SIGNING_KEY_JWK || 'null'), phrase: await phraserFromEnv() }))();
const handle = a2aHandler(node);
export default function handler(req, res) { return handle(req, res); }
`);
  } else {
    await writeFile(path.join(dst, 'api/negotiation-sign.js'), `${keyNote}
import { readFileSync } from 'node:fs';
import { buyerSigner, signerHandler } from './_node/http.mjs';
const config = JSON.parse(readFileSync(new URL('./_node/config.json', import.meta.url), 'utf8'));
const handle = signerHandler(buyerSigner({ ...config, privateJwk: JSON.parse(process.env.ATN_SIGNING_KEY_JWK || 'null') }), config.origin);
export default function handler(req, res) { return handle(req, res); }
`);
  }
}

async function buildSite(site, opts, keys) {
  const { network } = SITES[site];
  const src = path.join(ROOT, 'sites', site);
  const dst = path.join(opts.out, site);
  await rm(dst, { recursive: true, force: true });
  await mkdir(dst, { recursive: true });
  await cp(src, dst, { recursive: true });
  await cp(path.join(VENDOR, 'runtime'), path.join(dst, 'runtime'), { recursive: true });
  await cp(path.join(ROOT, 'shared/lib'), path.join(dst, 'lib'), { recursive: true });
  await cp(path.join(ROOT, 'shared/data'), path.join(dst, 'data'), { recursive: true });
  await cp(path.join(ROOT, 'shared/ui/base.css'), path.join(dst, 'css/base.css'));
  await cp(path.join(ROOT, 'shared/ui/favicon.svg'), path.join(dst, 'favicon.svg'));
  await cp(path.join(ROOT, 'shared/ui/site-kit.js'), path.join(dst, 'js/site-kit.js'));
  const self = site === 'buyer' ? opts.buyer : opts.exporter;
  const vars = {
    BUYER_ORIGIN: opts.buyer,
    EXPORTER_ORIGIN: opts.exporter,
    SELF_ORIGIN: self,
    SELF_DID: didWebFromOrigin(self),
    BUYER_DID: didWebFromOrigin(opts.buyer),
    MARMARA_ORIGIN: opts.marmara,
    TAURUS_ORIGIN: opts.taurus,
    AUDITOR_ORIGIN: opts.auditor,
  };
  await substitute(dst, vars);
  await mkdir(path.join(dst, '.well-known'), { recursive: true });
  // Say truthfully what the site's router serves (see "LLM mode" at the top of this file).
  for (const file of ['agent-manifest.json', 'drills/agent-manifest.json']) {
    const manifestPath = path.join(dst, file);
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    // The guard drills always run on the rule-based model, in every mode.
    const live = opts.llm === 'anthropic' && !file.startsWith('drills/');
    manifest.llm_router.mock = !live;
    manifest.llm_router.served_model = live ? ANTHROPIC_MODEL : DETERMINISTIC_MODEL;
    manifest.llm_router.served_model_note = live
      ? 'Claude Haiku through the site-paid router. If the provider fails, a rule-based fallback answers and the page says so.'
      : 'Rule-based demo model: fixed rules over tool results, no LLM. The model name in the network file is ignored.';
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  if (site === 'exporter') {
    const did = didWebFromOrigin(opts.exporter);
    const doc = didDocument(opts.exporter, keys.issuer.publicJwk, 'OpenAgenticWebNetwork', `${opts.exporter}/${network}`);
    doc.service[0].id = `${did}#agent-network`;
    doc.service.push({ id: `${did}#a2a`, type: 'A2AAgentCard', serviceEndpoint: `${opts.exporter}/.well-known/agent-card.json` });
    await writeFile(path.join(dst, '.well-known/did.json'), JSON.stringify(doc, null, 2));
    await signEvidence(dst, opts.exporter, claims(did), keys, keys.issuer);
    await writeFile(path.join(dst, '.well-known/agent-card.json'), JSON.stringify(await exporterCard({ node: NODES.aegean, origin: opts.exporter, network, key: keys.issuer }), null, 2));
    await writeNodeApi(dst, 'a2a', { did, profile: { shortName: NODES.aegean.shortName, strategy: NODES.aegean.strategy } });
  } else {
    await mkdir(path.join(dst, 'trust'), { recursive: true });
    await writeFile(path.join(dst, 'trust/verifiers.json'), JSON.stringify({
      owner: 'Northgate Building Supply B.V. (fictional)',
      note: 'Verifier keys this buyer accepts. Keys are pinned here, not fetched from suppliers. Demo: the one verifier listed is fictional and its key is generated by this repository\'s build script, so it is not independent of the exporter.',
      verifiers: [{ ...VERIFIER, publicKeyJwk: keys.verifier.publicJwk, fingerprint: await keyFingerprint(keys.verifier.publicJwk) }],
    }, null, 2));
    // Signed like the exporters' cards (JCS + Ed25519 JWS, key in the buyer's own did.json), so
    // a caller, or the agent probe, can tell this host published it.
    await writeFile(path.join(dst, '.well-known/agent-card.json'), JSON.stringify(await signAgentCard(agentCard({
      name: 'Northgate Sourcing Desk', network, origin: opts.buyer,
      description: 'Fictional Rotterdam importer: sources CBAM/EUDR goods from suppliers\' agentic websites and verifies their signed evidence in code.',
      skills: [
        { id: 'open-rfqs', name: 'Open RFQs', description: 'Open requests for quotation with CN codes, tonnes and customs release dates.', tags: ['procurement'] },
        { id: 'verify', name: 'Evidence verification', description: 'Verifies signed CBAM/EUDR packets and prices CBAM with verified vs default values.', tags: ['cbam', 'eudr'] },
      ],
    }), { privateKey: keys.buyer.privateKey, kid: `${didWebFromOrigin(opts.buyer)}#key-1` }), null, 2));
    // The buyer's own signing identity (its signing service holds the private key) and the
    // candidate domains its discovery step starts from.
    await writeFile(path.join(dst, '.well-known/did.json'), JSON.stringify(didDocument(opts.buyer, keys.buyer.publicJwk, 'OpenAgenticWebNetwork', `${opts.buyer}/${network}`), null, 2));
    await mkdir(path.join(dst, 'discovery'), { recursive: true });
    await writeFile(path.join(dst, 'discovery/seeds.json'), JSON.stringify({
      note: 'Candidate supplier domains, as a buyer would collect them (trade-fair exhibitor list, a search, a referral). Nothing here is trusted: each domain must publish a signed A2A Agent Card that offers rfq-negotiation for the CN code.',
      query: { cn: '72142000', product: 'B500C rebar', skill: 'rfq-negotiation' },
      candidates: [opts.exporter, opts.marmara, opts.auditor, opts.taurus],
    }, null, 2));
    await writeNodeApi(dst, 'signer', { did: didWebFromOrigin(opts.buyer), origin: opts.buyer, mandate: BUYER_MANDATE });
  }

  await writeFile(path.join(dst, '_headers'), headersFile(network));
  await writeFile(path.join(dst, 'vercel.json'), JSON.stringify(vercelJson(network), null, 2));
  // Serverless router for hosts like Vercel (same code as the local dev server).
  await mkdir(path.join(dst, 'api/_router'), { recursive: true });
  for (const f of ['index.mjs', 'anthropic.mjs', 'deterministic.mjs']) await cp(path.join(ROOT, 'server/router', f), path.join(dst, 'api/_router', f));
  await writeFile(path.join(dst, 'api/_router/published-mode.json'), `${JSON.stringify({ mode: opts.llm })}\n`);
  await writeFile(path.join(dst, 'api/llm.js'), "import { nodeHandler } from './_router/index.mjs';\nexport default function handler(req, res) { return nodeHandler(req, res, { log: (m) => console.log(m) }); }\n");
  await writeFile(path.join(dst, 'package.json'), JSON.stringify({ name: `atn-${site}`, private: true, type: 'module', engines: { node: '22.x' }, dependencies: { '@anthropic-ai/sdk': '^1.17.0' } }, null, 2));

  // The official build: HOCON -> network.json, bridge page, discovery files, validation.
  const run = (extra = []) => execFileSync(process.execPath, [path.join(VENDOR, 'scripts/build_network.mjs'), path.join(dst, `${network}.hocon`), '--manifest', path.join(dst, 'agent-manifest.json'), ...extra], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const outText = run();
  if (opts.check) run(['--check']);
  return outText;
}

/** A lightweight exporter node: page, signed Agent Card, did:web, signed evidence and an A2A endpoint. */
async function buildNode(id, opts, keys) {
  const node = NODES[id];
  const origin = opts[id];
  const did = didWebFromOrigin(origin);
  const dst = path.join(opts.out, id);
  await rm(dst, { recursive: true, force: true });
  await mkdir(path.join(dst, '.well-known'), { recursive: true });
  await cp(path.join(ROOT, 'sites/node'), dst, { recursive: true });
  await cp(path.join(ROOT, 'shared/lib'), path.join(dst, 'lib'), { recursive: true });
  await cp(path.join(ROOT, 'shared/ui/base.css'), path.join(dst, 'css/base.css'));
  const claim = node.claim(did);
  await substitute(dst, {
    SELF_ORIGIN: origin, SELF_DID: did, BUYER_ORIGIN: opts.buyer, NODE_NAME: node.name, NODE_SHORT: node.shortName,
    NODE_COMPANY: node.company, NODE_CITY: node.city, NODE_ROUTE: node.route, NODE_ACCENT: node.accent, NODE_MARK: node.mark,
    NODE_PACKET: claim.id, NODE_PACKET_FILE: claim.file, NODE_VALID_UNTIL: claim.claim.validUntil,
  });
  await writeFile(path.join(dst, '.well-known/did.json'), JSON.stringify(didDocument(origin, keys[id].publicJwk, 'A2AAgentCard', `${origin}/.well-known/agent-card.json`), null, 2));
  await signEvidence(dst, origin, [claim], keys, keys[id]);
  await writeFile(path.join(dst, '.well-known/agent-card.json'), JSON.stringify(await exporterCard({ node, origin, key: keys[id] }), null, 2));
  await writeNodeApi(dst, 'a2a', { did, profile: { shortName: node.shortName, strategy: node.strategy } });
  await writeFile(path.join(dst, '_headers'), headersFile('none'));
  await writeFile(path.join(dst, 'vercel.json'), JSON.stringify(vercelJson('none'), null, 2));
  await writeFile(path.join(dst, 'package.json'), JSON.stringify({ name: `atn-${id}`, private: true, type: 'module', engines: { node: '22.x' } }, null, 2));
}

/** The independent auditor: a static page with no keys and no server. */
async function buildAuditor(opts) {
  const dst = path.join(opts.out, 'auditor');
  await rm(dst, { recursive: true, force: true });
  await cp(path.join(ROOT, 'sites/auditor'), dst, { recursive: true });
  await cp(path.join(ROOT, 'shared/lib'), path.join(dst, 'lib'), { recursive: true });
  // The agent probe validates other sites' networks with the unmodified runtime, copied as is.
  await cp(path.join(VENDOR, 'runtime'), path.join(dst, 'runtime'), { recursive: true });
  await cp(path.join(ROOT, 'shared/ui/base.css'), path.join(dst, 'css/base.css'));
  await cp(path.join(ROOT, 'shared/ui/favicon.svg'), path.join(dst, 'favicon.svg'));
  await substitute(dst, { SELF_ORIGIN: opts.auditor, BUYER_ORIGIN: opts.buyer, EXPORTER_ORIGIN: opts.exporter });
}

const opts = args(process.argv.slice(2));
const keys = {
  issuer: await keyPair('exporter-issuer'), verifier: await keyPair('verifier'), buyer: await keyPair('buyer-signer'),
  marmara: await keyPair(NODES.marmara.keyName), taurus: await keyPair(NODES.taurus.keyName),
};
await mkdir(opts.out, { recursive: true });
for (const site of Object.keys(SITES)) {
  try {
    const out = await buildSite(site, opts, keys);
    const warnings = out.split('\n').filter((l) => /WARNING|ERROR/.test(l));
    console.log(`built ${site} -> ${path.relative(ROOT, path.join(opts.out, site))}${warnings.length ? `\n  ${warnings.join('\n  ')}` : ''}`);
  } catch (err) {
    console.error(`build failed for ${site}:\n${err.stdout || ''}${err.stderr || ''}${err.stdout || err.stderr ? '' : err.stack}`);
    process.exit(1);
  }
}
for (const id of ['marmara', 'taurus']) {
  await buildNode(id, opts, keys);
  console.log(`built ${id} -> dist/${id} (exporter node)`);
}
await buildAuditor(opts);
console.log('built auditor -> dist/auditor');
await writeFile(path.join(opts.out, 'origins.json'), JSON.stringify({
  buyer: opts.buyer, exporter: opts.exporter, marmara: opts.marmara, taurus: opts.taurus, auditor: opts.auditor, llm: opts.llm,
}, null, 2));
console.log(`origins: buyer ${opts.buyer} · exporter ${opts.exporter}`);
console.log(`manifest llm_router.mock: ${opts.llm !== 'anthropic'} (${opts.llm === 'anthropic' ? `${ANTHROPIC_MODEL}, site-paid` : `${DETERMINISTIC_MODEL}, rule-based, no LLM`})`);
