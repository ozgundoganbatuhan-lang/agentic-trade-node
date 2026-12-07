# Agentic Trade Node: details

The judge-facing summary is the [README](../README.md). This page keeps the full description: the negotiation
protocol, the agent probe, the LLM modes, the tests, spec conformance, the code layout, the live-LLM measurements, the
data sources and the deploy.

## The MVP 0.3 flow, step by step

1. The buyer asks its desk: *"Source the 500 t of B500C rebar from Aegean Forge and check its CBAM evidence."*
2. The buyer's runtime shows a **consent card** naming the exporter's origin and the exact request. Nothing is sent before *Allow*.
3. The exporter's **published network is loaded into the buyer's browser** and runs on the buyer's router. Its only
   tools are the reads the exporter's **action bridge** shares (they run in a hidden frame on the exporter's own origin).
   It returns a `packet_url` to a signed evidence file.
4. The buyer's second agent, `compliance_analyst`, calls the site action `verify_evidence`. **Deterministic code** fetches
   the packet from the exporter's origin, recomputes the SHA-256 digest of the canonical claim, verifies the issuer's
   **Ed25519** signature against the key in the exporter's **`did:web`** document, verifies a second signature from a
   verifier key on the buyer's **pinned trust list** (in this demo we generate that key ourselves), checks origin binding
   and validity. Then it prices CBAM with the verified value vs the default (or checks EUDR due-diligence readiness:
   country risk, polygons, cut-off date, legality, covered quantity).
5. Shortlisting is a `write`: the page asks on a **confirmation card** in the chat before it changes anything. The
   conditional **purchase intent** is `irreversible` and opens a confirmation dialog with the evidence digest. Change
   one number in the packet (*Arm tamper test*) and verification **fails closed**.
6. In this flow each site's peer URL is configured in its network file and `allowed_peers` (the MVP 0.3 way). The
   exporter's desk can also ask the buyer's network what it is sourcing, through the buyer's shared `get_open_rfqs` read.
7. Discovery of suppliers that were *not* configured happens in the Negotiation room, below.

## Partner rules and the official validator

Both network files keep the template's `partner_rules` **word for word** (only `website_<read_action>` is replaced, as
the template asks), so `build_network.mjs` and `check_partner.mjs` compare them without a warning. The trade-specific
rules (ask only for RFQ lines or the evidence packet, never put prices or internal notes in a request) are a separate
string, `trade_rules`, placed after `{partner_rules}` and stated as stricter where the two differ.
`tests/conformance.test.mjs` checks both.

## Negotiation room: discovery, signed negotiation, a purchase intent both sides sign

![Negotiation room](docs/screenshots/23-negotiation-room.png)

An extension next to the MVP 0.3 flow above (that flow is unchanged). It answers the question the first demo leaves
open: *how does a buyer's agent find suppliers it was not configured with, and agree a price in a way anyone can check
later?*

1. **Discover.** The buyer starts from a list of candidate domains (`/discovery/seeds.json`, as from a trade-fair list)
   and, if the visitor ticks it, every site on the challenge's
   [official list of agentic websites](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/agentic_websites.md)
   (`shared/lib/registry.js`). Both are only leads.
   For each it fetches `/.well-known/agent-card.json` (A2A 1.0 Agent Card) and keeps only cards that (a) are **signed**
   (A2A 1.0 section 8.4: JCS / RFC 8785 + detached JWS) by the key in the same host's `/.well-known/did.json`, (b) offer
   the `rfq-negotiation` skill for `cn:72142000` over JSON-RPC on their own origin. 3 of 4 pass; the auditor's domain
   has no card and is skipped, visibly. A listed site that has no signed card is skipped the same way.
2. **Consent.** Nothing beyond those public cards is fetched until the visitor allows contacting the named hosts (card
   in the room or in the chat). A decline sends nothing (browser test and `tests/sourcing.test.mjs`).
3. **Evidence.** Each exporter's signed CBAM packet is verified with the existing code. Its CBAM cost per tonne sets
   the buyer's **private walk-away price** for that exporter: `landed ceiling (€590/t) − CBAM €/t`, capped by the
   mandate (€575/t). Marmara's declaration expired on 30 Sep 2026, so EU default values apply (€99.70/t) and its
   walk-away drops to €490.30/t.
4. **Negotiate.** Three sessions run in parallel over **A2A 1.0 JSON-RPC `SendMessage`** to each exporter's `/a2a`.
   Every message is an **Ed25519 compact JWS** (`alg EdDSA`, `kid` = `did:web:…#key-1`) whose payload names the SHA-256
   of the previous message, so a session is a hash chain both parties signed. The call for proposals carries a 128-bit
   **nonce** and an **expiry** 15 minutes ahead: the signing service never opens two sessions with one nonce, both
   nodes refuse a session after its expiry, an exporter countersigns at most one intent per session, and every party
   (the auditor too) rejects a message dated after the expiry. A protocol state machine
   (`cfp → offer → counter… → accept | reject | withdraw`, 4 offers a side, no walking back an offer, an acceptance
   must repeat the other side's last offer exactly) is checked by every party on every message. Prices come from
   **time-dependent concession curves** (Faratin, Sierra & Jennings 1998): the buyer Boulware (β 0.7), Aegean linear,
   Marmara Boulware (β 0.5), Taurus Conceder (β 1.4). Each side's reservation price is private: the exporters' live
   only in their server functions; the buyer's in its page.
5. **Rank by landed cost.** Taurus agrees the lowest price (€516.00/t) but Aegean's verified emissions make it
   **€11.53/t cheaper landed** (€557.62 vs €569.15; €5,765 on 500 t). Marmara opened lowest (€539/t) and ends with no deal.
6. **Purchase intent, two signatures.** After a confirmation dialog, the buyer's **signing service** signs a
   conditional purchase intent (general JWS JSON, RFC 7515 §7.2.1), the winning exporter's node **countersigns** it,
   and the page audits the bundle `{intent, transcript}`. *Tamper test* changes the price by €1: both signatures and
   the terms check fail, in red. **Verify in the independent auditor ↗** opens `localhost:8090`, a static page on a
   third origin with no keys and no server, which fetches both parties' `did.json` and re-checks everything; the
   bundle travels in the URL fragment, which browsers never send to a server. `node scripts/verify-intent.mjs <file>`
   does the same from the command line, and any JOSE library can verify the signatures (`tests/jws.test.mjs` checks
   them with `node:crypto` directly).

Who may sign what is enforced in code, not by the page: the buyer's signing service (`/api/negotiation/sign`, same
origin only) re-verifies the whole transcript and refuses a price above the mandate, a protocol violation or an
intent that differs from the accepted offer; an exporter node refuses to countersign anything but its own accepted
terms bound to the same transcript head. Nodes are stateless: each request carries the signed transcript.

**No model is involved and no key is needed.** An optional phrasing layer (`shared/lib/phrasing.js`) may reword the
exporter's courtesy note (an A2A text part that is not signed) when `ATN_PHRASING=llm` and a key are set; its text is
dropped unless every amount in it matches the signed figures, and replies are cached by prompt hash
(`ATN_PHRASING_CACHE=<file>` keeps them on disk, so a repeated message is never paid for twice). It is off by
default and tested only with a mocked client.

| Origin (local) | Role |
| --- | --- |
| `127.0.0.1:8080` | Northgate (buyer): room, `discovery/seeds.json`, `did.json`, signing service |
| `localhost:8081` | Aegean Forge (existing exporter site) + its A2A node `/a2a` |
| `localhost:8082` | Marmara Bar & Wire (fictional exporter node; its evidence is expired on purpose) |
| `localhost:8083` | Taurus Rebar Works (fictional exporter node; verified, higher emissions) |
| `localhost:8090` | Open Intent Auditor (static, no keys) |

Protocol status checked on 5 Dec 2026: A2A 1.0 is the current release (agent card at `/.well-known/agent-card.json`,
`supportedInterfaces`, JSON-RPC method `SendMessage`, `ROLE_USER`/`ROLE_AGENT`, card `signatures` over JCS); nodes
also accept the 0.3 method name `message/send`. The negotiation runs as an A2A extension (`capabilities.extensions`,
`urn:x-atn:a2a-extension:atn-negotiation/v1`). The intent plays the role of AP2's merchant- and user-signed cart
mandate, for B2B terms instead of payment. Rebar offers are fictional and only anchored to published Turkish export
prices ($580 to $590/t FOB, late June 2026, SteelOrbis citing the Turkish Steel Exporters' Association).

## Agent probe: check any agentic site before you call it

![Agent probe](docs/screenshots/29-agent-probe.png)

A calling agent should not run a stranger's network on trust. The auditor page (https://northgate-atn-auditor.vercel.app/#probe; locally `http://localhost:8090/#probe`) and
`node scripts/probe.mjs <url>` read only a site's public files, the way a caller's browser does, and report:

| Check | Fails when |
| --- | --- |
| `agent-manifest.json` | missing, not CORS-readable, or names no network / front agent |
| network file | not CORS-readable, does not parse, or **the unmodified runtime's own validator rejects it** (every caller would refuse it) |
| peer policy, router | warns on an open peer policy or no declared router |
| `did:web`, A2A agent card | the card is signed but no signature verifies against a key in **the same host's** `did.json` (a card copied to another host, or edited after signing) |

`shared/lib/probe.js` is dependency-free and runs the same in the browser and in Node; `tests/probe.test.mjs` covers
each failure. On 5 December 2026 we ran it on a public third-party agentic site (GitHub Pages): it reported a network
the runtime refuses to run (`references missing tool 'site_action:…'`), and the challenge's own `check_partner.mjs`
reports the same error. Our own five origins all pass, and since this release the buyer's card is signed too.

## Run it (one command)

Requires Node.js 22+.

```bash
npm install
npm start
```

Open **http://127.0.0.1:8080/** (buyer) and **http://localhost:8081/** (exporter). Two host names = two origins, so
consent cards, CORS and the bridge are exercised for real.

**LLM.** Each site has its own router at `/api/llm/v1` (spec §4 "Default inference"). What it serves depends on the mode,
and the page and the manifest say which:

| Mode | When | Who answers | Chat badge | Manifest `llm_router.mock` |
| --- | --- | --- | --- | --- |
| Live | a server-side key is found (`ANTHROPIC_API_KEY`, or locally `~/.config/anthropic/key`) | **`claude-haiku-5-5`** through the official `@anthropic-ai/sdk`, paid by the site; hops that leave the model nothing to decide are answered by code (see below) | `● Claude Haiku · live LLM`, or `● Claude Haiku · live LLM + code-routed steps` when the turn had such hops | `false` |
| Rule-based | no key, or `ATN_LLM_MODE=deterministic` | a **rule-based model**: fixed rules over tool results, no LLM | `● rule-based demo model (no LLM, no key)` | `true` |
| Fallback | live mode, but the provider call failed or the call cap was reached | the rule-based model, for that step only | `● rule-based fallback · Claude Haiku did not answer`, plus a notice in the chat and a line in the trust log | `false` (the site is still configured for the LLM) |

The rule-based model exists so that the demo's flows can be tried without a key. It only handles this demo's requests
(source and verify, shortlist, purchase intent, catalog, evidence, open RFQs); it cannot answer open-ended questions.
It never presents itself as an LLM: a fallback answer carries its own model id (`atn-deterministic-v1-fallback`).
Visitors can also bring their own key (BYOK router: `https://api.anthropic.com/v1`); it never reaches the site router
or the peer site (see the BYOK test below).

**Code-routed steps in live mode.** A model call is only worth its 1 to 3 seconds when there is something to decide.
Three kinds of hop have nothing to decide, so in live mode the router answers them in code, in about a millisecond,
under their own model id `atn-code-route-v1` (`codeRouteStep` in `server/router/deterministic.mjs`):

* an **internal agent's single tool call**: the exporter's compliance desk calling `website_get_evidence_packet` with
  the product id named in its request, and the buyer's compliance analyst calling `website_verify_evidence` with the
  `packet_url` in its request;
* the **write-up of that tool result**, which only repeats values that code produced;
* the exporter desk's **relay** of its compliance desk's answer, which its instructions say to pass on unchanged.

Claude Haiku still reads everything a visitor or a peer site asks a front desk, decides which agent or partner to
involve and what to ask it, and writes every answer the visitor sees. The route is conservative: no product or two
products named, no `packet_url`, a refused, failed or cancelled tool call, or a second call in the same turn all go to
the model. A code-routed step is never shown as an LLM answer: it has its own model id in the trace, the badge says
`+ code-routed steps`, and its tooltip gives the count for the turn. `ATN_CODE_ROUTE=0` sends every step to the model
again.

```bash
ATN_LLM_MODE=deterministic npm start   # rule-based model, no key used
ATN_LLM_MODE=anthropic npm start       # Claude Haiku only: an API error is shown, with no fallback
ATN_CODE_ROUTE=0 npm start             # live mode with no code-routed steps: every hop is a model call
```

`npm start` rebuilds, and the local server also rewrites `llm_router.mock` on each request from the mode it really
runs in, so the manifest and the badge cannot disagree locally.

**Spend limits.** The router's per-IP and per-day counters live in memory. On a serverless host each cold start resets
them, so they only slow down casual abuse. **The real ceiling is the spend limit you set on the API key's workspace in
the Anthropic Console; set one before you deploy with a key.** For a hard local cap, `ATN_CALL_LOG=<file>` with
`ATN_MAX_LIVE_CALLS=<n>` stops calling the API after `n` logged calls (the rule-based fallback then answers, visibly).

## Tests

```bash
npm test
```

87 tests, no key needed and nothing billed:

* `evidence.js`: Ed25519, did:web and digest verification and every tamper case; the README example of the library.
* CBAM math checked against hand calculations; EUDR readiness rules; every regulatory constant has a labelled source.
* The router: the rule-based model's steps for all four agents, the Anthropic message mapping, the fallback (answered
  under its own model id, never as an LLM answer), the guard-drill script, and the live-mode code route (which hops
  skip the model, which never do, and the `ATN_CODE_ROUTE=0` switch).
* Spec §3.3 public-file conformance and the official `build_network.mjs --check` validator on both bundles; the
  manifest's `mock` field against the built mode; the drill networks.
* The negotiation: concession curves, reservation prices, every state-machine violation, a sweep of 300 strategy
  pairs (no agreement ever outside both reservation prices), session nonce and expiry, JWS interop with `node:crypto`, signed agent cards, the
  A2A node and the signing service (mandate, forged and foreign transcripts), the phrasing guard with a mocked client,
  and the whole round in-process against the built sites (`tests/negotiation`, `jws`, `a2a-node`, `sourcing`).
* Discovery from the official list of agentic websites (with a fixture), and the parser.
* The agent probe against all five built origins and its failure cases (no CORS, a network the runtime rejects, a card
  copied to another host or edited after signing, an unsigned card, an unreachable site).
* Deploy readiness: a keyless `--prod` build for five `https` origins into a temp folder, checked for leftover
  localhost origins, private keys, placeholders, missing functions, rewrites and the Node version.
* One **Playwright browser run** of all five origins (91 assertions; the negotiation room, the dual-signed intent, its
  tamper test, the auditor and the agent probe are part F): declined consent (nothing is fetched), consent,
  cross-origin load, verification, the result card and folded tables, the shortlist confirmation card (declined, then
  confirmed), the "Try these" chips, the out-of-scope answer and the BYOK chip, the purchase-intent dialog, tamper rejection, a rejected origin, the four guard drills, the two-agent
  exporter, the reverse call, 390 px layout during a chat turn, **BYOK** (every request is recorded: the visitor's key
  goes only to the router they chose and never to the exporter origin), and the LLM path against a local stand-in for
  the Anthropic API (the Claude Haiku badge, then a provider failure and the visible fallback).

`npm run screenshots` regenerates `docs/screenshots/01` to `20` and `23` to `29`.

`npm run live-check` is separate and **costs money**: it runs the buyer and exporter flows in a browser against the
real `claude-haiku-5-5` (about 10 model calls, capped) and prints per-call latency and how many steps were code-routed. Results of the last run are in
"Live LLM check" below.

The official partner check also passes:

```bash
node vendor/agentify-website/scripts/check_partner.mjs http://localhost:8081/aegean_forge_exporter --origin http://127.0.0.1:8080
```

## Spec conformance (MVP profile 0.3)

| Requirement | Where |
| --- | --- |
| Public manifest with `name`, `front_man`, `hocon`, router, peer policy | `sites/*/agent-manifest.json` → `dist/*/agent-manifest.json` |
| Neuro SAN HOCON network, resolved JSON for the browser | `sites/*/*.hocon` → `*.network.json` (built by the official script) |
| Two-agent network + internal agent call | buyer: `buyer_desk` → `compliance_analyst`; exporter: `exporter_desk` → `compliance_desk` |
| Grounded capability via registered site action | `get_buyer_state`, `get_open_rfqs`, `verify_evidence` (read), `add_to_shortlist` (write, confirmation card), `issue_purchase_intent` (irreversible, dialog); exporter: `get_exporter_catalog`, `get_evidence_packet` (read) |
| Browser runtime | `runtime/`: the agentify-website runtime, copied unchanged (it is itself a patched copy of nsDeploy) |
| UI to talk to the network + LLM/key settings | assistant section + ⚙ AI model settings |
| Load an exact named network from a second origin after approval | consent card → `aegean_forge_exporter` |
| Peer never gets the user key or changes the router | publisher-funded router + BYOK router; peer runs on caller's router; checked by the BYOK browser test |
| Private context absent at peer | partner gets only the request text; evidence fetches gated by `allowed_peers` + session consent |
| Visible failures (§6): invalid network, composition cycle, over-budget request, denied origin | **Guard drills** panel on the buyer page: each drill runs through a second copy of the unmodified runtime and shows the runtime's own error; also `verify_evidence` refuses non-allowed origins and unapproved hosts, a declined consent card is reported in the chat, and every guard event is written to the trust log |
| `links.json`, CORS on public files | `links.json`, `_headers`, `vercel.json`, dev server |
| Optional metadata files | `.well-known/nsdeploy*.json`, `.well-known/agent-card.json`, `.well-known/did.json`. The MVP flow does not use them; the Negotiation room discovers exporter nodes through their signed A2A agent cards |

## Layout

```
sites/buyer, sites/exporter   page, page logic (js/), site-actions.js, bridge/bridge-actions.js, site.js, .hocon, manifest
sites/buyer/js/sourcing.js    discovery, evidence, signed negotiation, ranking, dual-signed intent (negotiation-room.js = UI)
sites/node, sites/auditor     the two extra exporter nodes' page template, and the independent auditor
shared/lib/negotiation.js     protocol state machine, concession curves, transcript and intent audit
shared/lib/jws.js, a2a-node.js  JWS compact/general + signed agent cards; A2A node and the buyer's signing service
server/node/http.mjs          HTTP adapters for /a2a and /api/negotiation/sign (dev server and functions)
sites/*/drills                the small drill networks behind the Guard drills panel (one is invalid on purpose)
shared/lib                    evidence.js (canonical JSON, SHA-256, Ed25519, did:web; own README with a tested example),
                              cbam.js, eudr.js, constants.js (every figure with its source)
shared/data                   CBAM default values (Türkiye + other countries) and benchmarks from EUR-Lex
shared/ui/site-kit.js         site-layer chat cards, model badge, folded tables, guard log and drills (runtime untouched)
server/router                 the site's router: Anthropic adapter + rule-based model (same code locally and serverless)
scripts/build.mjs             builds dist/<site>: origins, signing (keys in .keys/, git-ignored), official network build
scripts/probe.mjs             the agent probe from the command line (shared/lib/probe.js; auditor page #probe)
scripts/deploy-vercel.sh      five-project Vercel deploy (dry run by default); scripts/remote-check.mjs checks it live
scripts/evidence-claims.mjs   the fictional claims the exporter signs
scripts/screenshots.mjs       the Playwright end-to-end run; scripts/live-check.mjs is the paid live-LLM check
vendor/agentify-website       official runtime + validator (Apache-2.0, unchanged; commit in UPSTREAM_COMMIT)
tests/                        node:test suites, incl. the Playwright run
```

## Live LLM check

Last runs: 4 December 2026, `claude-haiku-5-5`, local two-origin setup. 29 API calls in total across the baseline
and the three runs after the change.

**Buyer flow (source + verify), before and after the code route:**

| | Model calls | Code-routed steps | Time to the final answer | Tokens in / out |
| --- | --- | --- | --- | --- |
| Before: every hop is a model call | 10 | 0 | **17.8 s** | 45,233 / 3,217 |
| After: code route | 5 | 5 | 7.4 s and 10.2 s (two runs) | 24,825 / 1,028 (first run) |
| After: code route, and the buyer desk no longer reads its state before sourcing | **4** | 5 | **6.7 s** (one run) | 18,283 / 920 |

In every run the ledger showed `verified` and €14,309.27, the first and the last step were Claude Haiku, and no step
fell back. The 10.2 s run had one slow model call (3.0 s for the first step); the last row removes that step.

**All three flows in the current build:**

| | Result |
| --- | --- |
| Model id | `claude-haiku-5-5` accepted; responses report the same id |
| Latency per model call (14 calls) | min 0.95 s, median 1.5 s, p90 2.3 s, max 3.0 s |
| Buyer flow (source + verify) | 4 model calls + 5 code-routed steps, 6.7 s; ledger shows `verified`, €14,309.27 |
| Exporter evidence flow | 1 model call + 3 code-routed steps, 1.6 s (was 4 calls, 6.5 s); exact `packet_url` returned |
| Exporter → buyer flow | 4 model calls, 6.7 s (unchanged: no hop there is code-routed); open RFQ lines returned |
| Tool calls | every tool call had valid arguments, none failed; no API errors, no fallback |

These are single observations (two for the 5-call buyer flow), not a reliability figure: one slow provider call moves
a flow by a second or two. What is structural is the number of model calls on the critical path, 10 before and 4 now.

## Data sources

Regulatory figures are in `shared/lib/constants.js`, each with its source; `SOURCE_REGISTRY` lists them and
`tests/sources.test.mjs` checks the list. Every verification card in the evidence ledger links the sources it used.

| Figure | Source | Status |
| --- | --- | --- |
| CBAM certificate price, 2026 Q1 to Q3 (EUR per tCO2e) | [European Commission, DG TAXUD - Price of CBAM certificates (Reg. (EU) 2023/956, Implementing Reg. (EU) 2025/2548)](https://taxation-customs.ec.europa.eu/carbon-border-adjustment-mechanism/price-cbam-certificates_en) | official |
| CBAM certificate price for a quarter not yet published (2026 Q4: the latest published quarter is used and labelled "proxy" in every result) | [European Commission, DG TAXUD - Price of CBAM certificates (Reg. (EU) 2023/956, Implementing Reg. (EU) 2025/2548)](https://taxation-customs.ec.europa.eu/carbon-border-adjustment-mechanism/price-cbam-certificates_en) | proxy |
| Default-value mark-up (10 % in 2026, 20 % in 2027, 30 % from 2028; fertilisers 1 %) | [Commission Implementing Regulation (EU) 2026/1740, Annex I (replacing Annex I of (EU) 2025/2621)](https://eur-lex.europa.eu/eli/reg_impl/2026/1740/oj) | official |
| Default embedded emissions per CN code and country | [Implementing Reg. (EU) 2025/2621 Annex I as replaced by Implementing Reg. (EU) 2026/1740 (applies from 1 Jan 2026)](https://eur-lex.europa.eu/eli/reg_impl/2026/1740/oj) | official |
| CBAM factor (free allocation phase-out) 2026 to 2033 | [Directive (EU) 2023/959, recital 34 / Directive 2003/87/EC Art. 10a(1a)](https://eur-lex.europa.eu/eli/dir/2023/959/oj) | official |
| Cross-sectoral correction factor 2026 to 2030 | [Commission Implementing Decision (EU) 2026/1862 (CSCF 2026-2030 = 100 %)](https://www.boe.es/doue/2026/1862/L00001-00003.pdf) | secondary |
| Free allocation adjustment method and Column B benchmarks | [Commission Implementing Regulation (EU) 2025/2620, Annex points 2, 4 and 5.3 (Column B default benchmarks)](https://eur-lex.europa.eu/eli/reg_impl/2025/2620/oj) | official |
| De minimis threshold (50 t per importer per year) | [Regulation (EU) 2025/2083 amending Reg. (EU) 2023/956 (50 t per importer per year, cumulative)](https://eur-lex.europa.eu/eli/reg/2025/2083/oj) | official |
| EUDR application dates (30 Dec 2026 large and medium, 30 Jun 2027 micro and small) | [Regulation (EU) 2025/2650 amending Reg. (EU) 2023/1115 (EUDR); European Commission Access2Markets notice](https://trade.ec.europa.eu/access-to-markets/en/news/delay-until-december-2026-and-other-developments-implementation-eudr-regulation) | official |
| EUDR commodities and products in scope | [Regulation (EU) 2023/1115, Annex I (relevant commodities and products)](https://eur-lex.europa.eu/eli/reg/2023/1115/oj) | official |
| EUDR country risk classification | [Commission Implementing Regulation (EU) 2025/1093 (country benchmarking)](https://eur-lex.europa.eu/eli/reg_impl/2025/1093/oj) | official |

Not regulatory data: all companies, installations, permits, emissions values, plots, RFQs and the verifier are
**fictional** (defined in `scripts/evidence-claims.mjs`, `sites/*/js/*-data.js`). The EUDR plot check against a
bounding box of Türkiye is **illustrative**, not a legal test. EUR-Lex answers automated requests with a bot check, so
the links were not machine-verified for content.

## Deploy (five free Vercel projects, keyless)

Each site is its own origin, so it is its own Vercel project (Hobby plan, free). The public build is **keyless**
(`ATN_LLM_MODE=deterministic`): the manifests publish `mock: true`, the rule-based model answers the chat, and nothing
can be billed. Negotiation, verification and signing never use a model anyway.

```bash
npm i -g vercel && vercel login                                   # once, your own account
ATN_VERCEL_PREFIX=northgate-atn npm run deploy:vercel             # dry run: name check, prod build, conformance
ATN_VERCEL_PREFIX=northgate-atn npm run deploy:vercel -- --deploy # link 5 projects, set signing keys, deploy
npm run remote-check                                              # free live check (probe + a full signed round)
```

The script (`scripts/deploy-vercel.sh`) first checks that each `https://<prefix>-<site>.vercel.app` is free, because the
origins must be known before the build: the `did:web` ids, signatures and partner URLs depend on them. It then builds
with `--prod`, links `<prefix>-buyer`, `-exporter`, `-marmara`, `-taurus`, `-auditor`, sets each node's
`ATN_SIGNING_KEY_JWK` from `.keys/` as a production environment variable (never in a bundle; the deploy-readiness test
checks), and deploys. `scripts/remote-check.mjs` then probes the buyer and exporter, and runs one full sourcing round
against the live nodes, ending in an independent audit of the dual-signed intent. It was run against the local
five-origin server over real HTTP; it has not been run against Vercel yet.

`dist/<site>` holds the static site, `api/llm.js` (router), `api/a2a.js` (exporter nodes) or `api/negotiation-sign.js`
(buyer), `vercel.json` (CORS on public agent files, sandbox-worker CSP, rewrites) and `_headers` (Netlify / Cloudflare
Pages). To serve Claude Haiku instead, build with `ATN_LLM_MODE=anthropic`, set `ANTHROPIC_API_KEY` on the buyer and
exporter projects and a spend limit on the key's workspace (see "Spend limits").
