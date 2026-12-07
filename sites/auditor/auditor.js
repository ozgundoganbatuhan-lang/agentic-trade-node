// Independent audit of a dual-signed purchase intent. Static, no keys, no server of its own:
// the only network calls are GETs of the two parties' public did:web documents.
import { auditIntent, eur } from './lib/negotiation.js';
import { didKeyResolver } from './lib/jws.js';
import { b64url, canonicalize, fromB64url } from './lib/evidence.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = new TextEncoder();
const dec = new TextDecoder();

class Auditor {
  constructor() {
    this.original = null;
    this.current = null;
    this.keyFor = didKeyResolver((...a) => fetch(...a));
  }

  mount() {
    $('#audit-form').addEventListener('submit', (e) => { e.preventDefault(); this.load($('#bundle').value); });
    $('#bundle-file').addEventListener('change', async (e) => { const f = e.target.files?.[0]; if (f) { $('#bundle').value = await f.text(); this.load($('#bundle').value); } });
    $('#reverify').addEventListener('click', () => this.reverify());
    $('#tamper').addEventListener('click', () => this.tamper());
    $('#restore').addEventListener('click', () => { this.current = structuredClone(this.original); this.showPayload(); this.verify(); });
    const m = /bundle=([A-Za-z0-9_-]+)/.exec(location.hash);
    if (m) {
      const text = dec.decode(fromB64url(m[1]));
      $('#bundle').value = JSON.stringify(JSON.parse(text), null, 2);
      this.load(text);
    }
  }

  load(text) {
    let bundle;
    try { bundle = JSON.parse(text); } catch { $('#audit-msg').textContent = 'That is not JSON.'; return; }
    this.original = bundle;
    this.current = structuredClone(bundle);
    this.showPayload();
    this.verify();
  }

  showPayload() {
    try { $('#payload').value = JSON.stringify(JSON.parse(dec.decode(fromB64url(this.current.intent.payload))), null, 2); } catch { $('#payload').value = '(payload is not base64url JSON)'; }
  }

  /** Re-encode the edited payload exactly as the signers did (canonical JSON), keep the signatures. */
  reverify() {
    let p;
    try { p = JSON.parse($('#payload').value); } catch { $('#audit-msg').textContent = 'The edited payload is not valid JSON.'; return; }
    this.current.intent.payload = b64url(enc.encode(canonicalize(p)));
    this.verify();
  }

  tamper() {
    const p = JSON.parse($('#payload').value);
    p.terms.priceEurPerTonne = Math.round((p.terms.priceEurPerTonne - 1) * 100) / 100;
    $('#payload').value = JSON.stringify(p, null, 2);
    this.reverify();
  }

  async verify() {
    $('#audit-msg').textContent = 'Fetching the parties\' did:web documents and verifying…';
    const audit = await auditIntent(this.current, this.keyFor);
    const changed = JSON.stringify(this.current) !== JSON.stringify(this.original);
    $('#restore').hidden = !changed;
    window.ATN_AUDIT = audit;
    this.render(audit, changed);
    // After an edit, bring the verdict into view: the result of a tamper test must be seen.
    if (changed || this.edited) { this.edited = true; $('#verdict').scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }
    $('#audit-msg').textContent = audit.ok ? 'Verified.' : 'Rejected: see the failed checks.';
  }

  render(a, changed) {
    $('#result').hidden = false;
    const p = a.payload || {};
    const failed = a.checks.filter((c) => !c.ok);
    $('#verdict').className = `verdict ${a.ok ? 'is-ok' : 'is-bad'}`;
    $('#verdict').innerHTML = a.ok
      ? `<span class="v-icon">✓✓</span><div><b>Valid: signed by both parties</b><span>${esc(p.id)} · ${p.terms?.tonnes} t ${esc(p.terms?.product)} at ${eur(p.terms?.priceEurPerTonne)}/t · ${esc(p.terms?.incoterm)}</span></div>`
      : `<span class="v-icon">✗</span><div><b>Rejected: ${failed.length} of ${a.checks.length} checks fail${changed ? ' after your change' : ''}</b><span>${esc(failed.map((c) => c.id.replace(/_/g, ' ')).join(' · '))}</span></div>`;
    const sigOf = (did) => (a.signatures || []).find((s) => String(s.kid).split('#')[0] === did);
    const seal = (label, party) => {
      const s = sigOf(party?.did);
      return `<div class="seal-light ${s?.ok ? 'is-ok' : 'is-bad'}"><span class="ring">${s?.ok ? '✓' : '✗'}</span><div><b>${esc(label)}</b><span>${esc(party?.name || '')}</span><span class="mono">${esc(s?.kid || party?.did || 'no signature')}</span><span>${s?.ok ? 'Ed25519 signature verifies against the key in its did.json' : esc(s?.reason || 'missing')}</span></div></div>`;
    };
    $('#seals').innerHTML = seal('Buyer', p.buyer) + seal('Exporter', p.seller);
    $('#checks').innerHTML = a.checks.map((c) => `<li class="${c.ok ? 'ok' : 'bad'}"><span>${c.ok ? '✓' : '✗'}</span> <b>${esc(c.id.replace(/_/g, ' '))}</b> ${esc(c.detail)}</li>`).join('');
    const msgs = a.transcript?.messages || [];
    $('#transcript').innerHTML = msgs.map((m) => `<li class="${m.from === p.buyer?.did ? 'is-buyer' : 'is-seller'} ${m.signatureOk && m.chained ? '' : 'is-bad'}">
      <span class="mono">#${m.seq}</span> <b>${m.from === p.buyer?.did ? 'Buyer' : 'Exporter'}</b> ${esc(m.act)} ${m.price != null ? `<span class="mono">${eur(m.price)}</span>` : ''}
      <span class="tl-sig mono">${m.signatureOk ? '✓ sig' : '✗ sig'} · ${m.chained ? '⛓ chained' : '✗ chain'} · ${esc(m.digest.slice(7, 15))}</span></li>`).join('') || '<li class="muted">No transcript could be read.</li>';
  }
}

const auditor = new Auditor();
auditor.mount();
