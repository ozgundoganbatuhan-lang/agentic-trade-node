// Which supplier hosts the visitor approved contacting in this page session.
// site.js records the runtime's consent-card answers here; the page's own "Verify" button
// records an explicit click. Site actions that fetch from a supplier origin check it first,
// so no third-party contact happens without the visitor's approval (spec section 5).
export class ConsentLedger {
  static approved = new Map(); // host -> how it was approved

  static grant(host, via) {
    ConsentLedger.approved.set(String(host).toLowerCase(), via);
  }

  static has(host) {
    return ConsentLedger.approved.has(String(host).toLowerCase());
  }

  static list() {
    return [...ConsentLedger.approved.entries()].map(([host, via]) => ({ host, via }));
  }
}
