// Full browser run of both sites (Playwright; rule-based router, a stand-in BYOK provider and a
// stand-in Anthropic API, so no key is used and nothing is billed). Skips when the
// Playwright browser is not installed. Run `npx playwright install chromium` to enable it.
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hasBrowser = (() => { try { return existsSync(chromium.executablePath()); } catch { return false; } })();

test('browser end-to-end: declined and given consent, cross-origin evidence, verification, shortlist card, dialog, tamper, rejected origin, four guard drills, two-agent exporter, reverse call, 390 px, BYOK key isolation, Haiku badge and visible fallback', { skip: !hasBrowser || process.env.ATN_SKIP_E2E === '1', timeout: 420000 }, () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/screenshots.mjs'), '--no-shots'], { stdio: 'inherit', env: { ...process.env, ATN_LLM_MODE: 'deterministic' } });
});
