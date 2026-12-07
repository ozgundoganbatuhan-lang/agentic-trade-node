import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BuyerCore } from '../dist/buyer/js/buyer-core.js';
import { rfqByLine } from '../dist/buyer/js/buyer-data.js';
import { claims } from '../scripts/evidence-claims.mjs';

const DID = 'did:web:localhost%3A8081';
const byId = Object.fromEntries(claims(DID).map((c) => [c.id, c.claim]));

test('rebar: verified actual emissions vs default, worked out by hand', () => {
  const a = BuyerCore.cbamAssessment(byId['AF-CBAM-2026Q3-RB-B500C'], 500, rfqByLine('RFQ-26-114'), true);
  // SEE 0.412 (direct only); benchmark route E 0.066 x CBAM factor 0.975 x CSCF 1 = 0.06435
  // (0.412 - 0.06435) x 500 = 173.825 certificates x 82.32 EUR (2026-Q4 proxy = Q3 price)
  assert.equal(a.basis, 'actual');
  assert.equal(a.seePerTonne, 0.412);
  assert.equal(a.certificates, 173.83);
  assert.equal(a.costEur, 14309.27);
  // Default: 2.31 x 1.10 mark-up = 2.541; route C benchmark 1.364 x 0.975 = 1.3299; (2.541-1.3299) x 500 x 82.32
  assert.equal(a.defaultSeePerTonneWithMarkup, 2.541);
  assert.equal(a.defaultCostEur, 49848.88);
  assert.equal(a.savingVsDefaultEur, 35539.61);
  assert.equal(a.price.status, 'proxy');
});

test('indirect emissions are reported but not priced for iron and steel', () => {
  const a = BuyerCore.cbamAssessment(byId['AF-CBAM-2026Q3-RB-B500C'], 500, rfqByLine('RFQ-26-114'), true);
  assert.ok(a.notes.some((n) => /Only direct emissions count/.test(n)));
});

test('unverified evidence is ignored: default values apply (fail closed)', () => {
  const a = BuyerCore.cbamAssessment(byId['AF-CBAM-2026Q3-RB-B500C'], 500, rfqByLine('RFQ-26-114'), false);
  assert.equal(a.basis, 'default');
  assert.equal(a.costEur, a.defaultCostEur);
  assert.equal(a.savingVsDefaultEur, 0);
});

test('aluminium imported in 2027 uses the 2027 mark-up and CBAM factor', () => {
  const a = BuyerCore.cbamAssessment(byId['AF-CBAM-2026Q3-AL-6063'], 120, rfqByLine('RFQ-26-115'), true);
  assert.equal(a.importYear, 2027);
  assert.equal(a.defaultSeePerTonneWithMarkup, Math.round(3.741 * 1.2 * 10000) / 10000);
  assert.ok(a.costEur < a.defaultCostEur);
});

test('EUDR pallets: Türkiye is low risk, plots are valid polygons, DDS data complete', () => {
  const a = BuyerCore.eudrAssessment(byId['AF-EUDR-2026-PL-EPAL'], 100, rfqByLine('RFQ-26-116'), true, '2026-12-03');
  assert.equal(a.inScope, true);
  assert.equal(a.commodity, 'wood');
  assert.equal(a.countryRisk, 'low');
  assert.equal(a.plots, 2);
  assert.equal(a.ddsReady, true, a.issues.join('; '));
});

test('EUDR: too little covered quantity, an open polygon or no verification block the DDS', () => {
  const claim = structuredClone(byId['AF-EUDR-2026-PL-EPAL']);
  claim.production.plots[0].geometry.coordinates[0].pop();
  const a = BuyerCore.eudrAssessment(claim, 5000, null, true, '2026-12-03');
  assert.equal(a.ddsReady, false);
  assert.ok(a.issues.some((i) => /closed polygon/.test(i)));
  assert.ok(a.issues.some((i) => /Covers 2400 t/.test(i)));
  assert.equal(BuyerCore.eudrAssessment(byId['AF-EUDR-2026-PL-EPAL'], 100, null, false, '2026-12-03').ddsReady, false);
});

test('packet URLs: only https (or loopback http) on an allowed supplier origin', () => {
  const allowed = ['http://localhost:8081', 'https://exporter.example'];
  assert.equal(BuyerCore.checkPacketUrl('http://localhost:8081/evidence/a.json', allowed).ok, true);
  assert.equal(BuyerCore.checkPacketUrl('https://exporter.example/evidence/a.json', allowed).ok, true);
  assert.equal(BuyerCore.checkPacketUrl('http://exporter.example/evidence/a.json', allowed).ok, false);
  assert.equal(BuyerCore.checkPacketUrl('https://evil.example/evidence/a.json', allowed).ok, false);
  assert.equal(BuyerCore.checkPacketUrl('https://exporter.example/evidence/a.html', allowed).ok, false);
  assert.equal(BuyerCore.checkPacketUrl('not a url', allowed).ok, false);
});
