#!/usr/bin/env node
// Live check of the LLM path: runs the buyer flow and the exporter flows in a real browser
// against the real Anthropic API (claude-haiku-5-5) and prints each model call's latency.
//
//   THIS COSTS MONEY. It needs ANTHROPIC_API_KEY (or ~/.config/anthropic/key) and is never
//   run by `npm test`. One pass is about 11 model calls (the hops that code decides are answered
//   by the router's code route and are not model calls; ATN_CODE_ROUTE=0 turns that off). The router stops calling the API once
//   ATN_MAX_LIVE_CALLS calls are in the log (default here: 16), and answers the rest with the
//   rule-based fallback, which this script reports as a failure of the live path.
//
//   node scripts/live-check.mjs [--log <file.jsonl>] [--max <calls>] [--shots] [--only buyer|evidence|reverse]
//
// What decides pass or fail is code, not the model's wording: the evidence ledger must show
// the packet as verified with the known figures, and the trace must show real tool calls.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const LOG = path.resolve(arg('--log', path.join(os.tmpdir(), `atn-live-${Date.now()}.jsonl`)));
const MAX = arg('--max', '16');
const SHOTS = process.argv.includes('--shots');
const ONLY = arg('--only', '');
const runs = (part) => !ONLY || ONLY === part;
const origins = JSON.parse(await readFile(path.join(ROOT, 'dist/origins.json'), 'utf8'));
const used = () => (existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').filter((l) => l.includes('"route":"anthropic"')).length : 0);

const server = spawn(process.execPath, [path.join(ROOT, 'server/dev.mjs')], { env: { ...process.env, ATN_LLM_MODE: 'auto', ATN_CALL_LOG: LOG, ATN_MAX_LIVE_CALLS: MAX }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve, reject) => {
  let buf = '';
  server.stdout.on('data', (d) => { buf += d; process.stdout.write(d); if (buf.includes('LLM router')) resolve(); });
  server.once('exit', (c) => reject(new Error(`server exited ${c}`)));
  setTimeout(() => reject(new Error('server did not start')), 8000);
});

const results = [];
const check = (ok, msg) => { results.push({ ok: !!ok, msg }); console.log(`  ${ok ? '✓' : '✗'} ${msg}`); };
const BOT = '#ns-msgs .ns-msg.bot:not(.atn-card):not(.ns-consent):not(.ns-turn-status)';
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const open = async (url) => {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('pageerror:', e.message));
    await page.goto(url);
    await page.waitForFunction(() => /connected/i.test(document.querySelector('#assistant-status')?.textContent || ''));
    await page.addStyleTag({ content: '.topbar{position:static!important}' });
    return page;
  };
  /** Send one message, answer consent cards with Allow, wait for the turn to end. */
  const turn = async (page, text, { confirm } = {}) => {
    const before = await page.locator(BOT).count();
    await page.fill('#ns-input', text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const started = Date.now();
    for (;;) {
      const allow = page.locator('#ns-msgs .ns-consent button[data-d="allow"]');
      if (await allow.count()) await allow.first().click();
      if (confirm) { const b = page.locator('#ns-msgs .atn-confirm button[data-d="confirm"]'); if (await b.count()) await b.first().click(); }
      const done = await page.evaluate(([sel, n]) => !document.querySelector('#ns-msgs .ns-turn-status') && document.querySelectorAll(sel).length > n, [BOT, before]);
      if (done) break;
      if (Date.now() - started > 150000) throw new Error(`turn timed out: ${text}`);
      await page.waitForTimeout(250);
    }
    const answer = await page.evaluate((sel) => { const m = [...document.querySelectorAll(sel)]; return m[m.length - 1]?.innerText || ''; }, BOT);
    const trace = await page.evaluate(() => window.__nsweb.trace.events);
    return { answer, seconds: (Date.now() - started) / 1000, trace };
  };
  const toolsOf = (trace, from) => trace.slice(from).filter((e) => e.kind === 'tool' && e.phase === 'end').map((e) => `${e.tool}${e.status === 'error' ? ' (error)' : ''}`);
  const stepsOf = (trace, from) => trace.slice(from).filter((e) => e.kind === 'model_call' && e.phase === 'end').map((e) => e.respModel);
  const modelsOf = (trace, from) => [...new Set(trace.slice(from).filter((e) => e.kind === 'model_call' && e.phase === 'end').map((e) => e.respModel))];

  if (runs('buyer')) {
  console.log(`\nbuyer ${origins.buyer}`);
  const buyer = await open(`${origins.buyer}/`);
  const manifest = await buyer.evaluate(() => fetch('agent-manifest.json').then((r) => r.json()));
  check(manifest.llm_router.mock === false, 'manifest llm_router.mock is false in live mode');
  await buyer.locator('#assistant').scrollIntoViewIfNeeded();
  const r1 = await turn(buyer, 'Source the 500 t of B500C rebar from Aegean Forge and check its CBAM evidence.');
  console.log(`    ${r1.seconds.toFixed(1)} s · tools: ${toolsOf(r1.trace, 0).join(' → ')}`);
  console.log(`    answer: ${r1.answer.replace(/\s+/g, ' ').slice(0, 420)}`);
  const ledger = await buyer.locator('#evidence-ledger').innerText();
  check(/AF-CBAM-2026Q3-RB-B500C/.test(ledger) && /verified/.test(ledger) && /€14,309\.27/.test(ledger), 'buyer flow: the ledger (code) shows the packet verified with CBAM cost €14,309.27');
  check(toolsOf(r1.trace, 0).some((t) => t === 'website_verify_evidence') && toolsOf(r1.trace, 0).some((t) => t === 'website_get_evidence_packet'), 'buyer flow: the model called the evidence tool on the exporter network and the verify tool on the buyer network');
  const steps1 = stepsOf(r1.trace, 0);
  const haiku1 = steps1.filter((m) => /^claude-haiku/.test(m)).length;
  const code1 = steps1.filter((m) => m === 'atn-code-route-v1').length;
  console.log(`    steps: ${steps1.length} (${haiku1} Claude Haiku, ${code1} code-routed) · ${steps1.map((m) => (/^claude-haiku/.test(m) ? 'H' : m === 'atn-code-route-v1' ? 'c' : '?')).join(' ')}`);
  check(haiku1 + code1 === steps1.length && haiku1 >= 3, `buyer flow: every step was answered by Claude Haiku or by a labelled code route, none by a fallback (${modelsOf(r1.trace, 0).join(', ')})`);
  check(steps1[0] && /^claude-haiku/.test(steps1[0]) && /^claude-haiku/.test(steps1[steps1.length - 1]), 'buyer flow: the visitor\'s request was read by Claude Haiku and the final answer was written by Claude Haiku');
  check(/14,309/.test(r1.answer) && /verified/i.test(r1.answer), 'buyer flow: the reply reports the verdict and the verified cost');
  const badge = await buyer.locator('#agent-app .ns-llmbadge').innerText();
  check(/Claude Haiku · live LLM/.test(badge), `badge reads "${badge}"`);
  check(await buyer.locator('#ns-msgs .atn-notice').count() === 0, 'no fallback notice in the buyer flow');
  if (SHOTS) await buyer.locator('#assistant').screenshot({ path: path.join(ROOT, 'docs/screenshots/21-claude-haiku-badge.png') });
  }

  console.log(`\nexporter ${origins.exporter}`);
  const exporter = await open(`${origins.exporter}/`);
  await exporter.locator('#assistant').scrollIntoViewIfNeeded();
  let mark = 0;
  if (runs('evidence')) {
  const r2 = await turn(exporter, 'Send me the signed CBAM evidence for your B500C rebar.');
  console.log(`    ${r2.seconds.toFixed(1)} s · tools: ${toolsOf(r2.trace, mark).join(' → ')}`);
  console.log(`    answer: ${r2.answer.replace(/\s+/g, ' ').slice(0, 300)}`);
  check(r2.answer.includes(`${origins.exporter}/evidence/AF-CBAM-2026Q3-RB-B500C.json`), 'exporter flow: the reply gives the exact packet_url');
  check(toolsOf(r2.trace, mark).includes('compliance_desk') && toolsOf(r2.trace, mark).includes('website_get_evidence_packet'), 'exporter flow: exporter_desk used compliance_desk, which used the evidence tool');
  mark = r2.trace.length;
  }
  if (runs('reverse')) {
  const r3 = await turn(exporter, 'What is Northgate in Rotterdam currently buying?');
  console.log(`    ${r3.seconds.toFixed(1)} s · tools: ${toolsOf(r3.trace, mark).join(' → ')}`);
  console.log(`    answer: ${r3.answer.replace(/\s+/g, ' ').slice(0, 300)}`);
  check(/RFQ-26-114/.test(r3.answer) || /RFQ-26-114/.test(await exporter.locator('#ns-msgs').evaluate((n) => n.textContent)), 'reverse flow: the exporter desk reports Northgate\'s open RFQ lines');
  check(toolsOf(r3.trace, mark).includes('website_get_open_rfqs'), 'reverse flow: the buyer network read its RFQs through the bridge');
  check(/Claude Haiku · live LLM/.test(await exporter.locator('#agent-app .ns-llmbadge').innerText()), 'exporter badge reads "Claude Haiku · live LLM"');
  if (SHOTS) await exporter.locator('#assistant').screenshot({ path: path.join(ROOT, 'docs/screenshots/22-claude-haiku-exporter.png') });
  }
} catch (error) {
  check(false, `run aborted: ${error.message}`);
} finally {
  await browser.close();
  server.kill();
}

const lines = existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const done = lines.filter((l) => l.route === 'anthropic-done');
const errors = lines.filter((l) => l.route === 'error');
const ms = done.map((l) => l.ms).sort((a, b) => a - b);
const pct = (p) => (ms.length ? ms[Math.min(ms.length - 1, Math.floor(p * ms.length))] : 0);
const sum = (k) => done.reduce((n, l) => n + (l.usage?.[k] || 0), 0);
console.log(`\nLive calls in ${LOG}: ${used()} started, ${done.length} answered, ${errors.length} errors · code-routed steps (no model call): ${lines.filter((l) => l.route === 'code').length}`);
if (ms.length) console.log(`Latency per model call: min ${ms[0]} ms · median ${pct(0.5)} ms · p90 ${pct(0.9)} ms · max ${ms[ms.length - 1]} ms`);
console.log(`Tokens: ${sum('input_tokens')} in, ${sum('output_tokens')} out · tool-call steps ${done.filter((l) => l.called !== 'answer').length} of ${done.length}`);
for (const e of errors) console.log(`  error ${e.status || ''}: ${e.error}`);
const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `LIVE CHECK FAILED (${failed.length} of ${results.length})` : `LIVE CHECK OK (${results.length} checks)`);
process.exit(failed.length ? 1 : 0);
