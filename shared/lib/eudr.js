// Deterministic EUDR scope + country-risk + deadline check. Pure functions.
import { normaliseCn } from './cbam.js';
import { canonicalCountry, fold } from './countries.js';
import { EUDR_DATES, EUDR_SCOPE_SOURCE, EUDR_RISK_SOURCE, DISCLAIMER } from './constants.js';

// Regulation (EU) 2023/1115 Annex I. "ex" = only part of the heading is in scope.
// [prefix, commodity, ex?, label]
export const EUDR_SCOPE = [
  ['010221', 'cattle', false, 'Live cattle'], ['010229', 'cattle', false, 'Live cattle'],
  ['0201', 'cattle', true, 'Meat of cattle, fresh or chilled'], ['0202', 'cattle', true, 'Meat of cattle, frozen'],
  ['020610', 'cattle', true, 'Edible offal of cattle'], ['020622', 'cattle', true, 'Edible cattle livers, frozen'],
  ['020629', 'cattle', true, 'Edible cattle offal, frozen'], ['160250', 'cattle', true, 'Prepared meat of cattle'],
  ['4101', 'cattle', true, 'Raw hides and skins of cattle'], ['4104', 'cattle', true, 'Tanned or crust hides of cattle'],
  ['4107', 'cattle', true, 'Leather of cattle'],
  ['1801', 'cocoa', false, 'Cocoa beans'], ['1802', 'cocoa', false, 'Cocoa shells, husks, waste'], ['1803', 'cocoa', false, 'Cocoa paste'],
  ['1804', 'cocoa', false, 'Cocoa butter, fat and oil'], ['1805', 'cocoa', false, 'Cocoa powder'], ['1806', 'cocoa', false, 'Chocolate'],
  ['0901', 'coffee', false, 'Coffee'],
  ['120710', 'oil palm', false, 'Palm nuts and kernels'], ['1511', 'oil palm', false, 'Palm oil'],
  ['151321', 'oil palm', false, 'Crude palm kernel oil'], ['151329', 'oil palm', false, 'Palm kernel oil'],
  ['230660', 'oil palm', false, 'Palm oilcake'], ['290545', 'oil palm', true, 'Glycerol >= 95 %'],
  ['291570', 'oil palm', false, 'Palmitic / stearic acid'], ['291590', 'oil palm', false, 'Saturated acyclic monocarboxylic acids'],
  ['382311', 'oil palm', false, 'Stearic acid, industrial'], ['382312', 'oil palm', false, 'Oleic acid, industrial'],
  ['382319', 'oil palm', false, 'Industrial fatty acids'], ['382370', 'oil palm', false, 'Industrial fatty alcohols'],
  ['4001', 'rubber', false, 'Natural rubber'], ['4005', 'rubber', true, 'Compounded rubber'], ['4006', 'rubber', true, 'Unvulcanised rubber'],
  ['4007', 'rubber', true, 'Vulcanised rubber thread'], ['4008', 'rubber', true, 'Vulcanised rubber plates/sheets'],
  ['4010', 'rubber', true, 'Conveyor/transmission belts'], ['4011', 'rubber', true, 'New pneumatic tyres'],
  ['4012', 'rubber', true, 'Retreaded/used tyres'], ['4013', 'rubber', true, 'Inner tubes'], ['4015', 'rubber', true, 'Rubber apparel/gloves'],
  ['4016', 'rubber', true, 'Other vulcanised rubber articles'], ['4017', 'rubber', true, 'Hard rubber'],
  ['1201', 'soya', false, 'Soya beans'], ['120810', 'soya', false, 'Soya flour and meal'], ['1507', 'soya', false, 'Soya-bean oil'],
  ['2304', 'soya', false, 'Soya oilcake'],
  ...['4401', '4402', '4403', '4404', '4405', '4406', '4407', '4408', '4409', '4410', '4411', '4412', '4413', '4414', '4415', '4416',
    '4417', '4418', '4419', '4420', '4421'].map((h) => [h, 'wood', false, `Wood products (heading ${h})`]),
  ['47', 'wood', true, 'Pulp (Chapter 47; bamboo-based and recovered products excluded)'],
  ['48', 'wood', true, 'Paper and paperboard (Chapter 48; bamboo-based and recovered products excluded)'],
  ['49', 'wood', true, 'Printed products of paper (Chapter 49)'],
  ['9401', 'wood', true, 'Seats of wood'], ['940330', 'wood', false, 'Wooden office furniture'], ['940340', 'wood', false, 'Wooden kitchen furniture'],
  ['940350', 'wood', false, 'Wooden bedroom furniture'], ['940360', 'wood', false, 'Other wooden furniture'], ['940391', 'wood', false, 'Parts of wooden furniture'],
  ['940610', 'wood', false, 'Prefabricated buildings of wood'],
];

// Headings whose scope has been touched by later amendments; the tool asks the user to verify.
const UNDER_AMENDMENT = ['4101', '4104', '4107', '49'];

// Implementing Regulation (EU) 2025/1093 Annex (EUR-Lex spelling).
export const HIGH_RISK = ['Belarus', "Democratic People's Republic of Korea", 'Myanmar', 'Russian Federation'];
export const LOW_RISK = ['Afghanistan', 'Albania', 'Algeria', 'Andorra', 'Antigua and Barbuda', 'Armenia', 'Australia', 'Austria', 'Azerbaijan',
  'Bahamas', 'Bahrain', 'Bangladesh', 'Barbados', 'Belgium', 'Bhutan', 'Bosnia and Herzegovina', 'Brunei Darussalam', 'Bulgaria', 'Burundi',
  'Cabo Verde', 'Canada', 'Central African Republic', 'Chile', 'China', 'Comoros', 'Congo', 'Costa Rica', 'Croatia', 'Cuba', 'Cyprus', 'Czechia',
  'Denmark', 'Djibouti', 'Dominica', 'Dominican Republic', 'Egypt', 'Estonia', 'Eswatini', 'Fiji', 'Finland', 'France', 'Gabon', 'Georgia',
  'Germany', 'Ghana', 'Greece', 'Grenada', 'Guyana', 'Hungary', 'Iceland', 'India', 'Iran (Islamic Republic of)', 'Iraq', 'Ireland', 'Italy',
  'Jamaica', 'Japan', 'Jordan', 'Kazakhstan', 'Kenya', 'Kiribati', 'Kuwait', 'Kyrgyzstan', "Lao People's Democratic Republic", 'Latvia',
  'Lebanon', 'Lesotho', 'Libya', 'Liechtenstein', 'Lithuania', 'Luxembourg', 'Madagascar', 'Maldives', 'Mali', 'Malta', 'Marshall Islands',
  'Mauritius', 'Micronesia (Federated States of)', 'Monaco', 'Mongolia', 'Montenegro', 'Morocco', 'Nauru', 'Nepal', 'Netherlands (Kingdom of the)',
  'New Zealand', 'North Macedonia', 'Norway', 'Oman', 'Palau', 'Palestine', 'Papua New Guinea', 'Philippines', 'Poland', 'Portugal', 'Qatar',
  'Republic of Korea', 'Republic of Moldova', 'Romania', 'Rwanda', 'Saint Kitts and Nevis', 'Saint Lucia', 'Saint Vincent and the Grenadines',
  'Samoa', 'San Marino', 'São Tomé and Príncipe', 'Saudi Arabia', 'Serbia', 'Seychelles', 'Singapore', 'Slovakia', 'Slovenia', 'Solomon Island',
  'South Africa', 'South Sudan', 'Spain', 'Sri Lanka', 'Suriname', 'Sweden', 'Switzerland', 'Syrian Arab Republic', 'Tajikistan', 'Thailand',
  'Timor-Leste', 'Togo', 'Trinidad and Tobago', 'Tunisia', 'Türkiye', 'Turkmenistan', 'Tuvalu', 'Ukraine', 'United Arab Emirates',
  'United Kingdom of Great Britain and Northern Ireland', 'United States of America', 'Uruguay', 'Uzbekistan', 'Vanuatu', 'Vietnam', 'Yemen'];

const keyOf = (name) => fold(canonicalCountry(name) || name);
const HIGH = new Set(HIGH_RISK.map(keyOf));
const LOW = new Set(LOW_RISK.map(keyOf));

export function countryRisk(country) {
  if (!country) return 'unknown';
  const k = keyOf(country);
  if (HIGH.has(k)) return 'high';
  if (LOW.has(k)) return 'low';
  return 'standard';
}

export function eudrScope(cnInput) {
  const cn = normaliseCn(cnInput) || String(cnInput || '').replace(/[^0-9]/g, '');
  if (!cn || cn.length < 2) return { inScope: false, cn: null };
  const hits = EUDR_SCOPE.filter(([pfx]) => cn.startsWith(pfx)).sort((a, b) => b[0].length - a[0].length);
  if (!hits.length) return { inScope: false, cn };
  const [pfx, commodity, ex, label] = hits[0];
  return { inScope: true, cn, heading: pfx, commodity, partial: ex, label, underAmendment: UNDER_AMENDMENT.some((u) => pfx.startsWith(u)) };
}

const DAY = 86400000;

/**
 * @param {object} p
 * @param {string} p.cnCode
 * @param {string} p.originCountry
 * @param {'large'|'medium'|'small'|'micro'} [p.operatorSize='large']
 * @param {string} [p.asOf] ISO date for deterministic deadlines (defaults to today)
 */
export function checkEudr(p) {
  const scope = eudrScope(p.cnCode);
  const country = canonicalCountry(p.originCountry);
  const risk = countryRisk(country);
  const size = ['large', 'medium', 'small', 'micro'].includes(String(p.operatorSize || '').toLowerCase()) ? String(p.operatorSize).toLowerCase() : 'large';
  const applies = size === 'small' || size === 'micro' ? EUDR_DATES.microSmall : EUDR_DATES.largeMedium;
  const asOf = p.asOf ? new Date(p.asOf) : new Date();
  const daysLeft = Math.ceil((Date.parse(applies) - Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate())) / DAY);
  const notes = [];
  if (scope.partial) notes.push(`Heading ${scope.heading} is an "ex" entry: only part of it is in scope; check the product description against Annex I.`);
  if (scope.underAmendment) notes.push('Scope of this heading has been changed or proposed for change by later acts (Reg. (EU) 2025/2650; Commission delegated act of July 2026). Verify the current Annex I.');
  if (size === 'small' || size === 'micro') notes.push('Micro/small operators: date applies to products not already under the EU Timber Regulation; timber operators keep 30 Dec 2026.');
  let action;
  if (!scope.inScope) action = 'No EUDR obligation for this CN code (not in Annex I).';
  else if (risk === 'high') action = 'Full due diligence with enhanced scrutiny: high-risk country. Collect geolocation of all plots, legality evidence, and mitigate before placing on the market.';
  else if (risk === 'low') action = 'Simplified due diligence (Art. 13): collect information (incl. geolocation); risk assessment and mitigation not required unless red flags.';
  else action = 'Full due diligence (Arts. 9-11): information incl. geolocation, risk assessment, risk mitigation, due diligence statement.';
  const level = !scope.inScope ? 'none' : risk === 'high' ? 'high' : risk === 'low' ? 'low' : 'medium';
  return {
    ok: true,
    cn: scope.cn, inScope: scope.inScope, commodity: scope.commodity || null, heading: scope.heading || null, productLabel: scope.label || null,
    country, countryRisk: risk, operatorSize: size, applicationDate: applies, daysUntilApplication: daysLeft,
    risk: level, action, notes,
    sources: [EUDR_SCOPE_SOURCE, EUDR_RISK_SOURCE, EUDR_DATES.source],
    disclaimer: DISCLAIMER,
  };
}
