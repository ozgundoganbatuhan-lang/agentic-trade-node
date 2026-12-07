// Aegean Forge Metal & Timber: a FICTIONAL Turkish exporter used for the demo.
// Every company name, installation, permit and number below is made up.
// The signed evidence files in ../evidence/ are generated from scripts/evidence-claims.mjs.

export const COMPANY = {
  name: 'Aegean Forge Metal & Timber A.Ş.',
  shortName: 'Aegean Forge',
  fictional: true,
  city: 'Aliağa, İzmir',
  country: 'Türkiye',
  countryCode: 'TR',
  port: 'Aliağa (UN/LOCODE TRALI)',
  incoterms: ['FOB Aliağa', 'CIF Rotterdam'],
  languages: ['Turkish', 'English', 'German'],
  contactPage: './index.html#contact',
};

/** Products. evidenceId is the signed packet in ../evidence/<evidenceId>.json, or null. */
export const CATALOG = [
  {
    id: 'AF-RB-B500C',
    name: 'Ribbed reinforcing bar B500C (Ø8–Ø32)',
    cn: '72142000',
    regime: 'CBAM',
    sector: 'Iron and steel',
    installation: 'AF-ALI-01 · Aliağa scrap-based EAF melt shop and rolling mill',
    standard: 'EN 10080 / BS 4449 B500C',
    moqTonnes: 200,
    monthlyCapacityTonnes: 18000,
    leadTimeWeeks: 4,
    evidenceId: 'AF-CBAM-2026Q3-RB-B500C',
  },
  {
    id: 'AF-AL-6063',
    name: 'Extruded aluminium profiles, alloy 6063-T6',
    cn: '76042990',
    regime: 'CBAM',
    sector: 'Aluminium',
    installation: 'AF-KEM-02 · Kemalpaşa extrusion plant (billet from verified suppliers)',
    standard: 'EN 755-9 / EN 12020',
    moqTonnes: 20,
    monthlyCapacityTonnes: 1400,
    leadTimeWeeks: 6,
    evidenceId: 'AF-CBAM-2026Q3-AL-6063',
  },
  {
    id: 'AF-PL-EPAL',
    name: 'Pine wood flat pallets 1200×800 (heat-treated, ISPM 15)',
    cn: '44152020',
    regime: 'EUDR',
    sector: 'Wood',
    installation: 'AF-MUG-03 · Muğla sawmill and pallet line',
    standard: 'EN 13698-1, ISPM 15',
    moqTonnes: 25,
    monthlyCapacityTonnes: 900,
    leadTimeWeeks: 3,
    evidenceId: 'AF-EUDR-2026-PL-EPAL',
  },
  {
    id: 'AF-WR-1008',
    name: 'Wire rod SAE 1008 in coils (Ø5.5–Ø12)',
    cn: '72131000',
    regime: 'CBAM',
    sector: 'Iron and steel',
    installation: 'AF-ALI-01 · Aliağa rolling mill',
    standard: 'SAE J403',
    moqTonnes: 300,
    monthlyCapacityTonnes: 6000,
    leadTimeWeeks: 5,
    evidenceId: null,
    evidenceNote: 'Q3 2026 verification of this line is not finished. No signed packet is published yet; an importer would have to use default values.',
  },
];

export const CATALOG_IDS = CATALOG.map((p) => p.id);

export function productById(id) {
  return CATALOG.find((p) => p.id === id) || null;
}
