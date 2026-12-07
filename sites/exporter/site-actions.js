// Registers the exporter page's operations with the agent runtime (agent-manifest.json
// "actions.module"). Each wraps an App.page method; no business rule lives here.
import { App } from './js/app.js';

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.catalogAction());
    actions.register(SiteActions.evidenceAction());
  }

  static catalogAction() {
    return {
      name: 'get_exporter_catalog',
      description: 'Read Aegean Forge\'s product catalog: product ids, CN codes, regime (CBAM or EUDR), installation, minimum order, monthly capacity, lead time and whether a signed evidence packet is published. Changes nothing. Call it before answering about products, capacity or lead times.',
      effect: 'read',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }

  static evidenceAction() {
    return {
      name: 'get_evidence_packet',
      description: 'Get the signed compliance evidence packet for one product: CBAM emissions declaration or EUDR due-diligence information. Returns packet_url (a public signed JSON file on this site), digest, issuer did:web, signatures and a short summary, or ok false with a reason when no packet is published. Changes nothing.',
      effect: 'read',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['product_id'],
        properties: {
          product_id: { type: 'string', enum: App.page.catalogIds(), description: 'Product id from website_get_exporter_catalog, e.g. AF-RB-B500C for rebar.' },
        },
      },
      execute: (args) => App.page.getEvidencePacket(args.product_id),
    };
  }
}

export const registerActions = SiteActions.registerActions;
