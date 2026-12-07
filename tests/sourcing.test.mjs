// The whole sourcing round in-process: the buyer's Sourcing code (as built into dist/buyer)
// against the built exporter nodes, the buyer's signing service and the static files of all
// five origins, through a fetch that routes by origin. No ports, no browser, no key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buyerSigner, exporterNode } from '../server/node/http.mjs';
import { auditIntent } from '../shared/lib/negotiation.js';
import { didKeyResolver } from '../shared/lib/jws.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const origins = JSON.parse(await readFile(path.join(DIST, 'origins.json'), 'utf8'));
const SITES = ['buyer', 'exporter', 'marmara', 'taurus', 'auditor'];
const CLOCK = () => new Date('2026-12-05T10:00:00Z');
const KEYS = { buyer: 'buyer-signer', exporter: 'exporter-issuer', marmara: 'marmara-issuer', taurus: 'taurus-issuer' };

async function world() {
  const handlers = {};
  const contacted = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(String(url));
    if (u.protocol === 'file:') return new Response(await readFile(fileURLToPath(u)), { headers: { 'content-type': 'application/json' } });
    const site = SITES.find((s) => new URL(origins[s]).origin === u.origin);
    contacted.push(`${opts.method || 'GET'} ${u.host}${u.pathname}`);
    if (!site) return new Response('no route', { status: 502 });
    if (opts.method === 'POST') {
      const h = handlers[`${site}${u.pathname}`];
      if (!h) return new Response('{}', { status: 404 });
      return new Response(JSON.stringify(await h.handle(JSON.parse(opts.body))), { headers: { 'content-type': 'application/json' } });
    }
    try { return new Response(await readFile(path.join(DIST, site, u.pathname)), { headers: { 'content-type': 'application/json' } }); } catch { return new Response('Not found', { status: 404 }); }
  };
  for (const site of ['exporter', 'marmara', 'taurus']) {
    const config = JSON.parse(await readFile(path.join(DIST, site, 'api/_node/config.json'), 'utf8'));
    handlers[`${site}/a2a`] = await exporterNode({ ...config, privateJwk: JSON.parse(await readFile(path.join(ROOT, '.keys', `${KEYS[site]}.private.jwk.json`), 'utf8')), fetchImpl, now: CLOCK });
  }
  const bc = JSON.parse(await readFile(path.join(DIST, 'buyer/api/_node/config.json'), 'utf8'));
  handlers['buyer/api/negotiation/sign'] = await buyerSigner({ ...bc, privateJwk: JSON.parse(await readFile(path.join(ROOT, '.keys/buyer-signer.private.jwk.json'), 'utf8')), fetchImpl, now: CLOCK });
  return { fetchImpl, contacted };
}

const { Sourcing } = await import(pathToFileURL(path.join(DIST, 'buyer/js/sourcing.js')).href);

test('discovery, evidence, three signed negotiations, ranking by landed cost and a dual-signed intent', async () => {
  const { fetchImpl, contacted } = await world();
  const events = [];
  const s = new Sourcing({ buyerOrigin: origins.buyer, fetchImpl, onEvent: (e) => events.push(e), now: CLOCK });
  const r = await s.run('RFQ-26-114');

  assert.deepEqual(r.candidates.map((c) => c.ok), [true, true, false, true], 'the auditor origin is not an agent node');
  assert.match(r.candidates[2].reason, /No agent card/);
  const by = Object.fromEntries(r.rows.map((x) => [x.supplier.shortName, x]));
  assert.equal(by['Aegean Forge'].evidence.verdict, 'verified');
  assert.equal(by['Aegean Forge'].evidence.cbamPerTonne, 28.62);
  assert.equal(by['Marmara Bar & Wire'].evidence.verdict, 'rejected');
  assert.deepEqual(by['Marmara Bar & Wire'].evidence.failed.map((f) => f.id), ['validity']);
  assert.equal(by['Taurus Rebar Works'].evidence.cbamPerTonne, 53.15);
  assert.equal(by['Aegean Forge'].outcome.price, 529);
  assert.equal(by['Taurus Rebar Works'].outcome.price, 516);
  assert.equal(by['Marmara Bar & Wire'].outcome.state, 'no_deal');
  assert.equal(r.winner.supplier.shortName, 'Aegean Forge', 'lowest landed cost wins, not lowest price');
  assert.equal(r.winner.outcome.landed, 557.62);
  assert.ok(events.filter((e) => e.type === 'message').every((e) => e.entry.signatureOk && e.entry.chained));

  const { bundle, audit } = await s.issueIntent(r.winner, { reference: 'PI-2026-0001' });
  assert.equal(audit.ok, true, JSON.stringify(audit.checks));
  assert.equal(bundle.intent.signatures.length, 2);
  // An independent party with nothing but the bundle and the public did.json files agrees.
  const independent = await auditIntent(JSON.parse(JSON.stringify(bundle)), didKeyResolver(fetchImpl));
  assert.equal(independent.ok, true);
  assert.ok(contacted.some((c) => c.startsWith('POST localhost:8081/a2a')));
  assert.ok(!contacted.some((c) => /POST .*:808[23]\/api/.test(c)));
});

test('declining consent contacts no exporter beyond reading public agent cards', async () => {
  const { fetchImpl, contacted } = await world();
  const s = new Sourcing({ buyerOrigin: origins.buyer, fetchImpl });
  const r = await s.run('RFQ-26-114', { consent: async () => false });
  assert.equal(r.declined, true);
  assert.ok(contacted.every((c) => c.startsWith('GET ')), contacted.join('\n'));
  assert.ok(!contacted.some((c) => c.includes('/evidence/') || c.includes('/a2a')));
});

test('discovery can also read the official list of agentic websites; listed sites must still prove themselves', async () => {
  const { parseRegistry, OFFICIAL_REGISTRY_URL } = await import('../shared/lib/registry.js');
  const md = [
    '| URL | Name | Description | DevPost Team | Agent URL |', '|---|---|---|---|---|',
    '|https://worldwideagenticweb.org/|The Open Agentic Web Challenge| x | - | [Link](https://worldwideagenticweb.org/a.network.json) |',
    `|${origins.exporter}/|Aegean Forge| already a seed | - | x |`,
    '|https://example-agent.test/app/|Some agent| no card | - | x |',
    '|https://example-agent.test/other/|Same origin twice| x | - | x |',
    '|not a url|x| x | - | x |',
  ].join('\n');
  assert.deepEqual(parseRegistry(md).map((e) => e.origin), ['https://worldwideagenticweb.org', 'https://example-agent.test'], 'https origins only, once each (the local exporter seed is http)');
  const { fetchImpl } = await world();
  const routed = async (url, opts) => (String(url) === OFFICIAL_REGISTRY_URL ? new Response(md) : fetchImpl(url, opts));
  const s = new Sourcing({ buyerOrigin: origins.buyer, fetchImpl: routed, now: CLOCK });
  const events = [];
  s.emit = (e) => events.push(e);
  const c = await s.discover('RFQ-26-114', { registry: true });
  const listed = c.filter((x) => x.source === 'registry');
  assert.equal(listed.length, 2);
  assert.ok(listed.every((x) => !x.ok && /No agent card/.test(x.reason)), 'a listed site without a signed card is not negotiated with');
  assert.equal(c.filter((x) => x.ok).length, 3, 'the three seeded exporter nodes still pass');
  assert.deepEqual(events.at(-1).registry, { ok: true, url: OFFICIAL_REGISTRY_URL, sites: 2, nodes: 0 });
  // An unreachable list is reported, and the seeds still work.
  const down = new Sourcing({ buyerOrigin: origins.buyer, fetchImpl: async (url, opts) => (String(url) === OFFICIAL_REGISTRY_URL ? new Response('x', { status: 503 }) : fetchImpl(url, opts)), now: CLOCK });
  const got = [];
  down.emit = (e) => got.push(e);
  assert.equal((await down.discover('RFQ-26-114', { registry: true })).filter((x) => x.ok).length, 3);
  assert.equal(got.at(-1).registry.ok, false);
});
