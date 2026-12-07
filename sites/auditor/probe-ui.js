// "Probe any agentic site": runs shared/lib/probe.js in the visitor's browser. Cross-origin reads
// succeed only for files the probed site serves with CORS, which is exactly what a calling site needs.
import { probeSite } from './lib/probe.js';
import { parseHocon } from './runtime/hocon.js';
import { AgentNetwork, validateNetwork } from './runtime/kernel.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MARK = { pass: '✓', warn: '!', fail: '✗', info: '·' };
const LABEL = { manifest: 'manifest', router: 'model router', peer_policy: 'peer policy', network: 'network', links: 'links.json', did_web: 'did:web', agent_card: 'agent card', card_signature: 'card signature' };

async function run(url) {
  $('#probe-msg').textContent = `Probing ${url}…`;
  let report;
  try {
    report = await probeSite(url, { fetchImpl: (...a) => fetch(...a), cors: 'browser', runtime: { parseHocon, AgentNetwork, validateNetwork } });
  } catch (e) { $('#probe-msg').textContent = e.message; return; }
  window.ATN_PROBE = report;
  $('#probe-result').hidden = false;
  const v = $('#probe-verdict');
  v.className = `verdict ${report.callable ? 'is-ok' : 'is-bad'}`;
  v.innerHTML = `<span class="v-icon">${report.callable ? (report.verifiedPublisher ? '✓✓' : '✓') : '✗'}</span><div><b>${report.callable ? 'Callable' : 'Not callable as a network'}${report.verifiedPublisher ? ' · publisher verified' : ''}</b><span>${esc(report.summary)}</span><span class="mono small">${esc(report.origin)}${report.network ? ` · ${esc(report.network)}` : ''}</span></div>`;
  $('#probe-checks').innerHTML = report.checks.map((c) => `<li class="lvl-${c.level} ${c.level === 'fail' ? 'bad' : c.level === 'pass' ? 'ok' : ''}"><span aria-hidden="true">${MARK[c.level]}</span> <b>${esc(LABEL[c.id] || c.id)}</b> <span class="sr-only">${c.level}:</span> ${esc(c.detail)}</li>`).join('');
  $('#probe-msg').textContent = 'Done. Only public files were read.';
  last = url;
  history.replaceState(null, '', `#probe=${encodeURIComponent(url)}`);
}

$('#probe-form').addEventListener('submit', (e) => { e.preventDefault(); const u = $('#probe-url').value.trim(); if (u) run(u); });
for (const b of document.querySelectorAll('[data-probe]')) b.addEventListener('click', () => { $('#probe-url').value = b.dataset.probe; run(b.dataset.probe); });
let last = null;
function fromHash() {
  const m = /probe=([^&]+)/.exec(location.hash);
  if (!m) return;
  const u = decodeURIComponent(m[1]);
  if (u === last) return;
  last = u;
  $('#probe-url').value = u;
  run(u);
  $('#probe').scrollIntoView();
}
window.addEventListener('hashchange', fromHash);
fromHash();
