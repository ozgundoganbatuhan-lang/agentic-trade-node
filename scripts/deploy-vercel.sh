#!/usr/bin/env bash
# Deploys the five origins to Vercel (Hobby, free) as five projects. NOT run by the build or the
# tests: run it yourself, once, after `vercel login`. Nothing here needs a paid plan or an AI key.
#
#   ATN_VERCEL_PREFIX=northgate-atn ./scripts/deploy-vercel.sh            # dry run: checks + plan only
#   ATN_VERCEL_PREFIX=northgate-atn ./scripts/deploy-vercel.sh --deploy   # really deploys
#
# Projects: <prefix>-buyer, -exporter, -marmara, -taurus, -auditor  →  https://<project>.vercel.app
# The origins must be known BEFORE the build (did:web ids, signatures, partner URLs depend on them),
# so the script first checks that each https://<project>.vercel.app is free (404) or already ours.
#
# The public build is keyless (ATN_LLM_MODE=deterministic): manifest mock: true, the rule-based
# model answers, nothing can be billed. Visitors may still use their own key (BYOK).
# Each A2A node / signing service reads its Ed25519 private JWK from ATN_SIGNING_KEY_JWK; the
# script sets it from .keys/ with `vercel env add` (production only). Keys are never in a bundle.
set -euo pipefail
cd "$(dirname "$0")/.."

PREFIX="${ATN_VERCEL_PREFIX:?set ATN_VERCEL_PREFIX, e.g. northgate-atn}"
DEPLOY=0; [[ "${1:-}" == "--deploy" ]] && DEPLOY=1
SITES=(buyer exporter marmara taurus auditor)
# macOS ships bash 3.2 (no associative arrays).
key_for() { case "$1" in buyer) echo buyer-signer;; exporter) echo exporter-issuer;; marmara) echo marmara-issuer;; taurus) echo taurus-issuer;; *) echo "";; esac; }

command -v vercel >/dev/null || { echo "Install the CLI first: npm i -g vercel"; exit 1; }
vercel whoami >/dev/null 2>&1 || { echo "Run 'vercel login' first."; exit 1; }

echo "1/5 Checking the five *.vercel.app names"
for s in "${SITES[@]}"; do
  url="https://${PREFIX}-${s}.vercel.app"
  code=$(curl -s -o /dev/null -w '%{http_code}' "$url/" || true)
  if [[ "$code" == "404" ]]; then echo "  free     $url"
  elif curl -s "$url/" | grep -q 'Northgate\|Aegean\|Open Intent Auditor\|Marmara\|Taurus'; then echo "  ours     $url (will be redeployed)"
  else echo "  TAKEN    $url (HTTP $code): choose another ATN_VERCEL_PREFIX"; exit 1; fi
done

echo "2/5 Building for those origins (keyless)"
ATN_LLM_MODE=deterministic \
ATN_BUYER_ORIGIN="https://${PREFIX}-buyer.vercel.app" ATN_EXPORTER_ORIGIN="https://${PREFIX}-exporter.vercel.app" \
ATN_MARMARA_ORIGIN="https://${PREFIX}-marmara.vercel.app" ATN_TAURUS_ORIGIN="https://${PREFIX}-taurus.vercel.app" \
ATN_AUDITOR_ORIGIN="https://${PREFIX}-auditor.vercel.app" node scripts/build.mjs --prod
node --test tests/conformance.test.mjs >/dev/null && echo "  conformance OK on the prod bundle"

if [[ $DEPLOY -eq 0 ]]; then
  echo "Dry run done. Re-run with --deploy to create the projects and deploy. (Then: npm run remote-check)"
  exit 0
fi

echo "3/5 Linking projects and setting signing keys (production env only)"
for s in "${SITES[@]}"; do
  ( cd "dist/$s"
    vercel link --yes --project "${PREFIX}-${s}" >/dev/null
    k="$(key_for "$s")"
    if [[ -n "$k" ]]; then
      vercel env rm ATN_SIGNING_KEY_JWK production --yes >/dev/null 2>&1 || true
      tr -d '\n' < "../../.keys/${k}.private.jwk.json" | vercel env add ATN_SIGNING_KEY_JWK production >/dev/null
    fi
    vercel env rm ATN_LLM_MODE production --yes >/dev/null 2>&1 || true
    printf 'deterministic' | vercel env add ATN_LLM_MODE production >/dev/null )
  echo "  linked ${PREFIX}-${s}"
done

echo "4/5 Deploying"
for s in "${SITES[@]}"; do ( cd "dist/$s" && vercel deploy --prod --yes ) ; done

echo "5/5 Checking the live origins (free, no model calls)"
node scripts/remote-check.mjs
echo "Keep all five projects up until judging ends (rules: through the judging period)."
