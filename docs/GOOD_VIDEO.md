<!-- File Description: Authoritative rubric and quality standard defining what makes a good Aideos explainer video. -->

# Good Video Definition

This document is the single source of truth for what makes a good aideos video. 

Before you make or change any video: read this document, run deterministic checks with `aideos review <slug>`, and validate through the Gemini 3.8 Flash review with the full check, `aideos all-check <slug>` (run in your own agent session) (or one review of a rendered mp4 with `aideos gemini-review <mp4>`).

## Compulsory finishing steps

Every video, in both formats, has music, sound effects and the call to action end card. They are steps of making a video, not options: delivery is refused with a plain message when any is missing. Author the music and effects in the `soundtrack` block of `design/design.json` or let `aideos design build <film>` assign the default score and effects (run `aideos audio fetch` first). The end card is appended automatically. Only a film's explicit production controls can switch any of the three off. See [Compulsory finishing steps](WORKFLOW.md#compulsory-finishing-steps-every-video). A film is finished only when the [export gate](EXPORT_GATE.md) says so: `aideos gate <slug>`.

## The voice of choice

Every video is narrated with the owner's cloned voice (the local `vcd` service). It is the voice of choice for every worker, run and test, and no worker may swap to another voice without the captain's word. Start the service with `vcd serve` on the Linux machine, or through an SSH tunnel to it from another machine (loopback only). `aideos design check <film>` fails a film whose recorded narrator is another voice (rule `voice-of-choice`). See [Voice of choice](PRODUCTION_PIPELINE.md#voice-of-choice).

## Direction modes: `canvas` (default) and `cinema` (opt-in)

Every film defaults to `direction: "canvas"`: one persistent textured stage with continuous transforms, carry-over, wide establishing and payoff views, and at most 2.4 hard cuts per minute.

A film may opt into `direction: "cinema"` (in `film.json`, `production.direction`, `design/design.json`, or `design/look.json`) for shot-directed filmmaking:

- **Multi-ground color blocking**: shots may cut cleanly across intentional color worlds and tactile surfaces without requiring one shared textured stage ground (`backend/deliveryGround.ts`).
- **Editorial rhythm and declared transitions**: deliberate shot cuts are declared in `film.declaredEdits` or a SHA-256-verified `cinema-evidence.json` sidecar, so `aideos review` verifies intra-shot stability, zero blank or corrupt frames, and transition alignment instead of applying the 2.4 cuts/min ceiling or 2 s cross-cut layout correlation floor.
- **Closely timed authored SFX clusters**: physical contact and mechanical sound clusters (for example latch, spring and click within 100 ms) are permitted without the canvas 5 s / 8 s SFX spacing floor.
- **Same objective truth and technical bar**: audio/video sync, loudness (-18 to -14 LUFS, true peak <= -1 dBTP, music >= 12 dB under narration), readability, no overlap or clipping, number/fact grounding, narration flow, reel length (<= 179 s), and reel hook remain strictly enforced.

## A textured ground

Every video stands on its own textured ground, chosen or generated for that video and kept the same behind every
shot of both formats. The plain default slate (the flat `visuals/canvas.svg` the design build writes when a design
names no background) is never a delivered video's ground. Give a film its ground in `design/design.json`:

- **A plate picture (the usual way).** `background: { "picture": "<id>" }`, a physical material (stone, paper, wood,
  cloth, brushed metal) with fine texture at low contrast. The plate's prompt gets its own ground rule (`PLATE_RULES`
  in `backend/pictures/policy.ts`) instead of the objects' "keep the background plain" rule. Store it with
  `aideos pictures add`, then `aideos design build`.
  Use `background: { "picture": "<id>", "fit": "cover" }` to fill Long and Reel with the same pinned PNG.
  The build gives the plate one fixed position and uniform scale that covers both crops throughout the camera track.
  Use `scale` in place of `fit` for a manually framed plate.
- **A code-drawn textured SVG ground (the owner's primary ground).** `background: { "file": "visuals/<ground>.svg" }`,
  drawn as plain shapes (the native renderer refuses `pattern` and `feTurbulence`). The check draws it into pixels at its
  on-screen size (`backend/designCheck/groundRaster.ts`) and holds it to the same texture floor as a plate; one flat fill
  or a few flat blocks is a plain slate and is refused. A generated plate picture is optional on top.
- **Plain only with a written reason.** `background: { "plain": "<one-line reason>" }` keeps the plain canvas on
  purpose; the film carries the reason (`plainGround`) and the render's `.render.json` records it. An empty reason is
  refused.
- **A node-graph film** (templates only, when asked for) stands on its theme, so it needs a theme that draws a
  texture (blueprint or dot-grid).

The delivery gate's ground check (`backend/deliveryGround.ts`, run with the music, effects and end-card check before
every render: `aideos render` and `reel`, studio Export, the farm, `aideos produce`, `film` and `direct`, and the Gemini
review render) refuses a film whose ground is missing, an SVG ground that paints one flat colour (the default canvas or
any copy of it), a plate whose fine texture is under the floor (`plateTextureMin` in `backend/designCheck/pictures.ts`:
the median over an 8 x 8 grid of tiles of the grey spread around a 7 pixel local mean, calibrated so the smooth plates
of the Riemann and distillation films fail and the textured stone plate passes), and any shot in which the ground is
faded out or the camera sees past its edge on the stage square. A ground it cannot measure (an unreadable SVG file, a
plate file that is missing or does not match its pin) fails too, since an unseen ground cannot be shown to be textured.
The only exit is a plain ground declared with its written reason. The design build and `aideos design check` do not run
it, so engine fixtures still build; a finished film fails it at delivery. Keep the
texture fine and even: the no-text OCR rule and the label contrast rule still apply to a plate, so cracks or veins that
read as letters fail.

## Pictures (the illustrated stage)

A film may add generated pictures to its one stage. The format is fixed:

- **One plate and a few objects.** One generated background plate for the whole film, and about 8 generated objects
  with transparent backgrounds that stay on the stage and change like SVG props (placed, scaled, turned and faded by
  clips, carried between shots). Never a picture per scene, never slides.
- **SVG keeps every word.** Every word, number, label, line, arrow, chart and all motion stay SVG. A picture carries no
  text of any kind: the design check reads every picture with OCR and fails any word it finds.
- **One style paragraph.** The film declares one style paragraph in `design.json` `pictures.style`; it is pasted into
  every prompt (with the fixed rules in `backend/pictures/policy.ts`), so the objects share one look.
- **Abstract objects only.** No people, faces or characters, no logos or brand marks, no real products, no named brands,
  studios or artists. The design check refuses a prompt that asks for one; the owner still looks at each new object once.
- **Provenance is kept.** Each picture is stored as `visuals/generated/<fingerprint>.png` exactly as the generator
  returned it (its provenance data and any invisible watermark included) beside `<fingerprint>.json` (prompt, date,
  seconds, tool, sha256). Never re-encode, crop or clean a stored original, never strip a watermark or provenance data;
  a cut-out is a new picture with its own `cutout` setting. State "AI-generated images" where a platform asks.
- **Pinned and repeatable.** The fingerprint is the hash of the style paragraph, the object prompt, the aspect ratio,
  the tool label and the cut-out settings, so rebuilding with unchanged prompts makes no request. The design pins each
  approved picture by `sha256`; both renderers refuse any other bytes.
- **Colour and contrast.** A picture's strong colours sit near the film accent and the plate's tone near the canvas
  (the palette rule reads pixels). Every SVG label over a picture keeps 4.5:1 contrast (3:1 when large) against the
  busiest tenth of the picture behind it. The rule measures picture pixels only (not SVG scrims, cards or pills drawn
  between the plate and the label) and samples the middle of each shot only, so a label that fails must be moved or
  recoloured, or the plate quieted.
- **The real tool is recorded.** `pictures.tool` is the film's default generator label; a picture made by another
  tool names it in its own `tool` field (for example a Codex plate among Antigravity objects), and its record keeps that
  tool. The tool is part of the fingerprint, so naming a picture's own tool stores it under a new fingerprint (add it
  again); pictures without their own tool keep the film-wide label, their fingerprint and their pins.
- **Where pictures come from.** aideos never calls an image service. Pictures are made on the captain's Mac through
  Codex image generation and stored with `aideos pictures add <film> <picture> <file.png> --seconds <s> [--pin] [--replace]`;
  adding a different image for an existing prompt is refused without `--replace`, and with it the previous original and
  record stay beside it as `<fingerprint>.<sha256>.png|json`;
  `aideos pictures status <film>` lists what is cached, pinned or still to make, with each prompt.
- **Takes.** Every stored image of a picture is a take (Try 1, Try 2, ...). `aideos pictures add` also takes `--model`, `--seed`,
  `--take <n>`, `--given-prompt <text>` (the exact prompt the agent gave its tool) and `--tool <label>` (refused unless it equals the tool design.json declares, because the tool is fingerprinted), `aideos pictures takes <film> <picture>`
  lists the takes and `aideos pictures pin-take <film> <picture> <take>` makes one the approved image. A connected agent hands
  its own images over with the MCP tools `aideos_add_picture`, `aideos_list_takes` and `aideos_pin_take`.
- **Generated clips.** A clip a connected agent made with its own video tool is handed over with
  `aideos clips add <film> <shot> <file.mp4> --prompt <text> --tool <label> [--model <m>] [--seed <s>] [--take <n>] [--sha256 <hex>] [--pin]`
  (MCP: `aideos_add_clip`). It is stored byte for byte as an asset of the film with a take record at
  `clips/<shot>/take-<n>.json` (prompt, tool, model, seed, take, sha256); a take number never holds two different files and the
  same bytes are never two takes. A hand-over never declares rights: the clip stays `unknown` and the film does not render it
  until the owner runs `aideos assets rights <film> <assetId> --rights own` (or declares it in the studio). `aideos clips list <film> [shot]` shows the takes and `aideos clips pin <film> <shot> <take>`
  wires the chosen take into the shot as full-screen footage (the same footage rule as any clip). A pinned clip
  stays through a design rebuild; a design that changes the same scene is refused and says so. aideos generates nothing.

### Supplied pictures (exhibits)

A real image someone else published (a benchmark chart from a release post, an own screen recording frame) is shown as an
*exhibit*: the original PNG, untouched, drawn as a scene picture by the native renderer. Exhibits are for
2D scene films; a Three stage design (`aideos.design/2`) refuses `exhibits`.

- **Store it.** `aideos pictures exhibit <film> <exhibit-id> <absolute-file.png> --source <url> --owner <name> --captured-on <YYYY-MM-DD> --rights <class>`
  keeps the file byte for byte at `evidence/<exhibit-id>/image.png` with its record `source.json` (link, owner, date,
  rights class, size, sha256). Rights classes: `own`, `public-release-chart`, `open-license`, and
  `owner-approved-amber` (needs `--approval`, the owner's yes for that one image). Film, TV, music and news agency clips
  are never stored.
- **Place it.** In `design/design.json` add `exhibits: [{ id, sha256, shot, position, scale, layer }]`. The picture fades
  in and out over that shot; the pin must equal the stored sha256, so a changed file fails the build.
- **Zoom to a region.** Add `focus: { region: { x, y, width, height }, zoom, start, end }` to an exhibit. The region is
  measured in the original's own pixels from its top left. Between the two cues (inside the exhibit's shot, moving
  forward) the picture scales up by `zoom` and moves so the region's centre lands on the picture's position. The
  enlargement limit below applies at the tightest zoom, so pick a source large enough for the zoom.
- **Highlight boxes.** Add `highlights: [{ x, y, width, height }, ...]` (up to 8, in the original's pixels) to draw
  boxes over the picture. Each box has a dark and a light stroke so it reads on any chart, keeps its on-screen
  width at any scale, and zooms and moves with the picture's focus.
- **Credit line.** Every exhibit shows "Source: <owner>" (from its source record) on its own backing for the whole shot,
  by default just under the picture; `creditPosition: [x, y]` moves it. The design check (rule `exhibit-credit`) fails
  unless the credit is at least 24 px tall, inside the frame's safe margins and shown with the picture for two seconds
  or more in each format, and the credit artwork must still match the source record.
- **Rules.** Exhibits skip the picture text, colour and logo rules (the pixels are the point) and instead need the full
  source record, the matching sha256, and no enlargement past 1.5 output pixels per source pixel in either format (a failure here, a warning for generated pictures).

### Pictures and SVG together

Placing each where it fits is the floor. A picture looks best when SVG works *with* it: the picture is the hero and
SVG explains it. Two compositions do most of the work:

- **The picture as hero, with callouts.** The object fills the middle of the stage. Each label sits beside it on calm
  plate, and a thin leader line runs from the label into the picture and ends on a dot (or arrow tip) on the exact
  part the narration names. One callout appears on its spoken word (leader drawn on, label faded in); a later beat
  can pulse its dot. Labels go beside the picture, never as a centred caption under it: a caption only names the
  object, a callout explains a part of it.
- **The SVG diagram becomes the picture.** A simple SVG plan of the object (its outline and parts as strokes, drawn
  on) is laid exactly over where the picture will sit, at the same size, with the callouts already pointing at its
  parts. On the turning word the picture fades in above the plan while the plan fades out, and the same callouts now
  point at the real object. The viewer sees the idea become the thing.

How to build them (the worked example is `test_fixtures/packages/picture-callouts/`, a plan of a lens that becomes the
lens picture under three callouts, made from tiny code-drawn pictures):

- **Register SVG on the picture.** Give the callout asset (and the plan) the picture's own `position`, and draw in
  scene units around 0,0: a picture is centred on its position, its pixels times its `scale`. Read the picture's
  visible box (its alpha-trimmed pixels, not the transparent square) and put every anchor inside it.
- **Mark the callouts.** Wrap each callout in a group with `data-callout="<picture asset id>"`, and mark its one dot or
  arrow tip `data-anchor="true"`. The leader is a stroked `<line>`, `<polyline>` or straight `<path>` in that group.
- **Layer order.** The plan sits on a layer below the picture (its linework may vanish under it); labels and callouts
  sit on a layer above it. Never put words in the plan: the picture would hide them.
- **Move them together.** When the picture scales or moves, give the callout asset the same clip with the same
  `origin` (0,0 is the picture's centre for both). A picture's translate clip is in its own pixels, so the same scene
  distance for an SVG asset at scale 1 is the picture's value times its scale.
- **Contrast.** Labels keep the label contrast above; leaders keep 3:1 (WCAG non-text) against the picture under them.
  A white leader with a dark-ringed white dot reads on most pictures.

The design check enforces these (`backend/designCheck/pictureComposition.ts`): rule `callout-anchor` fails a callout
that names no picture or does not mark exactly one anchor, and an anchor off its picture's alpha-trimmed box at any
sampled frame while the picture shows (every shot's middle and every 0.5 s, so a picture that moves away from its
callouts fails; while the picture is hidden, as in the plan stage, the callout may point at the plan); rule
`picture-cover` fails a picture drawn above an SVG label or callout part that hides more than a tenth of it; and rule
`contrast` measures each callout leader along its drawn length at the middle of every shot.

The native renderer draws pictures (Render IR `aideos.render/3`, [docs/RENDER_IR.md](RENDER_IR.md)). Phase 1 places, scales, turns and fades pictures; parallax, masks, blend modes and picture
motion beyond that are phase 2 and not available yet.

## The story algorithm

The owner approved this one algorithm for every reel (2026-12-01). The full craft notes are in [DIRECTOR_GUIDE.md](DIRECTOR_GUIDE.md#story-algorithm). Length target: about 90 s (1:30); the 179 s reel cap is a platform limit, not the target.

1. Choose the real image (the topical hook trick) before you write.
2. 0 to 3 s: show that real image as it is, push in to one region, credit the source.
3. First sentence: a fact or paradox, 10 to 16 words, voiced under 0.25 s.
4. Sentence 2 or 3: the bridge, pointing at one detail inside the image.
5. Problem, then build step by step (criteria 2, 4 and 9 hold the pace).
6. Payoff: restate the result with pictures the viewer already saw.
7. A short twist that recasts the opening claim.
8. Last spoken sentence: a call to action that names this video's subject.
9. Last 3 to 4 s: the end card.

Criterion 15 gates steps 2 and 3. Green-list images only: own screen recordings, a public chart or release post with credit, your own chart redrawn from published numbers, openly licensed media. Anything else (news photos of named people, social screenshots, film, TV, music or news agency clips) needs the owner's yes through the main firstmate and is never used silently. With no green-list image, the reel keeps the plain fact hook and the review says so.

## Pass Bar
No gate fails, total >= 36/48, and every criterion >= 2. Targets are for an explainer of about 90 s (1:30) at 1920x1080 (the owner's length target, 2026-12-01).
Final acceptance requires a Gemini 3.8 Flash review score of 9.0 or higher (out of 10.0) with all 6 hard gates passing (`aideos all-check <slug>` or `aideos gemini-review <mp4>`), verdict ACCEPT, and the captain's own watch, recorded with `aideos verdict <slug> publish|fix|reject` in `videos/<slug>/owner-verdict.json` (`aideos all-check` never writes it).

## Rubric

When a film has `design/look.json`, `aideos review` reports plan adherence as a non-gating score until it has been calibrated on the proof and two or three more films.

For a declared performance, anticipation may precede its narrated decisive word. Contact is bound
exactly to the measured word cue, with preparation and recovery checked separately. Criterion 3's
"start within 0.4 s" applies to SVG clips; for a performance the decisive moment (the hand meeting
the glider) is what must land on the word, and the review measures that contact frame. Approved
physical-action interpolation stays in `src/dl/performance/`; camera and UI motion retain their
existing easing rules. The short P0 Three integration slice uses a fixed camera and reports the
full camera/pacing rubric honestly. It is engineering evidence, not an accepted full explainer.

| # | Criterion | How to measure | Pass target | Method |
|---|---|---|---|---|
| 1 G | **One persistent stage** | element-level: of the elements visible at the end of beat k, share still visible (possibly transformed) in beat k+1; pixel-level fallback: layout correlation over 2 s | stage-clear events <= 1 per 30 s; median 2 s layout correlation >= 0.65 | deterministic (data and pixels) |
| 2 | **Carry-over with transformation** | at least 3 beat boundaries in which a named element persists and changes position, scale, shape or role (graph -> card in a flowchart); plan a distinct resulting state, finish the change during a camera hold on that object, and leave it framed for at least about 2 s | >= 1 per 17 s | deterministic from scene data + judge confirms it reads as the same object |
| 3 | **Visible cause and effect** | each narrated claim of mechanism has an animation whose start is within 0.4 s of the spoken keyword, and which moves the thing named | every beat with a verb of action | cue-vs-word timing deterministic; "does the animation show the claim" = judge |
| 4 G | **Camera that does something** | camera track with >= 1 move per 17 s; each move is a deliberate turn toward the next subject, arrives about one beat before its cue word, then holds for about 2.5 to 4 s; no move faster than 20% frame width per second | present, purposeful, settled | deterministic from compiled camera data; framing purpose = judge |
| 5 G | **Captions at placed position (default bottom)** | burned-in caption card at its owner-declared position, or, when no position is declared, in the format default band (widescreen 16:9: bottom 22% starting at 78%; vertical 9:16 reel: platform safe zone y 40-60%, bottom edge <= 60%, x 6-84%) for >= 95% of narrated time; text >= 36 px at 1080p (45 px default), <= 2 lines, no widows, caption words match narration, clear of stage art | pass | deterministic (OCR in the declared card or format default safe zone + word-timing diff) |
| 6 G | **Readability** | every on-screen text >= 24 px at 1080p (labels may be 20 px if non-essential), contrast >= 4.5:1, on screen >= 0.35 s per word | zero violations among essential text | deterministic (DOM/scene text measure; OCR + contrast on frames) |
| 7 G | **No overlap or clipping** | text-text and text-art intersection, off-safe-area content (96 px margin) | zero | deterministic (scene geometry) + judge for rendered edge cases |
| 8 G | **Audio sync** | each cue within 120 ms of its word; shot boundaries inside a pause; voiceover = film length within 100 ms | pass | deterministic (Whisper word times vs clip starts) |
| 9 | **Pacing** | the [house pace](#house-pace): no story hold > 2.5 s (the end card is excluded, see [stage timeline](REVIEW.md#stage-timeline-and-stillness)); mean beat length at most 10 s (shorter is fine); no dead air > 0.6 s; narration 155 to 205 wpm (review window 145 to 215) and every word still clear | pass | deterministic (compiled stage motion, also gated by the design check before render; frame diff, silencedetect, word count) |
| 10 | **Storyline** | a one-sentence problem is stated, each beat builds on the previous (no beat could be reordered without breaking), a payoff beat restates the result with what the audience has seen | >= 3 of 4 | vision/LLM judge on the beat filmstrip + script |
| 11 | **Accuracy and honesty** | every number and label on screen is said in the narration or marked "illustrative"; computed visuals come from the real computation | zero ungrounded | deterministic (existing `honest-data` rule extended to SVG text via OCR) + judge for semantic truth |
| 12 | **Loudness and mix** | delivered audio mastering target: -16 LUFS integrated; review pass range: -18 to -14 LUFS; true peak <= -1 dBTP; music minimum gap must be >= 12 dB under narration (design target: 18 dB) | pass | Criterion 12 compares aligned 400 ms stem windows that overlap speech on the shared voice activity timeline. A minimum gap below 12 dB fails. A soundtrack without music returns absent and is not a music-gap failure; no speech windows or unavailable/failed stem measurement returns unavailable and fails. Without an audio track, criterion 12 is skipped. See [review measurements](REVIEW.md#4-the-12-criterion-rubric) and [soundtrack mixing](AUDIO_LIBRARY.md#2-soundtrack-mixing) |

### House pace

Captain's decision, 2026-11-21, after watching the Signal video and reel: "I feel that 1.2x of the speed would
really fit this nicely. Honestly, I think that the reels that we produce are a bit slow to watch. I want a bit
more faster editing. By faster editing, I mean the story needs to pace up a bit by like 20-30% more speed."

Every new film, long and reel alike (they share one narration-locked timeline), is made at 1.2x the pace before
that decision. [`src/dl/pacingProfile.ts`](../src/dl/pacingProfile.ts) owns the numbers and derives each from
the old one, so the targets above (story hold, mean beat, dead air, words per minute, camera moves and holds) and
the silences between lines all move together:

- **Narration 1.2x.** A synthesizer with its own speaking-rate setting uses it (Kokoro: 1.05 in the pipeline, the
  smallest 0.05 step whose fixture take clears the 145 wpm floor, measured and not 0.75 times 1.2; 1.2 from 1 in scene
  films). One without (the cloned voice, Google, say) is re-paced line by line with a pitch-preserving time-stretch
  (`timeStretch` in `backend/pcm.ts`); the rate is part of each line's cache key. Whether the cloned voice reaches
  the 145 wpm floor at 1.2x is unverified: measure it with the real voice.
- **Clarity is measured, not gated in CI.** A faster-whisper small.en (CPU, int8) speech-to-text round trip on the
  `sample-explainer` fixture, word error rate against the script: before 9.8%, Kokoro 0.9 8.1%, WSOLA stretch 1.2x
  8.6%, ffmpeg `atempo` 1.2x reference 9.0%, Kokoro 1.05 6.8%; no content word misheard. See
  [the evidence log](evidence/verify/2026-11-21-faster-pacing-profile.md). Those numbers used sampled decoding and
  move by up to 2.6 points between runs of the same wav. Re-run the round trip with `bun run intelligibility`
  ([`scripts/intelligibility/round_trip.ts`](../scripts/intelligibility/round_trip.ts)) whenever the voice, a
  synthesizer's default speed, the house narration rate or `timeStretch` changes. It narrates the fixture with one
  voice as spoken and stretched to the house rate, transcribes both with openai-whisper `small` (the scene kit's
  engine) at temperature 0, and exits 1 when the stretch adds more than 2 points of misheard words (spelling choices
  such as "down sampling" forgiven). Its numbers are not comparable with the 2026-11-21 faster-whisper numbers above.
  See
  [its evidence log](evidence/verify/2026-11-22-intelligibility-round-trip.md).
- **Tighter gaps.** Silence between lines 170 ms (pipeline) and 350 ms (scene kit), chapter breath 750 ms.
- **Shorter beats, more camera.** Beats average at most 10 s (shorter is fine), the camera moves at least once per 17 s and holds
  2.5 to 4 s per subject, and no story picture holds still past 2.5 s.
- **Scaled minimum length.** The film schema refuses a film shorter than 10 s at narration rate 1, scaled by the rate
  (`minFilmSecAt` in `src/dl/pacingProfile.ts`): 8.3 s at the 1.2x house pace. The error reads `film is under 8.3s`.
- **More cuts, earlier hook.** At most 2.4 hard cuts per minute (2 before), a carry-over with transformation at least
  once per 17 s (20 before), and the reel's first word starts before 0.25 s (0.3 before). Each is the old value
  scaled by 1.2 in `src/dl/pacingProfile.ts`; the 10 to 16 word hook sentence is unchanged.
- **Unchanged and at least as strict.** Camera speed (20% of the frame width per second), captions,
  readability, overlap, audio sync and the reel caption safe zone. The 179 s reel cap is a platform limit; a
  reel cut budgets words from the long take's measured pace, so it speeds up with the long by itself.
- **Story length is a consequence, not a gate.** The story playing 20 to 30 percent shorter for the same script
  follows from the faster narration and tighter gaps; nothing enforces a story length target.

### Reel supplement

Applies to the 9:16 reel only, on top of the rubric above. Writing guidance is in the [Reel hook](DIRECTOR_GUIDE.md#reel-hook) rules; the measurement is in [REVIEW.md](REVIEW.md#reel-hook-criterion-15).

#### Reel caption platform safe zone (`REEL_CAPTION_SAFE_ZONE`)

YouTube Shorts, Instagram Reels and TikTok paint persistent UI chrome over vertical 9:16 frames:
- Top header (back, search, menu): `y = 0%..8%`
- Right action-button column (like, comments, save, share, remix): `x = 87%..100%`, `y = 40%..80%`
- Bottom info block (channel handle, title, hashtags, audio/playlist chips, Analytics/Promote chips, bottom bar): `y = 62%..100%`

Every 9:16 reel places burned-in captions inside `REEL_CAPTION_SAFE_ZONE` (`src/dl/fullScreenHeroLayout.ts`, shared by the native renderer, Render IR emitter, Studio editor, design check and measured review):
- **Vertical band**: `y = 40%..60%` of frame height (`defaultY = 0.50`, bottom edge always `<= 60%`)
- **Horizontal band**: `x = 6%..84%` of frame width (`centerX = 0.45`, `width = 0.78`), keeping clear of the right-hand button column
- **Lines and type**: at most 2 lines per phrase, readable phone size (`SUBTITLE_FONT_RATIO = 0.042`, 45 px at 1080w), strong active-word highlight and dark card backing
- **Stage clearance**: the stage camera shifts upward (`REEL_STAGE_CENTER_Y_RATIO = 0.29`, and reel `stage: "inset"` occupies `y = 27%..47%`) so diagrams, characters and text cards never collide with the caption band or the 8% top header.

| # | Criterion | How to measure | Pass target | Method |
|---|---|---|---|---|
| 15 | **Reel hook** | the first spoken word's start, the word count of the first sentence, and its opening words | first word starts under 0.25 s; first sentence is 10 to 16 words; no greeting or intro opener; any real picture in the first 3 s is on the green list (no picture passes with a fallback line); **gating** | deterministic (word timings and sentence punctuation, film data and `evidence/hook-rights.json`); skipped when words are missing |

## Anchors for scoring (0-4)
- 0: Absent
- 2: Partly
- 4: Clearly good
