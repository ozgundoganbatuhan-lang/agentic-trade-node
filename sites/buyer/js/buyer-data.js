// Northgate Building Supply: a FICTIONAL EU importer used for the demo. All names and numbers are made up.

export const BUYER = {
  name: 'Northgate Building Supply B.V.',
  shortName: 'Northgate',
  fictional: true,
  city: 'Rotterdam',
  country: 'Netherlands',
  cbamDeclarant: 'NL-CBAM-DEMO-0042 (fictional authorised CBAM declarant number)',
  annualCbamTonnes: 3800,
  eudrOperatorSize: 'large',
};

/** Open requests for quotation. importYear/quarter follow the planned customs release date. */
export const RFQ = [
  { line: 'RFQ-26-114', product: 'Ribbed reinforcing bar B500C', cn: '72142000', regime: 'CBAM', tonnes: 500, release: '2026-12-15', importYear: 2026, quarter: 4, originPreference: 'Türkiye' },

  { line: 'RFQ-26-115', product: 'Aluminium profiles, alloy 6063-T6', cn: '76042990', regime: 'CBAM', tonnes: 120, release: '2027-01-20', importYear: 2027, quarter: 1, originPreference: 'Türkiye' },
  { line: 'RFQ-26-116', product: 'Wood flat pallets 1200×800, heat-treated (4,000 pcs)', cn: '44152020', regime: 'EUDR', tonnes: 100, release: '2027-01-10', importYear: 2027, quarter: 1, originPreference: 'Any low-risk country' },
];

export const RFQ_LINES = RFQ.map((r) => r.line);

export function rfqByLine(line) {
  return RFQ.find((r) => r.line === line) || null;
}

export function rfqByCn(cn) {
  const digits = String(cn || '').replace(/\D/g, '');
  return RFQ.find((r) => digits.startsWith(r.cn) || r.cn.startsWith(digits.slice(0, 8))) || null;
}

/**
 * Northgate's private negotiation brief per RFQ line. It stays in this page: suppliers never see
 * it. The reservation price for each supplier is derived from the landed-cost ceiling minus that
 * supplier's CBAM cost per tonne (verified evidence or EU default values), and is capped by the
 * mandate the signing service enforces on the server.
 */
export const NEGOTIATION_BRIEF = {
  'RFQ-26-114': {
    openingEurPerTonne: 488,
    landedCeilingEurPerTonne: 590,
    mandateMaxEurPerTonne: 575,
    beta: 0.7,
    incoterm: 'CIF Rotterdam (Incoterms 2020)',
    deliveryBy: '2026-12-15',
  },
};
