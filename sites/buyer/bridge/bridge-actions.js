// The one read Northgate shares with every agent site that runs its network: its open RFQ
// lines. They are public on the page, so callerOrigins is "*". Nothing here can see the
// page, the shortlist or any visitor's data.
import { BuyerCore } from '../js/buyer-core.js';

export const registerActions = (actions) => {
  actions.register({
    name: 'get_open_rfqs',
    description: 'Read Northgate\'s open requests for quotation: RFQ line, product, CN code, regime (CBAM/EUDR), tonnes, customs release date and the evidence suppliers must publish. Changes nothing.',
    effect: 'read',
    availability: 'bridge',
    callerOrigins: ['*'],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: () => BuyerCore.openRfqs(),
  });
};
