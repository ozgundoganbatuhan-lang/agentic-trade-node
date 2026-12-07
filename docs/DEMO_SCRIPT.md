# Demo video script: 1 min 53 s, read in your own voice

The official rules say the video **should be under 2 minutes** (judges need not watch past 2:00), must show the
project **running in a browser**, must have **the entrant explaining it in their own voice (not AI-generated)**, must
be **public on YouTube**, and must not contain third-party trademarks or copyrighted music. So: record your own
voice, no music, and keep to the timings below.

**The first 20 seconds carry the difference.** Most agent demos let agents trust what other agents say. Here nothing
between agents is trusted: evidence, offers, agent cards and the final intent are signed, and code decides. Say that
first, then show it.

**Easiest path:** `docs/video/final/atn-silent-v2.mp4` is a finished silent cut (1:56, 1920×1080) recorded from the
live sites with these exact lines burned in as captions at these times. Play it and read the captions aloud; mix the
recording on with the founder voice kit (`add-voice.sh`). Captions: `docs/video/final/atn-silent-v2.en.srt`.

Setup before recording it yourself instead:

1. Use the **deployed** sites (see README "Deploy"). They are keyless: the badge reads "rule-based demo model (no
   LLM, no key)". Every number on screen comes from code, so each take is identical. (Optional: record locally with
   `npm start` and a key to show "● Claude Haiku · live LLM"; the wording of chat replies then varies, the numbers
   do not. The script does not depend on it.)
2. Chrome at 1440×900, zoom 110 %, three tabs: buyer, auditor (`/#probe`), and a spare. Fresh tabs so chats are empty.
3. Practice once. The negotiation round is deterministic: €529.00, €516.00, no deal; €557.62 vs €569.15 landed.

The voice-over is 213 words: about 1:53 at a calm 113 words a minute. If a screen is slow, pause the
recording rather than talking faster. Same text: `docs/video/narration.txt`; subtitles: `docs/video/subtitles.en.srt`.

| Time | Screen | What you say |
| --- | --- | --- |
| 0:00–0:20 | Open the buyer page (deployed URL), top of the page. At 0:12 switch to the auditor tab for two seconds, then back. | My agents don't trust each other. Every supplier claim, offer and agent card is signed, and code, not a model, decides. It runs on five domains: a buyer, three steel exporters and an independent auditor. The companies and their keys are made up. |
| 0:20–0:31 | Buyer hero: hold on the line "verified evidence is worth €35,539". | EU importers now pay a carbon charge on steel. If a supplier can't prove its emissions, the importer pays the expensive default. |
| 0:31–0:53 | Click **Start here** (or scroll to the Negotiation room): Discover suppliers and negotiate, Allow, let the lanes run, hold on the callout "€11.53/t cheaper landed". | So my agent checks a list of supplier domains and keeps only those with a signed agent card: three of four. It negotiates with all three at once. Every offer is signed and chained. The lowest price loses: Aegean is cheaper once carbon is counted. |
| 0:53–1:08 | Issue the dual-signed purchase intent, confirm, two green seals. Verify in the independent auditor: "Valid". Tamper: price −€1: red. Back to the buyer tab. | We both sign the purchase intent. The auditor, on a third domain with no keys, checks both signatures. One euro changed: rejected. |
| 1:08–1:24 | Scroll to Ask the desk, click the chip **Source rebar, verify its CBAM evidence**. The consent card names the exporter's host. Click Allow. | Where does the carbon number come from? I ask my desk for Aegean's rebar evidence. Before anything is sent, a card names the supplier's site. I allow it. |
| 1:24–1:40 | Result card "Verified in code · 6 of 6 checks" (€14,309.27 vs €49,848.88). Then Evidence ledger: Arm tamper test, Verify; red card. | The file is signed. My code checks the digest and two signatures: fourteen thousand euros instead of forty-nine. I change one number: rejected, and the default applies. |
| 1:40–1:53 | Auditor tab, "Agent probe": click "Aegean Forge": "Callable · publisher verified". Paste the buyer URL; same result. | The auditor also probes any agentic site, yours too: does its network load, and is its card signed by its own domain? It's all open source. |

Upload as **Public** (not Unlisted) on YouTube. Title suggestion: "Agentic Trade Node: agents that verify, not trust
(Open Agentic Web Challenge)".

## Shot notes

| Scene | Note |
| --- | --- |
| 0:00–0:20 | Do not click anything yet; let the hero and the five-origin line be read. The auditor tab flash shows a third domain. |
| 0:31–0:53 | Four candidate rows: three green "card signed by did:web:…", one red "No agent card" (the auditor's own domain). Leave "Also check the official list" unticked so the take is repeatable. Do not scroll while the lanes animate (about 4 s). Hold on "€11.53/t cheaper landed". |
| 1:40–1:53 | The probe runs in the browser against the live sites; it takes about a second. If you have a public agentic site from another entrant that agreed to it, you may probe it instead of ours, and read out the result honestly. |

Scenes cut to fit 2:00: shortlist card, guard drills, the reverse call, BYOK (all still in the judge test and the README).
