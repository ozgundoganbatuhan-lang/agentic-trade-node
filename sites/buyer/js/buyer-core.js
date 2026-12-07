// The buyer's compliance rules, with no page access: evidence verification and the
// deterministic CBAM / EUDR assessment. The model proposes; this code decides.
import { verifyPacket, resolveDidWeb } from '../lib/evidence.js';
import { estimateCbam } from '../lib/cbam.js';
import { checkEudr } from '../lib/eudr.js';
import { BUYER, RFQ, rfqByCn, rfqByLine } from './buyer-data.js';

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const eur = (n) => `€${Number(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// In the CBAM definitive period, only direct emissions count for these sectors
// (Regulation (EU) 2023/956, Annex II: https://eur-lex.europa.eu/eli/reg/2023/956/oj).
const DIRECT_ONLY = ['iron_steel', 'aluminium', 'hydrogen'];
// ILLUSTRATIVE, not a legal test: a rough bounding box of Türkiye, to catch plots that are
// obviously elsewhere. A real check would use the country's border geometry.
const TR_BOX = { minLon: 25.6, maxLon: 44.9, minLat: 35.8, maxLat: 42.2 };

export class BuyerCore {
  static TRUST_URL = new URL('../trust/verifiers.json', import.meta.url).href;
  static MANIFEST_URL = new URL('../agent-manifest.json', import.meta.url).href;

  static async trustedVerifiers(fetchImpl = fetch) {
    const res = await fetchImpl(BuyerCore.TRUST_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Trusted-verifier list answered HTTP ${res.status}.`);
    return (await res.json()).verifiers || [];
  }

  static async allowedPeers(fetchImpl = fetch) {
    const res = await fetchImpl(BuyerCore.MANIFEST_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Manifest answered HTTP ${res.status}.`);
    const m = await res.json();
    return (m.allowed_peers || []).map((o) => new URL(o).origin);
  }

  /**
   * Check a packet URL before anything is fetched: https (or loopback http), an exact
   * allowed peer origin, a .json file. Returns {ok, reason}.
   */
  static checkPacketUrl(packetUrl, allowedOrigins) {
    let u;
    try { u = new URL(packetUrl); } catch { return { ok: false, reason: 'packet_url is not a valid URL.' }; }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(loopback && u.protocol === 'http:')) return { ok: false, reason: 'Evidence must be served over HTTPS.' };
    if (!allowedOrigins.includes(u.origin)) return { ok: false, reason: `${u.origin} is not one of this buyer's allowed supplier origins (agent-manifest.json allowed_peers). Nothing was fetched.` };
    if (!u.pathname.endsWith('.json')) return { ok: false, reason: 'packet_url must point to a .json evidence file.' };
    return { ok: true, origin: u.origin, host: u.host };
  }

  /**
   * Fetch, verify and assess one packet.
   * @param {object} p
   * @param {string} p.packetUrl
   * @param {number} [p.tonnes]       defaults to the matching RFQ line
   * @param {string} [p.rfqLine]
   * @param {boolean} [p.tamper]      demo: flip one value before verifying
   * @param {string} [p.asOf]         ISO date (default today)
   */
  static async verifyAndAssess({ packetUrl, tonnes, rfqLine, tamper = false, asOf, fetchImpl = fetch, trusted }) {
    const res = await fetchImpl(packetUrl, { credentials: 'omit', cache: 'no-store' });
    if (!res.ok) return { ok: false, reason: `The evidence file answered HTTP ${res.status}.` };
    const packet = await res.json();
    if (tamper && packet?.claim) {
      // Demo of fail-closed behaviour: a 0.001 change in one value.
      if (packet.claim.emissions) packet.claim.emissions.specificDirect = round(packet.claim.emissions.specificDirect - 0.001, 3);
      else if (packet.claim.production) packet.claim.production.quantityTonnesCovered += 1;
    }
    const issuerDoc = await resolveDidWeb(packet?.claim?.issuer, fetchImpl).catch((e) => ({ error: String(e.message || e) }));
    const verifiers = trusted || await BuyerCore.trustedVerifiers(fetchImpl);
    const verification = await verifyPacket(packet, {
      issuerDoc: issuerDoc?.error ? null : issuerDoc,
      trustedVerifiers: verifiers,
      servedFrom: new URL(packetUrl).origin,
      asOf,
    });
    if (issuerDoc?.error) verification.checks.push({ id: 'did_resolution', ok: false, detail: issuerDoc.error });

    const cn = packet?.claim?.goods?.cn;
    const line = (rfqLine && rfqByLine(rfqLine)) || rfqByCn(cn);
    const qty = Number(tonnes) > 0 ? Number(tonnes) : line?.tonnes || null;
    const assessment = packet.kind?.startsWith('cbam')
      ? BuyerCore.cbamAssessment(packet.claim, qty, line, verification.ok)
      : BuyerCore.eudrAssessment(packet.claim, qty, line, verification.ok, asOf);

    return {
      ok: true,
      packet_id: packet.id,
      kind: packet.kind,
      issuer: packet.claim?.issuer,
      supplier: packet.claim?.subject?.operator,
      supplierOrigin: new URL(packetUrl).origin,
      packet_url: packetUrl,
      digest: packet.digest,
      rfqLine: line?.line || null,
      tampered: !!tamper,
      verdict: verification.verdict,
      checks: verification.checks,
      assessment,
    };
  }

  static cbamAssessment(claim, tonnes, line, verified) {
    const cn = claim?.goods?.cn;
    const year = line?.importYear || 2026;
    const quarter = line?.quarter || 4;
    const base = { cnCode: cn, originCountry: claim?.subject?.country || 'TR', tonnes: tonnes || 1, importYear: year, quarter, annualTonnes: BUYER.annualCbamTonnes };
    const byDefault = estimateCbam(base);
    if (!byDefault.ok) return { regime: 'CBAM', ok: false, reason: byDefault.message };
    const sector = byDefault.sector;
    const e = claim?.emissions || {};
    const see = DIRECT_ONLY.includes(sector) ? Number(e.specificDirect) : Number(e.specificDirect) + Number(e.specificIndirect || 0);
    const notes = [];
    let actual = null;
    if (verified && Number.isFinite(see)) {
      actual = estimateCbam({ ...base, actualEmissions: see, productionRoute: claim?.goods?.productionRouteCode });
      if (DIRECT_ONLY.includes(sector)) notes.push(`Only direct emissions count for ${byDefault.sectorLabel.toLowerCase()} in the definitive period; the declared indirect value (${e.specificIndirect} tCO2e/t) is reported but not priced.`);
    } else {
      notes.push('The evidence did not verify, so it is ignored: the default values with mark-up apply (fail closed).');
    }
    const used = actual?.ok ? actual : byDefault;
    const saving = actual?.ok ? round(byDefault.costEur - actual.costEur, 2) : 0;
    return {
      regime: 'CBAM',
      ok: true,
      cn,
      sector: byDefault.sectorLabel,
      tonnes: tonnes || null,
      importYear: year,
      quarter,
      basis: used.basis,
      seePerTonne: used.seePerTonne,
      defaultSeePerTonneWithMarkup: byDefault.seePerTonne,
      benchmark: used.benchmark,
      certificates: used.certificates,
      price: used.price,
      costEur: used.costEur,
      costEurText: eur(used.costEur),
      costPerTonneEur: used.eurPerTonne,
      defaultCostEur: byDefault.costEur,
      defaultCostEurText: eur(byDefault.costEur),
      savingVsDefaultEur: saving,
      savingVsDefaultText: eur(saving),
      deMinimis: used.deMinimis.applies ? 'exempt' : `not exempt (${BUYER.annualCbamTonnes} t/year > 50 t)`,
      notes: [...notes, ...used.notes.filter((n) => !n.startsWith('De minimis'))],
      sources: used.sources.map((s) => s.label),
      sourceLinks: used.sources.map((s) => ({ label: s.label, url: s.url, status: s.status || 'official' })),
      disclaimer: used.disclaimer,
    };
  }

  static eudrAssessment(claim, tonnes, line, verified, asOf) {
    const cn = claim?.goods?.cn;
    const scope = checkEudr({ cnCode: cn, originCountry: claim?.subject?.country || 'TR', operatorSize: BUYER.eudrOperatorSize, asOf: asOf || new Date().toISOString().slice(0, 10) });
    const plots = claim?.production?.plots || [];
    const issues = [];
    let areaHa = 0;
    for (const p of plots) {
      areaHa += Number(p.areaHa) || 0;
      const ring = p.geometry?.coordinates?.[0] || [];
      const closed = ring.length >= 4 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
      if (p.geometry?.type !== 'Polygon' || !closed) issues.push(`${p.id}: geometry is not a closed polygon.`);
      if (ring.some(([lon, lat]) => lon < TR_BOX.minLon || lon > TR_BOX.maxLon || lat < TR_BOX.minLat || lat > TR_BOX.maxLat)) issues.push(`${p.id}: lies outside the declared country.`);
      if ((Number(p.areaHa) || 0) > 4 && p.geometry?.type !== 'Polygon') issues.push(`${p.id}: plots over 4 ha need a polygon (Art. 9(1)(d)).`);
    }
    const df = claim?.deforestationFree || {};
    if (df.statement !== true) issues.push('No deforestation-free statement.');
    if (df.cutOffDate !== '2020-12-31') issues.push('Cut-off date is not 31 Dec 2020.');
    if (!Date.parse(claim?.production?.harvestFrom) || Date.parse(claim?.production?.harvestFrom) <= Date.parse('2020-12-31')) issues.push('Harvest period missing or before the cut-off date.');
    if (!(claim?.legality?.harvestPermits || []).length) issues.push('No legality evidence (harvest permits).');
    const covered = Number(claim?.production?.quantityTonnesCovered) || 0;
    if (tonnes && covered < tonnes) issues.push(`Covers ${covered} t; the order needs ${tonnes} t.`);
    if (!verified) issues.unshift('The evidence did not verify, so none of it can be used (fail closed).');
    const ready = verified && issues.length === 0;
    return {
      regime: 'EUDR',
      ok: true,
      cn,
      inScope: scope.inScope,
      commodity: scope.commodity,
      countryRisk: scope.countryRisk,
      dueDiligence: scope.action,
      applicationDate: scope.applicationDate,
      plots: plots.length,
      areaHa: round(areaHa, 1),
      harvest: `${claim?.production?.harvestFrom} to ${claim?.production?.harvestTo}`,
      ddsReady: ready,
      ddsStatus: ready
        ? `Geolocation, legality and deforestation-free information is complete for ${tonnes || covered} t. ${BUYER.shortName}, as operator, can file its due diligence statement in the EU Information System.`
        : 'Not ready for a due diligence statement.',
      issues,
      notes: scope.notes,
      sources: scope.sources.map((s) => s.label),
      sourceLinks: scope.sources.map((s) => ({ label: s.label, url: s.url, status: s.status || 'official' })),
      disclaimer: scope.disclaimer,
    };
  }

  static openRfqs() {
    return {
      buyer: { name: BUYER.name, city: BUYER.city, country: BUYER.country, fictional: true },
      openLines: RFQ.map((r) => ({ line: r.line, product: r.product, cn: r.cn, regime: r.regime, tonnes: r.tonnes, customsRelease: r.release, originPreference: r.originPreference })),
      requirements: 'Suppliers must publish signed CBAM emissions declarations (or EUDR supplier information) on their own origin, with an issuer did:web and a second signature from a verifier on the buyer\'s trusted list.',
      contactPage: new URL('../index.html#rfq', import.meta.url).href,
    };
  }
}
