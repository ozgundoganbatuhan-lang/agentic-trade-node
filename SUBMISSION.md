# Devpost submission: Open Agentic Web Challenge

Copy-ready text for the Devpost form. Everything the founder still has to do is in **Founder fills before submit** at
the end; nothing else in this file is a placeholder.

> **Judge test (60 seconds, no key, no install)**
> 1. Open https://northgate-atn-buyer.vercel.app/ → **Start here** → **Discover suppliers and negotiate** → 3 of 4 domains show a **signed A2A agent card** → **Allow** → three lanes of Ed25519-signed, hash-chained offers. **Aegean Forge €529.00/t, landed €557.62/t** beats Taurus' lower price (€516.00/t, landed €569.15/t); Marmara's evidence is expired: **no deal**.
> 2. **Issue the dual-signed purchase intent** → two green seals → **Verify in the independent auditor ↗** (third domain, no keys): **"Valid: signed by both parties"**. **Tamper: price −€1** → rejected.
> 3. **Ask the desk** → chip **Source rebar, verify its CBAM evidence** → a consent card names the exporter's domain; nothing is sent before **Allow** → **"✓ Verified in code · AF-CBAM-2026Q3-RB-B500C · 6 of 6 checks passed"**, CBAM **€14,309.27** vs **€49,848.88** on EU defaults. The badge says who answered: **"rule-based demo model (no LLM, no key)"**; anything outside the demo gets a list of what it can do and a **Use your own key (BYOK)** button.
> 4. **Evidence ledger** → **Arm tamper test** → **Verify** → **rejected · tamper test**, `✗ digest`, back to EU defaults. Fail closed.
> 5. On the auditor, **Agent probe**: paste **your own** agentic site's URL → does its network pass the unmodified runtime's validator, are its public files CORS-readable, is its agent card signed by its own domain?

---

## Project name
Agentic Trade Node: verified carbon, signed deals between trade agents

## Elevator pitch (≤200 characters)
Trade agents that verify instead of trust: an EU buyer's agent finds exporter agents on the open web, checks their signed carbon evidence in code and closes a deal both sides sign.

## URL of the public open agentic website (required)
Primary (buyer, caller site): https://northgate-atn-buyer.vercel.app/
Exporter (peer site): https://northgate-atn-exporter.vercel.app/
Network files: https://northgate-atn-buyer.vercel.app/northgate_buyer_desk.network.json, https://northgate-atn-exporter.vercel.app/aegean_forge_exporter.network.json
Independent auditor + agent probe: https://northgate-atn-auditor.vercel.app/#probe

## Video demo (YouTube, public, under 2 minutes, your own voice)
Link: see *Founder fills before submit*. Script: `docs/DEMO_SCRIPT.md` (213 words, 1:53; the first 20 seconds state the difference, the negotiation follows the problem). A silent cut from the live sites with these lines as burned-in captions: `docs/video/final/atn-silent-v2.mp4` (1:56, not in git). Step-by-step: `docs/SUBMIT-CHECKLIST.md`.

## Screenshots (upload, in this order)
docs/screenshots/23-negotiation-room.png, 24-dual-signed-intent.png, 26-auditor-verified.png, 29-agent-probe.png,
27-auditor-tampered.png, 02-consent-card.png, 03-verified-answer.png, 06-tamper-rejected.png,
18-drill-denied-origin.png, 19-mobile-summary-card.png

## Code repository
https://github.com/ozgundoganbatuhan-lang/agentic-trade-node (MIT; LICENSE at root)

## Built with
javascript, html, css, node.js, open-agentic-web-mvp-0.3, a2a-protocol-1.0, jws-rfc7515, json-canonicalization-rfc8785, neuro-san-hocon, agentify-website-runtime, webcrypto, ed25519, did:web, playwright, vercel, anthropic-claude (optional)

---

## About the project (text description)

**An EU steel importer now pays CBAM certificates on every tonne, at EU default values plus a mark-up unless the producer proves better; on one 500 t rebar line that is €35,539, so the cheapest offer is not always the cheapest deal. Agentic Trade Node lets the importer's agent find exporter agents on the open web, check their signed carbon evidence in code and close a deal both sides sign.** It is a set of open agentic websites on the challenge's MVP 0.3 runtime where no agent takes another agent's word for anything: the buyer's desk asks for consent before it contacts anyone, reads each exporter's signed A2A agent card, checks the exporter's CBAM evidence (digest and Ed25519 signature) in code, and negotiates in hash-chained, signed messages. In our demo round Taurus offers the lowest price (€516/t), but Aegean Forge's verified emissions make it €11.53/t cheaper landed, and Marmara's expired evidence means no deal. The result is a purchase intent signed by both parties; change the price by €1 and both seals break, and a third origin with no keys confirms the signatures. That same keyless auditor probes any other entrant's agentic site the way a calling agent would. Companies, prices and keys are fictional; no API key is needed.

### What makes it different
* **Verify, don't trust, at every hop.** Most agent-to-agent demos pass model text between agents. Here the decisive steps are cryptographic and deterministic: signed evidence, signed agent cards, signed and chained offers, a dual-signed intent. The model may phrase; code decides.
* **Five real origins, not one app.** Buyer, two-agent exporter, two more exporter nodes and an auditor each live on their own domain with their own `did:web` key. Discovery reads candidate domains from a seed list or the challenge's official list of agentic websites and keeps only those whose agent card is signed by their own domain.
* **Useful to the other entrants.** The **Agent probe** (auditor page and `node scripts/probe.mjs <url>`) checks any Open Agentic Web site with the unmodified runtime's validator, CORS rules and A2A card signatures. On 5 Dec 2026 it found, on a public third-party agentic site, a network the runtime refuses to run; the challenge's own `check_partner.mjs` reports the same runtime error.

### Inspiration
Every EU importer of steel, aluminium, cement, fertilisers and hydrogen now pays for CBAM certificates. Without
verified data from the producer it pays on **EU default values plus a mark-up** (10 % in 2026, rising to 30 %). The
evidence that decides tens of thousands of euros per shipment moves as PDFs in email threads: unverifiable, easy to
alter, impossible for an agent to use.

### What it does
* **Northgate Sourcing Desk** (fictional EU importer): a two-agent network (`buyer_desk` → `compliance_analyst`) with
  five site actions: read state, read open RFQs, **verify evidence** (read), shortlist (write, confirmation card) and
  **issue a conditional purchase intent** (irreversible, confirmation dialog).
* **Aegean Forge Export Desk** (fictional Turkish exporter): a two-agent network (`exporter_desk` → `compliance_desk`)
  that publishes its catalog and **signed CBAM and EUDR evidence** with an issuer `did:web`, and shares two reads with
  any site through its action bridge. It can also ask the buyer's network what it is sourcing (reverse call).
* **MVP flow.** Consent card → the exporter's network runs **in the buyer's browser on the buyer's router** (the peer
  never sees a key) → it returns a `packet_url` → `verify_evidence` recomputes the canonical-JSON SHA-256, checks the
  issuer's Ed25519 signature against its `did:web` key and a second signature from a verifier key the buyer pins,
  checks origin binding and validity, then prices CBAM (500 t rebar: €14,309 verified vs €49,849 default). Change
  one number and it fails closed.
* **Negotiation room.** Discovery from **signed A2A 1.0 Agent Cards** (JCS + detached JWS against each host's
  `did:web`), consent, evidence checks that set a private walk-away price per exporter (landed ceiling minus CBAM per
  tonne), then **three parallel negotiations over A2A `SendMessage`**: every offer an Ed25519 JWS naming the hash of
  the previous one, under a protocol state machine and deterministic concession curves (Faratin et al. 1998). The
  buyer's signing service signs the purchase intent, the winner's node countersigns it, and the **independent
  auditor** on a third origin re-checks both signatures and the whole transcript with no keys of its own.
* **Guard drills.** The spec's §6 failures (invalid network, composition cycle, over-budget call, denied origin)
  stopped by the unmodified runtime, with its own error messages.
* **Agent probe.** Paste any site or network URL: manifest and network readable cross-origin, network passes the
  runtime's validator, closed peer policy, `did:web` document, A2A card signed by a key on the same host (a card copied
  to another host or edited after signing fails).

### How we built it
* The spec's reference path: Neuro SAN HOCON networks built with the official agentify-website build script and
  validator, its browser runtime copied unchanged, site actions + action bridges, `links.json`, closed peer policy.
* `shared/lib`: canonical JSON, SHA-256, Ed25519, `did:web`, JWS (compact and general), the negotiation protocol and
  the probe, on WebCrypto only. The same code runs in the browser, the serverless functions and the Node tests.
* **LLM optional, strategies are code.** Each site has its own router (spec §4). The public sites run keyless: a
  labelled **rule-based model** drives the demo's chat flows and the manifest says `mock: true`. With a server key the
  same router calls Claude Haiku (`claude-haiku-5-5`) and the badge says so; visitors may also bring their own key
  (BYOK), which a browser test shows never reaches the peer origin. The negotiation, verification and signing never
  use a model.
* **87 automated tests**, nothing billed: one Playwright run across all five origins (91 assertions, including the
  negotiation, the auditor, the probe, the "Try these" chips and BYOK), a 300-pair strategy sweep (no agreement ever
  outside both reservation prices), session nonce and expiry, discovery from the official list, JWS interop with `node:crypto`, the probe's failure cases, and a deploy-readiness test that builds the five
  sites for `https` origins and checks no localhost, key or placeholder is left. A separate, paid check against Claude
  Haiku (4 December) measured median 1.5 s per model call.

### Challenges we ran into
* Trust boundaries in a browser: the evidence fetch refuses any origin not in `allowed_peers` and any host the visitor
  has not approved in this session.
* `did:web` with ports and loopback hosts for local multi-origin testing, and binding packets to the origin that serves them.
* A rule-based stand-in that produces real tool calls for four agents without inventing a fact, and never poses as an LLM.
* CBAM details: only direct emissions count for steel in the definitive period; the 2026-Q4 price is not published
  yet, so the latest quarter is used and labelled as a proxy.

### Accomplishments that we're proud of
A cross-origin agent exchange where every decisive step can be checked by a third party with nothing but public
files; consent before every contact; fail-closed tamper handling; and a probe that turns our checks into something
every other agentic site can use.

### What we learned
The MVP spec's "data-only network + caller's runtime" model fits B2B trust: the supplier publishes capabilities and
evidence, the buyer keeps control of execution, keys and the final decision.

### Honest limits
* All companies, installations, emissions figures and the verifier are fictional; **all keys are generated by our
  build**, so the second evidence signature shows the mechanism, not an independent attestation.
* Discovery reads a seed list and, optionally, the official list of agentic websites; our own nodes are found through the seed list until they are added to the official list.
* Session nonces are remembered per instance; after a serverless cold start the 15-minute expiry bounds a replay.
* The public sites run the rule-based model; the Claude Haiku path was measured locally, not on the public deploy.

### What's next
A verifier key held by an accredited CBAM verifier, discovery from DNS, a shared nonce store, W3C Verifiable Credentials / SD-JWT packaging, CBAM Registry export, and an MCP facade for ERP systems.

---

## Other fields
* **Significantly updated?** New project created during the submission period (after 11 Nov 2026). Reuses our own
  MIT CBAM calculation module (from an earlier project by the same author) and the official agentify-website runtime (Apache-2.0, unchanged,
  upstream commit c670081).
* **Additional tools shared with the community (Potential Impact):** the **Agent probe** (`shared/lib/probe.js`,
  `scripts/probe.mjs`, and the auditor page `#probe`): checks any Open Agentic Web site before you call it;
  `shared/lib/evidence.js`, a dependency-free signed-evidence + `did:web` verifier with its own README and tested
  example; the labelled rule-based router pattern (`server/router/`) for keyless demos.
* **Mozilla Otari used?** No.
* **Category / track:** single track.
* **Team / entrant type:** individual.

---

## Founder fills before submit

Deadline: Monday 11 January 2027, 8:00 am Pacific (16:00 UTC). Challenge id 32026.

- [x] **Deploy (done 7 Dec 2026):** `vercel login`, then `ATN_VERCEL_PREFIX=northgate-atn npm run deploy:vercel -- --deploy` and `npm run remote-check`. If the `northgate-atn` prefix is taken, deploy with another one and replace `northgate-atn` in this file and in README.md. Keep the five projects up until judging ends.
- [x] **Repository (done 7 Dec 2026):** create the public repo at https://github.com/ozgundoganbatuhan-lang/agentic-trade-node and push (all links assume this URL).
- [ ] **Video link:** record `docs/DEMO_SCRIPT.md` in your own voice on the deployed site, upload as Public on YouTube, paste the link into the Devpost video field: `VIDEO_URL`.
- [ ] **Official list:** open a PR adding the buyer site to https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/agentic_websites.md.
- [x] **Screenshots (done 7 Dec 2026):** 01 to 19 and 23 to 29 re-taken from the live domains, so they show the real `did:web` hosts. 20 to 22 (LLM path, local stand-in or optional live Claude Haiku run) are from the local build.

