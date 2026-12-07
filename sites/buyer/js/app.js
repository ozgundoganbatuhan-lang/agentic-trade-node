// Northgate buyer page. The page's buttons and the assistant's website_* tools call the same
// App.page methods, so both follow one set of rules (agentify-website skill, site_actions.md).
import { BuyerCore } from './buyer-core.js';
import { BUYER, RFQ, RFQ_LINES, rfqByLine } from './buyer-data.js';
import { ConsentLedger } from './consent-ledger.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => new Date().toISOString().slice(0, 10);
const weekday = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

class BuyerPage {
  constructor() {
    this.version = 0;
    this.verifications = new Map(); // packet_id -> result
    this.shortlist = [];             // {packet_id, rfqLine, supplier, ...}
    this.intents = [];               // conditional purchase intents
    this.log = [];                   // trust log lines
    this.tamperNext = false;
  }

  rfqLines() {
    return [...RFQ_LINES];
  }

  knownPacketIds() {
    return [...this.verifications.keys()];
  }

  note(kind, text) {
    this.log.unshift({ at: new Date().toISOString().slice(11, 19), kind, text });
    this.log = this.log.slice(0, 40);
    this.renderLog();
  }

  getState() {
    const d = today();
    return {
      today: d,
      todayText: weekday(d),
      buyer: { ...BUYER },
      rfq: RFQ.map((r) => ({ ...r, customsReleaseText: weekday(r.release) })),
      verifications: [...this.verifications.values()].map((v) => ({
        packet_id: v.packet_id, rfqLine: v.rfqLine, supplier: v.supplier, supplierOrigin: v.supplierOrigin, verdict: v.verdict, tampered: v.tampered,
        regime: v.assessment?.regime, costEurText: v.assessment?.costEurText, savingVsDefaultText: v.assessment?.savingVsDefaultText, ddsReady: v.assessment?.ddsReady,
      })),
      shortlist: this.shortlist.map((s) => ({ ...s })),
      purchaseIntents: this.intents.map((i) => ({ ...i })),
      approvedSupplierHosts: ConsentLedger.list(),
      suppliers: [{ name: 'Aegean Forge Metal & Timber A.Ş. (fictional, Türkiye)', page: '%%EXPORTER_ORIGIN%%/', network: '%%EXPORTER_ORIGIN%%/aegean_forge_exporter' }],
      version: this.version,
    };
  }

  /** Read: fetch a supplier's signed packet, verify it and run the CBAM/EUDR assessment. */
  async verifyEvidence({ packet_url, tonnes, rfq_line }) {
    const allowed = await BuyerCore.allowedPeers();
    const check = BuyerCore.checkPacketUrl(packet_url, allowed);
    if (!check.ok) {
      this.note('refused', check.reason);
      return { ok: false, reason: check.reason, field: 'packet_url' };
    }
    if (!ConsentLedger.has(check.host)) {
      const reason = `The visitor has not approved contacting ${check.host} in this session, so nothing was fetched. Ask the supplier's network first (the visitor sees a consent card), or the visitor can press Verify on the page.`;
      this.note('refused', reason);
      return { ok: false, reason, field: 'packet_url' };
    }
    if (rfq_line && !rfqByLine(rfq_line)) return { ok: false, reason: `Unknown RFQ line ${rfq_line}.`, field: 'rfq_line' };
    const tamper = this.tamperNext;
    this.tamperNext = false;
    const result = await BuyerCore.verifyAndAssess({ packetUrl: packet_url, tonnes, rfqLine: rfq_line, tamper });
    if (!result.ok) {
      this.note('error', result.reason);
      return result;
    }
    // A tamper-test result is kept beside the genuine one, never in its place.
    this.verifications.set(tamper ? `${result.packet_id}#tamper-${Date.now()}` : result.packet_id, result);
    this.note(result.verdict === 'verified' ? 'verified' : 'rejected', `${result.packet_id} from ${check.host}: ${result.verdict}${tamper ? ' (tamper test)' : ''}`);
    this.renderTamper();
    this.renderEvidence();
    this.renderRfq();
    return result;
  }

  /** Read-only check used by the shortlist write and by its confirmation card. */
  checkShortlist({ packet_id, rfq_line }) {
    const v = this.verifications.get(packet_id);
    if (!v) return { ok: false, reason: `Packet ${packet_id} has not been verified on this page yet. Verify it first.`, field: 'packet_id' };
    if (v.verdict !== 'verified') return { ok: false, reason: `Packet ${packet_id} was rejected by verification, so its supplier cannot be shortlisted on this evidence.`, field: 'packet_id' };
    const line = rfq_line || v.rfqLine;
    if (!rfqByLine(line)) return { ok: false, reason: `Unknown RFQ line ${line}.`, field: 'rfq_line' };
    if (v.rfqLine && v.rfqLine !== line) return { ok: false, reason: `Packet ${packet_id} covers CN ${v.assessment?.cn}, which belongs to ${v.rfqLine}, not ${line}.`, field: 'rfq_line' };
    return { ok: true, line, verification: v, replaces: this.shortlist.find((s) => s.rfqLine === line) || null };
  }

  /** Write (undoable on the page): put a verified packet's supplier on the shortlist for an RFQ line. */
  addToShortlist({ packet_id, rfq_line }) {
    const check = this.checkShortlist({ packet_id, rfq_line });
    if (!check.ok) return check;
    const { line, verification: v } = check;
    this.shortlist = this.shortlist.filter((s) => s.rfqLine !== line);
    this.shortlist.push({ rfqLine: line, packet_id, supplier: v.supplier, supplierOrigin: v.supplierOrigin, regime: v.assessment.regime, costEurText: v.assessment.costEurText || null, digest: v.digest });
    this.version += 1;
    this.note('shortlist', `${v.supplier} shortlisted for ${line}`);
    this.renderRfq();
    return { ok: true, ...this.getState() };
  }

  removeFromShortlist(line) {
    this.shortlist = this.shortlist.filter((s) => s.rfqLine !== line);
    this.version += 1;
    this.renderRfq();
    return { ok: true, version: this.version };
  }

  /** Read-only check used by the irreversible action and its dialog. */
  checkPurchaseIntent({ rfq_line, expectedVersion }) {
    const line = rfqByLine(rfq_line);
    if (!line) return { ok: false, reason: `Unknown RFQ line ${rfq_line}.`, field: 'rfq_line' };
    if (expectedVersion !== this.version) return { ok: false, reason: `The shortlist changed (version ${this.version}, you saw ${expectedVersion}). Read the state again.`, field: 'expectedVersion' };
    const s = this.shortlist.find((x) => x.rfqLine === rfq_line);
    if (!s) return { ok: false, reason: `${rfq_line} has no shortlisted supplier with verified evidence.`, field: 'rfq_line' };
    if (this.intents.some((i) => i.rfqLine === rfq_line)) return { ok: false, reason: `A purchase intent for ${rfq_line} was already issued.`, field: 'rfq_line' };
    return { ok: true, line, shortlisted: s };
  }

  /** Irreversible: issue a conditional purchase intent (demo; stays in this page). */
  issuePurchaseIntent(args) {
    const check = this.checkPurchaseIntent(args);
    if (!check.ok) return check;
    const n = String(this.intents.length + 1).padStart(4, '0');
    const intent = {
      reference: `PI-2026-${n}`,
      rfqLine: check.line.line,
      product: check.line.product,
      tonnes: check.line.tonnes,
      supplier: check.shortlisted.supplier,
      supplierOrigin: check.shortlisted.supplierOrigin,
      evidence: check.shortlisted.packet_id,
      evidenceDigest: check.shortlisted.digest,
      condition: 'Conditional on the shipped goods matching the verified evidence digest at customs release.',
      issuedAt: new Date().toISOString(),
    };
    this.intents.push(intent);
    this.version += 1;
    this.note('intent', `${intent.reference} issued for ${intent.rfqLine} to ${intent.supplier}`);
    this.renderRfq();
    return { ok: true, receipt: intent, version: this.version };
  }

  // ---------- rendering ----------
  render() {
    this.renderRfq();
    this.renderEvidence();
    this.renderLog();
    this.renderTamper();
    const form = document.querySelector('#verify-form');
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = form.querySelector('input[name=packet_url]');
      const out = form.querySelector('.form-msg');
      out.textContent = 'Verifying…';
      try {
        const host = new URL(input.value).host;
        ConsentLedger.grant(host, 'page button');
      } catch { /* checkPacketUrl reports it */ }
      const r = await this.verifyEvidence({ packet_url: input.value.trim() });
      out.textContent = r.ok ? `${r.packet_id}: ${r.verdict}` : r.reason;
      input.setCustomValidity(r.ok ? '' : r.reason);
    });
    document.querySelector('#tamper-toggle')?.addEventListener('click', () => {
      this.tamperNext = !this.tamperNext;
      this.renderTamper();
    });
    document.querySelector('#rfq-rows')?.addEventListener('click', (e) => {
      const line = e.target?.dataset?.unlist;
      if (line) this.removeFromShortlist(line);
    });
  }

  renderTamper() {
    const b = typeof document !== 'undefined' && document.querySelector('#tamper-toggle');
    if (!b) return;
    b.setAttribute('aria-pressed', String(this.tamperNext));
    b.textContent = this.tamperNext ? 'Tamper test armed: next verification alters one value' : 'Arm tamper test';
  }

  renderRfq() {
    const body = typeof document !== 'undefined' && document.querySelector('#rfq-rows');
    if (!body) return;
    body.innerHTML = RFQ.map((r) => {
      const v = [...this.verifications.values()].filter((x) => x.rfqLine === r.line && !x.tampered).pop();
      const s = this.shortlist.find((x) => x.rfqLine === r.line);
      const pi = this.intents.find((x) => x.rfqLine === r.line);
      let status = '<span class="pill pill-idle">No evidence yet</span>';
      if (v) status = v.verdict === 'verified' ? '<span class="pill pill-ok">Evidence verified</span>' : '<span class="pill pill-bad">Evidence rejected</span>';
      const cost = v?.assessment?.regime === 'CBAM'
        ? `<div class="num strong">${esc(v.assessment.costEurText)}</div><div class="muted small">default ${esc(v.assessment.defaultCostEurText)}</div>`
        : v?.assessment?.regime === 'EUDR' ? `<div class="small">${v.assessment.ddsReady ? 'DDS data complete' : 'DDS not ready'}</div>` : '<span class="muted">—</span>';
      return `<tr>
        <td><span class="mono">${esc(r.line)}</span></td>
        <td>${esc(r.product)}<div class="muted small mono">CN ${esc(r.cn)}</div></td>
        <td><span class="tag tag-${r.regime.toLowerCase()}">${esc(r.regime)}</span></td>
        <td class="num">${r.tonnes.toLocaleString('en-GB')} t</td>
        <td class="small">${esc(weekday(r.release))}</td>
        <td>${status}${s ? `<div class="small">Shortlisted: ${esc(s.supplier)} <button class="link-btn" data-unlist="${esc(r.line)}">remove</button></div>` : ''}${pi ? `<div class="small strong">${esc(pi.reference)} issued</div>` : ''}</td>
        <td>${cost}</td>
      </tr>`;
    }).join('');
  }

  renderEvidence() {
    const box = typeof document !== 'undefined' && document.querySelector('#evidence-ledger');
    if (!box) return;
    const items = [...this.verifications.values()].reverse();
    if (!items.length) {
      box.innerHTML = '<p class="muted">No supplier evidence verified yet. Ask the assistant to source from Aegean Forge, or paste a packet URL above.</p>';
      return;
    }
    box.innerHTML = items.map((v) => {
      const a = v.assessment || {};
      const facts = a.regime === 'CBAM'
        ? [['Basis', a.basis === 'actual' ? 'Verified actual emissions' : 'EU default values + mark-up'], ['SEE used', `${a.seePerTonne} tCO2e/t`], ['Default + mark-up', `${a.defaultSeePerTonneWithMarkup} tCO2e/t`], ['Certificates', a.certificates], ['Price', `${a.price?.eur} €/t (${a.price?.status})`], ['CBAM cost', a.costEurText], ['vs default', a.savingVsDefaultText]]
        : [['In scope', a.inScope ? `yes (${a.commodity})` : 'no'], ['Country risk', a.countryRisk], ['Plots', `${a.plots} (${a.areaHa} ha)`], ['Harvest', a.harvest], ['DDS', a.ddsReady ? 'ready' : 'not ready']];
      return `<article class="ledger-card ${v.verdict === 'verified' ? 'is-ok' : 'is-bad'}">
        <header><strong>${esc(v.packet_id)}</strong><span class="pill ${v.verdict === 'verified' ? 'pill-ok' : 'pill-bad'}">${esc(v.verdict)}${v.tampered ? ' · tamper test' : ''}</span></header>
        <p class="small muted">${esc(v.supplier)} · <span class="mono">${esc(v.issuer)}</span></p>
        <ul class="checks">${v.checks.map((c) => `<li class="${c.ok ? 'ok' : 'bad'}"><span aria-hidden="true">${c.ok ? '✓' : '✗'}</span> <b>${esc(c.id.replace(/_/g, ' '))}</b> ${esc(c.detail)}</li>`).join('')}</ul>
        <dl class="facts">${facts.map(([k, val]) => `<div><dt>${esc(k)}</dt><dd>${esc(val)}</dd></div>`).join('')}</dl>
        ${(a.issues || []).length ? `<ul class="issues small">${a.issues.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}
        ${(a.sourceLinks || []).length ? `<details class="sources small"><summary>Sources for these figures (${a.sourceLinks.length}) · demo data is fictional</summary><ul>${a.sourceLinks.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.label)}</a>${s.status !== 'official' ? ` <span class="muted">(${esc(s.status)} source)</span>` : ''}</li>`).join('')}${a.regime === 'CBAM' && a.price?.status === 'proxy' ? `<li class="muted">Certificate price is a proxy: ${esc(a.price.label)}.</li>` : ''}</ul></details>` : ''}
        <p class="digest mono small">${esc(v.digest)}</p>
      </article>`;
    }).join('');
  }

  renderLog() {
    const box = typeof document !== 'undefined' && document.querySelector('#trust-log');
    if (!box) return;
    box.innerHTML = this.log.length
      ? this.log.map((l) => `<li class="log-${esc(l.kind)}"><span class="mono">${esc(l.at)}</span> <b>${esc(l.kind)}</b> ${esc(l.text)}</li>`).join('')
      : '<li class="muted">Nothing contacted yet.</li>';
  }
}

export class App {
  static page = new BuyerPage();
}

if (typeof window !== 'undefined' && document.querySelector('#rfq-rows')) {
  App.page.render();
}
