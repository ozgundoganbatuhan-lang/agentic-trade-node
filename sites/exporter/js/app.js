// Exporter page: renders the catalog and the published, signed evidence. The page's own
// buttons and the assistant's website_* tools call the same App.page methods.
import { ExporterCore } from './exporter-core.js';
import { keyFingerprint } from '../lib/evidence.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

class ExporterPage {
  constructor() {
    this.focusProduct = null;
    this.packets = {};
  }

  catalogIds() {
    return ExporterCore.catalogIds();
  }

  getState() {
    return { ...ExporterCore.catalog(), highlightedProduct: this.focusProduct };
  }

  async getEvidencePacket(productId) {
    const result = await ExporterCore.evidencePacket(productId);
    if (result.ok) this.highlight(productId);
    return result;
  }

  highlight(productId) {
    this.focusProduct = productId;
    if (typeof document === 'undefined') return;
    for (const row of document.querySelectorAll('[data-product]')) {
      row.classList.toggle('is-focus', row.dataset.product === productId);
    }
  }

  render() {
    const { products } = ExporterCore.catalog();
    const body = document.querySelector('#catalog-rows');
    body.innerHTML = products.map((p) => `
      <tr data-product="${esc(p.id)}">
        <td><span class="mono">${esc(p.id)}</span><div class="muted small">${esc(p.standard)}</div></td>
        <td>${esc(p.name)}<div class="muted small">${esc(p.installation)}</div></td>
        <td class="mono">${esc(p.cn)}</td>
        <td><span class="tag tag-${esc(p.regime.toLowerCase())}">${esc(p.regime)}</span></td>
        <td class="num">${p.moqTonnes.toLocaleString('en-GB')} t</td>
        <td class="num">${p.leadTimeWeeks} wk</td>
        <td>${p.signedEvidence === 'published'
          ? `<button class="link-btn" data-show="${esc(p.id)}">Signed packet</button>`
          : '<span class="muted small">Not yet published</span>'}</td>
      </tr>`).join('');
    body.addEventListener('click', (e) => {
      const id = e.target?.dataset?.show;
      if (id) {
        this.highlight(id);
        document.querySelector(`#packet-${CSS.escape(id)}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
    this.renderEvidence();
  }

  async renderEvidence() {
    const grid = document.querySelector('#evidence-grid');
    const did = await fetch(new URL('../.well-known/did.json', import.meta.url), { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
    const didEl = document.querySelector('#issuer-did');
    if (did) {
      const jwk = did.verificationMethod?.[0]?.publicKeyJwk;
      didEl.innerHTML = `<span class="mono">${esc(did.id)}</span> · key fingerprint <span class="mono">${jwk ? esc(await keyFingerprint(jwk)) : '?'}</span>`;
    }
    const cards = [];
    for (const p of ExporterCore.catalog().products) {
      if (p.signedEvidence !== 'published') continue;
      const info = await ExporterCore.evidencePacket(p.id).catch(() => null);
      if (!info?.ok) continue;
      const rows = Object.entries(info.summary).map(([k, v]) => `<dt>${esc(k.replace(/([A-Z])/g, ' $1').toLowerCase())}</dt><dd>${esc(v)}</dd>`).join('');
      cards.push(`
        <article class="packet" id="packet-${esc(p.id)}" data-product="${esc(p.id)}">
          <header><span class="tag tag-${esc(p.regime.toLowerCase())}">${esc(info.kind)}</span><span class="mono small">${esc(info.packet_id)}</span></header>
          <h3>${esc(info.productName)}</h3>
          <dl>${rows}</dl>
          <p class="digest mono small" title="SHA-256 of the canonical claim">${esc(info.digest)}</p>
          <ul class="sigs small">${info.signatures.map((s) => `<li>✍︎ ${esc(s)}</li>`).join('')}</ul>
          <a class="small" href="${esc(info.packet_url)}" target="_blank" rel="noopener">Open the signed JSON →</a>
        </article>`);
    }
    grid.innerHTML = cards.join('') || '<p class="muted">No evidence published.</p>';
  }
}

export class App {
  static page = new ExporterPage();
}

if (typeof window !== 'undefined' && document.querySelector('#catalog-rows')) {
  App.page.render();
}
