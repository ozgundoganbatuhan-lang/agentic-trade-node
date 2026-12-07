// Node HTTP adapters for the negotiation endpoints (local dev server and serverless functions).
//   POST /a2a                       an exporter's A2A node (JSON-RPC). CORS open: any agent may call it.
//   POST /api/negotiation/sign      the buyer's signing service. Same origin only: no CORS headers,
//                                   and requests that announce another Origin are refused.
import { createBuyerSigner, createExporterNode } from '../../shared/lib/a2a-node.js';
import { didKeyResolver } from '../../shared/lib/jws.js';
import { importPrivateJwk } from '../../shared/lib/evidence.js';
import { createPhraser } from '../../shared/lib/phrasing.js';

const LIMIT = 96 * 1024;

export async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > LIMIT) throw Object.assign(new Error('Request body too large.'), { status: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { throw Object.assign(new Error('Body is not JSON.'), { status: 400 }); }
}

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};

const A2A_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, A2A-Version',
  'Access-Control-Max-Age': '600',
};

const LOOPBACK = /^did:web:(localhost|127\.0\.0\.1|%5B::1%5D)(%3A\d+)?(#|$)/i;

/**
 * did:web key resolver for a server. Loopback identifiers resolve over http for local runs
 * (evidence.js didWebUrl); a node that is itself public refuses them, so a caller cannot make
 * it fetch from its own internal network.
 */
export function makeResolver(fetchImpl = fetch, selfDid = '') {
  const inner = didKeyResolver(fetchImpl);
  const local = LOOPBACK.test(selfDid);
  return async (kid) => {
    if (!local && LOOPBACK.test(String(kid))) throw new Error(`Loopback identifier ${kid} refused by a public node.`);
    return inner(kid);
  };
}

/**
 * Optional LLM wording for the node's notes. Off unless ATN_PHRASING=llm and a key is present;
 * the client is created lazily so the default path never loads the SDK.
 */
export async function phraserFromEnv(env = process.env) {
  if ((env.ATN_PHRASING || '').toLowerCase() !== 'llm' || !env.ANTHROPIC_API_KEY) return createPhraser({ enabled: false });
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  // ATN_PHRASING_CACHE=<file>: earlier wordings are reused from disk, so a repeated message never pays twice.
  const file = env.ATN_PHRASING_CACHE;
  const { readFile, writeFile } = await import('node:fs/promises');
  const cache = file ? JSON.parse(await readFile(file, 'utf8').catch(() => '{}')) : {};
  const onStore = file ? () => writeFile(file, JSON.stringify(cache, null, 2)).catch(() => {}) : undefined;
  return createPhraser({ enabled: true, client: new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }), cache, onStore });
}

export async function exporterNode({ did, privateJwk, profile, fetchImpl, phrase, now }) {
  return createExporterNode({
    did, kid: `${did}#key-1`, privateKey: await importPrivateJwk(privateJwk), profile, keyFor: makeResolver(fetchImpl, did), phrase, ...(now ? { now } : {}),
  });
}

export async function buyerSigner({ did, privateJwk, mandate, fetchImpl, now }) {
  return createBuyerSigner({ did, kid: `${did}#key-1`, privateKey: await importPrivateJwk(privateJwk), mandate, keyFor: makeResolver(fetchImpl, did), ...(now ? { now } : {}) });
}

export function a2aHandler(nodePromise) {
  return async (req, res) => {
    if (req.method === 'OPTIONS') { res.writeHead(204, A2A_CORS).end(); return; }
    if (req.method !== 'POST') { send(res, 405, { error: 'POST a JSON-RPC SendMessage request.' }, { ...A2A_CORS, Allow: 'POST, OPTIONS' }); return; }
    let body;
    try { body = await readJson(req); } catch (e) { send(res, e.status || 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: e.message } }, A2A_CORS); return; }
    try {
      const out = await (await nodePromise).handle(body);
      send(res, 200, out, { ...A2A_CORS, 'A2A-Version': '1.0' });
    } catch (e) {
      send(res, 500, { jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32603, message: `Internal error: ${e.message}` } }, A2A_CORS);
    }
  };
}

export function signerHandler(signerPromise, selfOrigin) {
  return async (req, res) => {
    if (req.method !== 'POST') { send(res, 405, { ok: false, reason: 'POST only.' }); return; }
    const origin = req.headers.origin;
    if (origin && origin !== selfOrigin) { send(res, 403, { ok: false, reason: 'The signing service answers its own site only.' }); return; }
    let body;
    try { body = await readJson(req); } catch (e) { send(res, e.status || 400, { ok: false, reason: e.message }); return; }
    try {
      const out = await (await signerPromise).handle(body);
      send(res, out.ok ? 200 : 422, out);
    } catch (e) {
      send(res, 500, { ok: false, reason: `Internal error: ${e.message}` });
    }
  };
}
