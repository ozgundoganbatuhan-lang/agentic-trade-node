// Every regulatory figure the CBAM/EUDR engines use must name its source, and a source that
// is not the EU's own publication, or a figure that stands in for an unpublished one, must say so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SOURCE_REGISTRY, CBAM_CERTIFICATE_PRICES } from '../shared/lib/constants.js';
import { estimateCbam } from '../shared/lib/cbam.js';

const EU_HOSTS = /(^|\.)europa\.eu$/;

test('every regulatory constant has a labelled https source and a status', () => {
  assert.ok(SOURCE_REGISTRY.length >= 10);
  for (const s of SOURCE_REGISTRY) {
    assert.ok(s.what && s.constant && s.label, `incomplete entry: ${JSON.stringify(s)}`);
    const url = new URL(s.url);
    assert.equal(url.protocol, 'https:');
    assert.ok(['official', 'secondary', 'proxy'].includes(s.status), `${s.what}: status ${s.status}`);
    if (s.status === 'official' || s.status === 'proxy') assert.match(url.hostname, EU_HOSTS, `${s.what}: an official source must be on europa.eu`);
    if (!EU_HOSTS.test(url.hostname)) assert.equal(s.status, 'secondary', `${s.what}: a non-EU host must be marked secondary`);
  }
});

test('an unpublished certificate price is never passed off as official', () => {
  const unpublished = Object.entries(CBAM_CERTIFICATE_PRICES).filter(([, p]) => p.eur === null);
  assert.ok(unpublished.length >= 1, 'this test needs at least one unpublished quarter');
  const [key] = unpublished[0];
  const [year, q] = key.split('-Q').map(Number);
  const r = estimateCbam({ cnCode: '72142000', originCountry: 'TR', tonnes: 500, importYear: year, quarter: q, annualTonnes: 3800 });
  assert.equal(r.price.status, 'proxy');
  assert.match(r.price.label, /not yet published/);
  assert.ok(r.sources.every((s) => s.label && s.url), 'each estimate returns its sources with links');
});
