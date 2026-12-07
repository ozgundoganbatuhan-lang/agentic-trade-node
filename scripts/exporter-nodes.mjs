// The three exporter nodes the buyer can discover, their private negotiation strategies, their
// signed rebar evidence, and the buyer's signing mandate. ALL COMPANIES AND FIGURES ARE FICTIONAL.
//
// Price anchor (illustrative only): Turkish rebar export offers were reported at $580-590/t FOB
// in late June 2026 (SteelOrbis, citing the Turkish Steel Exporters' Association), roughly
// €500/t; the demo's CIF Rotterdam offers add freight and a margin to that order of magnitude.
// https://www.steelorbis.com/steel-prices/steel-prices-market-analyses/longs-and-billet/turkish-rebar-producers-cut-export-prices-slightly-despite-strong-scrap-prices-1451932.htm
//
// A strategy is private to its exporter: in a deployment it lives only in that exporter's
// server function (api/_node/profile.json), never in the public site files.
import { VERIFIER } from './evidence-claims.mjs';

const REBAR = { cn: '72142000', description: 'Bars and rods of iron or non-alloy steel, with deformations (rebar B500C)', productionRouteCode: 'E' };

function rebarClaim({ issuer, operator, installationId, installationName, unLocode, direct, indirect, period, validFrom, validUntil, siteVisit }) {
  return {
    type: 'CBAMInstallationEmissions',
    issuer,
    subject: { operator, installationId, installationName, country: 'TR', unLocode },
    goods: { ...REBAR },
    reportingPeriod: period,
    emissions: {
      unit: 'tCO2e per tonne of goods',
      specificDirect: direct,
      specificIndirect: indirect,
      precursorsIncluded: true,
      methodology: 'Implementing Reg. (EU) 2025/2547 calculation-based approach (fictional figures)',
    },
    carbonPricePaidEurPerTonneCO2e: 0,
    verification: { opinion: 'reasonable assurance', siteVisit, verifier: VERIFIER.name },
    validFrom,
    validUntil,
    fictional: true,
  };
}

export const NODES = {
  aegean: {
    site: 'exporter',
    keyName: 'exporter-issuer',
    shortName: 'Aegean Forge',
    name: 'Aegean Forge Export Desk',
    company: 'Aegean Forge Metal & Timber A.Ş. (fictional)',
    city: 'Aliağa, İzmir',
    route: 'Scrap-based EAF',
    strategy: { initial: 558, reservation: 521, beta: 1.0, cn: '72142000', capacityTonnes: 4000 },
    style: 'Linear concession',
    // Aegean's rebar packet is the existing AF-CBAM-2026Q3-RB-B500C (scripts/evidence-claims.mjs).
  },
  marmara: {
    site: 'node',
    port: 8082,
    keyName: 'marmara-issuer',
    shortName: 'Marmara Bar & Wire',
    name: 'Marmara Bar & Wire Export Desk',
    company: 'Marmara Bar & Wire Sanayi A.Ş. (fictional)',
    city: 'Dilovası, Kocaeli',
    route: 'Scrap-based EAF',
    accent: '#7a3b2e',
    mark: 'MB',
    strategy: { initial: 539, reservation: 503, beta: 0.5, cn: '72142000', capacityTonnes: 3000 },
    style: 'Boulware (concedes late)',
    claim: (issuer) => ({
      id: 'MBW-CBAM-2026Q2-RB-B500C',
      kind: 'cbam.emissions_declaration',
      file: 'MBW-CBAM-2026Q2-RB-B500C.json',
      // Expired on purpose: a Q2 declaration whose validity ended on 30 Sep 2026.
      claim: rebarClaim({
        issuer, operator: 'Marmara Bar & Wire Sanayi A.Ş. (fictional)', installationId: 'MBW-DIL-01', installationName: 'Dilovası EAF melt shop and bar mill', unLocode: 'TRDIL',
        direct: 0.398, indirect: 0.244, period: { from: '2026-04-01', to: '2026-06-30' }, validFrom: '2026-07-15', validUntil: '2026-09-30', siteVisit: '2026-07-02',
      }),
    }),
  },
  taurus: {
    site: 'node',
    port: 8083,
    keyName: 'taurus-issuer',
    shortName: 'Taurus Rebar Works',
    name: 'Taurus Rebar Works Export Desk',
    company: 'Taurus Rebar Works A.Ş. (fictional)',
    city: 'İskenderun, Hatay',
    route: 'EAF with DRI share',
    accent: '#2f5d50',
    mark: 'TR',
    strategy: { initial: 549, reservation: 516, beta: 1.4, cn: '72142000', capacityTonnes: 6000 },
    style: 'Conceder (concedes early)',
    claim: (issuer) => ({
      id: 'TRW-CBAM-2026Q3-RB-B500C',
      kind: 'cbam.emissions_declaration',
      file: 'TRW-CBAM-2026Q3-RB-B500C.json',
      claim: rebarClaim({
        issuer, operator: 'Taurus Rebar Works A.Ş. (fictional)', installationId: 'TRW-ISK-01', installationName: 'İskenderun EAF and rolling mill', unLocode: 'TRISK',
        direct: 0.71, indirect: 0.262, period: { from: '2026-07-01', to: '2026-09-30' }, validFrom: '2026-10-22', validUntil: '2027-04-30', siteVisit: '2026-10-06',
      }),
    }),
  },
};

/** What Northgate's signing service will sign, whatever its page asks. Hard caps, per RFQ line. */
export const BUYER_MANDATE = {
  'RFQ-26-114': { maxPriceEurPerTonne: 575, tonnes: 500, cn: '72142000' },
};
