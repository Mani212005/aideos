<!-- File Description: Stage 0 playbook for a topical Short opening on a real chart: from the owner naming a fresh release and handing over the screenshot to a reviewed draft the same day. -->

# Stage 0 playbook: a topical Short the same day

For when the owner names a fresh release and gives the chart screenshot. Goal: one 60 to 75 second English Short on the hot item, opening on the real chart, posted within 48 hours of the news. Win bar at day 7: 300 views and 50% stayed (the 15 older Shorts: middle 87 views, 43% stayed). One Short proves nothing alone; it is a hint.

Owner decisions behind this (28 Nov 2026): run stage 0 on the next fresh release (T1); hook 3, a coding model built on an open model, bridging to open models (T2); the exact image is an exhibit that becomes a scene picture in both engines (T4); other people's footage is green list only, amber needs the owner's yes each time, and never film, TV, music or news agency clips (T5); Shorts first at 60 to 75 s (T10); English (T13). Workers upload nothing; the owner uploads by hand.

## Dry-run verdict (route without new code)

Run on 1 Dec 2026 on a disposable 10 second film, with a real benchmark chart from a lab's release post (a 2400 by 593 picture converted to PNG), laid over 0:00 to 0:05 of the 9:16 cut with the editor's image overlay.

- Studio offered Start in Check, Export at 1080 by 1920, 30 fps. The server's delivery check (`assertVideoDeliverable`) passed on the saved film. Verdict: export checks accept the overlay.
- At the time, auto renderer selection chose Remotion and named the standalone overlay as a reason for falling back. Remotion has since been removed, so the native renderer refuses a film with that overlay, with the reason, instead of falling back.
- Limits: the chart ran at 60% of the reel's width, so its numbers are too small for a phone; the quick Add button put the image on the Music lane and moved its clip from 0:00 to 0:05 (use a dedicated visual lane and check the mix). The measured review, Gemini acceptance and a final export were not run (nothing rendered).

So the no-code route works but is weak for numbers. Prefer the exhibit route below.

## Route A: exhibit (preferred)

Available now: the chart is stored byte for byte with its source record and drawn as a scene picture, pinned by sha256. An exhibit has these fields today: id, sha256, shot, position, scale, layer, an optional `focus` (zoom to a region of the original, merged in PR 359) and optional `highlights` (boxes over the original, PR 360). See "Supplied pictures (exhibits)" in [GOOD_VIDEO.md](GOOD_VIDEO.md) for the exact fields.

Available once its open PR is merged: an automatic credit line with its `exhibit-credit` design check rule (PR 361). Check it on your checkout: it is available when GOOD_VIDEO.md lists a credit line or the design check has the `exhibit-credit` rule. Until it passes that check, treat it as missing and add the credit as a text card, as in Route B.

## Route B: editor image overlay (fallback)

Studio, Cut, Reel 9:16, add the image at 0:00 on a dedicated visual lane, enlarge it so the numbers read at phone size, and add the credit as a text card. No zoom, boxes or automatic credit.

## 1. Before anything (about 15 minutes)

1. The owner names the release and gives the screenshot. Confirm it is the lab's own chart from its own release post, not a repost, and read every number on it aloud against the lab's page. A wrong number on screen is the main risk of this stage.
2. Choose the rights class. Green: `public-release-chart` (a public benchmark chart or release post shown briefly with credit while commenting on it), `own` (a screen recording the owner made), `open-license` (credited as asked). Amber (social post screenshots, a lab's launch video, a news photo of a person) needs the owner's yes for that one asset: use `--rights owner-approved-amber` together with `--approval <reference to the owner yes>`. Red, never used: film, TV, sports and music clips, news agency clips, a real person's face or voice made by AI, made-up quotes, rumours from unnamed people.
3. Write down the source link, the publisher name, the date captured, and the time of the release (to record hours after the news).

## 2. Script (about 45 minutes)

Hook 3 shape (formula F4, free next to paid): the real chart in the first 3 seconds, a pointer to one detail inside it, then the bridge line to the lesson. The bridge must point at something inside the chart. Order: hot item and chart (0 to 5 s), the detail (5 to 12 s), bridge line, lesson, payoff; 60 to 75 seconds at the project's 1.2 times pace. Show the script to the owner. Narration is the owner's voice of choice; the timeline locks to the measured audio.

## 3. Build a draft (about 1 to 2 hours, drafts and stills only)

On a draft film `<slug>`:

1. `aideos look brief <slug>`, then write `design/look.json`.
2. Store the chart: `aideos pictures exhibit <slug> <id> /absolute/chart.png --source <url> --owner "<publisher>" --captured-on <YYYY-MM-DD> --rights public-release-chart`. It prints the sha256 pin. For an amber asset use `--rights owner-approved-amber --approval "<reference to the owner yes>"` instead.
3. In `design/design.json` add the exhibit with the fields that exist today: id, sha256, the opening shot, position, scale, layer, `focus` (region of the detail in the original's own pixels, zoom, start and end cues on spoken words) and `highlights` (boxes on the detail, in the original's own pixels). Keep the zoom within 1.5 output pixels per source pixel, so a large enough screenshot matters. Add the credit as a text card until the credit line has landed; once the credit line check in Route A passes, the credit line is automatic.
4. `aideos design build <slug>`, then `aideos design check <slug> --stills`, and look at the stills in both formats at phone size.
5. Reel: `aideos reel brief|check|build <slug>`, then `aideos review <slug> --format reel` (exit 1 means a gate failed, exit 2 means it could not run). Fix failed gates.
6. Do not run a final export. Show the owner the draft in Studio.

## 4. Final export and upload (the owner decides)

Only when the owner says so in the terminal: Studio Check, Export, Start (a Download button shows when it ends). Then `aideos all-check <slug>` for the full review (9.0 or higher, all hard gates). The owner uploads by hand. Never fetch or download a rendered video unless told.

## 5. Score it

At day 7 record views, stayed, viewers still there at 3 seconds, the bridge drop (viewers lost from the bridge line to 5 seconds later) and hours after the news, with the formula (F4), the hot item and the route used. Compare with the older Shorts as a hint only. Do not judge anything under 30 views. Pace goes up only if the numbers win (1 video, then 6 in two weeks, then 4 a week, then daily).

## Checks that bite

- Screenshot official, numbers read right, rights class and link written down.
- Credit visible for at least 2 seconds inside the safe margins. Once the credit line has landed, the design check rule `exhibit-credit` enforces it; until then the credit is a text card you check by eye.
- Chart legible at phone size, not enlarged past 1.5 times its pixels.
- No upload, no download and no final export without the owner.
