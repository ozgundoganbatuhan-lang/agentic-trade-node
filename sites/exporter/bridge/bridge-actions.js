// Reads this exporter shares with every agent site that runs its network. They run here, in
// a hidden frame on this origin, with this site's own code. Both return only what the public
// page already shows (catalog and public signed evidence), so callerOrigins is "*".
import { ExporterCore } from '../js/exporter-core.js';

class BridgeActions {
  static EVERY_SITE = ['*'];

  static registerActions(actions) {
    actions.register({
      name: 'get_exporter_catalog',
      description: 'Read Aegean Forge\'s product catalog: product ids, CN codes, regime (CBAM or EUDR), installation, minimum order, monthly capacity, lead time and whether a signed evidence packet is published. Changes nothing. Call it before answering about products, capacity or lead times.',
      effect: 'read',
      availability: 'bridge',
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: () => ExporterCore.catalog(),
    });
    actions.register({
      name: 'get_evidence_packet',
      description: 'Get the signed compliance evidence packet for one product: CBAM emissions declaration or EUDR due-diligence information. Returns packet_url (a public signed JSON file on this site), digest, issuer did:web, signatures and a short summary, or ok false with a reason when no packet is published. Changes nothing.',
      effect: 'read',
      availability: 'bridge',
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['product_id'],
        properties: {
          product_id: { type: 'string', enum: ExporterCore.catalogIds(), description: 'Product id from website_get_exporter_catalog, e.g. AF-RB-B500C for rebar.' },
        },
      },
      execute: (args) => ExporterCore.evidencePacket(args.product_id),
    });
  }
}

export const registerActions = BridgeActions.registerActions;
