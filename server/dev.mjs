#!/usr/bin/env node
// Serves both agentic websites locally, on two origins (two host names, so the runtime's
// local key cookies stay apart, as the agentify-website skill recommends):
//   buyer     http://127.0.0.1:8080   (dist/buyer)
//   exporter  http://localhost:8081   (dist/exporter)
//   marmara   http://localhost:8082   (dist/marmara, exporter node)
//   taurus    http://localhost:8083   (dist/taurus, exporter node)
//   auditor   http://localhost:8090   (dist/auditor, static, no keys)
// The buyer and the exporter also serve their publisher-funded LLM router at /api/llm/v1.
// The three exporters serve their A2A negotiation node at /a2a; the buyer serves its signing
// service at /api/negotiation/sign. Keys come from .keys/ (created by the build, git-ignored).
// Headers follow the skill's "Static hosting" rules: CORS only on public agent files,
// a CSP on the sandbox worker, nothing blocks framing of bridge/, nothing is cached.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeHandler, routerMode, servesLlm } from './router/index.mjs';
import { ANTHROPIC_MODEL } from './router/anthropic.mjs';
import { DETERMINISTIC_MODEL } from './router/deterministic.mjs';
import { a2aHandler, buyerSigner, exporterNode, phraserFromEnv, signerHandler } from './node/http.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.env.ATN_DIST || path.join(ROOT, 'dist');
const origins = JSON.parse(await readFile(path.join(DIST, 'origins.json'), 'utf8'));
const QUIET = process.env.ATN_QUIET === '1';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.hocon': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};
const WORKER_CSP = "default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'";

function isPublic(p) {
  return p === '/agent-manifest.json' || p === '/links.json' || p === '/agent-mcp.json' || p.endsWith('.network.json')
    || p.startsWith('/.well-known/') || p.startsWith('/evidence/') || p.startsWith('/trust/') || p.startsWith('/drills/') || p.startsWith('/discovery/');
}

const KEY_NAMES = { buyer: 'buyer-signer', exporter: 'exporter-issuer', marmara: 'marmara-issuer', taurus: 'taurus-issuer' };
const LLM_SITES = new Set(['buyer', 'exporter']);

async function nodeConfig(site) {
  try { return JSON.parse(await readFile(path.join(DIST, site, 'api/_node/config.json'), 'utf8')); } catch { return null; }
}
const privateJwk = async (site) => JSON.parse(await readFile(path.join(ROOT, '.keys', `${KEY_NAMES[site]}.private.jwk.json`), 'utf8'));

async function makeServer(site) {
  const dir = path.join(DIST, site);
  const log = (m) => { if (!QUIET) console.log(`[${site}] ${m}`); };
  const config = await nodeConfig(site);
  const a2a = config && site !== 'buyer' ? a2aHandler((async () => exporterNode({ ...config, privateJwk: await privateJwk(site), phrase: await phraserFromEnv() }))()) : null;
  const sign = config && site === 'buyer' ? signerHandler(buyerSigner({ ...config, privateJwk: await privateJwk(site) }), origins.buyer) : null;
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    let p = decodeURIComponent(url.pathname);
    if (p.startsWith('/api/llm/') && LLM_SITES.has(site)) return nodeHandler(req, res, { log });
    if (p === '/a2a' && a2a) return a2a(req, res);
    if (p === '/api/negotiation/sign' && sign) return sign(req, res);
    if (p.startsWith('/api/') || p.includes('..') || p.startsWith('/.keys')) { res.writeHead(404).end('Not found'); return; }
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(dir, p);
    try {
      const s = await stat(file);
      if (!s.isFile()) throw new Error('not a file');
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (isPublic(p)) headers['Access-Control-Allow-Origin'] = '*';
      if (p === '/runtime/sandbox-worker.js') headers['Content-Security-Policy'] = WORKER_CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') { res.end(); return; }
      let body = await readFile(file);
      // The manifest says what this server's router really serves right now, whatever mode
      // the bundle was built in: mock true for the rule-based model, false for the live LLM.
      if (p === '/agent-manifest.json') {
        const manifest = JSON.parse(body.toString('utf8'));
        const live = servesLlm();
        manifest.llm_router.mock = !live;
        manifest.llm_router.served_model = live ? ANTHROPIC_MODEL : DETERMINISTIC_MODEL;
        body = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
      }
      res.end(body);
    } catch {
      const headers = { 'Content-Type': 'text/plain; charset=utf-8' };
      if (isPublic(p)) headers['Access-Control-Allow-Origin'] = '*';
      res.writeHead(404, headers).end('Not found');
    }
  });
}

const servers = [];
for (const site of ['buyer', 'exporter', 'marmara', 'taurus', 'auditor']) {
  const origin = origins[site];
  if (!origin) continue;
  const u = new URL(origin);
  const server = await makeServer(site);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(Number(u.port || 80), '127.0.0.1', resolve); });
  servers.push(server);
  console.log(`${site.padEnd(8)} ${origin}/`);
}
// The dev server decides the mode itself (key present or not), not the mode the bundle was built in.
process.env.ATN_LLM_MODE = routerMode({ ...process.env, ATN_IGNORE_BUILT_MODE: '1' });
const mode = process.env.ATN_LLM_MODE;
console.log(`LLM router: ${servesLlm() ? `Anthropic ${ANTHROPIC_MODEL} (manifest mock: false); a rule-based fallback answers if the provider fails, and the page says so` : `rule-based model ${DETERMINISTIC_MODEL}, no LLM and no key (manifest mock: true)`}  [ATN_LLM_MODE=${mode}]`);
console.log('Open the buyer page and ask: "Source the 500 t of B500C rebar from Aegean Forge and check its CBAM evidence."');

const stop = () => { for (const s of servers) s.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
