// Agent probe: checks any Open Agentic Web site the way a calling agent would, before calling it.
//
// Given an origin (or a network URL) it reads only public files, exactly as a caller's browser
// reads them, and answers one question: "can another agentic site call this one, and can it
// tell who published it?"
//
//   1. agent-manifest.json   readable cross-origin, names a network, front agent, router, closed peer policy
//   2. <network>.network.json  readable cross-origin, parses, passes the unmodified runtime's own validator
//   3. links.json            optional (the runtime ignores one it cannot read)
//   4. /.well-known/agent-card.json  optional; if present: A2A card shape, and if signed, the JCS/JWS
//                            signature must verify against a key in the SAME host's /.well-known/did.json
//   5. /.well-known/did.json optional; if present: a did:web document whose id matches the host
//
// Nothing here is trusted from the probed site: a card signed by a key on another host is reported
// as a failure, not a pass. The runtime functions are injected so this file has no dependencies
// and runs the same in the browser (auditor page) and in Node (scripts/probe.mjs, tests).
import { verifyAgentCard, didKeyResolver } from './jws.js';
import { didWebFromOrigin } from './evidence.js';

export const PROBE_FORMAT = 'atn-probe/v1';

/** pass | warn | fail | info. Only a fail makes the site not callable. */
function check(id, level, detail, extra = {}) { return { id, level, detail, ...extra }; }

/**
 * Split user input into { origin, folder, name }. Accepts an origin, a folder, or a network URL
 * (https://host/path/<network>). http is allowed only for loopback hosts, as in the runtime.
 */
export function parseTarget(input) {
  let u;
  try { u = new URL(String(input || '').trim()); } catch { throw new Error('Enter a full URL, such as https://example.org or https://example.org/my_network.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) throw new Error('Only https URLs can be probed (http only for localhost).');
  const parts = u.pathname.split('/').filter(Boolean);
  const last = parts[parts.length - 1] || '';
  // A last segment without a dot is a network name (the spec's network URL form).
  // A trailing slash means a folder (https://host/site/), not a network name.
  const name = last && !last.includes('.') && !u.pathname.endsWith('/') ? last : null;
  const folderParts = name ? parts.slice(0, -1) : (last.includes('.') ? parts.slice(0, -1) : parts);
  const folder = `${u.origin}${folderParts.length ? `/${folderParts.join('/')}` : ''}`;
  return { origin: u.origin, folder, name };
}

/**
 * Probe a site. `fetchImpl` is the fetch to use. In a browser (`cors: 'browser'`) a fetch that
 * succeeds is proof the file is CORS-readable (the browser refuses otherwise); in Node
 * (`cors: 'header'`) the Access-Control-Allow-Origin header is read and checked against `callerOrigin`.
 * `runtime` supplies { parseHocon, AgentNetwork, validateNetwork } from the agentify-website runtime.
 */
export async function probeSite(input, { fetchImpl = fetch, cors = 'header', callerOrigin = 'https://caller.example', runtime, timeoutMs = 8000 } = {}) {
  const target = parseTarget(input);
  const checks = [];
  const report = { format: PROBE_FORMAT, input: String(input), origin: target.origin, checkedAt: new Date().toISOString(), checks };

  const get = async (url) => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetchImpl(url, { headers: { accept: 'application/json, text/plain, */*', ...(cors === 'header' ? { origin: callerOrigin } : {}) }, redirect: 'follow', signal: ctrl?.signal });
      const text = await res.text();
      let readable = true;
      if (cors === 'header') {
        const acao = res.headers.get('access-control-allow-origin');
        readable = acao === '*' || acao === callerOrigin;
      }
      return { ok: true, status: res.status, text, readable, url };
    } catch (e) {
      // In a browser a CORS refusal and a network failure look the same: a TypeError.
      return { ok: false, status: 0, text: '', readable: false, url, error: e?.name === 'AbortError' ? 'timed out' : (cors === 'browser' ? 'unreachable or not readable cross-origin (CORS)' : (e?.message || 'unreachable')) };
    } finally { if (timer) clearTimeout(timer); }
  };
  const json = (r) => { try { return JSON.parse(r.text); } catch { return undefined; } };

  // 1. Manifest
  const mUrl = `${target.folder}/agent-manifest.json`;
  const m = await get(mUrl);
  let manifest = null;
  if (!m.ok || m.status !== 200) {
    checks.push(check('manifest', 'fail', m.ok ? `agent-manifest.json answered ${m.status}.` : `agent-manifest.json: ${m.error}.`, { url: mUrl }));
  } else if (!m.readable) {
    checks.push(check('manifest', 'fail', 'agent-manifest.json has no Access-Control-Allow-Origin header, so a calling browser cannot read it.', { url: mUrl }));
  } else if (!(manifest = json(m))) {
    checks.push(check('manifest', 'fail', 'agent-manifest.json is not valid JSON.', { url: mUrl }));
  } else {
    const nets = Array.isArray(manifest.networks) ? manifest.networks : [];
    const entry = (target.name && nets.find((n) => n.name === target.name)) || nets[0];
    if (!entry || !entry.name || !entry.front_man || !entry.hocon) {
      checks.push(check('manifest', 'fail', 'The manifest names no network with name, front_man and hocon.', { url: mUrl }));
      manifest = null;
    } else {
      report.network = entry.name;
      checks.push(check('manifest', 'pass', `Network "${entry.name}", front agent "${entry.front_man}".`, { url: mUrl }));
      const r = manifest.llm_router || {};
      checks.push(r.base_url || r.byok_router
        ? check('router', 'pass', `Model router declared${r.mock === true ? ' (mock: true, the site says it serves no LLM)' : r.mock === false ? ' (mock: false, a real model)' : ''}.`)
        : check('router', 'warn', 'No llm_router in the manifest: the caller cannot tell which model would run.'));
      const pp = manifest.peer_policy || {};
      checks.push(pp.mode === 'closed'
        ? check('peer_policy', 'pass', `Closed peer policy, ${(manifest.allowed_peers || pp.allowed_peers || []).length} allowed peer origin(s).`)
        : check('peer_policy', 'warn', `peer_policy.mode is ${JSON.stringify(pp.mode ?? null)}, not "closed": the network may reach any origin.`));
      report.entry = entry;
    }
  }

  // 2. Network file, validated by the runtime a caller would run it with.
  if (report.entry) {
    const nUrl = new URL(report.entry.hocon, `${target.folder}/`).href;
    const n = await get(nUrl);
    if (!n.ok || n.status !== 200) checks.push(check('network', 'fail', n.ok ? `Network file answered ${n.status}.` : `Network file: ${n.error}.`, { url: nUrl }));
    else if (!n.readable) checks.push(check('network', 'fail', 'Network file has no Access-Control-Allow-Origin header, so a calling browser cannot load it.', { url: nUrl }));
    else if (!runtime) checks.push(check('network', 'info', 'Network file is readable (runtime validator not loaded).', { url: nUrl }));
    else {
      let config;
      try { config = runtime.parseHocon(n.text); } catch (e) { checks.push(check('network', 'fail', `Network file does not parse: ${e.message}`, { url: nUrl })); }
      if (config) {
        const net = new runtime.AgentNetwork(config, report.entry.name);
        const v = runtime.validateNetwork(net);
        const agents = (net.config.tools || []).length;
        if (v.errors.length) checks.push(check('network', 'fail', `The runtime's validator rejects it, so every caller refuses to run it: ${v.errors[0]}${v.errors.length > 1 ? ` (+${v.errors.length - 1} more)` : ''}`, { url: nUrl }));
        else checks.push(check('network', 'pass', `Passes the unmodified runtime's validator: ${agents} agent(s), front agent "${net.findFrontMan?.() ?? report.entry.front_man}"${v.externals.length ? `, calls ${v.externals.length} partner network(s)` : ''}.`, { url: nUrl }));
      }
    }
  }

  // 3. links.json (optional)
  const l = await get(`${target.folder}/links.json`);
  if (l.ok && l.status === 200 && l.readable && json(l) !== undefined) checks.push(check('links', 'pass', 'links.json is readable.'));
  else checks.push(check('links', 'info', 'No readable links.json (optional; the runtime ignores it).'));

  // 4 + 5. Identity: did:web document and A2A agent card.
  const did = didWebFromOrigin(target.origin);
  const d = await get(`${target.origin}/.well-known/did.json`);
  const doc = d.ok && d.status === 200 ? json(d) : undefined;
  if (doc && doc.id === did) checks.push(check('did_web', 'pass', `did:web document for ${did}.`));
  else if (doc) checks.push(check('did_web', 'fail', `did.json is served but its id is ${JSON.stringify(doc.id)}, not ${did}.`));
  else checks.push(check('did_web', 'info', 'No did:web document (optional): signatures from this host cannot be checked.'));

  const c = await get(`${target.origin}/.well-known/agent-card.json`);
  const card = c.ok && c.status === 200 ? json(c) : undefined;
  if (!card) {
    checks.push(check('agent_card', 'info', 'No A2A agent card at /.well-known/agent-card.json (optional for MVP 0.3).'));
  } else {
    report.card = { name: card.name, skills: (card.skills || []).map((s) => s.id || s.name) };
    checks.push(card.name && Array.isArray(card.skills)
      ? check('agent_card', 'pass', `A2A agent card "${card.name}" with ${card.skills.length} skill(s).`)
      : check('agent_card', 'warn', 'The agent card has no name or no skills list.'));
    if (!Array.isArray(card.signatures) || !card.signatures.length) {
      checks.push(check('card_signature', 'info', 'The agent card is not signed (A2A 1.0 §8.4 signatures are optional): a caller cannot tell it was published by this host.'));
    } else {
      // Only a key on the probed host's own did:web may vouch for its card.
      const keyFor = didKeyResolver(fetchImpl);
      const ownKey = async (kid) => (String(kid).split('#')[0] === did ? keyFor(kid) : null);
      const v = await verifyAgentCard(card, ownKey).catch((e) => ({ ok: false, reason: e.message }));
      checks.push(v.ok
        ? check('card_signature', 'pass', `Card signature (JCS + Ed25519 JWS) verifies against ${v.kid}.`)
        : check('card_signature', 'fail', `Card is signed, but no signature verifies against a key in ${did}'s did.json. ${v.reason || ''}`.trim()));
    }
  }

  const fails = checks.filter((x) => x.level === 'fail').length;
  report.callable = !!report.entry && !checks.some((x) => ['manifest', 'network'].includes(x.id) && x.level === 'fail');
  report.verifiedPublisher = checks.some((x) => x.id === 'card_signature' && x.level === 'pass');
  report.summary = report.callable
    ? `Callable by another agentic site${report.verifiedPublisher ? ', with a publisher signature that verifies' : ''}. ${fails ? `${fails} check(s) fail.` : 'No check fails.'}`
    : `Not callable as an Open Agentic Web network: a calling site would refuse or fail to load it.${report.verifiedPublisher ? ' Its A2A agent card is signed by its own did:web key.' : ''}`;
  return report;
}
