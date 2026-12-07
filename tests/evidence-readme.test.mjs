// The example in shared/lib/README.md is real code: this test runs it and checks that the
// README shows exactly the function that ran.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { example } from '../shared/lib/examples/evidence-example.mjs';

test('evidence.js README example: a genuine packet verifies and one changed number is rejected', async () => {
  const { genuine, tampered } = await example();
  assert.equal(genuine.verdict, 'verified');
  assert.deepEqual(genuine.checks.map((c) => c.id), ['format', 'digest', 'origin_binding', 'issuer_signature', 'verifier_signature', 'validity']);
  assert.ok(genuine.checks.every((c) => c.ok));
  assert.equal(tampered.verdict, 'rejected');
  assert.deepEqual(tampered.checks.filter((c) => !c.ok).map((c) => c.id), ['digest']);
});

test('evidence.js README shows the same example code that the test runs', async () => {
  const readme = await readFile(new URL('../shared/lib/README.md', import.meta.url), 'utf8');
  const source = await readFile(new URL('../shared/lib/examples/evidence-example.mjs', import.meta.url), 'utf8');
  const shown = /<!-- example:start -->\n```js\n([\s\S]*?)\n```\n<!-- example:end -->/.exec(readme)?.[1];
  assert.ok(shown, 'README has an example block');
  const fn = source.slice(source.indexOf('export async function example() {'), source.indexOf('if (import.meta.url')).trimEnd();
  assert.ok(shown.endsWith(fn), 'the README block ends with the example function, unchanged');
  // Every function the README's table names is really exported.
  const lib = await import('../shared/lib/evidence.js');
  for (const name of ['canonicalize', 'claimDigest', 'generateSigningKey', 'exportPublicJwk', 'importPublicJwk', 'importPrivateJwk', 'keyFingerprint', 'didWebFromOrigin', 'didWebUrl', 'resolveDidWeb', 'signPacket', 'verifyPacket']) {
    assert.equal(typeof lib[name], 'function', `${name} is exported`);
    assert.ok(readme.includes(`\`${name}(`), `${name} is documented`);
  }
});
