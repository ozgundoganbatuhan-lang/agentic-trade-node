// Country name normalisation. Dataset names follow EUR-Lex spelling (e.g. "Türkiye").
// ISO 3166-1 alpha-2 aliases are provided for the countries most often seen in EU import declarations.

const ISO2 = {
  AL: 'Albania', DZ: 'Algeria', AO: 'Angola', AR: 'Argentina', AM: 'Armenia', AU: 'Australia', AZ: 'Azerbaijan',
  BD: 'Bangladesh', BH: 'Bahrain', BY: 'Belarus', BJ: 'Benin', BO: 'Bolivia', BA: 'Bosnia and Herzegovina',
  BR: 'Brazil', BN: 'Brunei', KH: 'Cambodia', CM: 'Cameroon', CA: 'Canada', CL: 'Chile', CN: 'China',
  CO: 'Colombia', CG: 'Congo', CR: 'Costa Rica', CI: "Côte d'Ivoire", CU: 'Cuba', CW: 'Curaçao',
  CD: 'Democratic Republic of the Congo', DO: 'Dominican Republic', EC: 'Ecuador', EG: 'Egypt', SV: 'El Salvador',
  GQ: 'Equatorial Guinea', ER: 'Eritrea', SZ: 'Eswatini', ET: 'Ethiopia', GA: 'Gabon', GE: 'Georgia', GH: 'Ghana',
  GT: 'Guatemala', HT: 'Haiti', HN: 'Honduras', HK: 'Hong Kong', IN: 'India', ID: 'Indonesia', IR: 'Iran',
  IQ: 'Iraq', IL: 'Israel', JM: 'Jamaica', JP: 'Japan', JO: 'Jordan', KZ: 'Kazakhstan', KE: 'Kenya', KW: 'Kuwait',
  KG: 'Kyrgyzstan', LA: 'Laos', LB: 'Lebanon', LY: 'Libya', MG: 'Madagascar', MY: 'Malaysia', ML: 'Mali',
  MU: 'Mauritius', MR: 'Mauritania', MX: 'Mexico', MD: 'Moldova', MN: 'Mongolia', ME: 'Montenegro', MA: 'Morocco',
  MZ: 'Mozambique', MM: 'Myanmar/Burma', NA: 'Namibia', NP: 'Nepal', NZ: 'New Zealand', NI: 'Nicaragua', NE: 'Niger',
  NG: 'Nigeria', KP: 'North Korea', MK: 'North Macedonia', OM: 'Oman', PK: 'Pakistan', PG: 'Papua New Guinea',
  PA: 'Panama', PY: 'Paraguay', PE: 'Peru', PH: 'Philippines', QA: 'Qatar', RU: 'Russia', RW: 'Rwanda',
  SA: 'Saudi Arabia', SN: 'Senegal', RS: 'Serbia', SL: 'Sierra Leone', SG: 'Singapore', ZA: 'South Africa',
  KR: 'South Korea', LK: 'Sri Lanka', SD: 'Sudan', SR: 'Suriname', SY: 'Syria', TW: 'Taiwan', TJ: 'Tajikistan',
  TZ: 'Tanzania', TH: 'Thailand', TG: 'Togo', TT: 'Trinidad and Tobago', TN: 'Tunisia', TR: 'Türkiye',
  TM: 'Turkmenistan', UG: 'Uganda', UA: 'Ukraine', AE: 'United Arab Emirates', GB: 'United Kingdom',
  US: 'United States', UY: 'Uruguay', UZ: 'Uzbekistan', VE: 'Venezuela', VN: 'Vietnam', YE: 'Yemen', ZM: 'Zambia',
  ZW: 'Zimbabwe',
};

const EXTRA_ALIASES = {
  turkey: 'Türkiye', turkiye: 'Türkiye', 'republic of turkiye': 'Türkiye',
  usa: 'United States', 'united states of america': 'United States', uk: 'United Kingdom',
  'great britain': 'United Kingdom', 'korea': 'South Korea', 'republic of korea': 'South Korea',
  'russian federation': 'Russia', myanmar: 'Myanmar/Burma', burma: 'Myanmar/Burma', 'viet nam': 'Vietnam',
  uae: 'United Arab Emirates', 'ivory coast': "Côte d'Ivoire", 'cote divoire': "Côte d'Ivoire",
  'democratic peoples republic of korea': 'North Korea', dprk: 'North Korea',
  'united kingdom of great britain and northern ireland': 'United Kingdom', 'iran islamic republic of': 'Iran',
  'lao peoples democratic republic': 'Laos', 'brunei darussalam': 'Brunei', 'republic of moldova': 'Moldova',
  'syrian arab republic': 'Syria', 'hong kong sar': 'Hong Kong',
};

export function fold(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ı/g, 'i')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Returns the canonical dataset country name, or null when the input is empty. Unknown names are returned trimmed. */
export function canonicalCountry(input) {
  if (input === undefined || input === null || String(input).trim() === '') return null;
  const raw = String(input).trim();
  if (/^[A-Za-z]{2}$/.test(raw) && ISO2[raw.toUpperCase()]) return ISO2[raw.toUpperCase()];
  const f = fold(raw);
  if (EXTRA_ALIASES[f]) return EXTRA_ALIASES[f];
  for (const name of Object.values(ISO2)) if (fold(name) === f) return name;
  return raw;
}
