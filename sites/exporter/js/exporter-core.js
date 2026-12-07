// The exporter's business functions, with no page access, so the page, its actions and the
// action bridge (which runs in a hidden frame on this origin) all share one set of rules.
import { COMPANY, CATALOG, CATALOG_IDS, productById } from './exporter-data.js';

export class ExporterCore {
  /** Folder of the site's public evidence files, as an absolute URL on this origin. */
  static EVIDENCE_BASE = new URL('../evidence/', import.meta.url).href;

  static catalogIds() {
    return [...CATALOG_IDS];
  }

  /** Public catalog: what the page shows to every visitor. */
  static catalog() {
    return {
      company: { ...COMPANY, contactPage: new URL('../index.html#contact', import.meta.url).href, evidencePage: new URL('../index.html#evidence', import.meta.url).href },
      products: CATALOG.map((p) => ({
        id: p.id,
        name: p.name,
        cn: p.cn,
        regime: p.regime,
        sector: p.sector,
        installation: p.installation,
        standard: p.standard,
        moqTonnes: p.moqTonnes,
        monthlyCapacityTonnes: p.monthlyCapacityTonnes,
        leadTimeWeeks: p.leadTimeWeeks,
        signedEvidence: p.evidenceId ? 'published' : 'not published',
        evidenceNote: p.evidenceNote || null,
      })),
      note: 'Prices are quoted per request; this site publishes no prices.',
      partners: [{ name: 'Northgate Building Supply B.V. (fictional EU buyer, Rotterdam)', page: '%%BUYER_ORIGIN%%/' }],
    };
  }

  /**
   * The signed evidence packet for one product: where it is and what it says. The packet
   * itself is a public, signed JSON file; anyone can fetch and check it.
   */
  static async evidencePacket(productId, fetchImpl = fetch) {
    const product = productById(productId);
    if (!product) return { ok: false, reason: `Unknown product id ${productId}.`, field: 'product_id' };
    if (!product.evidenceId) {
      return { ok: false, reason: product.evidenceNote || 'No signed evidence is published for this product.', field: 'product_id', product: product.id };
    }
    const url = new URL(`${product.evidenceId}.json`, ExporterCore.EVIDENCE_BASE).href;
    const res = await fetchImpl(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Evidence file answered HTTP ${res.status}.`);
    const packet = await res.json();
    const c = packet.claim;
    const summary = packet.kind.startsWith('cbam')
      ? {
          cn: c.goods.cn,
          installation: `${c.subject.installationId} ${c.subject.installationName}`,
          reportingPeriod: `${c.reportingPeriod.from} to ${c.reportingPeriod.to}`,
          specificDirectEmissions: `${c.emissions.specificDirect} tCO2e/t`,
          specificIndirectEmissions: `${c.emissions.specificIndirect} tCO2e/t`,
          productionRouteCode: c.goods.productionRouteCode,
          verifierOpinion: c.verification.opinion,
        }
      : {
          cn: c.goods.cn,
          species: c.goods.species,
          plots: c.production.plots.length,
          harvest: `${c.production.harvestFrom} to ${c.production.harvestTo}`,
          deforestationFreeCutOff: c.deforestationFree.cutOffDate,
          verifierOpinion: c.verification.opinion,
        };
    return {
      ok: true,
      product: product.id,
      productName: product.name,
      packet_id: packet.id,
      packet_url: url,
      kind: packet.kind,
      issuer: c.issuer,
      digest: packet.digest,
      signatures: packet.proofs.map((p) => `${p.role}: ${p.kid}`),
      validFrom: c.validFrom,
      validUntil: c.validUntil,
      summary,
      howToVerify: 'Fetch packet_url, recompute the SHA-256 digest of the canonical claim, check the issuer signature with the key in the issuer\'s /.well-known/did.json and the verifier signature with your own trusted-verifier list.',
    };
  }
}
