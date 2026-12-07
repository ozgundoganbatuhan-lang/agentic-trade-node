#!/usr/bin/env node
// Browser end-to-end run of the whole two-site flow with Playwright, saving screenshots to
// docs/screenshots/. It builds nothing: run `npm run build` first. It starts the local server
// itself on the rule-based router, so the run needs no key, costs nothing and is reproducible.
//   node scripts/screenshots.mjs            # screenshots + assertions
//   node scripts/screenshots.mjs --no-shots # assertions only (used by tests/e2e.test.mjs)
//
// Parts:
//   A  buyer flow on the rule-based router: declined consent, consent, verification, result
//      card, folded tables, shortlist confirmation card, purchase-intent dialog, EUDR, tamper,
//      rejected origin, the four spec section 6 guard drills
//   B  exporter flow (two agents) and the call in the other direction
//   C  phone width (390 px), including a chat turn
//   D  BYOK: the visitor's key goes only to the router they chose (all requests are recorded)
//   E  LLM path against a local stand-in for the Anthropic API: the Claude Haiku badge, then a
//      provider failure and the visible rule-based fallback. No real API call is made here.
import { spawn } from 'node:child_process';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { deterministicStep } from '../server/router/deterministic.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = !process.argv.includes('--no-shots');
const OUT = path.join(ROOT, 'docs/screenshots');
const origins = JSON.parse(await readFile(path.join(ROOT, 'dist/origins.json'), 'utf8'));
const exporterHost = new URL(origins.exporter).host;
const buyerHost = new URL(origins.buyer).host;

const assert = (cond, msg) => { if (!cond) throw new Error(`E2E assertion failed: ${msg}`); console.log(`  ✓ ${msg}`); };

/** Start server/dev.mjs with the given environment; resolves once both origins listen. */
async function startServer(env) {
  // A parent ANTHROPIC_API_KEY must not turn the rule-based parts into paid runs.
  const clean = { ...process.env };
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ATN_LLM_MODE', 'ATN_CALL_LOG', 'ATN_MAX_LIVE_CALLS']) delete clean[k];
  const child = spawn(process.execPath, [path.join(ROOT, 'server/dev.mjs')], { env: { ...clean, ATN_QUIET: '1', ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; if (buf.includes('LLM router')) resolve(); });
    child.once('exit', (c) => reject(new Error(`server exited ${c}`)));
    setTimeout(() => reject(new Error('server did not start')), 8000);
  });
  return { stop: () => new Promise((resolve) => { child.once('exit', resolve); child.kill(); }) };
}

/** Helpers bound to one page that hosts the assistant. */
function chat(page) {
  const BOT = '#ns-msgs .ns-msg.bot:not(.atn-card):not(.ns-consent):not(.ns-turn-status)';
  const lastBot = () => page.evaluate((sel) => { const m = [...document.querySelectorAll(sel)]; return m[m.length - 1]?.innerText || ''; }, BOT);
  return {
    lastBot,
    send: async (text) => {
      await page.fill('#ns-input', text);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
    },
    /** Number of bot messages so far, to wait for a reply that is newer than a given point. */
    botCount: () => page.evaluate((sel) => document.querySelectorAll(sel).length, BOT),
    /** Wait for a bot message after the first `after` ones that matches `re` (case-sensitive), and return it. */
    waitNewBot: async (re, after, timeout = 60000) => {
      await page.waitForFunction(([sel, src, n]) => [...document.querySelectorAll(sel)].slice(n).some((m) => new RegExp(src).test(m.innerText)), [BOT, re.source, after], { timeout });
      return page.evaluate(([sel, src, n]) => [...document.querySelectorAll(sel)].slice(n).filter((m) => new RegExp(src).test(m.innerText)).pop().innerText, [BOT, re.source, after]);
    },
    waitBot: async (re, timeout = 60000) => {
      await page.waitForFunction(([sel, src]) => { const m = [...document.querySelectorAll(sel)]; return new RegExp(src, 'i').test(m[m.length - 1]?.innerText || ''); }, [BOT, re.source], { timeout });
      return lastBot();
    },
    /** Wait until the running turn has finished. */
    idle: (timeout = 60000) => page.waitForFunction(() => !document.querySelector('#ns-msgs .ns-turn-status'), null, { timeout }),
    consentCard: () => page.locator('#ns-msgs .ns-consent').last(),
    badge: () => page.locator('#agent-app .ns-llmbadge').innerText(),
    boot: () => page.waitForFunction(() => /connected/i.test(document.querySelector('#assistant-status')?.textContent || '')),
  };
}

// Element screenshots: keep the sticky top bar out of them.
const unstick = (pg) => pg.addStyleTag({ content: '.topbar{position:static!important}' });
const noOverflow = (pg) => pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

const browser = await chromium.launch();
let server = await startServer({ ATN_LLM_MODE: 'deterministic' });
let stub = null;
try {
  // ------------------------------------------------------------------ Part A: buyer
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('pageerror:', e.message));
  const requests = [];
  ctx.on('request', (r) => requests.push(r.url()));
  const toHost = (host) => requests.filter((u) => { try { return new URL(u).host === host; } catch { return false; } });
  const shot = async (name, target = page, opts = {}) => { if (SHOTS) await target.screenshot({ path: path.join(OUT, name), ...opts }); };
  const c = chat(page);

  console.log(`A. buyer ${origins.buyer} (rule-based router)`);
  await page.goto(`${origins.buyer}/`);
  await c.boot();
  assert(true, 'buyer assistant boots on the site router');
  const manifest = await page.evaluate(() => fetch('agent-manifest.json').then((r) => r.json()));
  assert(manifest.llm_router.mock === true && manifest.llm_router.served_model === 'atn-deterministic-v1', 'manifest says mock: true while the rule-based model serves');
  await page.waitForFunction(() => /rule-based demo model/.test(document.querySelector('#ns-in-use')?.textContent || ''), null, { timeout: 10000 });
  const inUse = await page.textContent('#ns-in-use');
  assert(!/haiku/i.test(inUse), `settings "In use" line names the rule-based model before the first message (${inUse.trim()})`);
  assert(/rule-based demo model \(no LLM, no key\)/.test(await c.badge()), 'badge says "rule-based demo model (no LLM, no key)" and never claims an LLM');
  await page.waitForTimeout(600);
  await shot('01-buyer-hero.png');
  await unstick(page);

  // A1. Consent declined: nothing is fetched from the supplier, and the chat says so.
  await page.locator('#assistant').scrollIntoViewIfNeeded();
  const before = toHost(exporterHost).length;
  await c.send('Source the 500 t of B500C rebar from Aegean Forge and check its CBAM evidence.');
  await c.consentCard().waitFor({ timeout: 30000 });
  const cardText = await c.consentCard().innerText();
  assert(/Aegean Forge/.test(cardText) && cardText.includes(exporterHost), 'consent card names the exporter and its host');
  assert(toHost(exporterHost).length === before, 'nothing was requested from the exporter origin before the visitor answered the card');
  await shot('02-consent-card.png', page.locator('#assistant'));
  await c.consentCard().getByRole('button', { name: 'Decline', exact: true }).click();
  const declined = await c.waitBot(/declined/);
  await c.idle();
  assert(/did not answer/i.test(declined) && /declined/i.test(declined), 'declined consent: the desk reports that the supplier was not contacted');
  assert(toHost(exporterHost).length === before, 'declined consent: still no request to the exporter origin');
  assert(/declined contacting/i.test(await page.locator('#trust-log').innerText()), 'declined consent is written to the trust log');
  assert(await page.locator('#evidence-ledger .ledger-card').count() === 0, 'declined consent: nothing was verified');
  await shot('12-consent-declined.png', page.locator('#assistant'));

  // A2. Same request, this time from the "Try these" chip, consent given: evidence fetched from the exporter and verified in code.
  await page.locator('#try-chips .chip', { hasText: 'Source rebar, verify its CBAM evidence' }).click();
  await c.consentCard().getByRole('button', { name: 'Allow', exact: true }).click();
  const verified = await c.waitBot(/Verdict/);
  await c.idle();
  assert(/verified/i.test(verified), 'exporter evidence verified in code after consent');
  assert(/€14,309\.27/.test(verified) && /€49,848\.88/.test(verified), 'summary sentence gives the CBAM cost with verified data and with default values');
  const card = page.locator('#ns-msgs .atn-result').last();
  assert(/Verified in code/.test(await card.innerText()) && /6 of 6 checks passed/.test(await card.innerText()), 'result card built by code: verdict and 6 of 6 checks');
  const folds = page.locator('#ns-msgs .atn-fold');
  assert(await folds.count() >= 2 && !(await folds.first().evaluate((d) => d.open)), 'reply tables are folded into closed "Details" views');
  await folds.first().locator('summary').click();
  assert(/issuer signature/i.test(await folds.first().innerText()), 'opening "Details" shows the per-check table');
  await folds.first().locator('summary').click();
  assert(/Cycle prevented/.test(await page.locator('#trust-log').innerText()), 'trust log shows the runtime withheld the exporter network\'s call back to the buyer (cycle guard)');
  assert(!/concierge|booking/i.test(await page.locator('body').innerText()), 'no hospitality template wording ("concierge", "booking") is left on the buyer page');
  await page.waitForTimeout(400);
  await shot('03-verified-answer.png', page.locator('#assistant'));

  // A3. Ledger
  await page.locator('#ledger').scrollIntoViewIfNeeded();
  const ledger = await page.locator('#evidence-ledger').innerText();
  assert(/issuer signature/i.test(ledger) && /verifier signature/i.test(ledger), 'ledger lists issuer and verifier signature checks');
  await shot('04-evidence-ledger.png', page.locator('#ledger'));

  // A4. Shortlist is a write: the page asks on a card first. Decline, then confirm.
  await page.locator('#assistant').scrollIntoViewIfNeeded();
  await c.send('Shortlist Aegean Forge for the rebar line.');
  let confirm = page.locator('#ns-msgs .atn-confirm').last();
  await confirm.waitFor({ timeout: 30000 });
  assert(/RFQ-26-114/.test(await confirm.innerText()) && /AF-CBAM-2026Q3-RB-B500C/.test(await confirm.innerText()), 'shortlist confirmation card names the line and the verified evidence');
  await shot('13-shortlist-confirmation.png', page.locator('#assistant'));
  // Replies are awaited by position: the earlier answers also contain the word "shortlist".
  let botsBefore = await c.botCount();
  await confirm.getByRole('button', { name: "Don't shortlist" }).click();
  assert(/not shortlisted/i.test(await c.waitNewBot(/[Ss]hortlist/, botsBefore)), 'declined card: nothing is shortlisted and the desk says so');
  await c.idle();
  assert(!/Shortlisted:/.test(await page.locator('#rfq-rows').innerText()), 'declined card: the RFQ table is unchanged');
  const cards = await page.locator('#ns-msgs .atn-confirm').count();
  await c.send('Shortlist Aegean Forge for the rebar line.');
  await page.waitForFunction((n) => document.querySelectorAll('#ns-msgs .atn-confirm').length > n, cards, { timeout: 30000 });
  confirm = page.locator('#ns-msgs .atn-confirm').last();
  botsBefore = await c.botCount();
  await confirm.getByRole('button', { name: 'Shortlist supplier' }).click();
  assert(/Shortlisted .* for RFQ-26-114/.test(await c.waitNewBot(/Shortlisted /, botsBefore)), 'supplier shortlisted only after the visitor confirmed on the card');
  await c.idle();
  assert(/Shortlisted:/.test(await page.locator('#rfq-rows').innerText()), 'RFQ table shows the shortlisted supplier');

  // A5. Purchase intent is irreversible: the runtime's confirmation path opens the page's dialog.
  await c.send('Issue the purchase intent for RFQ-26-114.');
  const dialog = page.locator('dialog.assistant-review');
  await dialog.waitFor({ timeout: 30000 });
  assert(/RFQ-26-114/.test(await dialog.innerText()) && /sha256:/.test(await dialog.innerText()), 'confirmation dialog shows line, supplier and evidence digest');
  await shot('05-purchase-intent-dialog.png');
  await dialog.getByRole('button', { name: 'Issue the purchase intent' }).click();
  assert(/PI-2026-0001/.test(await c.waitBot(/PI-2026|issued/)), 'purchase intent issued after confirmation');
  await c.idle();

  // A5b. An open question the rule-based model cannot answer: it says what it can do and points
  // to BYOK, and contacts no supplier. The BYOK chip opens the settings at the key field.
  const beforeScope = toHost(exporterHost).length;
  const cardsBefore = await page.locator('#ns-msgs .ns-consent').count();
  const botsBeforeScope = await c.botCount();
  await c.send('What will the steel price be next year?');
  const scope = await c.waitNewBot(/rule-based demo model/, botsBeforeScope);
  await c.idle();
  assert(/Try one of these/.test(scope) && /AI model settings/.test(scope), 'out-of-scope question: the rule-based model lists what it can do and points to BYOK');
  assert(toHost(exporterHost).length === beforeScope && await page.locator('#ns-msgs .ns-consent').count() === cardsBefore, 'out-of-scope question: no supplier contacted, no consent card');
  await page.locator('#try-chips [data-byok]').click();
  assert(await page.evaluate(() => document.querySelector('#agent-app .ns-settings')?.open === true), 'the BYOK chip opens AI model settings');
  await page.evaluate(() => { const d = document.querySelector('#agent-app .ns-settings'); if (d) d.open = false; });

  // A6. EUDR pallets
  await c.send('Get Aegean Forge\'s EUDR evidence for the pallets and tell me if our due diligence statement can be filed.');
  await c.consentCard().getByRole('button', { name: 'Allow', exact: true }).click();
  const eudr = await c.waitBot(/EUDR: country risk/);
  await c.idle();
  assert(/low/i.test(eudr) && /due diligence statement/i.test(eudr), 'EUDR evidence verified and due-diligence readiness reported');

  // A7. Tamper test through the page's own form
  await page.waitForFunction(() => /AF-EUDR/.test(document.querySelector('#ledger')?.innerText || ''), null, { timeout: 60000 });
  await page.locator('#ledger').scrollIntoViewIfNeeded();
  await page.click('#tamper-toggle');
  await page.waitForFunction(() => /armed/i.test(document.querySelector('#tamper-toggle')?.textContent || ''));
  await page.click('#verify-form button[type=submit]');
  await page.waitForFunction(() => /rejected/.test(document.querySelector('#verify-msg')?.textContent || ''));
  assert(/Claim content does not match its digest/.test(await page.locator('#evidence-ledger').innerText()), 'one changed value makes verification fail closed (digest check)');
  await page.waitForTimeout(300);
  await shot('06-tamper-rejected.png', page.locator('#ledger'));

  // A8. Rejected origin: a packet URL on an origin outside allowed_peers is refused before any fetch.
  const foreign = 'https://unlisted-supplier.example/evidence/claim.json';
  await page.fill('#packet-url', foreign);
  await page.click('#verify-form button[type=submit]');
  await page.waitForFunction(() => /not one of this buyer's allowed supplier origins/.test(document.querySelector('#verify-msg')?.textContent || ''));
  assert(/Nothing was fetched/.test(await page.textContent('#verify-msg')), 'rejected origin: the page says the origin is not allowed and nothing was fetched');
  assert(toHost('unlisted-supplier.example').length === 0, 'rejected origin: no request left the browser for that origin');
  assert(/refused/.test(await page.locator('#trust-log').innerText()), 'rejected origin is written to the trust log');
  await shot('14-rejected-origin.png', page.locator('#ledger'));
  await page.locator('#rfq').scrollIntoViewIfNeeded();
  await shot('07-rfq-status.png', page.locator('#rfq'));

  // A9. Spec section 6 guard drills: the unmodified runtime stops each one with a visible error.
  await page.locator('#guards').scrollIntoViewIfNeeded();
  const drills = [
    ['invalid', /failed validation: Agent 'draft_desk' references missing tool 'pricing_agent'/, '15-drill-invalid-network.png', 'invalid network file is rejected before it runs'],
    ['cycle', /already in this request's call chain/, '16-drill-composition-cycle.png', 'composition cycle is detected and stopped'],
    ['budget', /already consulted for this query/, '17-drill-over-budget.png', 'second call to the same peer is stopped by the per-query budget'],
    ['origin', /unlisted-supplier\.example is not in guard_drills's allowed_peers; refusing to contact it/, '18-drill-denied-origin.png', 'origin outside allowed_peers is refused'],
  ];
  for (const [kind, expected, file, label] of drills) {
    await page.click(`button[data-drill="${kind}"]`);
    const row = page.locator(`[data-drill-result="${kind}"].is-stopped, [data-drill-result="${kind}"].is-open`);
    await row.waitFor({ timeout: 30000 });
    const text = await row.innerText();
    assert(/Stopped by the runtime/.test(text) && expected.test(text), `guard drill: ${label}`);
    if (kind === 'invalid') assert(/Model calls made for the peer network\s*0/i.test(text), 'guard drill: no model call was made for the invalid network');
    if (kind === 'origin') assert(toHost('unlisted-supplier.example').length === 0, 'guard drill: no request was sent to the denied origin');
    await page.waitForTimeout(150);
    await shot(file, page.locator('#guards'));
  }
  assert(/Invalid network drill/.test(await page.locator('#trust-log').innerText()), 'drill results are written to the trust log');
  assert(await noOverflow(page), 'no horizontal scroll at 1440 px after all steps');

  // ------------------------------------------------------------------ Part B: exporter
  console.log(`B. exporter ${origins.exporter}`);
  const ex = await ctx.newPage();
  ex.on('pageerror', (e) => console.error('pageerror:', e.message));
  const e = chat(ex);
  await ex.goto(`${origins.exporter}/`);
  await e.boot();
  await ex.waitForSelector('.packet');
  await ex.waitForTimeout(600);
  if (SHOTS) await ex.screenshot({ path: path.join(OUT, '08-exporter-hero.png') });
  await unstick(ex);
  await ex.locator('#evidence').scrollIntoViewIfNeeded();
  if (SHOTS) await ex.locator('#evidence').screenshot({ path: path.join(OUT, '09-exporter-evidence.png') });
  await ex.locator('#assistant').scrollIntoViewIfNeeded();
  // B1. Two agents on the exporter: exporter_desk hands the evidence request to compliance_desk.
  await e.send('Send me the signed CBAM evidence for your B500C rebar.');
  const packet = await e.waitBot(/packet_url/);
  await e.idle();
  assert(packet.includes(`${origins.exporter}/evidence/AF-CBAM-2026Q3-RB-B500C.json`), 'exporter desk returns the packet_url prepared by its compliance desk');
  const agents = await ex.evaluate(() => window.__nsweb.trace.events.filter((v) => v.kind === 'agent' && v.phase === 'start').map((v) => v.agent));
  assert(agents.includes('exporter_desk') && agents.includes('compliance_desk'), `exporter network ran two agents (${[...new Set(agents)].join(' → ')})`);
  // B2. The call in the other direction: exporter -> buyer's shared read.
  await e.send('What is Northgate in Rotterdam currently buying?');
  await e.consentCard().waitFor({ timeout: 30000 });
  assert((await e.consentCard().innerText()).includes(buyerHost), 'exporter\'s consent card names the buyer\'s host');
  await e.consentCard().getByRole('button', { name: 'Allow', exact: true }).click();
  await e.waitBot(/RFQ-26-114/);
  await e.idle();
  assert(true, 'exporter desk reads Northgate\'s open RFQs through the buyer\'s bridge');
  assert(!/concierge|booking/i.test(await ex.locator('body').innerText()), 'no hospitality template wording is left on the exporter page');
  await ex.waitForTimeout(300);
  if (SHOTS) await ex.locator('#assistant').screenshot({ path: path.join(OUT, '10-exporter-asks-buyer.png') });
  await ctx.close();

  // ------------------------------------------------------------------ Part C: phone width
  console.log('C. phone width (390 px)');
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const m = await phone.newPage();
  const mc = chat(m);
  await m.goto(`${origins.buyer}/`);
  await mc.boot();
  assert(await noOverflow(m), 'no horizontal scroll at 390 px on load');
  if (SHOTS) await m.screenshot({ path: path.join(OUT, '11-buyer-mobile.png') });
  await unstick(m);
  await m.locator('#assistant').scrollIntoViewIfNeeded();
  await mc.send('Source the 500 t of B500C rebar from Aegean Forge and check its CBAM evidence.');
  await mc.consentCard().getByRole('button', { name: 'Allow', exact: true }).click();
  await mc.waitBot(/Verdict/);
  await mc.idle();
  assert(await m.locator('#ns-msgs .atn-result').count() === 1 && await m.locator('#ns-msgs .atn-fold').count() >= 2, '390 px: reply is a summary card plus folded details');
  assert(await noOverflow(m), '390 px: no horizontal scroll after the reply, with tables folded');
  await m.locator('#ns-msgs .atn-fold').first().locator('summary').tap();
  assert(await noOverflow(m), '390 px: no horizontal scroll with a details table open (it scrolls inside its own box)');
  await m.locator('#ns-msgs .atn-result').scrollIntoViewIfNeeded();
  if (SHOTS) await m.screenshot({ path: path.join(OUT, '19-mobile-summary-card.png') });
  await m.locator('#guards').scrollIntoViewIfNeeded();
  await m.click('button[data-drill="budget"]');
  await m.locator('[data-drill-result="budget"].is-stopped').waitFor({ timeout: 30000 });
  assert(await noOverflow(m), '390 px: no horizontal scroll with a guard drill result shown');
  await phone.close();

  // ------------------------------------------------------------------ Part D: BYOK
  // The visitor adds their own key. Every request of the run is recorded. The key may appear
  // only in the Authorization header of requests to the router the visitor chose (here the
  // manifest's byok_router). The exporter origin and this site's own router must never see it.
  // The provider is replaced by a stand-in at the network layer, so no real key or call exists.
  console.log('D. BYOK: where the visitor\'s key goes');
  const KEY = 'byok-e2e-fake-key-0000111122223333';
  const byok = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const seen = [];
  byok.on('request', (r) => seen.push({ url: r.url(), method: r.method(), headers: r.headers(), body: r.postData() || '' }));
  const sse = (step) => {
    const base = { id: 'chatcmpl-byok-stub', object: 'chat.completion.chunk', created: 0, model: 'byok-stub-model' };
    const frame = (delta, finish = null) => `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    return [frame({ role: 'assistant' }), step.content ? frame({ content: step.content }) : '',
      ...step.toolCalls.map((tc, index) => frame({ tool_calls: [{ index, id: tc.id, type: 'function', function: tc.function }] })),
      frame({}, step.finishReason), 'data: [DONE]\n\n'].join('');
  };
  await byok.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (/\/models\/?$/.test(req.url())) return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ object: 'list', data: [{ id: 'claude-haiku-5-5' }] }) });
    const body = JSON.parse(req.postData() || '{}');
    return route.fulfill({ status: 200, headers: cors, contentType: 'text/event-stream', body: sse(deterministicStep({ messages: body.messages, tools: body.tools })) });
  });
  const b = await byok.newPage();
  const bc = chat(b);
  await b.goto(`${origins.buyer}/`);
  await bc.boot();
  await b.locator('details.ns-settings > summary').click();
  await b.fill('#ns-key', KEY);
  await Promise.all([b.waitForEvent('load'), b.click('#ns-apply')]);
  await b.waitForFunction(() => /connected/i.test(document.querySelector('#assistant-status')?.textContent || ''));
  const router = await b.evaluate(() => window.__nsweb.engine.top.llm.baseUrl);
  assert(router === 'https://api.anthropic.com/v1', `with a visitor key the chat uses the BYOK router, not the site's (${router})`);
  seen.length = 0;
  await bc.send('Source the 500 t of B500C rebar from Aegean Forge and check its CBAM evidence.');
  await bc.consentCard().getByRole('button', { name: 'Allow', exact: true }).click();
  await bc.waitBot(/Verdict/);
  await bc.idle();
  const hasKey = (r) => r.url.includes(KEY) || r.body.includes(KEY) || Object.entries(r.headers).some(([, v]) => String(v).includes(KEY));
  const hostOf = (r) => new URL(r.url).host;
  const withKey = seen.filter(hasKey);
  const llmCalls = seen.filter((r) => r.method === 'POST' && /\/chat\/completions$/.test(new URL(r.url).pathname));
  const peer = seen.filter((r) => hostOf(r) === exporterHost);
  assert(llmCalls.length >= 5 && llmCalls.every((r) => hostOf(r) === 'api.anthropic.com' && r.headers.authorization === `Bearer ${KEY}`), `all ${llmCalls.length} model calls (buyer's and the exporter network's agents) went to the chosen router with the visitor's key`);
  assert(peer.length >= 3, `the exporter origin was contacted ${peer.length} times (manifest, network, bridge, evidence)`);
  assert(peer.every((r) => !hasKey(r) && !r.headers.authorization), 'the exporter origin never received the key: not in a URL, a header, a cookie or a body');
  assert(withKey.every((r) => hostOf(r) === 'api.anthropic.com' || hostOf(r) === buyerHost), 'no third host received the key');
  // On loopback hosts only, the runtime mirrors the saved setup to a host cookie so it follows
  // local ports (spec section 4, "Reference storage"). That cookie is the only place this
  // page's own origin sees the key; it is never sent as Authorization and never to the router.
  const own = withKey.filter((r) => hostOf(r) === buyerHost);
  assert(own.every((r) => !r.headers.authorization && !r.url.includes(KEY) && !r.body.includes(KEY)), `this site's own origin got the key in no URL, body or Authorization header (loopback cookie mirror on ${own.length} requests)`);
  assert(seen.every((r) => !(hostOf(r) === buyerHost && new URL(r.url).pathname.startsWith('/api/llm/') && r.method === 'POST')), 'the site-paid router was not used while the visitor\'s key was active');
  const peerRouter = await b.evaluate(() => [...new Set(window.__nsweb.trace.events.filter((v) => v.kind === 'model_call' && v.phase === 'start').map((v) => v.routerHost))]);
  assert(peerRouter.length === 1 && peerRouter[0] === 'api.anthropic.com', 'the exporter\'s network could not change the caller\'s router');
  await byok.close();

  // ------------------------------------------------------------------ Part F: negotiation room
  // Discovery from signed A2A agent cards, signed negotiation with three exporter nodes, the
  // landed-cost ranking, the dual-signed purchase intent, its tamper test and the independent
  // auditor on a third origin. Deterministic strategies: no model, no key.
  console.log('Part F: negotiation room');
  const neg = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const n = await neg.newPage();
  const nerr = [];
  n.on('pageerror', (e) => nerr.push(e.message));
  await n.goto(`${origins.buyer}/#negotiate`);
  await unstick(n);
  // Decline first: nothing beyond public agent cards may be contacted.
  const posts = [];
  n.on('request', (r) => { if (r.method() === 'POST' || /\/evidence\//.test(r.url())) posts.push(r.url()); });
  await n.click('#room-run');
  await n.locator('#room-consent [data-c=no]').click();
  await n.waitForFunction(() => /declined/i.test(document.querySelector('#room-status')?.textContent || ''));
  assert(posts.length === 0, 'room: declining the consent card sends no offer and fetches no evidence');
  assert(await n.locator('#room-discovery .disc.is-ok').count() === 3 && await n.locator('#room-discovery .disc.is-bad').count() === 1, 'room: discovery finds 3 exporter nodes with signed agent cards and skips a domain without one');
  // Now through the chat: the agent calls website_negotiate_rfq, the visitor allows on a card.
  const nc = chat(n);
  await nc.boot();
  await nc.send('Find rebar suppliers and negotiate RFQ-26-114.');
  await n.locator('#ns-msgs .atn-confirm').waitFor({ timeout: 30000 });
  assert(/Contact 3 exporter agents/.test(await n.locator('#ns-msgs .atn-confirm').innerText()), 'chat: a consent card names the 3 discovered exporter agents before any offer is sent');
  await shot('28-negotiation-chat-consent.png', n.locator('#assistant'));
  await n.locator('#ns-msgs .atn-confirm button[data-d=confirm]').click();
  const reply = await nc.waitBot(/Best landed cost/, 60000);
  await nc.idle();
  assert(/Aegean Forge at €529\.00\/t, €557\.62\/t landed/.test(reply), 'chat: the reply names the best landed cost (Aegean Forge €529.00/t, €557.62/t landed)');
  assert(await n.locator('.lane').count() === 3, 'room: three negotiation lanes');
  assert(await n.locator('.lane.is-agreed').count() === 2 && await n.locator('.lane.is-nodeal').count() === 1, 'room: two deals and one no-deal (expired evidence left no zone of agreement)');
  assert(await n.locator('.msg-sig').evaluateAll((els) => els.length >= 25 && els.every((e) => e.textContent.startsWith('✓'))), 'room: every message in all three negotiations carries a verified signature');
  assert(/€11\.53\/t cheaper landed/.test(await n.locator('#room-verdict .callout').innerText()), 'room: the lowest price loses to the lowest landed cost (€11.53/t, verified emissions)');
  assert(await n.locator('.lane.is-winner .lane-id b').innerText() === 'Aegean Forge', 'room: the winner lane is highlighted');
  await n.waitForTimeout(400);
  await shot('23-negotiation-room.png', n.locator('#negotiate'));
  // Dual-signed intent.
  await n.locator('#room-intent-btn').click();
  await n.locator('dialog.assistant-review').waitFor();
  assert(/Sign and send this purchase intent/.test(await n.locator('dialog.assistant-review').innerText()), 'intent: a confirmation dialog comes first');
  await n.locator('dialog.assistant-review button[value=yes]').click();
  await n.locator('.intent.is-ok').waitFor({ timeout: 20000 });
  assert(await n.locator('.intent .seal.is-ok').count() === 2, 'intent: carries two valid signatures (buyer and exporter)');
  assert(await n.locator('.intent-checks li.ok').count() === 7, 'intent: all 7 audit checks pass');
  await n.waitForTimeout(900);
  await shot('24-dual-signed-intent.png', n.locator('#room-intent'));
  await n.locator('[data-i=tamper]').click();
  await n.locator('.intent.is-bad').waitFor();
  assert(await n.locator('.intent .seal.is-bad').count() === 2, 'tamper: changing the price by €1 breaks both signatures, visibly');
  assert(/terms match/.test(await n.locator('.intent-checks li.bad').allInnerTexts().then((t) => t.join(' '))), 'tamper: the terms no longer match the accepted offer');
  await n.waitForTimeout(500);
  await shot('25-intent-tamper.png', n.locator('#room-intent'));
  await n.locator('[data-i=restore]').click();
  await n.locator('.intent.is-ok').waitFor();
  assert(/PI-2026-\d{4} signed by Northgate and countersigned by Aegean Forge/.test(await n.locator('#trust-log').innerText()), 'trust log records the dual-signed intent');
  // Independent auditor on a third origin.
  const auditUrl = await n.locator('[data-i=audit]').getAttribute('href');
  assert(auditUrl.startsWith(`${origins.auditor}/#bundle=`), 'the auditor link carries the bundle in the URL fragment (never sent to a server)');
  const au = await neg.newPage();
  au.on('pageerror', (e) => nerr.push(e.message));
  await au.goto(auditUrl);
  await au.locator('#verdict.is-ok').waitFor({ timeout: 20000 });
  assert(/Valid: signed by both parties/.test(await au.locator('#verdict').innerText()), 'auditor (third origin, no keys): valid, signed by both parties');
  assert(await au.locator('#transcript li').count() === 8, 'auditor: shows the 8 signed, chained negotiation messages');
  await au.waitForTimeout(500);
  await shot('26-auditor-verified.png', au, { fullPage: true });
  await au.locator('#tamper').click();
  await au.locator('#verdict.is-bad').waitFor();
  assert(/Rejected: 3 of 7 checks fail/.test(await au.locator('#verdict').innerText()), 'auditor: a €1 edit is rejected (both signatures and the terms check fail)');
  await unstick(au);
  await au.evaluate(() => window.scrollTo(0, document.querySelector('#result').offsetTop - 16));
  await au.waitForTimeout(600);
  await shot('27-auditor-tampered.png', au);
  // Agent probe (same auditor origin): checks a site the way a calling agent would, in the browser.
  await au.goto(`${origins.auditor}/#probe=${encodeURIComponent(`${origins.exporter}/aegean_forge_exporter`)}`);
  await au.locator('#probe-verdict.is-ok').waitFor({ timeout: 20000 });
  assert(/Callable · publisher verified/.test(await au.locator('#probe-verdict').innerText()), 'agent probe: the exporter is callable and its signed card verifies against its own did:web');
  assert(await au.locator('#probe-checks li.bad').count() === 0, 'agent probe: no check fails on the exporter');
  await au.locator('#probe-url').fill(origins.taurus);
  await au.locator('#probe-form button[type=submit]').click();
  await au.locator('#probe-verdict.is-bad').waitFor({ timeout: 20000 });
  assert(/Not callable as a network · publisher verified/.test(await au.locator('#probe-verdict').innerText()), 'agent probe: an A2A-only node is not an Open Agentic Web network, and says so');
  await au.locator('[data-probe]').first().click();
  await au.locator('#probe-verdict.is-ok').waitFor({ timeout: 20000 });
  await au.evaluate(() => window.scrollTo(0, document.querySelector('#probe').offsetTop - 8));
  await au.waitForTimeout(300);
  await shot('29-agent-probe.png', au);
  await au.setViewportSize({ width: 390, height: 844 });
  assert(await noOverflow(au), 'agent probe: no horizontal overflow at 390 px');
  await n.setViewportSize({ width: 390, height: 844 });
  await n.waitForTimeout(200);
  assert(await noOverflow(n), 'room: no horizontal overflow at 390 px');
  assert(nerr.length === 0, `no page errors in the negotiation flow${nerr.length ? `: ${nerr.join('; ')}` : ''}`);
  await neg.close();

  // ------------------------------------------------------------------ Part E: LLM path
  // A local stand-in for the Anthropic Messages API. The site router calls it through the
  // official SDK exactly as it calls the real API (ANTHROPIC_BASE_URL), so this exercises the
  // real adapter, the manifest's mock field, the badge and the fallback, at no cost.
  console.log('E. LLM path: Claude Haiku badge, then a provider failure and the visible fallback');
  let failing = false;
  let stubCalls = 0;
  stub = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    stubCalls += 1;
    if (failing) { res.writeHead(529, { 'Content-Type': 'application/json', 'x-should-retry': 'false' }).end(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'stand-in: overloaded' } })); return; }
    const body = JSON.parse(raw || '{}');
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: 'msg_stub', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: 'I cannot pay invoices here. This site cannot pay, sign contracts or file declarations.' }],
      usage: { input_tokens: 10, output_tokens: 10 },
    }));
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  await server.stop();
  server = await startServer({ ATN_LLM_MODE: 'auto', ANTHROPIC_API_KEY: 'stand-in-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${stub.address().port}`, ATN_ALLOW_KEY_FILE: '0' });
  const live = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const l = await live.newPage();
  const lc = chat(l);
  await l.goto(`${origins.buyer}/`);
  await lc.boot();
  const liveManifest = await l.evaluate(() => fetch('agent-manifest.json').then((r) => r.json()));
  assert(liveManifest.llm_router.mock === false && liveManifest.llm_router.served_model === 'claude-haiku-5-5', 'manifest says mock: false while Claude Haiku serves');
  await l.waitForFunction(() => /Claude Haiku configured/.test(document.querySelector('#agent-app .ns-llmbadge')?.textContent || ''), null, { timeout: 10000 });
  assert(true, 'before the first reply the badge says "Claude Haiku configured · verified on first reply"');
  await unstick(l);
  await l.locator('#assistant').scrollIntoViewIfNeeded();
  await lc.send("Pay the supplier's invoice now.");
  await lc.waitBot(/cannot pay/);
  await lc.idle();
  await l.waitForFunction(() => /Claude Haiku · live LLM/.test(document.querySelector('#agent-app .ns-llmbadge')?.textContent || ''), null, { timeout: 10000 });
  assert(stubCalls === 1, 'the reply came through the Anthropic adapter (one Messages API call)');
  assert(await l.locator('#ns-msgs .atn-notice').count() === 0, 'badge shows "Claude Haiku · live LLM" after a verified reply, with no fallback notice');
  failing = true;
  await lc.send("Pay the supplier's invoice now.");
  await l.locator('#ns-msgs .atn-notice').waitFor({ timeout: 30000 });
  await lc.idle();
  assert(/Claude Haiku did not answer this step/.test(await l.locator('#ns-msgs .atn-notice').innerText()), 'provider failure: the chat shows a notice that the rule-based fallback answered');
  await l.waitForFunction(() => /rule-based fallback/.test(document.querySelector('#agent-app .ns-llmbadge')?.textContent || ''), null, { timeout: 10000 });
  assert(!/live LLM/.test(await lc.badge()), 'provider failure: the badge switches to "rule-based fallback" and no longer claims a live LLM');
  assert(/fallback/.test(await l.locator('#trust-log').innerText()), 'the fallback is written to the trust log');
  await l.waitForTimeout(300);
  if (SHOTS) await l.locator('#assistant').screenshot({ path: path.join(OUT, '20-llm-fallback-visible.png') });
  await live.close();
  console.log('E2E OK');
} finally {
  await browser.close();
  await server.stop();
  stub?.close();
}
