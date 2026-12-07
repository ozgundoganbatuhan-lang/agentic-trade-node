#!/usr/bin/env node
// Verify a dual-signed purchase intent bundle from the command line, the same way the auditor
// page does: both signatures against the parties' did:web keys, the signed negotiation behind
// it, and that the intent repeats the accepted offer. Exit code 0 = valid, 1 = rejected.
//   node scripts/verify-intent.mjs PI-2026-0001.intent.json
import { readFile } from 'node:fs/promises';
import { auditIntent } from '../shared/lib/negotiation.js';
import { didKeyResolver } from '../shared/lib/jws.js';

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/verify-intent.mjs <bundle.json>'); process.exit(2); }
const bundle = JSON.parse(await readFile(file, 'utf8'));
const audit = await auditIntent(bundle, didKeyResolver(fetch));
for (const c of audit.checks) console.log(`${c.ok ? '✓' : '✗'} ${c.id.padEnd(18)} ${c.detail}`);
console.log(audit.ok ? `\nVALID: ${audit.payload.id} carries both parties' signatures.` : '\nREJECTED.');
process.exit(audit.ok ? 0 : 1);
