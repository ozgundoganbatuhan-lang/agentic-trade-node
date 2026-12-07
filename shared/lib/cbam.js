// Deterministic CBAM cost / risk engine. Pure functions only: no I/O, no clock unless passed in.
import { DEFAULT_VALUES } from '../data/default-values.js';
import { BENCHMARKS, GOODS } from '../data/benchmarks.js';
import { canonicalCountry } from './countries.js';
import {
  CBAM_CERTIFICATE_PRICES, CBAM_PRICE_SOURCE, MARKUP_SOURCE, CBAM_FACTOR_SOURCE, CSCF_SOURCE, FAA_SOURCE,
  DE_MINIMIS_TONNES, DE_MINIMIS_SOURCE, DEFAULTS_SOURCE, DISCLAIMER, markupFor, cbamFactorFor, cscfFor,
} from './constants.js';

export const OTHER = 'Other Countries and Territories';
const SECTOR_LABEL = {
  cement: 'Cement', iron_steel: 'Iron and steel', aluminium: 'Aluminium', fertilisers: 'Fertilisers', hydrogen: 'Hydrogen',
};

const round = (n, d = 2) => (n === null || n === undefined || Number.isNaN(n) ? null : Math.round(n * 10 ** d) / 10 ** d);

/** "7208.51.20", "7208 51 20", "GTIP 7208.51.20.00.11" -> "72085120" (max 10 digits, TARIC level). */
export function normaliseCn(input) {
  const digits = String(input ?? '').replace(/[^0-9]/g, '');
  if (digits.length < 4) return null;
  return digits.slice(0, 10);
}

/** Longest-prefix match; if the code is less specific than the table, returns all more specific rows. */
function matchRows(table, cn) {
  const keys = Object.keys(table || {});
  const prefix = keys.filter((k) => cn.startsWith(k)).sort((a, b) => b.length - a.length);
  if (prefix.length) return { rows: [[prefix[0], table[prefix[0]]]], ambiguous: false };
  const deeper = keys.filter((k) => k.startsWith(cn));
  return { rows: deeper.map((k) => [k, table[k]]), ambiguous: deeper.length > 1 };
}

function pickRow(table, cn) {
  const { rows, ambiguous } = matchRows(table, cn);
  const valued = rows.filter(([, r]) => r && r[3] !== null);
  if (!rows.length) return { found: false };
  if (!valued.length) return { found: true, valued: false, sector: rows[0][1][0], key: rows[0][0] };
  // Conservative: when the CN code is ambiguous, take the highest total default value.
  valued.sort((a, b) => b[1][3] - a[1][3]);
  const [key, [sector, direct, indirect, total, route]] = valued[0];
  return { found: true, valued: true, key, sector, direct, indirect, total, route, ambiguous: ambiguous && valued.length > 1 };
}

/** Looks up the Annex I default value; falls back to "Other Countries and Territories" as the regulation requires. */
export function lookupDefaultValue(cnInput, countryInput) {
  const cn = normaliseCn(cnInput);
  if (!cn) return { ok: false, reason: 'invalid_cn', message: 'CN code must have at least 4 digits.' };
  const country = canonicalCountry(countryInput) || OTHER;
  const listed = Object.prototype.hasOwnProperty.call(DEFAULT_VALUES, country);
  const notes = [];
  let hit = listed ? pickRow(DEFAULT_VALUES[country], cn) : { found: false };
  let usedTable = country;
  if (!listed && country !== OTHER) notes.push(`${country} is not listed in Annex I; the "Other countries and territories" value applies.`);
  if (!hit.valued) {
    if (listed && hit.found) notes.push(`${country} has no value ("-") for this good; the "Other countries and territories" value applies.`);
    hit = pickRow(DEFAULT_VALUES[OTHER], cn);
    usedTable = OTHER;
  }
  if (!hit.found) {
    return { ok: false, reason: 'not_cbam_good', cn, message: `CN ${cn} is not in the CBAM default-value tables (not an Annex I CBAM good, or electricity).` };
  }
  if (!hit.valued) {
    return { ok: false, reason: 'no_default', cn, sector: hit.sector, message: `No published default value for CN ${cn}. Actual (verified) emissions are required.` };
  }
  if (hit.ambiguous) notes.push(`CN ${cn} matches several TARIC lines; the highest default value was used (conservative). Enter the full 8/10-digit code for precision.`);
  return {
    ok: true, cn, matchedCode: hit.key, country, table: usedTable, fallback: usedTable !== country,
    sector: hit.sector, sectorLabel: SECTOR_LABEL[hit.sector] || hit.sector,
    direct: hit.direct, indirect: hit.indirect, total: hit.total, route: hit.route || null, notes, source: DEFAULTS_SOURCE,
  };
}

/** Column B default CBAM benchmark for the route and production year (Implementing Reg. (EU) 2025/2620, point 5.3). */
export function lookupBenchmark(cnInput, route, year) {
  const cn = normaliseCn(cnInput);
  if (!cn) return null;
  const cn8 = cn.slice(0, 8);
  let keys = Object.keys(BENCHMARKS).filter((k) => k === cn8);
  if (!keys.length) keys = Object.keys(BENCHMARKS).filter((k) => k.startsWith(cn8));
  if (!keys.length) return null;
  const yearTag = year <= 2027 ? '1' : '2';
  const values = [];
  for (const k of keys) {
    const entries = BENCHMARKS[k];
    let chosen = entries.filter(([, tag]) => route && tag === route);
    if (!chosen.length) chosen = entries.filter(([, tag]) => tag === yearTag);
    if (!chosen.length) chosen = entries.filter(([, tag]) => tag === null);
    if (!chosen.length) chosen = entries; // route-dependent good without a known route -> conservative min below
    for (const [v] of chosen) values.push({ key: k, value: v });
  }
  // Conservative: the lowest benchmark gives the smallest free-allocation deduction (highest cost).
  values.sort((a, b) => a.value - b.value);
  const best = values[0];
  return { cn8: best.key, value: best.value, route: route || null, ambiguous: values.length > 1 && values[0].value !== values[values.length - 1].value, description: GOODS[best.key]?.[1] || null, source: FAA_SOURCE };
}

/** Price used for a given year/quarter, with an explicit status so the UI never presents a proxy as official. */
export function resolvePrice(year, quarter, override) {
  if (typeof override === 'number' && override > 0) return { eur: override, status: 'user_override', label: 'User-supplied price' };
  const published = Object.entries(CBAM_CERTIFICATE_PRICES).filter(([, p]) => p.eur !== null);
  const [latestKey, latest] = published[published.length - 1];
  if (year === 2026 && quarter >= 1 && quarter <= 4) {
    const key = `2026-Q${quarter}`;
    const p = CBAM_CERTIFICATE_PRICES[key];
    if (p.eur !== null) return { eur: p.eur, status: 'official', label: `Official ${key} price (published ${p.published})`, source: CBAM_PRICE_SOURCE };
    return { eur: latest.eur, status: 'proxy', label: `${key} not yet published (expected ${p.expected}); using latest official ${latestKey} price`, source: CBAM_PRICE_SOURCE };
  }
  if (year === 2026) {
    const avg = published.reduce((s, [, p]) => s + p.eur, 0) / published.length;
    return { eur: round(avg, 2), status: 'proxy', label: `Average of published 2026 quarterly prices (${published.map(([k]) => k).join(', ')}); give a quarter for the exact price`, source: CBAM_PRICE_SOURCE };
  }
  return { eur: latest.eur, status: 'proxy', label: `No official price for ${year} yet (weekly pricing from 2027); using latest official ${latestKey} price as a constant-price proxy`, source: CBAM_PRICE_SOURCE };
}

function riskLevel(eurPerTonne, flags) {
  let level;
  if (eurPerTonne <= 0) level = 'low';
  else if (eurPerTonne < 10) level = 'low';
  else if (eurPerTonne < 50) level = 'medium';
  else level = 'high';
  if (flags.defaultFallback && level === 'low') level = 'medium';
  return level;
}

/**
 * Core estimate.
 * @param {object} p
 * @param {string} p.cnCode            CN / GTIP / TARIC code (4-10 digits)
 * @param {string} p.originCountry     country of origin (name or ISO-2)
 * @param {number} p.tonnes            mass of this consignment (t)
 * @param {number} [p.importYear=2026]
 * @param {number} [p.quarter]         1-4 (2026 quarterly pricing)
 * @param {number} [p.actualEmissions] verified specific embedded emissions, tCO2e/t (replaces default + mark-up)
 * @param {string} [p.productionRoute] benchmark route letter (A,B,C,D,E,K,L); default = route from Annex I
 * @param {number} [p.carbonPricePaid] carbon price effectively paid in the country of origin, EUR/tCO2e
 * @param {number} [p.annualTonnes]    importer's cumulative CBAM-goods mass for the year (de minimis test)
 * @param {number} [p.priceOverride]   EUR/tCO2e
 */
export function estimateCbam(p) {
  const year = Number.isInteger(Number(p.importYear)) && Number(p.importYear) >= 2026 ? Number(p.importYear) : 2026;
  const tonnes = Number(p.tonnes);
  if (!(tonnes > 0)) return { ok: false, reason: 'invalid_tonnes', message: 'Tonnes must be a positive number.' };
  const dv = lookupDefaultValue(p.cnCode, p.originCountry);
  const actual = p.actualEmissions !== undefined && p.actualEmissions !== null && p.actualEmissions !== '' ? Number(p.actualEmissions) : null;
  if (!dv.ok && !(dv.reason === 'no_default' && actual !== null)) return { ok: false, ...dv };

  const sector = dv.sector;
  const notes = [...(dv.notes || [])];
  const markup = markupFor(sector, year);
  let see; let basis;
  if (actual !== null && actual >= 0) {
    see = actual; basis = 'actual';
  } else {
    see = dv.total * (1 + markup); basis = 'default';
  }

  const route = (p.productionRoute || dv.route || '').toUpperCase() || null;
  const bm = lookupBenchmark(dv.cn || normaliseCn(p.cnCode), route, year);
  const factor = cbamFactorFor(year);
  const cscf = cscfFor(year);
  let sefa = 0;
  if (bm && cscf !== null) sefa = factor * cscf * bm.value;
  else if (!bm) notes.push('No CBAM benchmark found for this CN code; free allocation adjustment set to 0 (conservative).');
  else notes.push(`CSCF for ${year} not published; free allocation adjustment set to 0 (conservative).`);
  if (bm?.ambiguous) notes.push('Several benchmark values apply to this CN code; the lowest (most conservative) was used.');
  if (basis === 'actual') notes.push('With actual data the legal SEFA uses process benchmarks (Column A) and precursor chains; the Column B default benchmark is used here as an approximation.');

  const netPerTonne = Math.max(0, see - sefa);
  const price = resolvePrice(year, Number(p.quarter), p.priceOverride !== undefined ? Number(p.priceOverride) : undefined);
  const paid = Math.max(0, Number(p.carbonPricePaid) || 0);
  const effectivePrice = Math.max(0, price.eur - paid);
  if (paid > 0) notes.push('Carbon price paid in origin deducted per tonne CO2e (simplified; Art. 9 of Reg. (EU) 2023/956 requires evidence and netting of rebates).');

  const certificates = netPerTonne * tonnes;
  const grossCost = certificates * price.eur;
  const cost = certificates * effectivePrice;

  const annual = p.annualTonnes !== undefined && p.annualTonnes !== null && p.annualTonnes !== '' ? Number(p.annualTonnes) : null;
  const deMinimisApplies = sector !== 'hydrogen' && annual !== null && annual <= DE_MINIMIS_TONNES;
  if (annual === null) notes.push(`De minimis not assessed: give the importer's annual CBAM-goods tonnage (exempt up to ${DE_MINIMIS_TONNES} t/year cumulative).`);

  // What a verified actual value would save vs. default + mark-up (only meaningful when defaults were used).
  const defaultSee = dv.ok ? dv.total * (1 + markup) : null;

  const projection = [];
  for (const y of [2026, 2027, 2028, 2029, 2030]) {
    if (y < year) continue;
    const m = markupFor(sector, y);
    const s = basis === 'actual' ? see : dv.total * (1 + m);
    const b = lookupBenchmark(dv.cn || normaliseCn(p.cnCode), route, y);
    const f = cbamFactorFor(y);
    const c = cscfFor(y);
    const sf = b && c !== null ? f * c * b.value : 0;
    const net = Math.max(0, s - sf);
    projection.push({ year: y, markup: m, cbamFactor: f, seePerTonne: round(s, 4), sefaPerTonne: round(sf, 4), certificatesPerTonne: round(net, 4), eurPerTonneAtConstantPrice: round(net * effectivePrice, 2) });
  }

  const flags = { defaultFallback: !!dv.fallback, ambiguousCn: notes.some((n) => n.includes('several TARIC')), priceProxy: price.status !== 'official' && price.status !== 'user_override', deMinimis: deMinimisApplies };
  const eurPerTonne = deMinimisApplies ? 0 : cost / tonnes;

  return {
    ok: true,
    input: { cn: dv.cn || normaliseCn(p.cnCode), matchedCode: dv.matchedCode || null, country: dv.country || canonicalCountry(p.originCountry), tonnes, year, quarter: Number(p.quarter) || null },
    sector, sectorLabel: SECTOR_LABEL[sector] || sector,
    basis,
    defaults: dv.ok ? { table: dv.table, direct: dv.direct, indirect: dv.indirect, total: dv.total, route: dv.route } : null,
    markup: basis === 'default' ? markup : 0,
    seePerTonne: round(see, 4),
    benchmark: bm ? { cn8: bm.cn8, value: bm.value, route: bm.route } : null,
    cbamFactor: factor, cscf,
    sefaPerTonne: round(sefa, 4),
    certificatesPerTonne: round(netPerTonne, 4),
    certificates: round(certificates, 2),
    price,
    carbonPricePaid: paid,
    grossCostEur: round(grossCost, 2),
    costEur: deMinimisApplies ? 0 : round(cost, 2),
    costIfThresholdExceededEur: round(cost, 2),
    eurPerTonne: round(eurPerTonne, 2),
    deMinimis: { annualTonnes: annual, threshold: DE_MINIMIS_TONNES, applies: deMinimisApplies, source: DE_MINIMIS_SOURCE },
    actualDataSavingEur: basis === 'actual' && defaultSee !== null ? round(Math.max(0, (defaultSee - see)) * tonnes * effectivePrice, 2) : null,
    projection,
    risk: deMinimisApplies ? 'exempt' : riskLevel(eurPerTonne, flags),
    flags,
    notes,
    sources: [DEFAULTS_SOURCE, MARKUP_SOURCE, CBAM_FACTOR_SOURCE, CSCF_SOURCE, FAA_SOURCE, CBAM_PRICE_SOURCE, DE_MINIMIS_SOURCE],
    disclaimer: DISCLAIMER,
  };
}
