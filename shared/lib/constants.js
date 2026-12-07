// Every number in this file is taken from an official EU source.
// Each constant carries its source so the risk card and the Rovo/MCP tools can cite it.
// If a figure is not yet published, it is `null` and the engine says so instead of guessing.

/** CBAM certificate price, EUR per tCO2e. 2026 = quarterly (weighted average of EU ETS auction clearing prices). */
export const CBAM_CERTIFICATE_PRICES = {
  '2026-Q1': { eur: 75.36, published: '2026-04-07' },
  '2026-Q2': { eur: 75.28, published: '2026-07-06' },
  '2026-Q3': { eur: 82.32, published: '2026-10-05' },
  '2026-Q4': { eur: null, published: null, expected: '2027-01-04' },
};
export const CBAM_PRICE_SOURCE = {
  label: 'European Commission, DG TAXUD - Price of CBAM certificates (Reg. (EU) 2023/956, Implementing Reg. (EU) 2025/2548)',
  url: 'https://taxation-customs.ec.europa.eu/carbon-border-adjustment-mechanism/price-cbam-certificates_en',
};

/**
 * Default-value mark-up (Implementing Reg. (EU) 2025/2621 Annex I as replaced by Implementing Reg. (EU) 2026/1740):
 * cement, iron & steel, aluminium, hydrogen: 10 % (2026), 20 % (2027), 30 % (2028 onwards);
 * fertilisers: 1 % (2026 onwards). Electricity defaults are in Annex III and carry no mark-up (not covered here).
 */
export const MARKUP_SOURCE = {
  label: 'Commission Implementing Regulation (EU) 2026/1740, Annex I (replacing Annex I of (EU) 2025/2621)',
  url: 'https://eur-lex.europa.eu/eli/reg_impl/2026/1740/oj',
};
export function markupFor(sector, year) {
  if (sector === 'fertilisers') return 0.01;
  if (['cement', 'iron_steel', 'aluminium', 'hydrogen'].includes(sector)) {
    if (year <= 2026) return 0.10;
    if (year === 2027) return 0.20;
    return 0.30;
  }
  return 0;
}

/** CBAM factor (share of free allocation still granted), Directive 2003/87/EC Art. 10a(1a) as amended by Directive (EU) 2023/959. */
export const CBAM_FACTOR = {
  2026: 0.975, 2027: 0.95, 2028: 0.90, 2029: 0.775, 2030: 0.515,
  2031: 0.39, 2032: 0.265, 2033: 0.14,
};
export const CBAM_FACTOR_SOURCE = {
  label: 'Directive (EU) 2023/959, recital 34 / Directive 2003/87/EC Art. 10a(1a)',
  url: 'https://eur-lex.europa.eu/eli/dir/2023/959/oj',
};
export function cbamFactorFor(year) {
  if (year < 2026) return 1;
  if (year >= 2034) return 0;
  return CBAM_FACTOR[year];
}

/**
 * Cross-sectoral correction factor (CSCF) 2026-2030 = 100 % per Commission Implementing Decision (EU) 2026/1862.
 * Verified only through secondary sources (Spanish BOE copy of the OJ text and EEA/EFTA briefings), see README.
 */
export const CSCF = { 2026: 1, 2027: 1, 2028: 1, 2029: 1, 2030: 1 };
export const CSCF_SOURCE = {
  label: 'Commission Implementing Decision (EU) 2026/1862 (CSCF 2026-2030 = 100 %)',
  url: 'https://www.boe.es/doue/2026/1862/L00001-00003.pdf',
  // The link is the Spanish official gazette's copy of the EU Official Journal text, not EUR-Lex.
  status: 'secondary',
};
export function cscfFor(year) {
  return CSCF[year] ?? null;
}

/** Free allocation adjustment method: FAA = SEFA x M; with default values SEFA = CBAM factor x CSCF x BM (Column B). */
export const FAA_SOURCE = {
  label: 'Commission Implementing Regulation (EU) 2025/2620, Annex points 2, 4 and 5.3 (Column B default benchmarks)',
  url: 'https://eur-lex.europa.eu/eli/reg_impl/2025/2620/oj',
};

/** Single mass-based de minimis threshold, Regulation (EU) 2025/2083 (CBAM Omnibus). Excludes electricity and hydrogen. */
export const DE_MINIMIS_TONNES = 50;
export const DE_MINIMIS_SOURCE = {
  label: 'Regulation (EU) 2025/2083 amending Reg. (EU) 2023/956 (50 t per importer per year, cumulative)',
  url: 'https://eur-lex.europa.eu/eli/reg/2025/2083/oj',
};

/** Default values dataset. */
export const DEFAULTS_SOURCE = {
  label: 'Implementing Reg. (EU) 2025/2621 Annex I as replaced by Implementing Reg. (EU) 2026/1740 (applies from 1 Jan 2026)',
  url: 'https://eur-lex.europa.eu/eli/reg_impl/2026/1740/oj',
};

/** EUDR. */
export const EUDR_DATES = {
  largeMedium: '2026-12-30',
  microSmall: '2027-06-30',
  source: {
    label: 'Regulation (EU) 2025/2650 amending Reg. (EU) 2023/1115 (EUDR); European Commission Access2Markets notice',
    url: 'https://trade.ec.europa.eu/access-to-markets/en/news/delay-until-december-2026-and-other-developments-implementation-eudr-regulation',
  },
};
export const EUDR_SCOPE_SOURCE = {
  label: 'Regulation (EU) 2023/1115, Annex I (relevant commodities and products)',
  url: 'https://eur-lex.europa.eu/eli/reg/2023/1115/oj',
};
export const EUDR_RISK_SOURCE = {
  label: 'Commission Implementing Regulation (EU) 2025/1093 (country benchmarking)',
  url: 'https://eur-lex.europa.eu/eli/reg_impl/2025/1093/oj',
};

export const DISCLAIMER =
  'Indicative estimate from published EU figures. Not legal or customs advice; the binding obligation is set in the CBAM Registry and by your competent authority.';

/**
 * Every regulatory figure the engines use, with where it comes from and how far to trust it:
 *   official      taken from the EU act or Commission page linked
 *   secondary     an EU act, but linked through a copy that is not EUR-Lex or the Commission
 *   proxy         an official figure used in place of one that is not published yet
 * Demo data (companies, installations, emissions, plots, RFQs, the verifier) is not here:
 * it is fictional and labelled so where it is defined. tests/sources.test.mjs checks this list.
 */
export const SOURCE_REGISTRY = [
  { what: 'CBAM certificate price, 2026 Q1 to Q3 (EUR per tCO2e)', constant: 'CBAM_CERTIFICATE_PRICES', status: 'official', ...CBAM_PRICE_SOURCE },
  { what: 'CBAM certificate price for a quarter not yet published (2026 Q4: the latest published quarter is used and labelled "proxy" in every result)', constant: 'CBAM_CERTIFICATE_PRICES', status: 'proxy', ...CBAM_PRICE_SOURCE },
  { what: 'Default-value mark-up (10 % in 2026, 20 % in 2027, 30 % from 2028; fertilisers 1 %)', constant: 'markupFor', status: 'official', ...MARKUP_SOURCE },
  { what: 'Default embedded emissions per CN code and country', constant: 'DEFAULT_VALUES (shared/data/default-values.js)', status: 'official', ...DEFAULTS_SOURCE },
  { what: 'CBAM factor (free allocation phase-out) 2026 to 2033', constant: 'CBAM_FACTOR', status: 'official', ...CBAM_FACTOR_SOURCE },
  { what: 'Cross-sectoral correction factor 2026 to 2030', constant: 'CSCF', ...CSCF_SOURCE },
  { what: 'Free allocation adjustment method and Column B benchmarks', constant: 'BENCHMARKS (shared/data/benchmarks.js)', status: 'official', ...FAA_SOURCE },
  { what: 'De minimis threshold (50 t per importer per year)', constant: 'DE_MINIMIS_TONNES', status: 'official', ...DE_MINIMIS_SOURCE },
  { what: 'EUDR application dates (30 Dec 2026 large and medium, 30 Jun 2027 micro and small)', constant: 'EUDR_DATES', status: 'official', ...EUDR_DATES.source },
  { what: 'EUDR commodities and products in scope', constant: 'eudr.js scope table', status: 'official', ...EUDR_SCOPE_SOURCE },
  { what: 'EUDR country risk classification', constant: 'eudr.js risk table', status: 'official', ...EUDR_RISK_SOURCE },
];
