#!/usr/bin/env node
// Probe any Open Agentic Web site before calling it (the same checks as the auditor page's
// "Probe any agentic site" panel). Reads only public files; free; no key.
//
//   node scripts/probe.mjs https://their-site.example [--origin https://your-site.example] [--json]
//
// Exit code 0 when the site is callable by another agentic site, 1 otherwise.
import { probeSite } from '../shared/lib/probe.js';
import { parseHocon } from '../vendor/agentify-website/runtime/hocon.js';
import { AgentNetwork, validateNetwork } from '../vendor/agentify-website/runtime/kernel.js';

const argv = process.argv.slice(2);
const url = argv.find((a) => !a.startsWith('--') && argv[argv.indexOf(a) - 1] !== '--origin');
if (!url) { console.error('Usage: node scripts/probe.mjs <site or network URL> [--origin <your origin>] [--json]'); process.exit(2); }
const i = argv.indexOf('--origin');
const callerOrigin = i >= 0 ? argv[i + 1] : 'https://caller.example';
const report = await probeSite(url, { callerOrigin, runtime: { parseHocon, AgentNetwork, validateNetwork } });
if (argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
else {
  const mark = { pass: '✓', warn: '!', fail: '✗', info: '·' };
  console.log(`Probe of ${report.origin}${report.network ? ` (network ${report.network})` : ''}`);
  for (const c of report.checks) console.log(`  ${mark[c.level]} ${c.id.padEnd(15)} ${c.detail}`);
  console.log(report.summary);
}
process.exit(report.callable ? 0 : 1);
