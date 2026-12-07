// Checks the published bundle against the Open Agentic Web MVP spec 0.3 public-file rules
// (section 3.3) and runs the agentify-website validator (build_network.mjs --check) on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITES = { buyer: 'northgate_buyer_desk', exporter: 'aegean_forge_exporter' };
const json = async (p) => JSON.parse(await readFile(path.join(ROOT, 'dist', p), 'utf8'));
async function walk(d) { const o = []; for (const e of await readdir(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) o.push(...await walk(p)); else o.push(p); } return o; }

for (const [site, network] of Object.entries(SITES)) {
  test(`${site}: manifest names the network, front agent and resolved definition`, async () => {
    const m = await json(`${site}/agent-manifest.json`);
    const entry = m.networks.find((n) => n.name === network);
    assert.ok(entry && entry.front_man && entry.hocon);
    assert.equal(m.peer_policy.mode, 'closed');
    assert.ok(m.allowed_peers.length === 1);
    assert.equal(m.llm_router.publisher_funded, true);
    assert.notEqual(m.llm_router.base_url, m.llm_router.byok_router, 'a visitor key never goes to the site router');
    const def = await json(`${site}/${entry.hocon.replace('./', '')}`);
    const names = def.tools.map((t) => t.name);
    assert.ok(names.includes(entry.front_man));
    for (const t of def.tools) {
      assert.ok(t.function?.description && t.function?.parameters?.type === 'object', `${t.name} has a JSON-Schema invocation`);
      for (const ref of t.tools || []) if (typeof ref === 'string' && !ref.startsWith('http')) assert.ok(names.includes(ref), `${ref} resolves`);
    }
  });

  test(`${site}: agentify-website validator passes (build_network --check)`, () => {
    execFileSync(process.execPath, [path.join(ROOT, 'vendor/agentify-website/scripts/build_network.mjs'), path.join(ROOT, 'dist', site, `${network}.hocon`), '--manifest', path.join(ROOT, 'dist', site, 'agent-manifest.json'), '--check'], { stdio: 'pipe' });
  });

  test(`${site}: no private key material or placeholders in the published bundle`, async () => {
    for (const f of await walk(path.join(ROOT, 'dist', site))) {
      if (!/\.(json|js|html|hocon|css)$/.test(f) || f.includes(`${path.sep}runtime${path.sep}`)) continue;
      const s = await readFile(f, 'utf8');
      assert.ok(!/"d"\s*:\s*"[A-Za-z0-9_-]{20,}"/.test(s), `private JWK in ${f}`);
      assert.ok(!/sk-ant-/.test(s), `API key in ${f}`);
      assert.ok(!/%%[A-Z_]+%%/.test(s), `unreplaced placeholder in ${f}`);
    }
  });
}

test('buyer network has two agents and calls the exporter only by its exact network URL', async () => {
  const def = await json('buyer/northgate_buyer_desk.network.json');
  assert.equal(def.tools.length, 2);
  const origins = await json('origins.json');
  assert.ok(def.tools[0].tools.includes(`${origins.exporter}/aegean_forge_exporter`));
  assert.ok(def.link_labels[`${origins.exporter}/aegean_forge_exporter`]);
  const m = await json('buyer/agent-manifest.json');
  assert.deepEqual(m.allowed_peers, [origins.exporter]);
});

test('exporter publishes a did:web document whose key signs every packet', async () => {
  const did = await json('exporter/.well-known/did.json');
  const idx = await json('exporter/evidence/index.json');
  assert.equal(idx.issuer, did.id);
  for (const p of idx.packets) {
    const packet = await json(`exporter/evidence/${p.url.split('/evidence/')[1]}`);
    assert.equal(packet.claim.issuer, did.id);
    assert.ok(packet.proofs.some((x) => x.role === 'issuer' && x.kid === did.assertionMethod[0]));
    assert.ok(packet.proofs.some((x) => x.role === 'verifier'));
  }
});

test('both sites share their reads through an action bridge, with CORS headers declared for hosting', async () => {
  for (const [site, network] of Object.entries(SITES)) {
    const b = await json(`${site}/bridge/agent-manifest.json`);
    assert.ok(JSON.stringify(b).includes('bridge-actions.js'));
    const headers = await readFile(path.join(ROOT, 'dist', site, '_headers'), 'utf8');
    for (const p of ['/agent-manifest.json', `/${network}.network.json`, '/links.json']) assert.ok(headers.includes(`${p}\n  Access-Control-Allow-Origin: *`));
    const v = await json(`${site}/vercel.json`);
    assert.ok(v.headers.some((h) => h.source === '/agent-manifest.json'));
  }
});

test('manifest llm_router.mock tells the truth for the mode the bundle was built in', async () => {
  const { llm } = await json('origins.json');
  for (const site of Object.keys(SITES)) {
    const m = await json(`${site}/agent-manifest.json`);
    assert.equal(m.llm_router.mock, llm !== 'anthropic', `${site}: mock must be true exactly when the rule-based model serves`);
    assert.equal(m.llm_router.served_model, llm === 'anthropic' ? 'claude-haiku-5-5' : 'atn-deterministic-v1');
    assert.deepEqual(await json(`${site}/api/_router/published-mode.json`), { mode: llm }, 'the router is told the same mode');
  }
});

test('exporter network has two agents: the export desk delegates evidence to its compliance desk', async () => {
  const def = await json('exporter/aegean_forge_exporter.network.json');
  assert.deepEqual(def.tools.map((t) => t.name), ['exporter_desk', 'compliance_desk']);
  assert.ok(def.tools[0].tools.includes('compliance_desk'));
});

test('the template partner_rules are kept word for word, and the trade rules sit in their own string', async () => {
  const template = await readFile(path.join(ROOT, 'vendor/agentify-website/templates/network.hocon'), 'utf8');
  const rules = /"partner_rules": """\n([\s\S]*?)\n"""/.exec(template)[1];
  for (const [site, network] of Object.entries(SITES)) {
    const hocon = await readFile(path.join(ROOT, 'sites', site, `${network}.hocon`), 'utf8');
    const ours = /"partner_rules": """\n([\s\S]*?)\n"""/.exec(hocon)[1];
    const action = /give its link from (website_[\w-]+)\./.exec(ours)[1];
    assert.equal(ours, rules.replace('website_<read_action>', action), `${site}: partner_rules equals the template`);
    assert.ok(!/trade_partner_rules/.test(hocon), `${site}: no renamed copy of the partner rules`);
    const text = await readFile(path.join(ROOT, 'dist', site, `${network}.network.json`), 'utf8');
    assert.match(text, /Partner tools ask another site's assistant/, `${site} keeps the partner safety rules`);
    assert.match(text, /Trade partners: these stricter rules win/, `${site} adds its trade rules separately`);
  }
});

test('spec section 6 drill networks: the broken one fails runtime validation, the others pass, all are CORS-readable', async () => {
  const { AgentNetwork, validateNetwork } = await import('../vendor/agentify-website/runtime/kernel.js');
  const peers = await json('exporter/drills/agent-manifest.json');
  const verdicts = {};
  for (const n of peers.networks) {
    const def = await json(`exporter/drills/${n.hocon.replace('./', '')}`);
    verdicts[n.name] = validateNetwork(new AgentNetwork(def, n.name)).errors;
  }
  assert.match(verdicts.broken_draft.join(' '), /references missing tool 'pricing_agent'/);
  assert.deepEqual(verdicts.loop_back, []);
  assert.deepEqual(verdicts.echo_peer, []);
  const origins = await json('origins.json');
  const top = await json('buyer/drills/agent-manifest.json');
  assert.deepEqual(top.allowed_peers, [origins.exporter], 'the denied-origin drill target is not an allowed peer');
  assert.equal(top.llm_router.mock, true, 'drills always run on the rule-based model');
  const runner = (await json('buyer/drills/guard_drills.network.json')).tools[0];
  assert.ok(runner.tools.includes('https://unlisted-supplier.example/supplier_desk'));
  for (const site of Object.keys(SITES)) {
    assert.ok((await readFile(path.join(ROOT, 'dist', site, '_headers'), 'utf8')).includes('/drills/*\n  Access-Control-Allow-Origin: *'));
    assert.ok((await json(`${site}/vercel.json`)).headers.some((h) => h.source === '/drills/(.*)'));
  }
});
