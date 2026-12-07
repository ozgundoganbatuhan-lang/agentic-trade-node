# Agentic Trade Node

**Trade agents that verify instead of trust.** An EU steel buyer's agent finds exporter agents on the open web, checks
their signed carbon (CBAM) evidence in code, negotiates with all of them in signed messages and brings back a purchase
intent both sides sign. A model may phrase; code decides.

Built for the [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/) on the
[Worldwide Agentic Web MVP spec, profile 0.3](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md).
Five origins: a buyer, a two-agent exporter, two more exporter nodes and a keyless auditor. All companies, prices and
keys are fictional. MIT licence.

![Negotiation room](docs/screenshots/23-negotiation-room.png)

## Why it matters

Since 1 January 2026 an EU importer pays CBAM certificates on every tonne of steel, aluminium, cement, fertiliser and
hydrogen, at **EU default values plus a mark-up** (10 % in 2026, rising to 30 % from 2028) unless the producer proves
better. That evidence moves today as PDFs in email: nobody can tell whether a number was changed. On our demo line,
500 t of rebar, the difference between verified data and defaults is **€35,539** of certificates. So the cheapest offer
is not always the cheapest deal, and an agent that cannot verify evidence cannot buy well.

## Try it in 60 seconds (no key, no install)

Live: **https://northgate-atn-buyer.vercel.app/** (locally: `npm install && npm start` → `http://127.0.0.1:8080/`).

1. **Start here → Discover suppliers and negotiate.** 3 of 4 candidate domains show a **signed A2A agent card**.
   **Allow** → three lanes of signed, hash-chained offers. **Aegean Forge €529.00/t, landed €557.62/t** beats Taurus'
   lower price (€516.00/t, landed €569.15/t); Marmara's evidence is expired: **no deal**.
2. **Issue the dual-signed purchase intent** → two green seals → **Verify in the independent auditor ↗** (third origin,
   no keys): **"Valid: signed by both parties"**. **Tamper: price −€1** → rejected.
3. **Ask the desk** → chip **Source rebar, verify its CBAM evidence** → a consent card names the exporter's domain;
   nothing is sent before **Allow**. Then a card built by code: **"✓ Verified in code · AF-CBAM-2026Q3-RB-B500C · 6 of 6
   checks passed"**, CBAM **€14,309.27** vs **€49,848.88** on EU defaults.
4. **Evidence ledger → Arm tamper test → Verify** → **rejected · tamper test**, `✗ digest`, back to EU defaults.
5. **Guard drills** → four red **"Stopped by the runtime"** rows (invalid network, composition cycle, over-budget call,
   denied origin).
6. On the auditor page, **Agent probe**: paste any agentic site, yours too.

The public site's chat runs a labelled **rule-based demo model** (no LLM, no key). The chips show what it understands;
anything else gets a list of what it can do. **⚙ Use your own key (BYOK)** opens the settings for a real LLM; the key
goes only to the router you choose, never to a supplier site.

## Proof

| Claim | Evidence |
| --- | --- |
| 87 automated tests, no key, nothing billed | `npm test` (node:test + one Playwright run of all five origins, 91 browser assertions) |
| Spec conformance | the official `build_network.mjs --check` validator and `check_partner.mjs` pass on both networks; runtime copied unchanged (SHA-256 equal to upstream c670081) |
| Negotiation is safe by construction | a 300-pair strategy sweep: no agreement ever outside either side's walk-away price |
| Tampering fails closed | every tamper case (evidence digest, a signature removed, a message reordered or edited, a foreign key, the intent's price) is a test |
| Sessions cannot be replayed late | nonce + 15-minute expiry checked by the signing service, every node and the auditor (`tests/a2a-node.test.mjs`) |
| Live LLM path works | Claude Haiku (`claude-haiku-5-5`), measured locally on 4 Dec 2026: median 1.5 s per call, 4 model calls on the buyer's critical path (was 10) |
| Regulatory figures are sourced | every constant in `shared/lib/constants.js` has a labelled source; `tests/sources.test.mjs` checks the list |

## How it works

* **Discover.** The buyer reads candidate domains from its seed list and, if you tick it, from the challenge's
  [official list of agentic websites](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/agentic_websites.md).
  A domain counts only if `/.well-known/agent-card.json` is an A2A 1.0 card **signed** (JCS + detached JWS) by the key in
  the same host's `did:web` document and offers `rfq-negotiation` for the CN code.
* **Consent.** Nothing beyond public cards is fetched until the visitor allows contact with the named hosts.
* **Evidence.** Each exporter's CBAM packet is checked in code: canonical-JSON SHA-256 digest, the issuer's Ed25519
  signature against its `did:web` key, a second signature from a verifier key the buyer pins, origin binding and
  validity. Verified emissions set the buyer's private walk-away price: landed ceiling (€590/t) minus CBAM per tonne.
* **Negotiate.** Three parallel sessions over A2A `SendMessage`. Every message is an Ed25519 compact JWS naming the hash
  of the previous one, under a protocol state machine (4 offers a side, no walking back, an acceptance repeats the
  last offer exactly). Prices come from deterministic concession curves (Faratin, Sierra & Jennings 1998). No model is
  involved.
* **Sign.** The buyer's signing service signs the purchase intent only if the transcript verifies and the price is
  within the mandate; the winning exporter's node countersigns only its own accepted terms. The keyless auditor on a
  third origin re-checks everything from the parties' public `did.json` files.
* **Chat (MVP 0.3 flow).** Each site publishes a Neuro SAN network built with the official script. After consent, the
  exporter's network runs in the buyer's browser on the buyer's router and returns a `packet_url`; the buyer's
  `compliance_analyst` verifies it with the code above. Each site has its own router (spec §4): Claude Haiku with a
  server key, the labelled rule-based model without one, or the visitor's own key.
* **Agent probe.** `shared/lib/probe.js` (auditor page `#probe`, `node scripts/probe.mjs <url>`) checks any agentic site
  the way a calling agent would: CORS-readable manifest and network, the unmodified runtime's validator, peer policy,
  and whether its agent card is signed by its own domain.

## Run and test

```bash
npm install
npm start          # buyer http://127.0.0.1:8080/, exporter http://localhost:8081/, nodes :8082 :8083, auditor :8090
npm test           # 87 tests; the browser run needs `npx playwright install chromium`
```

Two host names give two real origins, so consent cards, CORS and the action bridge are exercised for real.
`ATN_LLM_MODE=deterministic npm start` forces the rule-based model; with `ANTHROPIC_API_KEY` set, the router calls
Claude Haiku and the badge says so.

## Honest limits

* All companies, installations, emissions figures, offers and the verifier are **fictional**; CBAM/EUDR figures come
  from published EU data but are indicative, not legal or customs advice. The 2026-Q4 certificate price is not
  published yet; the latest official quarter is used and labelled *proxy*.
* **Every key is generated by this repository's build**, so the second evidence signature shows the mechanism (a
  verifier key the buyer pins), not an independent attestation. The exporters' strategies are in this repository too.
* Our exporter nodes are not on the official list of agentic websites yet, so with the list ticked the round still
  finds its three nodes through the seed list; listed sites without a signed `rfq-negotiation` card are skipped.
* The nonce memory of the nodes and the signing service is per instance; on a serverless host a cold start forgets it,
  and the 15-minute expiry is then the bound on a replay.
* The public sites run the rule-based model; it only handles this demo's requests. The Claude Haiku figures come from
  local runs. Router rate limits are in memory; the real spend ceiling is the limit on the API key's workspace.
* The functions were tested in-process and through the local five-origin server; `npm run remote-check` is the first
  thing to run after a deploy.
* The runtime runs `write` actions without asking; the shortlist confirmation card is this site's own code.
* The agent probe checks what a caller can see from public files; it cannot tell whether a site's actions behave.

## Details

[docs/DETAILS.md](docs/DETAILS.md) has the full protocol, the LLM modes and code-routed steps, the test list, the spec
conformance table, the code layout, the live-LLM measurements, the data sources and the deploy (five free Vercel
projects, keyless: `ATN_VERCEL_PREFIX=northgate-atn npm run deploy:vercel -- --deploy`, then `npm run remote-check`).
`shared/lib/README.md` documents the evidence library with a tested example. The demo video script is
[docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md).

The browser runtime and validator in `vendor/agentify-website` are the official ones, unchanged (Apache-2.0, see
`NOTICE`).
