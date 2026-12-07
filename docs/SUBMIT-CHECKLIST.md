# Submission checklist: Open Agentic Web Challenge

Re-read from the official pages on 7 Dec 2026:
[overview](https://cognizant-agenticweb.devpost.com/) · [official rules](https://cognizant-agenticweb.devpost.com/rules) ·
[resources](https://cognizant-agenticweb.devpost.com/resources) · [spec repo](https://github.com/cognizant-ai-labs/agentic-web) ·
[official list of agentic websites](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/agentic_websites.md)

**Deadline: Monday 11 January 2027, 8:00 am Pacific = 16:00 UTC = 19:00 Istanbul.** Judging 11–18 Jan, winners on or
around 19 Jan. Drafts can be saved on Devpost; nothing can be changed after the deadline.

## What the rules require (quoted)

| Rule | Exact wording | Our status |
| --- | --- | --- |
| Video length | "should be less than two (2) minutes. Judges are not required to watch beyond two minutes" | Silent cut is 1:56 (speech ends 1:53). `add-voice.sh` refuses anything ≥ 1:59 |
| Video content | "should include footage that shows the Project running in a web browser" | Recorded from the five live `*.vercel.app` origins |
| Voice | "should include the Entrant explaining the Project"; overview page: "must include the Entrant explaining the Project (not AI generated)" | **Founder records it** (kit: `~/Desktop/Agentic-Seslendirme/`). No TTS anywhere |
| Hosting | "must be uploaded to and made publicly visible on YouTube and a link to the video must be provided on the submission form" | **Public**, not Unlisted |
| Third-party material | "must not include third party trademarks, or copyrighted music or other material unless the Entrant has permission" | No music, no logos, no browser or OS chrome (headless capture). v2 blurs the one third-party name on screen ("Anthropic" in the BYOK help line, 1:10–1:22), found by OCR on every frame. Remaining: our own `*.vercel.app` / `github.com` addresses as plain URLs (no logos) |
| Language | all materials in English (or with an English translation) | English |
| Site URL | public open agentic website with a conforming `.json` network, a browser `runtime`, an interface, optional LLM/key settings, and the network interacting with the site / other sites | https://northgate-atn-buyer.vercel.app/ (+ 4 more origins) |
| Text description | "should explain the features and functionality of your Project" | `~/Desktop/Agentic-Devpost-FINAL.md` |
| Screenshots | "one or more screenshots of your website" | `docs/screenshots/` (order in the Devpost file) |
| New vs existing | new, or significantly updated after 11 Nov 2026, with an explanation | New project; field text in the Devpost file |
| Free access | working project free and without restriction until judging ends (18 Jan 2027) | Keyless; keep the five Vercel projects up |
| Optional | shared tools "may be considered under the Potential Impact criterion" | Agent probe, evidence verifier, rule-based router |

**Track:** there is one track; no category to choose. Stage One is pass/fail "conforming open agentic website";
Stage Two scores four equally weighted criteria: Technological Implementation, Design, Potential Impact, Quality of the
Idea. Prizes: $5,000 / $3,000 / $2,000 cash + Otari credits; one prize per submission.

## Required fields on "Enter a Submission" (copy from `~/Desktop/Agentic-Devpost-FINAL.md`)

- [ ] Project name, elevator pitch (≤ 200 characters)
- [ ] URL of the public open agentic website: https://northgate-atn-buyer.vercel.app/
- [ ] Text description (story sections), Built with
- [ ] Video: YouTube link (Public)
- [ ] Screenshots / image gallery, in the listed order, captions ≤ 140 characters
- [ ] Code repository: https://github.com/ozgundoganbatuhan-lang/agentic-trade-node
- [ ] "Significantly updated?" + shared tools + Mozilla Otari used? (No)
- [ ] Submit (not only Save draft) before 11 Jan 2027 16:00 UTC

## Steps, in order

1. **Live check** (free): `npm run remote-check`. All five origins must pass.
2. **Voice**: follow `~/Desktop/Agentic-Seslendirme/NASIL-KAYDEDILIR.md`, put `founder.m4a` in that folder, run
   `./add-voice.sh` → `atn-final.mp4` (captions kept, loudness normalised, duration checked).
3. **YouTube**: upload `atn-final.mp4` as **Public**, "not made for kids", title + description + chapters from the
   Devpost file. Open the link in a private window to confirm it plays without sign-in.
4. **Official list**: open a pull request to
   [`docs/agentic_websites.md`](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/agentic_websites.md)
   (fork → edit → PR). Append this row at the end of the table (replace the team cell with your Devpost team name):

   ```
   |https://northgate-atn-buyer.vercel.app/|Agentic Trade Node| An EU steel importer's agent finds exporter agents from signed A2A agent cards, checks their signed CBAM carbon evidence in code, negotiates with three exporter sites at once in signed, hash-chained offers and brings back a purchase intent both sides sign. A keyless auditor on a third origin re-checks it and probes any agentic site. Fictional companies, no key needed; callable by peers: its bridge shares the open RFQs.| DEVPOST_TEAM | [Link](https://northgate-atn-buyer.vercel.app/northgate_buyer_desk.network.json) |
   ```
5. **Devpost**: fill every field, upload the gallery, paste the YouTube link, **Submit**. Then open the public project
   page and click every link once.
6. After the deadline: change nothing on the live sites until 18 Jan 2027 (judging end).

## Files

| File | What |
| --- | --- |
| `docs/video/final/atn-silent-v2.mp4` | silent cut, 1920×1080, 1:56, captions burned in (kept out of git) |
| `docs/video/final/atn-silent-v2.en.srt` / `.ass` | the captions as text / with step labels |
| `docs/DEMO_SCRIPT.md`, `docs/video/narration.txt` | the voice-over lines and timings |
| `docs/ATN-Judge-Brief.pdf` | 3-page brief for judges (gallery item or repo link) |
| `SUBMISSION.md` | full form text kept in the repo |
