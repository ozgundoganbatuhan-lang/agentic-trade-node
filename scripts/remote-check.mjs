#!/usr/bin/env node
// After a deploy: checks the five live origins in dist/origins.json. Free: public files, the
// A2A nodes and the signing service only; no model call (the public build is keyless).
//
//   node scripts/remote-check.mjs            (or: npm run remote-check)
//
// It runs the agent probe on the buyer and the exporter, then one full sourcing round against
// the live nodes (discovery, evidence, three signed negotiations, dual-signed intent) and an
// independent audit of the result, the way the room and the auditor page do in a browser.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { probeSite } from '../shared/lib/probe.js';
import { auditIntent } from '../shared/lib/negotiation.js';
import { didKeyResolver } from '../shared/lib/jws.js';
import { parseHocon } from '../vendor/agentify-website/runtime/hocon.js';
import { AgentNetwork, validateNetwork } from '../vendor/agentify-website/runtime/kernel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const origins = JSON.parse(await readFile(path.join(ROOT, 'dist/origins.json'), 'utf8'));
let failed = 0;
const say = (ok, msg) => { if (!ok) failed++; console.log(`${ok ? '✓' : '✗'} ${msg}`); };

for (const [site, caller] of [['buyer', 'exporter'], ['exporter', 'buyer']]) {
  const r = await probeSite(origins[site], { callerOrigin: origins[caller], runtime: { parseHocon, AgentNetwork, validateNetwork } });
  say(r.callable && r.verifiedPublisher, `${site} ${origins[site]}: ${r.summary}`);
  for (const c of r.checks.filter((x) => x.level === 'fail')) console.log(`    ✗ ${c.id}: ${c.detail}`);
}
const audHtml = await fetch(`${origins.auditor}/`).then((r) => r.text()).catch(() => '');
say(/Open Intent Auditor/.test(audHtml) && /id="probe"/.test(audHtml), `auditor ${origins.auditor} serves the auditor and the probe`);
const models = await fetch(`${origins.buyer}/api/llm/v1/models`).then((r) => r.json()).catch(() => null);
say(!!models, `buyer router answers /api/llm/v1/models${models ? `: ${JSON.stringify(models.data?.map((m) => m.id))}` : ''}`);

// One sourcing round against the live nodes. Requests to the buyer's own signing service carry
// the buyer's Origin, as the buyer's page does.
const { Sourcing } = await import(pathToFileURL(path.join(ROOT, 'dist/buyer/js/sourcing.js')).href);
// The page module resolves its own files (trust list, manifest) next to itself: in Node that is a
// file: URL under dist/buyer, which is mapped to the same path on the live buyer origin.
const BUYER_DIR = pathToFileURL(path.join(ROOT, 'dist/buyer/')).href;
const fetchImpl = (url, opts = {}) => {
  if (String(url).startsWith(BUYER_DIR)) url = `${origins.buyer}/${String(url).slice(BUYER_DIR.length)}`;
  const u = new URL(String(url));
  return fetch(url, u.origin === origins.buyer && opts.method === 'POST' ? { ...opts, headers: { ...(opts.headers || {}), origin: origins.buyer } } : opts);
};
try {
  const s = new Sourcing({ buyerOrigin: origins.buyer, fetchImpl });
  const r = await s.run('RFQ-26-114');
  say(r.candidates.filter((c) => c.ok).length === 3, `discovery: ${r.candidates.filter((c) => c.ok).length} of ${r.candidates.length} candidates have a signed agent card`);
  say(r.winner?.supplier.shortName === 'Aegean Forge', `winner by landed cost: ${r.winner?.supplier.shortName} ${r.winner?.outcome.price} €/t, landed ${r.winner?.outcome.landed}`);
  const { bundle, audit } = await s.issueIntent(r.winner, { reference: 'PI-REMOTE-CHECK' });
  say(audit.ok, 'dual-signed purchase intent verifies in the buyer page code');
  const independent = await auditIntent(JSON.parse(JSON.stringify(bundle)), didKeyResolver(fetch));
  say(independent.ok, 'independent audit with only the public did.json files: valid');
} catch (e) { say(false, `sourcing round failed: ${e.message}`); }

console.log(failed ? `${failed} check(s) failed.` : 'All live checks passed.');
process.exit(failed ? 1 : 0);
