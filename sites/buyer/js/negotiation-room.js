// The Negotiation room on the buyer page: shows a sourcing round (js/sourcing.js) as it happens.
// Discovery, consent, evidence, three signed negotiations side by side, the landed-cost ranking
// and the purchase intent both parties sign, with a tamper test and a link to the independent
// auditor. Every figure on screen comes from code and signed messages; no model is involved.
import { App } from './app.js';
import { ConsentLedger } from './consent-ledger.js';
import { Sourcing } from './sourcing.js';
import { NEGOTIATION_BRIEF, rfqByLine } from './buyer-data.js';
import { auditIntent, eur, MAX_ROUNDS } from '../lib/negotiation.js';
import { b64url, fromB64url } from '../lib/evidence.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = document) => root.querySelector(sel);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (d) => String(d || '').replace(/^sha256:/, '').slice(0, 8);
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const MARKS = { 'Aegean Forge': 'AF', 'Marmara Bar & Wire': 'MB', 'Taurus Rebar Works': 'TR' };
const AUDITOR = '%%AUDITOR_ORIGIN%%';
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Encode a bundle for the auditor's URL fragment (never sent to any server). */
export const bundleToFragment = (bundle) => `bundle=${b64url(enc.encode(JSON.stringify(bundle)))}`;
export const bundleFromFragment = (hash) => JSON.parse(dec.decode(fromB64url(String(hash).replace(/^#?bundle=/, ''))));

/** Change one figure in the signed payload, keep the signatures: what a forger would try. */
export function tamperBundle(bundle, delta = -1) {
  const copy = structuredClone(bundle);
  const payload = JSON.parse(dec.decode(fromB64url(copy.intent.payload)));
  payload.terms.priceEurPerTonne = Math.round((payload.terms.priceEurPerTonne + delta) * 100) / 100;
  copy.intent.payload = b64url(enc.encode(JSON.stringify(payload)));
  return copy;
}

class Room {
  constructor() {
    this.rfqLine = 'RFQ-26-114';
    this.lanes = new Map(); // origin -> {el, asks, bids, ...}
    this.result = null;
    this.bundle = null;
    this.running = false;
    this.pace = 260;
  }

  mount() {
    this.root = $('#negotiate');
    if (!this.root) return;
    this.renderBrief();
    $('#room-run', this.root).addEventListener('click', () => this.run({ via: 'page' }).catch((e) => this.fail(e)));
  }

  renderBrief() {
    const b = NEGOTIATION_BRIEF[this.rfqLine];
    const line = rfqByLine(this.rfqLine);
    $('#room-brief-body', this.root).innerHTML = `
      <div class="brief-line"><span class="mono">${esc(line.line)}</span> ${line.tonnes} t ${esc(line.product)} · ${esc(b.incoterm)}</div>
      <dl class="brief-facts">
        <div><dt>Landed-cost ceiling</dt><dd>${eur(b.landedCeilingEurPerTonne)}/t <span>private · stays in this page</span></dd></div>
        <div><dt>Signing mandate cap</dt><dd>${eur(b.mandateMaxEurPerTonne)}/t <span>enforced by Northgate's signing service</span></dd></div>
        <div><dt>Opening bid</dt><dd>${eur(b.openingEurPerTonne)}/t <span>Boulware curve β ${b.beta} · ${MAX_ROUNDS} offers a side</span></dd></div>
      </dl>`;
  }

  step(n) {
    for (const li of this.root.querySelectorAll('.room-steps li')) {
      const k = Number(li.dataset.step);
      li.classList.toggle('is-done', k < n);
      li.classList.toggle('is-active', k === n);
    }
  }

  // ------------------------------------------------------------------ run
  /**
   * @param {{via:'page'|'chat', consent?:(nodes)=>Promise<boolean>}} o
   */
  async run({ via = 'page', consent } = {}) {
    if (this.running) return { ok: false, reason: 'A sourcing round is already running.' };
    this.running = true;
    const btn = $('#room-run', this.root);
    btn.disabled = true;
    btn.textContent = 'Running…';
    this.reset();
    try {
      const sourcing = new Sourcing({
        buyerOrigin: location.origin,
        onEvent: (e) => this.onEvent(e),
        fetchImpl: async (...a) => { const r = await fetch(...a); return r; },
      });
      this.sourcing = sourcing;
      this.step(1);
      const result = await sourcing.run(this.rfqLine, {
        registry: !!$('#room-registry', this.root)?.checked,
        consent: async (nodes) => {
          this.step(2);
          const ok = consent ? await consent(nodes) : await this.askConsent(nodes);
          for (const n of nodes) if (ok) ConsentLedger.grant(n.host, via === 'chat' ? 'negotiation card (chat)' : 'negotiation room');
          App.page.note(ok ? 'consent' : 'declined', ok ? `Allowed contacting ${nodes.length} exporter agents: ${nodes.map((n) => n.host).join(', ')}` : 'Declined contacting the discovered exporter agents');
          if (ok) { this.renderLanes(nodes); this.step(3); }
          return ok;
        },
      });
      this.result = result;
      if (result.declined) { this.status('You declined: no exporter agent was contacted.'); return { ok: false, reason: 'The visitor declined on the consent card, so no exporter was contacted.' }; }
      this.renderVerdict(result);
      this.step(result.winner ? 5 : 4);
      return { ok: true, ...this.summary(result) };
    } finally {
      this.running = false;
      btn.disabled = false;
      btn.textContent = 'Run the round again';
    }
  }

  reset() {
    this.lanes.clear();
    this.bundle = null;
    for (const id of ['#room-discovery', '#room-consent', '#room-lanes', '#room-verdict', '#room-intent']) {
      const el = $(id, this.root);
      el.innerHTML = '';
      el.hidden = id !== '#room-discovery';
    }
    this.status('Fetching candidate domains…');
  }

  status(text) { $('#room-status', this.root).textContent = text; }

  fail(e) {
    this.status(`Stopped: ${e.message || e}`);
    App.page.note('error', `Negotiation room: ${e.message || e}`);
  }

  summary(result) {
    return {
      rfqLine: this.rfqLine,
      discovered: result.candidates.map((c) => ({ host: c.host, agentNode: c.ok, reason: c.reason || null })),
      negotiations: result.rows.map((r) => ({
        supplier: r.supplier.shortName, host: r.supplier.host,
        evidence: r.evidence ? `${r.evidence.verdict}${r.evidence.failed.length ? ` (${r.evidence.failed.map((f) => f.id).join(', ')})` : ''}` : 'not checked',
        cbamEurPerTonne: r.outcome?.params.cbamPerTonne ?? null,
        outcome: r.error ? `error: ${r.error}` : r.outcome.state,
        agreedEurPerTonne: r.outcome?.price ?? null,
        landedEurPerTonne: r.outcome?.landed ?? null,
        signedMessages: r.outcome?.transcript.length ?? 0,
      })),
      bestLandedCost: result.winner ? { supplier: result.winner.supplier.shortName, priceEurPerTonne: result.winner.outcome.price, landedEurPerTonne: result.winner.outcome.landed } : null,
      next: result.winner ? 'The visitor can press "Issue the dual-signed purchase intent" in the Negotiation room; the browser asks them to confirm.' : 'No supplier agreed within Northgate\'s limits.',
    };
  }

  // ------------------------------------------------------------------ events
  async onEvent(e) {
    if (this.pace && !reduced() && (e.type === 'message' || e.type === 'evidence')) await sleep(this.pace);
    if (e.type === 'discovery') this.renderDiscovery(e.candidates, e.registry);
    else if (e.type === 'evidence') this.renderEvidence(e.origin, e.evidence);
    else if (e.type === 'message') { this.step(4); this.renderMessage(e.origin, e.entry); }
    else if (e.type === 'outcome') this.renderOutcome(e.origin, e.outcome);
    else if (e.type === 'error') this.renderError(e.origin, e.error);
  }

  renderDiscovery(candidates, registry = null) {
    const box = $('#room-discovery', this.root);
    const n = candidates.filter((c) => c.ok).length;
    const seeds = candidates.filter((c) => c.source !== 'registry');
    const listed = candidates.filter((c) => c.source === 'registry');
    this.status(`${n} of ${candidates.length} candidate domains publish a signed agent card that negotiates CN 72142000.`);
    const row = (c, i) => `
        <li class="disc ${c.ok ? 'is-ok' : 'is-bad'}" style="--i:${i}">
          <span class="disc-icon" aria-hidden="true">${c.ok ? '✓' : '✗'}</span>
          <span class="disc-host mono">${esc(c.host)}</span>
          <span class="disc-what">${c.ok ? `<b>${esc(c.shortName)}</b> · A2A ${esc(c.protocolVersion)} · rfq-negotiation · card signed by <span class="mono">${esc(c.kid)}</span>` : esc(c.reason)}</span>
        </li>`;
    const reg = !registry ? '' : registry.ok
      ? `<details class="disc-registry"><summary>Official list of agentic websites: ${registry.sites} other sites checked, ${listed.filter((c) => c.ok).length} negotiate CN 72142000</summary>
          <ul class="disc-list">${listed.map(row).join('')}</ul></details>`
      : `<p class="disc-registry">Official list of agentic websites not readable (${esc(registry.reason)}): seed list only.</p>`;
    box.innerHTML = `<h3 class="room-sub">Discovery <span>/.well-known/agent-card.json on each candidate domain</span></h3>
      <ul class="disc-list">${seeds.map(row).join('')}${listed.filter((c) => c.ok).map(row).join('')}</ul>${reg}`;
    for (const c of seeds) App.page.note(c.ok ? 'discovered' : 'skipped', c.ok ? `${c.host}: signed agent card, rfq-negotiation` : `${c.host}: ${c.reason}`);
    if (registry) App.page.note(registry.ok ? 'discovered' : 'skipped', registry.ok ? `Official list: ${registry.sites} sites checked, ${listed.filter((c) => c.ok).length} negotiate CN 72142000` : `Official list unreadable: ${registry.reason}`);
  }

  askConsent(nodes) {
    const box = $('#room-consent', this.root);
    box.hidden = false;
    box.innerHTML = `
      <div class="consent-card" role="group" aria-labelledby="room-consent-title">
        <h3 id="room-consent-title">Contact ${nodes.length} exporter agents on your behalf?</h3>
        <p>Northgate's agent will fetch their signed evidence and send each one <b>signed offers</b> for ${esc(this.rfqLine)} (500 t, CN 72142000). Our landed-cost ceiling and walk-away prices stay in this page.</p>
        <ul>${nodes.map((n) => `<li><span class="mono">${esc(n.host)}</span> · ${esc(n.company)}</li>`).join('')}</ul>
        <div class="consent-actions"><button type="button" class="btn btn-gold" data-c="yes">Allow</button><button type="button" class="btn btn-ghost-dark" data-c="no">Decline</button></div>
      </div>`;
    this.status('Waiting for your consent. Nothing has been sent to any exporter yet.');
    $('[data-c=yes]', box).focus({ preventScroll: true });
    return new Promise((resolve) => {
      box.addEventListener('click', (ev) => {
        const c = ev.target?.dataset?.c;
        if (!c) return;
        box.innerHTML = `<p class="consent-done ${c === 'yes' ? 'is-ok' : 'is-bad'}">${c === 'yes' ? `✓ Allowed: contacting ${nodes.map((n) => esc(n.host)).join(', ')}` : '✗ Declined: nothing was sent.'}</p>`;
        resolve(c === 'yes');
      }, { once: false });
    });
  }

  renderLanes(nodes) {
    const box = $('#room-lanes', this.root);
    box.hidden = false;
    box.innerHTML = '';
    this.status('Verifying each exporter\'s signed CBAM evidence…');
    for (const n of nodes) {
      const el = document.createElement('article');
      el.className = 'lane';
      el.dataset.origin = n.origin;
      el.innerHTML = `
        <header class="lane-head">
          <span class="lane-mark">${esc(MARKS[n.shortName] || n.shortName.slice(0, 2).toUpperCase())}</span>
          <div class="lane-id"><b>${esc(n.shortName)}</b><span class="mono">${esc(n.did)}</span></div>
          <span class="lane-state" data-state>verifying</span>
        </header>
        <div class="lane-evidence" data-evidence><span class="shimmer">Checking signed CBAM evidence…</span></div>
        <div class="lane-limit" data-limit></div>
        <p class="lane-legend"><span class="lg-ask">exporter asks</span><span class="lg-bid">our bids</span><span class="lg-res">our walk-away</span></p>
        <svg class="lane-chart" viewBox="0 0 320 132" role="img" aria-label="Offers over time" data-chart></svg>
        <ol class="lane-msgs" data-msgs></ol>
        <footer class="lane-outcome" data-outcome></footer>`;
      box.append(el);
      this.lanes.set(n.origin, { el, node: n, asks: [], bids: [], reservation: null });
    }
  }

  renderEvidence(origin, ev) {
    const lane = this.lanes.get(origin);
    if (!lane) return;
    const box = $('[data-evidence]', lane.el);
    const failed = ev.failed.map((f) => f.detail).join(' ');
    box.className = `lane-evidence ${ev.verdict === 'verified' ? 'is-ok' : 'is-bad'}`;
    box.innerHTML = ev.verdict === 'verified'
      ? `<b>✓ Evidence verified</b> · ${esc(ev.packet_id)}<br><span>${ev.seePerTonne} tCO2e/t → CBAM <b>${eur(ev.cbamPerTonne)}/t</b> (default would be ${eur(ev.defaultPerTonne)}/t)</span>`
      : `<b>✗ Evidence rejected</b> · ${esc(ev.packet_id || 'no packet')}<br><span>${esc(failed || ev.reason || '')} EU default values apply: CBAM <b>${eur(ev.cbamPerTonne ?? ev.defaultPerTonne)}/t</b>.</span>`;
    const brief = this.sourcing.brief(this.rfqLine, ev);
    lane.reservation = brief.reservation;
    $('[data-limit]', lane.el).innerHTML = `Our walk-away price here: <b>${eur(brief.reservation)}/t</b> <span>= ${eur(NEGOTIATION_BRIEF[this.rfqLine].landedCeilingEurPerTonne)} ceiling − ${eur(brief.cbamPerTonne)} CBAM · private</span>`;
    $('[data-state]', lane.el).textContent = 'negotiating';
    App.page.note(ev.verdict === 'verified' ? 'verified' : 'rejected', `${new URL(origin).host} ${ev.packet_id || ''}: ${ev.verdict}${failed ? ` (${failed})` : ''}`);
    this.drawChart(lane);
  }

  renderMessage(origin, m) {
    const lane = this.lanes.get(origin);
    if (!lane) return;
    if (m.price != null && (m.act === 'offer' || m.act === 'counter')) (m.side === 'buyer' ? lane.bids : lane.asks).push(m.price);
    const li = document.createElement('li');
    li.className = `msg is-${m.side} act-${m.act}`;
    const who = m.side === 'buyer' ? 'Northgate' : lane.node.shortName;
    li.innerHTML = `
      <span class="msg-seq mono">#${m.seq}</span>
      <span class="msg-who">${esc(who)}</span>
      <span class="msg-act">${esc(m.act)}</span>
      <span class="msg-price mono">${m.price != null ? `${eur(m.price)}` : m.act === 'cfp' ? '500 t' : '—'}</span>
      <span class="msg-sig" title="${esc(`Ed25519 JWS by ${m.kid}; sha256 ${m.digest}; chained to the previous message`)}">${m.signatureOk ? '✓' : '✗'} sig · ${short(m.digest)}</span>`;
    li.title = m.text || '';
    $('[data-msgs]', lane.el).append(li);
    this.drawChart(lane);
  }

  renderOutcome(origin, o) {
    const lane = this.lanes.get(origin);
    if (!lane) return;
    lane.outcome = o;
    lane.el.classList.add(o.state === 'agreed' ? 'is-agreed' : 'is-nodeal');
    $('[data-state]', lane.el).textContent = o.state === 'agreed' ? 'agreed' : 'no deal';
    $('[data-outcome]', lane.el).innerHTML = o.state === 'agreed'
      ? `<b>Agreed ${eur(o.price)}/t</b><span>landed ${eur(o.landed)}/t · ${o.transcript.length} signed messages</span>`
      : `<b>No deal</b><span>Their final offer ${eur(o.lastAsk)}/t is above our walk-away ${eur(o.params.reservation)}/t</span>`;
    this.drawChart(lane);
  }

  renderError(origin, error) {
    const lane = this.lanes.get(origin);
    if (!lane) return;
    lane.el.classList.add('is-nodeal');
    $('[data-state]', lane.el).textContent = 'error';
    $('[data-outcome]', lane.el).innerHTML = `<b>Stopped</b><span>${esc(error)}</span>`;
  }

  /** Asks (seller) fall, bids (buyer) rise; the dashed line is our private walk-away price. */
  drawChart(lane) {
    const svg = $('[data-chart]', lane.el);
    const all = [...this.lanes.values()].flatMap((l) => [...l.asks, ...l.bids, l.reservation].filter((x) => x != null));
    if (!all.length) return;
    const lo = Math.floor((Math.min(...all) - 6) / 10) * 10;
    const hi = Math.ceil((Math.max(...all) + 6) / 10) * 10;
    const W = 320; const H = 132; const L = 40; const R = 12; const T = 10; const B = 20;
    const x = (i) => L + (i * (W - L - R)) / (MAX_ROUNDS - 1);
    const y = (v) => T + ((hi - v) * (H - T - B)) / (hi - lo);
    const path = (vals) => vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const dots = (vals, cls) => vals.map((v, i) => `<circle class="${cls}" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3.4"><title>${eur(v)}/t</title></circle>`).join('');
    const ticks = [lo, Math.round((lo + hi) / 2), hi].map((v) => `<text class="ax" x="${L - 6}" y="${y(v) + 3}" text-anchor="end">€${v}</text><line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`).join('');
    const rounds = Array.from({ length: MAX_ROUNDS }, (_, i) => `<text class="ax" x="${x(i)}" y="${H - 5}" text-anchor="middle">${i + 1}</text>`).join('');
    const res = lane.reservation != null ? `<line class="res" x1="${L}" x2="${W - R}" y1="${y(lane.reservation)}" y2="${y(lane.reservation)}"/><text class="res-label" x="${W - R}" y="${y(lane.reservation) - 4}" text-anchor="end">walk-away ${eur(lane.reservation)}</text>` : '';
    const deal = lane.outcome?.state === 'agreed' ? `<line class="deal" x1="${L}" x2="${W - R}" y1="${y(lane.outcome.price)}" y2="${y(lane.outcome.price)}"/>` : '';
    svg.innerHTML = `${ticks}${rounds}${res}${deal}
      <path class="ask" d="${path(lane.asks)}"/><path class="bid" d="${path(lane.bids)}"/>${dots(lane.asks, 'ask-dot')}${dots(lane.bids, 'bid-dot')}`;
  }

  renderVerdict(result) {
    const box = $('#room-verdict', this.root);
    box.hidden = false;
    const rows = result.rows;
    if (result.winner) this.lanes.get(result.winner.supplier.origin)?.el.classList.add('is-winner');
    const agreed = rows.filter((r) => r.outcome?.state === 'agreed');
    const w = result.winner;
    const cheapestPrice = [...agreed].sort((a, b) => a.outcome.price - b.outcome.price)[0];
    let callout = 'No exporter agreed within our limits.';
    if (w && cheapestPrice && cheapestPrice !== w) {
      const diff = cheapestPrice.outcome.landed - w.outcome.landed;
      callout = `${esc(cheapestPrice.supplier.shortName)} agreed the lowest price (${eur(cheapestPrice.outcome.price)}/t), but ${esc(w.supplier.shortName)}'s verified emissions make it <b>${eur(diff)}/t cheaper landed</b>: ${eur(diff * w.outcome.agreed.tonnes)} on ${w.outcome.agreed.tonnes} t.`;
    } else if (w) callout = `${esc(w.supplier.shortName)} has the lowest landed cost.`;
    const noDeal = rows.find((r) => r.outcome?.state === 'no_deal');
    if (noDeal) callout += ` ${esc(noDeal.supplier.shortName)} opened lowest (${eur(noDeal.outcome.firstAsk)}/t) but its evidence did not verify, so the CBAM default left no room for a deal.`;
    box.innerHTML = `
      <h3 class="room-sub">Result <span>ranked by landed cost = price + CBAM per tonne</span></h3>
      <div class="verdict-grid">
        <table class="verdict-table">
          <thead><tr><th>Exporter</th><th>Evidence</th><th class="num">CBAM €/t</th><th class="num">Agreed €/t</th><th class="num">Landed €/t</th></tr></thead>
          <tbody>${rows.map((r) => `
            <tr class="${r === w ? 'is-winner' : ''}">
              <td><b>${esc(r.supplier.shortName)}</b>${r === w ? ' <span class="win-tag">best landed cost</span>' : ''}</td>
              <td>${r.evidence ? (r.evidence.verdict === 'verified' ? '<span class="ok">✓ verified</span>' : `<span class="bad">✗ ${esc(r.evidence.failed.map((f) => f.id).join(', ') || 'rejected')}</span>`) : '—'}</td>
              <td class="num">${r.outcome ? eur(r.outcome.params.cbamPerTonne) : '—'}</td>
              <td class="num">${r.outcome?.price != null ? eur(r.outcome.price) : '<span class="bad">no deal</span>'}</td>
              <td class="num strong">${r.outcome?.landed != null ? eur(r.outcome.landed) : '—'}</td>
            </tr>`).join('')}</tbody>
        </table>
        <div class="verdict-side">
          <p class="callout">${callout}</p>
          ${w ? `<button type="button" class="btn btn-gold" id="room-intent-btn">Issue the dual-signed purchase intent to ${esc(w.supplier.shortName)}</button><p class="small dim">Irreversible in this demo: you confirm it in a dialog first.</p>` : ''}
        </div>
      </div>`;
    this.status(w ? `Done: ${agreed.length} deals, best landed cost ${eur(w.outcome.landed)}/t from ${w.supplier.shortName}.` : 'Done: no deal within our limits.');
    App.page.note('negotiation', `${this.rfqLine}: ${rows.map((r) => `${r.supplier.shortName} ${r.outcome?.state || 'error'}${r.outcome?.price ? ` ${eur(r.outcome.price)}` : ''}`).join(' · ')}`);
    $('#room-intent-btn', box)?.addEventListener('click', () => this.confirmIntent().catch((e) => this.fail(e)));
  }

  // ------------------------------------------------------------------ intent
  confirmIntent() {
    const w = this.result?.winner;
    if (!w) return Promise.resolve(false);
    const reference = `PI-2026-${String(App.page.intents.length + 1).padStart(4, '0')}`;
    const dlg = document.createElement('dialog');
    dlg.className = 'assistant-review';
    dlg.innerHTML = `<h2>Sign and send this purchase intent?</h2>
      <p>Northgate's signing service signs it first, then ${esc(w.supplier.shortName)}'s agent countersigns. Both signatures go into one document anyone can verify. This cannot be undone in the demo.</p>
      <dl><dt>Reference</dt><dd>${reference}</dd><dt>Exporter</dt><dd>${esc(w.supplier.company)} · ${esc(w.supplier.did)}</dd>
      <dt>Terms</dt><dd>${w.outcome.agreed.tonnes} t ${esc(w.outcome.agreed.product)}, ${eur(w.outcome.price)}/t, ${esc(w.outcome.agreed.incoterm)}</dd>
      <dt>Landed cost</dt><dd>${eur(w.outcome.landed)}/t (CBAM ${eur(w.outcome.params.cbamPerTonne)}/t on verified emissions)</dd>
      <dt>Evidence</dt><dd class="mono">${esc(w.evidence.packet_id)} · ${esc(w.evidence.digest)}</dd>
      <dt>Transcript</dt><dd class="mono">${w.outcome.transcript.length} signed messages · head ${esc(w.outcome.head)}</dd></dl>
      <button type="button" value="yes">Sign and send the intent</button><button type="button" value="no" class="assistant-decline">Don't send</button>`;
    document.body.append(dlg);
    dlg.showModal();
    return new Promise((resolve) => {
      dlg.addEventListener('click', async (ev) => {
        const v = ev.target?.value;
        if (!v) return;
        dlg.close();
        dlg.remove();
        if (v !== 'yes') { App.page.note('declined', `Declined signing ${reference}`); resolve(false); return; }
        await this.issue(w, reference);
        resolve(true);
      });
      dlg.addEventListener('cancel', () => { dlg.remove(); resolve(false); });
    });
  }

  async issue(w, reference) {
    this.status('Signing: Northgate\'s signing service, then the exporter\'s agent…');
    const { bundle, audit } = await this.sourcing.issueIntent(w, { reference });
    this.bundle = bundle;
    App.page.intents.push({ reference, rfqLine: this.rfqLine, supplier: w.supplier.company, dualSigned: true, digest: w.evidence.digest });
    App.page.version += 1;
    App.page.renderRfq();
    App.page.note('intent', `${reference} signed by Northgate and countersigned by ${w.supplier.shortName} (${audit.ok ? 'audit passed' : 'AUDIT FAILED'})`);
    this.renderIntent(bundle, audit, false);
    this.step(6);
    this.status(`${reference}: two signatures, verified.`);
  }

  renderIntent(bundle, audit, tampered) {
    const box = $('#room-intent', this.root);
    box.hidden = false;
    const p = audit.payload || {};
    const seal = (role, label, sig, did) => `
      <div class="seal ${sig?.ok ? 'is-ok' : 'is-bad'}">
        <span class="seal-ring" aria-hidden="true">${sig?.ok ? '✓' : '✗'}</span>
        <div><b>${esc(label)}</b><span class="mono">${esc(sig?.kid || did)}</span><span>${sig?.ok ? 'Ed25519 signature verifies' : esc(sig?.reason || 'missing')}</span></div>
      </div>`;
    const sigOf = (did) => (audit.signatures || []).find((s) => String(s.kid).split('#')[0] === did);
    box.innerHTML = `
      <div class="intent ${audit.ok ? 'is-ok' : 'is-bad'}">
        <header class="intent-head">
          <div><p class="eyebrow">${tampered ? 'Tamper test · one figure changed' : 'Purchase intent · general JWS (RFC 7515)'}</p>
          <h3>${esc(p.id)} <span class="verdict-pill">${audit.ok ? '✓ both signatures valid' : '✗ rejected'}</span></h3></div>
          <div class="intent-terms"><b>${p.terms?.tonnes} t · ${eur(p.terms?.priceEurPerTonne)}/t</b><span>${esc(p.terms?.incoterm)} · landed ${eur(p.landedCost?.landedEurPerTonne)}/t</span></div>
        </header>
        <div class="seals">${seal('buyer', p.buyer?.name || 'Buyer', sigOf(p.buyer?.did), p.buyer?.did)}${seal('exporter', p.seller?.name || 'Exporter', sigOf(p.seller?.did), p.seller?.did)}</div>
        <ul class="intent-checks">${audit.checks.map((c) => `<li class="${c.ok ? 'ok' : 'bad'}"><span>${c.ok ? '✓' : '✗'}</span> <b>${esc(c.id.replace(/_/g, ' '))}</b> ${esc(c.detail)}</li>`).join('')}</ul>
        <div class="intent-actions">
          ${tampered ? '<button type="button" class="btn btn-ghost-dark" data-i="restore">Restore the signed original</button>' : '<button type="button" class="btn btn-ghost-dark" data-i="tamper">Tamper test: change the price by €1</button>'}
          <a class="btn btn-gold" data-i="audit" href="${AUDITOR}/#${bundleToFragment(bundle)}" target="_blank" rel="noopener">Verify in the independent auditor ↗</a>
          <a class="btn btn-ghost-dark" data-i="download" download="${esc(p.id)}.intent.json" href="data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(bundle, null, 2))}">Download (.json)</a>
        </div>
      </div>`;
    $('[data-i=tamper]', box)?.addEventListener('click', async () => {
      const t = tamperBundle(this.bundle, -1);
      const a = await auditIntent(t, this.sourcing.keyFor);
      App.page.note('rejected', `${p.id} tamper test: price changed by €1, ${a.checks.filter((c) => !c.ok).length} checks fail`);
      this.renderIntent(t, a, true);
    });
    $('[data-i=restore]', box)?.addEventListener('click', async () => {
      this.renderIntent(this.bundle, await auditIntent(this.bundle, this.sourcing.keyFor), false);
    });
  }
}

export class NegotiationRoom {
  static room = new Room();
  static run(opts) { return NegotiationRoom.room.run(opts); }
}

if (typeof window !== 'undefined' && document.querySelector('#negotiate')) {
  NegotiationRoom.room.mount();
  window.ATN_NEGOTIATION = NegotiationRoom.room;
}
