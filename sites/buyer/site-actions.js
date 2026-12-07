// Registers the buyer page's operations with the agent runtime ("actions.module").
// Each action wraps an App.page method; the business rules stay in js/app.js and js/buyer-core.js.
import { App } from './js/app.js';
import { BuyerCore } from './js/buyer-core.js';
import { ChatCard } from './js/site-kit.js';
import { NegotiationRoom } from './js/negotiation-room.js';

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.stateAction());
    actions.register({
      name: 'get_open_rfqs',
      description: 'Read Northgate\'s open requests for quotation: RFQ line, product, CN code, regime (CBAM/EUDR), tonnes, customs release date and the evidence suppliers must publish. Changes nothing. Other agent sites get the same read through the bridge.',
      effect: 'read',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: () => BuyerCore.openRfqs(),
    });
    actions.register(SiteActions.verifyAction());
    actions.register(SiteActions.shortlistAction());
    actions.register(SiteActions.intentAction());
    actions.register(SiteActions.negotiateAction());
  }

  /**
   * A sourcing round in code (js/sourcing.js): discovery from signed A2A agent cards, evidence,
   * signed negotiation with every exporter found, ranking by landed cost. The visitor approves
   * contacting the exporters on a card in the chat first; the room on the page shows the round.
   */
  static negotiateAction() {
    return {
      name: 'negotiate_rfq',
      description: 'Find exporter agents for an RFQ line and negotiate with all of them, in code: discovers exporter nodes from their signed A2A agent cards (/.well-known/agent-card.json), verifies each one\'s signed CBAM evidence, negotiates the price with each over A2A in Ed25519-signed messages (deterministic concession strategy with private walk-away prices; no model picks a number) and ranks the deals by landed cost (price + CBAM per tonne). The visitor approves contacting the exporters on a card first. Returns every negotiation outcome and the best landed cost. It does not issue the purchase intent: the visitor does that in the Negotiation room.',
      effect: 'write',
      timeoutMs: 170000,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['rfq_line'],
        properties: { rfq_line: { type: 'string', enum: ['RFQ-26-114'], description: 'RFQ line with a negotiation brief (RFQ-26-114, 500 t B500C rebar).' } },
      },
      execute: () => NegotiationRoom.run({
        via: 'chat',
        consent: async (nodes) => {
          const ok = await ChatCard.confirm({
            title: `Contact ${nodes.length} exporter agents on your behalf?`,
            sentence: 'Northgate\'s agent found these exporter agents from their signed agent cards. It will fetch their signed evidence and send each one signed offers for RFQ-26-114. Our walk-away prices stay in this page.',
            rows: nodes.map((n) => [n.host, n.company]),
            confirm: 'Allow and negotiate',
            decline: "Don't contact them",
          });
          if (ok && typeof document !== 'undefined') document.querySelector('#negotiate')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return ok;
        },
      }),
    };
  }

  /**
   * Verify, then put a short result card in the chat. The card is built from the
   * verification result in code, so it reads the same whichever model writes the reply.
   */
  static async verifyWithCard(args) {
    const r = await App.page.verifyEvidence(args);
    if (r?.ok && typeof document !== 'undefined') {
      const a = r.assessment || {};
      const passed = r.checks.filter((c) => c.ok).length;
      const lines = [`${passed} of ${r.checks.length} checks passed${r.verdict === 'verified' ? '' : ': evidence ignored (fail closed)'}`];
      if (a.regime === 'CBAM' && a.ok) lines.push(`CBAM cost ${a.costEurText} · with default values ${a.defaultCostEurText} · difference ${a.savingVsDefaultText}`);
      if (a.regime === 'EUDR') lines.push(`EUDR: country risk ${a.countryRisk}, ${a.plots} plots · due diligence statement ${a.ddsReady ? 'can be filed' : 'not ready'}`);
      ChatCard.result({
        tone: r.verdict === 'verified' ? 'ok' : 'bad',
        title: `${r.verdict === 'verified' ? '✓ Verified in code' : '✗ Rejected in code'} · ${r.packet_id}`,
        lines,
        link: { href: '#ledger', text: 'Every check is in the evidence ledger ↓' },
      });
    }
    return r;
  }

  /**
   * The runtime runs a "write" tool without asking. This page asks anyway: a card in the
   * chat names the supplier, the line and the evidence, and nothing changes unless the
   * visitor confirms. The rules stay in App.page; the same check runs before and after.
   */
  static async shortlistAfterCard(args) {
    const check = App.page.checkShortlist(args);
    if (!check.ok) return check;
    const v = check.verification;
    const confirmed = await ChatCard.confirm({
      title: 'Shortlist this supplier?',
      sentence: 'The page will put this supplier on the shortlist for the RFQ line. You can remove it again in the RFQ table.',
      rows: [
        ['RFQ line', check.line],
        ['Supplier', `${v.supplier} (${v.supplierOrigin})`],
        ['Verified evidence', v.packet_id],
        ...(check.replaces ? [['Replaces', check.replaces.supplier]] : []),
      ],
      confirm: 'Shortlist supplier',
      decline: "Don't shortlist",
    });
    if (!confirmed) {
      App.page.note('declined', `Visitor declined shortlisting ${v.supplier} for ${check.line}`);
      return { ok: false, reason: 'The visitor declined on the confirmation card, so nothing was shortlisted. Do not retry unless they ask again.' };
    }
    return App.page.addToShortlist(args);
  }

  static stateAction() {
    return {
      name: 'get_buyer_state',
      description: 'Read Northgate\'s open RFQ lines (CN code, tonnes, customs release date), verified supplier evidence, the shortlist with its version, issued purchase intents and today\'s date. Changes nothing. Call it before answering about RFQs, the shortlist or purchase intents, and again in each turn that needs the version.',
      effect: 'read',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }

  static verifyAction() {
    return {
      name: 'verify_evidence',
      description: 'Fetch a supplier\'s signed evidence packet from its own origin and verify it in code: digest, issuer Ed25519 signature against the issuer\'s did:web document, a second signature from a verifier key on Northgate\'s pinned trust list, origin binding and validity dates. Then compute the CBAM certificate cost (verified actual emissions vs EU default values) or the EUDR due-diligence readiness for the matching RFQ line. Works only for an allowed supplier origin the visitor approved in this session. Returns verdict, every check and the assessment; does not shortlist anyone.',
      effect: 'read',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['packet_url'],
        properties: {
          packet_url: { type: 'string', minLength: 10, maxLength: 300, description: 'The packet_url exactly as the supplier\'s network returned it.' },
          tonnes: { type: 'number', minimum: 1, maximum: 100000, description: 'Optional tonnes to price; defaults to the matching RFQ line.' },
          rfq_line: { type: 'string', enum: App.page.rfqLines(), description: 'Optional RFQ line from website_get_buyer_state.' },
        },
      },
      execute: (args) => SiteActions.verifyWithCard(args),
    };
  }

  static shortlistAction() {
    return {
      name: 'add_to_shortlist',
      description: 'Call it only when the visitor asks. Shortlist the supplier of a VERIFIED packet for an RFQ line on the page (replaces any earlier supplier for that line; the visitor can remove it on the page). The page first shows the visitor a confirmation card; if they decline, it returns ok false and nothing changes. Refuses unverified or rejected packets. Returns the new state with its version.',
      effect: 'write',
      // The confirmation card gives up after 150 s; keep the action's own limit above that.
      timeoutMs: 170000,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['packet_id'],
        properties: {
          packet_id: { type: 'string', minLength: 3, maxLength: 80, description: 'packet_id from website_verify_evidence or website_get_buyer_state.' },
          rfq_line: { type: 'string', enum: App.page.rfqLines(), description: 'RFQ line; defaults to the line that matches the packet\'s CN code.' },
        },
      },
      execute: (args) => SiteActions.shortlistAfterCard(args),
    };
  }

  static intentAction() {
    return {
      name: 'issue_purchase_intent',
      description: 'Issue a conditional purchase intent to the shortlisted supplier of one RFQ line (demo: it stays in this page). In the turn you call it, first call website_get_buyer_state and use its latest version. The browser asks the visitor to confirm. Refuses a stale expectedVersion, a line without a shortlisted verified supplier, or a line that already has an intent. Returns the intent reference.',
      effect: 'irreversible',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['rfq_line', 'expectedVersion'],
        properties: {
          rfq_line: { type: 'string', enum: App.page.rfqLines(), description: 'RFQ line from website_get_buyer_state.' },
          expectedVersion: { type: 'integer', minimum: 0, description: 'The latest version in this turn: from website_get_buyer_state, or from a shortlist change made after that read.' },
        },
      },
      execute: (args) => App.page.issuePurchaseIntent(args),
    };
  }
}

export const registerActions = SiteActions.registerActions;
