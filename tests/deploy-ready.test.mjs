// Deploy readiness without deploying: a --prod build for five https origins into a temp folder,
// then the checks a host would fail on. Nothing leaves this machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGINS = {
  ATN_BUYER_ORIGIN: 'https://atn-test-buyer.vercel.app', ATN_EXPORTER_ORIGIN: 'https://atn-test-exporter.vercel.app',
  ATN_MARMARA_ORIGIN: 'https://atn-test-marmara.vercel.app', ATN_TAURUS_ORIGIN: 'https://atn-test-taurus.vercel.app',
  ATN_AUDITOR_ORIGIN: 'https://atn-test-auditor.vercel.app',
};
async function walk(d) { const o = []; for (const e of await readdir(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) o.push(...await walk(p)); else o.push(p); } return o; }

test('--prod refuses to build without five https origins', () => {
  assert.throws(() => execFileSync(process.execPath, ['scripts/build.mjs', '--prod', '--out', path.join(os.tmpdir(), 'atn-never')], { cwd: ROOT, stdio: 'pipe', env: { ...process.env, ATN_BUYER_ORIGIN: '', ATN_LLM_MODE: 'deterministic' } }));
});

test('a keyless --prod build for five https origins is host-ready: no localhost, no secrets, functions and headers in place', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'atn-prod-'));
  try {
    execFileSync(process.execPath, ['scripts/build.mjs', '--prod', '--out', out], { cwd: ROOT, stdio: 'pipe', env: { ...process.env, ...ORIGINS, ATN_LLM_MODE: 'deterministic' } });
    const origins = JSON.parse(await readFile(path.join(out, 'origins.json'), 'utf8'));
    assert.equal(origins.llm, 'deterministic', 'the public build is keyless: nothing can be billed');
    for (const site of ['buyer', 'exporter', 'marmara', 'taurus', 'auditor']) {
      for (const f of await walk(path.join(out, site))) {
        if (!/\.(json|js|mjs|html|hocon|css)$/.test(f) || f.includes(`${path.sep}runtime${path.sep}`)) continue;
        const s = await readFile(f, 'utf8');
        // Loopback names may appear only in the code that allows http for local testing.
        const stray = s.split('\n').filter((l) => /localhost|127\.0\.0\.1/.test(l) && !/loopback/i.test(l));
        assert.deepEqual(stray, [], `local origin left in ${path.relative(out, f)}`);
        assert.ok(!/"d"\s*:\s*"[A-Za-z0-9_-]{20,}"/.test(s), `private JWK in ${f}`);
        assert.ok(!/sk-ant-/.test(s), `API key in ${f}`);
        assert.ok(!/%%[A-Z_]+%%/.test(s), `placeholder in ${f}`);
      }
    }
    for (const [site, fn] of [['buyer', 'negotiation-sign.js'], ['exporter', 'a2a.js'], ['marmara', 'a2a.js'], ['taurus', 'a2a.js']]) {
      assert.ok(existsSync(path.join(out, site, 'api', fn)), `${site}/api/${fn}`);
      const vj = JSON.parse(await readFile(path.join(out, site, 'vercel.json'), 'utf8'));
      assert.ok(vj.rewrites.some((r) => r.destination === `/api/${fn.replace('.js', '')}`), `${site} rewrite to ${fn}`);
      const pkg = JSON.parse(await readFile(path.join(out, site, 'package.json'), 'utf8'));
      assert.equal(pkg.type, 'module');
      assert.match(pkg.engines?.node || '', /^22/, `${site} pins Node 22 for the host`);
    }
    for (const site of ['buyer', 'exporter']) {
      const m = JSON.parse(await readFile(path.join(out, site, 'agent-manifest.json'), 'utf8'));
      assert.equal(m.llm_router.mock, true);
      assert.ok(m.allowed_peers.every((o) => o.startsWith('https://atn-test-')));
      const did = JSON.parse(await readFile(path.join(out, site, '.well-known/did.json'), 'utf8'));
      assert.equal(did.id, `did:web:atn-test-${site}.vercel.app`);
    }
    const seeds = JSON.parse(await readFile(path.join(out, 'buyer/discovery/seeds.json'), 'utf8'));
    assert.deepEqual(seeds.candidates, [ORIGINS.ATN_EXPORTER_ORIGIN, ORIGINS.ATN_MARMARA_ORIGIN, ORIGINS.ATN_AUDITOR_ORIGIN, ORIGINS.ATN_TAURUS_ORIGIN]);
  } finally { await rm(out, { recursive: true, force: true }); }
});
