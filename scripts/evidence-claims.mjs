// The claims the fictional exporter publishes. scripts/sign-evidence.mjs signs them with the
// exporter's key (issuer) and the fictional accredited verifier's key (verifier) at build time.
// All data is fictional and for demonstration only.

export const VERIFIER = {
  kid: 'verifier:anatolia-verification-lab#2026',
  name: 'Anatolia Verification Lab (fictional)',
  accreditation: 'Demo accreditation TR-CBAM-VB-000 (fictional)',
  sectors: ['iron_steel', 'aluminium', 'eudr'],
};

/**
 * @param {string} issuerDid did:web of the exporter origin
 */
export function claims(issuerDid) {
  return [
    {
      id: 'AF-CBAM-2026Q3-RB-B500C',
      kind: 'cbam.emissions_declaration',
      file: 'AF-CBAM-2026Q3-RB-B500C.json',
      claim: {
        type: 'CBAMInstallationEmissions',
        issuer: issuerDid,
        subject: {
          operator: 'Aegean Forge Metal & Timber A.Ş. (fictional)',
          installationId: 'AF-ALI-01',
          installationName: 'Aliağa scrap-based EAF melt shop and rolling mill',
          country: 'TR',
          unLocode: 'TRALI',
        },
        goods: { cn: '72142000', description: 'Bars and rods of iron or non-alloy steel, with deformations (rebar B500C)', productionRouteCode: 'E' },
        reportingPeriod: { from: '2026-07-01', to: '2026-09-30' },
        emissions: {
          unit: 'tCO2e per tonne of goods',
          specificDirect: 0.412,
          specificIndirect: 0.231,
          precursorsIncluded: true,
          methodology: 'Implementing Reg. (EU) 2025/2547 calculation-based approach, mass balance for scrap and alloys',
        },
        carbonPricePaidEurPerTonneCO2e: 0,
        verification: { opinion: 'reasonable assurance', siteVisit: '2026-10-14', verifier: VERIFIER.name },
        validFrom: '2026-10-20',
        validUntil: '2027-04-30',
        fictional: true,
      },
    },
    {
      id: 'AF-CBAM-2026Q3-AL-6063',
      kind: 'cbam.emissions_declaration',
      file: 'AF-CBAM-2026Q3-AL-6063.json',
      claim: {
        type: 'CBAMInstallationEmissions',
        issuer: issuerDid,
        subject: {
          operator: 'Aegean Forge Metal & Timber A.Ş. (fictional)',
          installationId: 'AF-KEM-02',
          installationName: 'Kemalpaşa extrusion plant',
          country: 'TR',
          unLocode: 'TRIZM',
        },
        goods: { cn: '76042990', description: 'Profiles of aluminium alloys (6063-T6 extrusions)', productionRouteCode: 'K' },
        reportingPeriod: { from: '2026-07-01', to: '2026-09-30' },
        emissions: {
          unit: 'tCO2e per tonne of goods',
          specificDirect: 2.31,
          specificIndirect: 6.9,
          precursorsIncluded: true,
          methodology: 'Implementing Reg. (EU) 2025/2547; precursor billet values from supplier communications (verified)',
        },
        carbonPricePaidEurPerTonneCO2e: 0,
        verification: { opinion: 'reasonable assurance', siteVisit: '2026-10-09', verifier: VERIFIER.name },
        validFrom: '2026-10-20',
        validUntil: '2027-04-30',
        fictional: true,
      },
    },
    {
      id: 'AF-EUDR-2026-PL-EPAL',
      kind: 'eudr.due_diligence_information',
      file: 'AF-EUDR-2026-PL-EPAL.json',
      claim: {
        type: 'EUDRSupplierInformation',
        issuer: issuerDid,
        subject: {
          operator: 'Aegean Forge Metal & Timber A.Ş. (fictional)',
          installationId: 'AF-MUG-03',
          installationName: 'Muğla sawmill and pallet line',
          country: 'TR',
        },
        goods: { cn: '44152020', description: 'Flat pallets of wood (Pinus brutia), heat-treated', species: 'Pinus brutia Ten.' },
        production: {
          harvestFrom: '2026-03-02',
          harvestTo: '2026-06-28',
          quantityTonnesCovered: 2400,
          plots: [
            { id: 'PLOT-MUG-0147', areaHa: 38.2, geometry: { type: 'Polygon', coordinates: [[[28.3121, 37.2402], [28.3187, 37.2408], [28.3193, 37.2361], [28.3129, 37.2355], [28.3121, 37.2402]]] } },
            { id: 'PLOT-MUG-0152', areaHa: 51.7, geometry: { type: 'Polygon', coordinates: [[[28.3402, 37.2215], [28.3488, 37.2219], [28.3491, 37.2168], [28.3405, 37.2163], [28.3402, 37.2215]]] } },
          ],
        },
        deforestationFree: { statement: true, cutOffDate: '2020-12-31', evidence: 'Plot-level land-cover comparison 2020-12 vs 2026-02 (fictional analysis)' },
        legality: { harvestPermits: ['OGM-MUG-2026-0311 (fictional)', 'OGM-MUG-2026-0342 (fictional)'], framework: 'Forest management plan under Turkish Forest Law No. 6831' },
        verification: { opinion: 'limited assurance', verifier: VERIFIER.name },
        validFrom: '2026-07-01',
        validUntil: '2027-06-30',
        fictional: true,
      },
    },
  ];
}
