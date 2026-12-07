// The agent probe (shared/lib/probe.js) against the five built origins, through a fetch that
// serves dist/ with the same CORS rule as the hosts (public agent files only), plus the ways a
// site can fail: no CORS, a network the runtime rejects, a card signed by another host's key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeSite, parseTarget } from '../shared/lib/probe.js';
import { parseHocon } from '../vendor/agentify-website/runtime/hocon.js';
import { AgentNetwork, validateNetwork } from '../vendor/agentify-website/runtime/kernel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const origins = JSON.parse(await readFile(path.join(DIST, 'origins.json'), 'utf8'));
const runtime = { parseHocon, AgentNetwork, validateNetwork };
const isPublic = (p) => ['/agent-manifest.json', '/links.json'].includes(p) || p.endsWith('.network.json') || p.startsWith('/.well-known/') || p.startsWith('/drills/');

function host({ override = {}, noCors = false } = {}) {
  return async (url) => {
    const u = new URL(String(url));
    const site = Object.keys(origins).find((s) => s !== 'llm' && new URL(origins[s]).origin === u.origin);
    const key = `${site}${u.pathname}`;
    const headers = new Headers({ 'content-type': 'application/json' });
    if (isPublic(u.pathname) && !noCors) headers.set('access-control-allow-origin', '*');
    if (key in override) return override[key] === null ? new Response('Not found', { status: 404 }) : new Response(override[key], { headers });
    if (!site) throw new TypeError('fetch failed');
    try { return new Response(await readFile(path.join(DIST, site, u.pathname)), { headers }); } catch { return new Response('Not found', { status: 404 }); }
  };
}
const ids = (r, level) => r.checks.filter((c) => c.level === level).map((c) => c.id);

test('parseTarget accepts an origin or a network URL and refuses plain http on public hosts', () => {
  assert.deepEqual(parseTarget('https://a.example/x/my_net'), { origin: 'https://a.example', folder: 'https://a.example/x', name: 'my_net' });
  assert.equal(parseTarget('https://a.example/').folder, 'https://a.example');
  assert.deepEqual(parseTarget('https://a.github.io/my-site/'), { origin: 'https://a.github.io', folder: 'https://a.github.io/my-site', name: null });
  assert.equal(parseTarget('https://a.example/agent-manifest.json').folder, 'https://a.example');
  assert.throws(() => parseTarget('http://a.example'), /https/);
  assert.throws(() => parseTarget('not a url'), /full URL/);
});

test('our exporter: callable, runtime-valid network, card signature verifies against its own did:web', async () => {
  const r = await probeSite(`${origins.exporter}/aegean_forge_exporter`, { fetchImpl: host(), runtime });
  assert.equal(r.callable, true);
  assert.equal(r.verifiedPublisher, true);
  assert.deepEqual(ids(r, 'fail'), []);
  assert.ok(ids(r, 'pass').includes('network') && ids(r, 'pass').includes('card_signature') && ids(r, 'pass').includes('did_web'));
});

test('our buyer: callable, and its card is signed by the key in its own did.json', async () => {
  const r = await probeSite(origins.buyer, { fetchImpl: host(), runtime });
  assert.equal(r.callable, true);
  assert.equal(r.verifiedPublisher, true);
  assert.deepEqual(ids(r, 'fail'), []);
});

test('an unsigned card is reported as unverified, not passed', async () => {
  const card = JSON.parse(await readFile(path.join(DIST, 'buyer/.well-known/agent-card.json'), 'utf8'));
  delete card.signatures;
  const r = await probeSite(origins.buyer, { fetchImpl: host({ override: { 'buyer/.well-known/agent-card.json': JSON.stringify(card) } }), runtime });
  assert.equal(r.verifiedPublisher, false);
  assert.match(r.checks.find((c) => c.id === 'card_signature').detail, /not signed/);
});

test('the auditor and a negotiation-only node are not callable networks (no manifest)', async () => {
  for (const s of ['auditor', 'taurus']) {
    const r = await probeSite(origins[s], { fetchImpl: host(), runtime });
    assert.equal(r.callable, false, s);
    assert.deepEqual(ids(r, 'fail'), ['manifest'], s);
  }
  // Taurus still proves who published its card.
  const t = await probeSite(origins.taurus, { fetchImpl: host(), runtime });
  assert.equal(t.verifiedPublisher, true);
});

test('missing CORS headers make a site not callable, even when every file exists', async () => {
  const r = await probeSite(origins.exporter, { fetchImpl: host({ noCors: true }), runtime });
  assert.equal(r.callable, false);
  assert.match(r.checks.find((c) => c.id === 'manifest').detail, /Access-Control-Allow-Origin/);
});

test('a network the runtime rejects is reported with the runtime\'s own error', async () => {
  const broken = await readFile(path.join(DIST, 'exporter/drills/broken_draft.network.json'), 'utf8');
  const r = await probeSite(origins.exporter, { fetchImpl: host({ override: { 'exporter/aegean_forge_exporter.network.json': broken } }), runtime });
  assert.equal(r.callable, false);
  assert.match(r.checks.find((c) => c.id === 'network').detail, /validator rejects/);
});

test('a card copied to another host, or edited after signing, fails the signature check', async () => {
  const card = await readFile(path.join(DIST, 'exporter/.well-known/agent-card.json'), 'utf8');
  // Taurus serves Aegean's (validly signed) card: the key is on another host, so it must not pass.
  const copied = await probeSite(origins.taurus, { fetchImpl: host({ override: { 'taurus/.well-known/agent-card.json': card } }), runtime });
  assert.equal(copied.verifiedPublisher, false);
  assert.ok(ids(copied, 'fail').includes('card_signature'));
  const edited = JSON.stringify({ ...JSON.parse(card), name: 'Aegean Forge (cheaper!)' });
  const r = await probeSite(origins.exporter, { fetchImpl: host({ override: { 'exporter/.well-known/agent-card.json': edited } }), runtime });
  assert.equal(r.verifiedPublisher, false);
  assert.ok(ids(r, 'fail').includes('card_signature'));
});

test('an unreachable site is reported, not thrown', async () => {
  const r = await probeSite('https://nobody.example', { fetchImpl: host(), runtime });
  assert.equal(r.callable, false);
  assert.match(r.summary, /Not callable/);
});
