<!--
File Description: Documentation and usage reference for aideos deterministic video checks and the all-check review and repair loop.
-->

# aideos review: deterministic checks and all-check

Video quality verification in Aideos uses deterministic measurements (`aideos review`), the export gate (`aideos gate`), and the owner's own watch verdict (`aideos verdict`), composed with an agent repair loop in `aideos all-check` (section 2):
1. **Deterministic Checks (`aideos review`)**: Precise numerical measurements (OCR caption-card coverage, layout correlation, audio loudness, camera motion frequency, reel length, reel hook, narration flow).
2. **Export Gate (`aideos gate`)**: Confirms a rendered film is finished before shipping (see [Export Gate](EXPORT_GATE.md)).
3. **Owner Verdict (`aideos verdict`)**: Records the owner's own watch decision (`publish`, `fix`, `reject`) in `owner-verdict.json`. Automated tools never write it.

---

## 1. Deterministic Review (`aideos review`)

`aideos review <slug|mp4>` measures a rendered video and writes `review.json` (or `review.reel.json` for a reel) plus evidence frames. It is deterministic (same video, same report),
needs only `ffmpeg`, `ffprobe` and `tesseract`, and works on any mp4, not just aideos films. It is
the numbers layer; any future cross-family model judge is advisory and never blocks delivery.
When film data is supplied, it must match the reviewed format: long reviews use the long film and reel reviews use the derived reel film (or the shared long film for an identity reel). Stage facts describe that format's whole timeline.

```bash
aideos review hnsw-explainer                       # slug: reviews every rendered format (long and reel)
aideos review hnsw-explainer --format reel          # explicit format (long or reel)
aideos review path/to/video.mp4 --film film.json --words voiceover_words.json
aideos review path/to/video.mp4 --direction cinema --evidence cinema-evidence.json --words words.json
aideos review video.mp4 --words script.json        # narration text only: caption match and number grounding, no timings
aideos review hnsw-explainer --format reel --pacing-profile reel-fast   # opt-in reel pace window (up to 240 wpm)
bun run review -- <slug|mp4> [--format long|reel] [--direction canvas|cinema] [--evidence file] [--pacing-profile reel-fast] [--json] [--no-ocr] [--out dir]
```

Exit code: `0` all gates passed, `1` a gate failed, `2` the review could not run (missing file,
no ffmpeg). Output: `<out>/review.json` for long, `<out>/review.reel.json` for reel (a slug writes into `videos/<slug>/`, an mp4 into
`.frames/review/<name>/`, `--out` overrides) and `<out>/review/<criterion>-<seconds>s.jpg` (or `<out>/review.reel/` for a reel) for the
moments behind each failed criterion. The schema is `ReviewReport` in `backend/review/types.ts`.

### What it measures

| # | Criterion (gate in bold) | Measured from | Pass when |
|---|---|---|---|
| 1 | **One persistent stage** | pixels (ink layout correlation with 2 s earlier, stage-clear events; on a light ground the caption card is left out of the stage ink, ink is read against the story ground and the end card is not measured) and film data (beats that keep the previous elements on stage) | median correlation >= 0.65, <= 2.2 stage clears per 30 s (explainer window; a declared launch film uses the [kinetic launch profile](#kinetic-launch-stage-profile-opt-in)), >= 60% of beat boundaries keep their elements |
| 2 | Carry-over with transformation | film data only: an element stays across a beat boundary and is transformed | >= 1 per 17 s |
| 13 | Look plan adherence | when `design/look.json` is available, scene motion, carried objects, camera poses, device spacing and stage treatment are checked against the plan as a non-gate score; on a character film each planned performance is checked by its evaluated contact frame against its decisive word (anticipation may start earlier, no clip at the cue is needed), its character id and version, and its actor and prop on stage in this output | all planned shots follow the plan; this rendered-output score remains non-gating until calibrated on the proof and two or three more films. Design build acceptance is a separate gate; see [Production pipeline](PRODUCTION_PIPELINE.md#look-and-design-delivery) |
| 3 | Cues aimed at spoken words | film clips against word timings, compared with chance; declared Three performances contribute their evaluated contact events | clip starts and performance contacts land on word starts clearly more often than chance |
| 4 | **Camera that does something** | film data only (the solved framing of each shot, or a scene camera track) | >= 1 move per 17 s, none faster than 20% of the frame width per second (a scene camera also fails the design check on a zoom jump over 0.8% a frame or a pan acceleration over 0.3 widths per second squared) |
| 5 | **Captions at placed position (default bottom)** | OCR of full-resolution frames every 2 s; captions are read by a second pass over the caption region alone (declared card, else the format default band), redrawn as text against its local background so a card reads on a light or dark ground, and caption words must also meet the 3:1 contrast floor | caption band in its declared rectangle (widescreen: bottom quarter `y > 75%`; 9:16 reel: platform safe zone `REEL_CAPTION_SAFE_ZONE`, `y 40-60%`, `x 6-84%`) in >= 60% of narrated moments, <= 2 lines, words match the narration |
| 6 | **Readability** | OCR box height (normalised to a 1080 short side) and pixel contrast | <= 58% of words under 18 px, <= 10% under 3:1 contrast |
| 7 | **No overlap or clipping** | OCR boxes overlapping, text inside the edge margin, canvas node overlap | <= 10% of sampled frames affected |
| 8 | **Audio sync** | audio vs video length, film length, shot boundaries vs word timings | lengths within 0.1 s, no shot boundary through a spoken word |
| 9 | Pacing | compiled stage motion plus frame difference (static holds, and hard cuts: a jump at least twice as large as the frames beside it, so camera moves and pops do not count), word timings or silence (dead air, pace), film shot lengths (mean beat) | house pace: no story hold over 2.5 s, <= 2.4 hard cuts per minute, no pause over 0.6 s, 145 to 215 wpm, mean beat at most 10 s (shorter is fine) |
| 11 | Numbers grounded in narration | OCR numbers vs spoken numbers (digits and number words) | every on-screen number is said |
| 12 | Loudness and mix | `ebur128` on the delivered MP4; when film soundtrack data is available, isolated music and narration stems over 400 ms windows overlapping speech on the shared voice activity timeline | -18 to -14 LUFS, true peak <= -1 dBFS, and music at least 12 dB below narration (design target 18 dB) |
| 14 | **Reel delivered length** | video container, audio stream and picture durations | <= 179 s including the end card (measured duration within DELIVERY_CONFIG.reel.maxSec); fails when ffprobe cannot measure the duration; evaluated on reel reviews |
| 15 | **Reel hook** | timed narration words (`punctuated_word` for sentence ends); film data for a real picture in the first 3 s and its rights record | first word starts under 0.25 s, no greeting or intro opener, and any real picture in the first 3 s is on the owner's green list; evaluated on reel reviews, gating (owner answer 2026-12-01) |
| 16 | **Narration flow (no mid-sentence gaps)** | timed punctuated narration words plus acoustic silences (`silencedetect`) | zero silence gaps over 0.35 s strictly inside any sentence (inter-sentence and chapter pauses are allowed); evaluated when timed narration words are supplied, skipped when words carry no sentence punctuation |

### Stage timeline and stillness

`backend/stageTimeline.ts` owns `moving` / `holding` spans inside `story` / `end-card`
segments. It reads compiled scene and camera data in each output crop, so no video render is needed.
Design checks reject a story hold longer than 2.5 seconds (the house pace) with its times, format and shot ids.
Hidden or off-frame SVG animation does not count as motion. SVG rendering uses the shared
authored/animated opacity resolver; continuity and stage/review visibility use that resolver with
the shared 0.05 cutoff.

Projected SVG occupancy (`prepareSvgProjection` in `backend/designCheck/insetRegion.ts`, used by the
inset, caption placement, Three foreground and reel visible-text checks) defaults to the same 0.05
cutoff, so faint art such as a 0.1 opacity ghost grid counts as visible and can fail when it
overlaps a region it must keep clear.

Measured pacing combines these scene spans with pixel freeze measurements. Both are clipped to the
story before applying the same three-second limit. A run crossing into the end card keeps only its
story portion; the fixed end-card hold is intentional. Verification uses the same story boundary for
silence. Films without a compiled scene still receive pixel freeze checks. Geometry does not
establish occlusion or judge animation craft.

### Reel hook (criterion 15)

`hook` runs on reel reviews only and is a gate: a failed hook fails the review and `aideos review` exits 1 (owner answer 2026-12-01, story algorithm Q4). It reads the narration's timed words: the first word's
start, the number of words up to the first sentence end (`.`, `!` or `?` on a word's `punctuated_word`,
ignoring abbreviations such as "U.S."), and whether the first sentence opens with a greeting or intro
("hey", "welcome", "in this video", "today we", "let's talk about", and similar; the list is
`GREETING_OPENERS` in `backend/review/criteria.ts`). Thresholds are `THRESHOLDS.hook` in
`backend/review/thresholds.ts`. It is `skipped`, never a pass, without timed narration or when the
words carry no sentence punctuation (a bare Whisper word list), because the first sentence then cannot be
measured.

The check also enforces the real-image hook (owner answer 2026-12-01, Q3: every reel). It reads the film's
image overlays, footage clips and scene-film pictures (the `raster` assets of `film.scene`; `readPictureSpans` in `backend/review/source.ts`) and the rights records in
`evidence/hook-rights.json` beside the package (`{ "pictures": { "<src>": { "rights": "green" | "amber" | "red" } } }`). Entries for user assets are derived from the asset rights log (`docs/USER_ASSETS.md`, section Rights); the others are written by hand.
Pictures on screen before `THRESHOLDS.hook.imageWindowSec` (3 s) are judged:

- No real picture: the hook passes and the summary carries a fallback line that names what is missing (no green-list image in the opening) and what to do (add one and record it, or keep the plain fact hook). The review never blocks a reel silently on a missing image.
- A green picture: passes and is named in the summary.
- Any other picture (rights unclear because there is no record, amber, or red): fails loudly with "it needs the owner's yes before this reel ships". Tell the main firstmate about an amber picture. Never use one silently.

A scene picture counts from the first frame its opacity can be above zero (the asset opacity, the start of the opacity ramp on its opacity track, or an opacity clip on it), and its `src` is the key in the rights file. Calibration is unaffected: the three reference videos are long cuts that criterion 15 never runs on.

The thresholds come from the reference-video study (first word at 0.0 s), not from the three calibration videos, which are long cuts the check never runs on. Re-measure
on real reels before changing a value.

### House pace

Criterion 9 reviews every format at the house pace (the captain's 2026-11-21
decision): 145 to 215 words per minute, a mean beat of at most 10 s (shorter is fine and is the intent), no pause
over 0.6 s and no story hold over 2.5 s. The window is 1.2x the 120 to 180 wpm it replaced. The numbers come from
`src/dl/pacingProfile.ts`, not from the calibration videos.

### Derived-reel retained-plan resolution, declared edits, short captions and `cinema` direction

- **Retained-plan provenance (`backend/reelCut/keptLook.ts`, `backend/reelCut/store.ts`)**: `formatInputs` and `loadFilmFacts` resolve look-plan provenance alongside film and word inputs. Long films and identity reels use the long look plan (`planSource: "long"`). Derived reels narrow the long plan through validated `reel/cut.json` drop decisions (`planSource: "kept-from-cut"`) rather than inferring expected shots from whatever rendered, so a missing retained shot still fails `plan-adherence`. Missing `reel/cut.json` reports `missing-cut` (`skipped`), and hash/fingerprint mismatches report `stale-cut` (`fail`).
- **Declared edits and `cinema-evidence.json` (`backend/review/cinemaEvidence.ts`, `backend/review/pixels.ts`)**: Declared transitions from `film.declaredEdits` or a sidecar `cinema-evidence.json` (strictly validated against the reviewed MP4's SHA-256; stale or mismatched sidecars are rejected and cannot certify the video) separate authored editorial cuts from raw pixel-diff spikes, reporting unexplained pixel disruptions separately with timestamp evidence.
- **Short captions and HUD-collision diagnostics (`backend/review/ocr.ts`, `backend/review/captionRegion.ts`)**: Valid 1-2 word captions (such as "Matrix A", "65,536", "0.39%", "Billing.") qualify inside their resolved caption rectangle when their recognized text matches the scheduled phrase or spoken narration (including spoken-to-digit number equivalence), while genuinely missing captions fail and unrelated scene labels cannot impersonate captions. On 9:16 reels, overlap with Shorts/Reels HUD zones (top header y 0-8%, right action column x 87-100% y 40-80%, bottom info band y 62-100%) is reported separately via explicit HUD-collision diagnostics (`hudCollisionFrames`, `hudCollisionShare`, `hudCollisionZones`) rather than misreporting a visible caption as absent.
- **Opt-in `direction: "cinema"`**: In `cinema` direction (`--direction cinema`, verified sidecar `direction: "cinema"`, or `film.direction === "cinema"`), criterion 1 (`persistent-stage`) verifies intra-shot layout stability, zero blank/corrupt frame runs and declared transition alignment instead of penalizing deliberate cross-cut color-world shifts; criterion 9 (`pacing`) does not enforce the 2.4 cuts/min ceiling on declared transitions while still failing static holds, dead air and out-of-range speech pace. All objective truth and technical gates (sync, loudness, speech masking, readability, overlap/clipping, grounding, narration flow, reel length and hook) stay strictly enforced.

### Kinetic launch stage profile (opt-in)

Criterion 1 is calibrated on explainers: one stage that transforms, a layout that correlates 0.65 with two seconds
earlier, at most 2.2 stage clears per 30 s. A kinetic launch film restages on every feature on purpose, so each
feature is a different composition. `kinetic-launch` is for owner-classed launch films only. The film declaration is
the only way to opt in: `stageProfile: "kinetic-launch"` in `design/design.json` (which `aideos design build` copies into
the film) or in the film itself. Absent, every review uses the explainer window above. Every printed review and every
all-check round record names the profile that scored criterion 1 (`stage profile: default` or `stage profile: kinetic-launch`).
When criterion 1 was not scored, the printed review says `stage profile: not scored` and the round record names no profile.
A `kinetic-launch` report records it as `metrics.stageProfile` on criterion 1.

The profile changes only two numbers of criterion 1, in `THRESHOLDS.persistenceProfiles`: the layout-correlation floor
(0.65 to 0.30) and the stage-clear ceiling (2.2 to 4.0 per 30 s). The element-boundary carry floor (60%), the light-ground
measure and every other criterion (overlap, pacing, hard cuts, captions) are shared with the default. A report that used it
also records the window in the criterion thresholds.

Calibrated 2026-12-13 on Bolo Reimagined (long cut, music led), through the same method as the explainer cutoff: keep
the accepted film on the passing side with room, keep the rejected side failing.

| film | median | clears per 30 s | boundary carry | owner | default | kinetic-launch |
|---|---|---|---|---|---|---|
| Bolo Reimagined round 1 (one object, one stage) | 0.94 | 0 | 100% | passes | pass | pass |
| round 2 d6 (a composition per feature) | 0.344 | 3.6 | 100% | "really, really good" | fail | pass |
| round 2 d4, d5 (same cut, earlier exports) | 0.33 | 3.6 | 100% | not shown | fail | pass |
| round 2 d3 (cuts between panels) | 0.25 | 4.2 | 36% | not shown | fail | fail |
| round 2 d2 (cuts between panels) | 0.21 | 4.2 | 36% | not shown | fail | fail |
| explainer RAG (recorded) | 0.50 | 5.5 | n/a | rejected | fail | fail |

The evidence is one owner-accepted launch film and its own earlier drafts, so the floor sits 0.044 under the accepted
cut. Re-measure on the next launch film the owner accepts before tightening either value. `bun run calibrate:review`
re-checks these films through its launch references (see Calibration). The explainer references A, B and RAG keep
their recorded ordering under the untouched default window.

### Reel pacing profile (opt-in)

Criterion 9 keeps its 145 to 215 words per minute window for every review. A reel review may opt into
the `reel-fast` profile (`--pacing-profile reel-fast`, or `pacingProfile` on a `ReviewRequest`), which
raises only the upper bound to 240 words per minute (the 200 it allowed before the house pace, scaled by 1.2).
The lower bound is the house floor, the profile is ignored on a long review, and a report that used it records
`pacingProfile` in the pacing metrics and the window in its thresholds. Profiles live in
`THRESHOLDS.pacingProfiles`.

A character film (Three stage) is measured in the reviewed output's own crop: a cast member is on
stage when at least half of its projected posed box (outline included) lies inside that output, a
cast member no performance draws is hidden and never present, and the camera is the compiled track
projected into that output, so a pan can be a move in the reel and drift in the wide cut. Each
performance's contact is the first frame its own evaluator holds the prop; the recorded cue frame is
never trusted. `review.json` carries `stageTruth` for that output (characters drawn with id, version,
rig, and hash, hidden cast, per-shot presence, contact against the cue, camera, and the list of what is
unmeasured: pixel visibility and final occlusion, face appeal, finger contact, silhouette and weight).
Presence is projected geometry, not pixels.

Criterion 10 (storyline) is not deterministic and is left to the model judge. A criterion whose
inputs are missing is `skipped`, never `pass`: the camera is never guessed from pixels, carry-over is
never measured by pixel overlap in place, and captions are skipped for a silent video with no
narration. Every threshold lives in `backend/review/thresholds.ts`.

The first line of the `aideos review` text summary is `PASS` or `FAIL` for the gates. When every gate
passes but a non-gate criterion failed, it reads `GATES PASSED WITH <n> NON-GATE FAILURE(S)` instead of a bare
`PASS`; the failing criteria are marked `FAIL` in the lines below it. A gate that could not be measured is named after
`NOT CHECKED:` in that line and marked `not checked` below, because it is not a pass. The review never says a film is
finished: only the [export gate](EXPORT_GATE.md) (`aideos gate`) does.

For a film with configured soundtrack music, criterion 12 measures music against narration from the
review mixer's isolated stems, considering only 400 ms windows with any speech overlap according to
the shared voice activity timeline documented in [Audio Library and Management Commands](AUDIO_LIBRARY.md#2-soundtrack-mixing).
The stems are the mix the film ships with: the narration and music buses are split from the emitter's resolved audio
and mixed by `aideos-encode --mix-wav` (see [NATIVE_ENCODE.md](NATIVE_ENCODE.md#stems-without-a-picture---mix-wav)),
with no browser, and a mono narration plays at -3.01 dB per channel, as in the delivered film. A film `nativeSupport`
refuses, such as one with a still-image hero, is not delivered and has no stems; it, and a machine without the built
native binaries, gets an unavailable measurement with the reason. Missing or unusable stem data fails the mix criterion instead of silently passing it. A window that ffmpeg reports as `-inf` (digital silence) counts as zero energy, not as unusable data. A film with no music skips this part
of the criterion. MP4 loudness and true peak are measured from the delivered file, including any
post-render mastering. The delivery master targets -16 LUFS integrated within 0.5 LU and -1 dBTP;
the review rubric keeps its wider -18 to -14 LUFS acceptance window.

### Two design constraints from the audit

- **Carry-over is not pixel overlap.** Overlap in place rewards a diagram that simply sits still
  (it scored the rejected video higher), so carry-over comes from element identity in film data.
- **Camera is not phase correlation.** A static dot grid and HUD dominate global correlation and hide
  every real camera move, so the camera comes from film data. A foreign mp4 reviewed without
  `--film` reports the camera as `skipped`.

### Trust a pixel-derived reference metric only after a second method

A metric measured from pixels (camera motion, ink coverage, stillness, contrast, edge density) is a
hypothesis until a second, different measurement method agrees with it. The reference study's first camera
tool called a video 80% still; a second method on the same frames found 65% of it moving, and a style target
built from the first answer would have encoded a wrong rule. This is the same lesson as the two design
constraints above (global phase correlation hid every real camera move).

- **Gate.** The metric may enter a look target (`design/look.json`, the look brief), a style bible or a
  threshold in `backend/review/thresholds.ts` only after a second method agrees with the first within a
  tolerance stated before the comparison (for ratios, 10 percentage points unless the note names another).
- **Independent.** The second method must fail differently from the first: a multi-tile sub-pixel
  correlation with captions masked against a global one, or film data against pixels. A re-run of the same
  tool, or the same method with other settings, does not count.
- **Record.** Write both numbers, both method names and the tolerance together, next to the use of the
  metric (the look brief, the style note or the threshold comment).
- **Disagreement blocks.** If the two numbers differ by more than the tolerance, the metric stays out until
  someone explains why. Do not average the two or pick the one that suits the target.

References give measurable craft only (cadence, contrast, camera), never a creator's identity or likeness.

aideos study applies this rule to every pixel-derived number of a reference study; see STUDY.md.

### Calibration

`bun run calibrate:review` re-runs the three reference videos and fails unless the tool still
reproduces their recorded ordering and gate outcomes. The mp4s are the captain's own and are not in
the repo: point `AIDEOS_CALIBRATION_A` (the preferred explainer), `AIDEOS_CALIBRATION_B` (the
selected comparison explainer) and `AIDEOS_CALIBRATION_RAG` at them, optionally with `AIDEOS_CALIBRATION_A_WORDS`,
`AIDEOS_CALIBRATION_B_FILM` and `AIDEOS_CALIBRATION_B_WORDS`.

The kinetic launch references are optional and independent of the explainer ones. Each check runs when its variable
is set, also when A, B and RAG are unset (the explainer section then reports that it did not run). With no launch
variable set, missing explainer references still exit 2. Each launch video is measured once and criterion 1 is scored
under both windows:

- `AIDEOS_CALIBRATION_LAUNCH_ACCEPTED`: the accepted Bolo Reimagined round 2 cut (d6). It must fail the default window
  and pass `kinetic-launch`. `AIDEOS_CALIBRATION_LAUNCH_ACCEPTED_FILM` optionally adds its film data (boundary carry).
- `AIDEOS_CALIBRATION_LAUNCH_ROUND1`: round 1, one object on one stage. It must pass both windows.
- `AIDEOS_CALIBRATION_LAUNCH_REJECTED`: comma-separated cut-between-panels drafts (round 2 d2 and d3). Each must fail
  `kinetic-launch`.

The explainer references, measured on 2026-10-01:

| | A (preferred) | B (selected comparison) | RAG |
|---|---|---|---|
| layout correlation, median | 0.85 | 0.69 | 0.50 |
| stage clears per 30 s | 1.7 | 2.6 | 5.5 |
| caption coverage | 81% | 0% | 0% |
| words under 18 px | 51% | 66% | 62% |
| hard cuts | 0 | 0 | 1 (two panel wipes; read as 8 before 2026-12-25) |
| gates | all pass | persistence (stage clears), camera, captions, readability fail | persistence, captions, readability fail |

The persistence pixel cutoff is 0.65: A (0.85), selected reference B (0.69), and the captain-
accepted DNS film (0.68 on the final render; 0.69 in the independent recomputation) pass the layout
correlation cutoff, while RAG (0.50) fails. This leaves a measured 0.15 gap on either side of the
cutoff. While reference B passes the layout correlation cutoff (0.69 >= 0.65), it still fails the
persistent-stage gate on stage clears per 30 s (2.6 > 2.2). Stage-clear and element-boundary carry
thresholds still independently catch clears and lost film objects. The DNS reading comes from the
2026-10-12 production report, sections 4 and 5.

The calibration videos are all dark grounds. On a dark ground the dark caption card blends into the ground,
so it was never part of the measured ink. On a light ground (story median gray >= 128,
`persistence.lightGroundMin`) the same card is the largest ink mass, and every caption swap read as a
stage clear (the Phase 1B paper film: 3 clears, 3.85 per 30 s, on both engines). The ground is read from the
story frames, before the end card, and decides the path. A dark ground keeps the calibrated measure unchanged:
every frame, whole-frame, with the 0.01 coverage floor, and the per-30 s denominator is the video duration (so
distillation long keeps its end-card clear). A light ground is measured differently in three ways. The stage
meter leaves the caption card out of the stage ink (the declared card when the film places captions, otherwise
the format default caption band). Ink is taken against the stable story ground, not each frame's own median, and
the low-coverage skip drops to `persistence.lightInkFloor` (0.001), because sparse artwork on paper sits well
under 0.01 and a wiped hairline stage must still register a clear while a blank textured paper ground (no pixel
beyond `inkLevels` from the ground) never counts as a stage. And the measure stops where the compulsory end card
begins, with the per-30 s denominator the story length: a light end card is a near-paper panel that always
collapses the stage ink, a false clear that every light film would pay. Measured 2026-11-28: the paper film
passes with 0 clears and correlation 0.71 (Native) and 0.72 (Remotion). The four finished dark films keep their
pass and their numbers.

Re-run it after changing any threshold or the pixel analysis; the thresholds were set between A and
the others with margin, and the rubric's 95% caption target is not met even by A at 2 s sampling
(captions change between samples), so the gate is 60%.

---

## 2. The whole check in your own agent session (`aideos all-check`)

`aideos all-check <slug>` is the single command (and the `all-check` skill, see below) that checks and
fixes a film on **both formats**: it composes native render, `aideos review`, `aideos gate`, frame checks,
and the fix-and-repeat loop.

All-check also maintains `videos/<slug>/acceptance.json`, with one acceptance record for each format. Each
record binds the measured result (and any future advisory judge draws) to the hashes of the film manifest
and rendered MP4, so a changed film is reported as stale and an earlier verdict does not apply. Measured
gates settle the acceptance state; when no advisory judge has run, the record settles with `judged: []`
("not judged"). The Check lens reports the state against the film supplied by Studio, and it may change if
export preparation changes the film. See the [Studio
workflow](WORKFLOW.md#4-interactive-web-studio-workflow-editor) for what the Check lens displays.

```bash
aideos all-check hnsw                                     # default: 6 rounds
aideos all-check hnsw --rounds 8
aideos all-check hnsw --agent codex --model <id>          # start a replacement agent on purpose: claude, agy, codex or opencode
aideos all-check wait hnsw                                # block until the result file exists, print status and paths
aideos all-check status hnsw                              # rounds so far
```

### What happens

1. **Preflight** (before any agent starts; one message listing each problem with its exact fix): the video
   package, its voiceover, ffmpeg/ffprobe, tesseract, Herdr 0.8.0+ with a reachable server, and the replacement
   agent's CLI (only when one must be started; Herdr and that CLI are skipped for an in-session run).
2. **One run per video.** `videos/<slug>/all-check/lock.json` records the Herdr socket, workspace and pane running the agent (for an in-session run: the user's own session, live while its pane or agent process is). A second
   run is refused and pointed at it. A pane that is gone or has returned to its shell makes the lock stale.
   If Herdr cannot confirm pane or process state, all-check keeps the lock and reports the query error with a retry hint;
   it never treats an indeterminate result as stale.
   A tmux-era lock is refused with its exact deletion path; remove it only after that old run is over.
3. **Who fixes: the session that started the film.** Start records that session in `videos/<slug>/origin-session.json`
   (`backend/agentSession/originSession.ts`): its harness (claude, codex, agy, opencode, from `AIDEOS_AGENT`, the
   Herdr pane's detected agent, `AI_AGENT` or the harness's own variables), its model (`AIDEOS_AGENT_MODEL`,
   `ANTHROPIC_MODEL` for claude, or the `--model` on the agent's own command line; otherwise `null`, because
   some harnesses do not expose it, and then the harness uses the model the user configured for it) and its Herdr pane.
   - **In-session (the normal case).** Run from that agent session, all-check starts no agent. The brief
     (`all-check/brief.md`) is addressed to the session itself: it runs `all-check round`, reads the measured
     and gate feedback in the output, and fixes the film with its own harness and model. A round run from another terminal
     types the review result into the originating session's Herdr pane (`herdr agent prompt`, `backend/allCheck/feedback.ts`)
     instead of starting anything.
   - **Origin session still running (plain terminal).** When the film's recorded originating session is alive, or its liveness cannot be determined (treated as alive), no second agent starts: the lock follows that session's pane or process, the first round runs in the terminal, and its review is typed into that session's pane. A recorded session with neither a pane nor a process is never replaced implicitly; pass `--agent`/`--model` to do that on purpose.
   - **Replacement (only when the recorded session is verified gone, or `--agent`/`--model` is passed).** `brief.md` and
     `launch.sh` are written and a new unfocused Herdr workspace named `all-check: <slug>` starts the agent with all
     permissions pre-approved, for example `claude [--model <model>] --dangerously-skip-permissions "<prompt>"`,
     `codex [--model <model>] --dangerously-bypass-approvals-and-sandbox "<prompt>"`, `opencode [--model <model>] --prompt "<prompt>"`
     or `agy --model <model> --prompt-interactive "<prompt>" --dangerously-skip-permissions`. It inherits the recorded
     session's harness and model; precedence is the flags, then the recorded session, then the optional
     `videoModels.generation` override (see "Video model policy" below), else all-check refuses and says to pass
     `--agent`/`--model`. A model that is not recorded is left to the harness (agy always needs an explicit model).
   Inside Herdr, the replacement workspace opens on the caller's server. From a plain terminal,
   it opens on the running default server. If no server is reachable, preflight tells you to start `herdr`
   and detach with `ctrl+b q`. Install Herdr with `brew install herdr`.
   Click the workspace or use the printed server-specific `herdr agent attach` command to watch or step in.
   `launch.sh` exports the caller's `HOME`, `PATH`, `AIDEOS_VIDEOS_DIR` and config variables before starting
   the agent.
4. **The agent runs the loop** with these commands (all `aideos all-check <sub> <slug>`, also spelled
   `all-check-<sub>`): `round --format long|reel|both` renders the film natively, backs up `film.json`
   and the reel package (`all-check/backups/`), runs the measured review and export gate, records advisory
   judge status (`not-judged`), and extracts stills every 4 s. `frames --round N --format F --clean | --issue "..."`
   records the agent's own frame check; `rollback --round N` restores a backup; `finish` closes the run.
   Order: long until it passes, then reel, then one final `round --format both`. A film whose production
   controls select one format checks only that format: `round` defaults to it, `both` means just that format,
   and the other format is refused. Two rules are enforced by the tool, not the prompt: a round that regresses
   against the best earlier round (compared on the formats both measured) restores that round's `film.json` and
   reel package automatically and says "ROLLED BACK"; and a new round is refused until the previous round's
   frame check is recorded.
5. **Pass** = per format, the measured checks pass (`aideos review`: no failed gate; soft failures are listed,
   not blocking), AND the [export gate](EXPORT_GATE.md) calls the format finished, AND the agent's frame check
   is clean. Each round records `judge: { status: "not-judged", advisory: true }`. **All good** = one round
   holds a passing long and a passing reel, each at its own current film hash when `finish` runs (long at
   `film.json`, reel at `reel/film.json` or the shared film for an identity reel), and the reel fits the
   delivered length cap including the end card.
6. **Stop.** After the round budget (`--rounds`, default 6; a round past it is refused) `finish` reports the best
   round honestly and everything that still fails. When the run did not pass, `finish` also restores the best
   round's `film.json` and reel package (the replaced long manifest is kept as `all-check/backups/film.before-finish.json`; per-round reel packages remain under `all-check/backups/`) and keeps
   that round's renders as `final-long.mp4` and `final-reel.mp4`, so the package ends on the best film, not the last
   experiment. An interactive agent that stops at a summary without running `finish` is covered twice: the launch
   script runs `finish` if the agent process exits, and `all-check wait` closes the run itself from the measured
   records after 10 minutes (`--idle-min`) idle or blocked with no round running for this film. A working
   status resets the timer. Unknown agent status falls back to screen changes. A blocked agent prints an
   attach hint once. The workspace stays open for reading. On the next start of the same film, aideos closes
   its previous workspace only if every pane is provably at an idle shell.
7. **Result.** `videos/<slug>/all-check/` gets `report.md`, `result.json`, `round-N/<format>.md|.json` (measured
   checks, export gate, failures, advisory judge status), the measured reports, the rendered `round-N/<format>.mp4`,
   the stills `round-N/<format>-frames/`, `backups/film.round-N.json` and `backups/reel.round-N/`, and
   `final-long.mp4` + `final-reel.mp4`. A macOS notification is sent; on a pass the final videos open.
   `aideos exit` logic runs only if the studio was not already running when all-check started.
   `aideos all-check wait` exits 0 all good, 1 not all good, 3 still running at the timeout, 4 the agent pane
   closed or returned to its shell without a result.

### Rules for the fixing agent

It works in the main aideos folder on `videos/<slug>/` only (`videos/` is gitignored, so a git worktree would
not contain the video). A fix that needs aideos code (`src/`, `backend/`, `editor/`) goes into a treehouse worktree
and a PR, never edits on main. Scratch files (patch scripts, notes) belong in `all-check/scratch/`, never the repo
root: `launch` records the repo's dirty paths in `all-check/repo-baseline.json`, and each `round` and `finish`
lists anything new outside the package as a rule violation (in the round output, `report.md` and `result.json`).
Read `design/LOOK.md` first: a fix may change motion freely, but changing a shot's treatment or the cast means
editing `look.json` and passing `aideos look check` before the next round.

### The skill

`.agents/skills/all-check/SKILL.md` is the skill for Claude Code (`.claude/skills` is a link to `.agents/skills`)
and Antigravity (agy reads `.agents/skills/` of the project it is started in; confirmed with a real run). Asking
"run all-check on hnsw" starts the command above, waits for the result file and reports the measured status and
final video paths. The skill also lists the single commands (`aideos render`, `reel`, `review`, `gate`, `verdict`,
`exit`) for one-off use.

---

## 3. Video model policy (`aideos.config.json`)

The committed `aideos.config.json` at the repo root is the one place the video models are written down
(loader: `backend/aideosConfig.ts`):

| Role | Agent | Model | Read by |
|---|---|---|---|
| Generation and fixing | the user's own agent session | its own model (recorded in `origin-session.json`) | `aideos all-check` (in-session, or a replacement that inherits it), server look and design (`backend/aideosConfig.ts`) |
| Optional `generation` override | `claude` or `agy` | any model id | only when no session is recorded for the film; absent by default (not set in the committed config) |

Gemini 3.1 Pro is not part of this: `forbiddenGenerationModels` lists `gemini-3.1-pro`, and `all-check` refuses it
(exit 2, with the message naming the override) unless the run passes `--allow-forbidden-model`. Per-run overrides:
`aideos all-check <slug> --agent agy --model <id>` (agy requires an explicit `--model`). No fix or revision model
is hard-coded: if you work in Codex, Codex fixes; in Opus, Opus fixes. A missing or malformed config is an error,
not a silent default.

Run `bun run eval:look -- --plans <look.json-or-directory> [--min percent]` before changing look-treatment criteria wording.

## Dots stage evidence

`review.json` stage truth names the effective treatment for every cast member in each shot.
`dots-v1` never implies a new rig or a different action. Captions and SVG
planes remain outside the treatment. Unknown treatments fail with their field
path, and a dots resource hash mismatch requires rebuilding the design.

Compare the same action, camera, crop and absolute frames in cel and dots.
Inspect the eyes, mouth, hands and prop edges at phone size. A held pose should
have identical lossless frames and near-zero H.264 frame difference; moving
surfaces must carry their samples without sparkle or hidden-surface leaks.
The dots raster test, `backend/journeys/character_dots_pixels.journey.ts`, measures these
properties; J3/J4 in `backend/journeys/j3_j4_dots.journey.ts` checks Player/export
parity and both crops. These checks do not award facial appeal or turn short
engineering excerpts into full-film review passes. Record render seconds per
video second, peak process-tree memory and disk alongside the actual clips.

### Owner-placed captions

With film metadata, OCR checks the declared caption rectangle in each reviewed format. A phrase
crossing a cut keeps its start placement. Without placement metadata, the existing bottom-quarter
measurement and thresholds apply. The `bottom_captions` result key remains stable for existing
report consumers.

The design check reports out-of-bounds cards and inset collisions as `caption-placement` errors.
Art intersecting an owner card produces a warning naming the art, format, shot and sampled frame;
locked cards stay fixed. The Edit caption bar uses the same geometry check for its red warning.
For CanvasGraph films, the report warns that placed-card collisions against graph art were not checked:
its 3D projection is deliberately out of scope for the collision geometry. Review of the placed position
remains the safety net for CanvasGraph films; scene-art and posed-character collision checks remain active.
Automatic placement and suggestions are outside this feature.

Caption word measurement runs `aideos-render measure` on the vendored native Geist at weight 700 (`backend/review/captionMeasurements.ts`),
one call per batch of unmeasured words, with no browser. Chrome lays a run out in 1/64 px units and rounds its width up,
so the native width is rounded up to 1/64 px the same way: on 3081 words at two sizes every width equals the Chrome one,
and 180000 phrase layouts across card widths break at identical indices. A machine without the built native binary keeps the
previous route as a fallback: a bounded local Chrome page that embeds the pinned Geist fonts. On Linux, both synchronous and
asynchronous Chrome measurement disable desktop D-Bus discovery in the browser's environment. A bus socket that accepts a
connection but never authenticates can block Chrome startup before the page runs, even with all fonts embedded. Measuring DOM
text does not need a desktop bus. The browser still has its existing 25 second deadline; no retry is used.

## Agent rules detail (moved from AGENTS.md)

### Design check (the standard layer)

- `aideos design check <film...>` (`bun run design:check -- <film> [--all] [--stills] [--json]`, `backend/designCheck/`) is the single gate every film's design passes, however it was made: film schema, scene engine validity, static self-contained artwork, locked palette plus the film's own accent (for a project whose theme the user chose, `theme.accentChosen`, that chosen accent is the only accent and the check fails any other one), Geist/JetBrains Mono only, no motion snaps while an element is visible, story holds over 2.5 seconds in compiled scene/camera data, one transform origin per element, picture locked to the narration, safe-area clearance from the caption band, on-screen counters showing a number that is actually spoken, SVG callouts composed with pictures (rules `callout-anchor`, `picture-cover` and leader `contrast`), a narrator that is the voice of choice (rule `voice-of-choice`, see [Voice of choice](PRODUCTION_PIPELINE.md#voice-of-choice)), and smooth, speed-capped camera moves (max 20% frame width per second, no zero-duration jumps, and on the compiled curve at most 0.8% zoom change per frame and 0.3 widths/s^2 pan acceleration). Leave `easing` off camera keyframes: `src/dl/scene/cameraTrack.ts` then flows a monotone spline through them, while easing every keyframe stops and bursts at each one and reads as jitter. Findings name the rule, the place and the fix, so an agent can be handed the report and repair its own design. `--stills` renders review stills into `.frames/<id>/`: a film the native renderer draws gets them from `aideos-render` on its emitted Render IR (no browser, no bundle; the full-size frame is resampled to the 0.5 still scale), and a film `nativeSupport` refuses, or a machine without the built binary, keeps the Remotion route, which restores the active film afterwards.
- Bespoke designs are data: `videos/<id>/design/design.json` (schema `backend/designSpec/spec.ts`: brief, accent, assets, cue-timed clips, camera poses, per-shot block overrides) plus SVGs in `visuals/`. `aideos design brief <id>` writes the designer's brief (`design/BRIEF.md`, the whole contract); `aideos design build <id>` resolves cues against the narration, compiles the scene through the kit, runs the design check and writes the film only on PASS, recording the outcome in `design/status.json`. Builds always start from `design/base-film.json` (the undesigned film, saved on the first build). `test_fixtures/packages/speculative-decoding-designed/` is the worked example.
- Look planning and design delivery live in `backend/designSpec/designer.ts`; `ProductionRequest.design`
  (`backend/pipeline/types.ts`) selects inline, agent, server or explicit templates. Inline is the
  default: follow the `needs_look` / `needs_design` result's next steps and rerun the same command.
  Server mode uses the film's recorded agent session (claude only, headless), else the optional `videoModels.generation` override, through `backend/aideosConfig.ts`; with neither, or when the recorded harness is not Claude or its model is unusable, it prints one notice line and falls back to agent or inline delivery (`generationCallerOrNull`) rather than failing. Node tests skip live
  agent delivery while retaining the inline stop behavior; choose templates explicitly for legacy
  compiler tests. See [docs/PRODUCTION_PIPELINE.md](PRODUCTION_PIPELINE.md) for resume semantics.
- Any module the editor dev server can reach (vite.config imports the pipeline) must be safe to bundle as ESM: no bare `require.main === module` guards (use the `typeof require` form in `backend/scene/buildSvgSources.ts`) and no module that runs the renderer binary (which is why `backend/sceneKit/reviewStills.ts` is not re-exported from the kit index).
- Build new scene films on `backend/sceneKit/` and add any new standard rule the captain approved to the check (with a failing case in `designCheck.test.ts`), not only to a prompt.
- Template charts and visual blocks carry no canned data. `backend/pipeline/deviceData.ts` has a text model (Gemini, `AIDEOS_GEMINI_MODEL`) write each chart's contents from its beat in one batched request, and refuses any block that fails the schema or shows a word or number the beat never says; a refused chart leaves the beat on its text card. `buildBlocksForPrimitive` in `backend/scriptIntake.ts` never invents stand-ins (`StatCounter` requires narrated numbers, `CodeBlock` requires inline code, and `ProgressBar` requires explicit percentages, falling back to `TextReveal` otherwise). StatCounter is still read straight from the narration. Why each shot got its visual lands in `videos/<id>/design/visual-choices.json`.
- The studio shows a film's design in Look > Design (`editor/src/components/DesignView.tsx`, from `/api/design/:id` in `backend/designSpec/shotTools.ts`, and `POST /api/design/:id` sends a `design_film` task to the connected agent; the studio has no shot inspector, so the Look lens's Ask box is its only agent box). Tests may call `dispatchTask`: the default tmux effect is disabled under tests. Inject a fake tmux runner to test pane delivery.

### Review (deterministic checks on the rendered video)

- `aideos review <slug|mp4>` (`backend/review/`, [docs/REVIEW.md](REVIEW.md)) measures a rendered mp4 against the measurable rubric criteria (persistent stage, captions, readability, overlap, audio sync, pacing, number grounding, loudness, plus camera and carry-over from film data) and writes `review.json` (or `review.reel.json` for a reel) with evidence frames. Exit 1 on a failed gate, 2 when it cannot run. Run it on any video you make and attach the report.
- A character film (Three stage) is reviewed in each output's own crop: presence, camera and each performance's evaluated contact against its decisive word come from `backend/review/source.ts`, and `backend/review/stageTruth.ts` is the one per-output summary `review.json` reads. A look performance pins `character: {id, version, hash}` (see `docs/THREE_STAGE_P3.md`).
- Camera comes from film data and carry-over from element identity, never from pixels (global phase correlation and overlap in place both mislead, see the audit lessons in docs/REVIEW.md). A criterion with missing inputs is `skipped`, never a pass. Every threshold is in `backend/review/thresholds.ts` and was set from the three reference videos: re-run `bun run calibrate:review` (paths in env vars, the mp4s are never committed) after changing one.

### All-check (the whole review in the user's own agent session)

- `aideos all-check <slug>` (`backend/allCheck/`, [docs/REVIEW.md](REVIEW.md) section 2, skill `.agents/skills/all-check/SKILL.md`, linked from `.claude/skills`) preflights, takes a per-video lock, records the originating agent session and writes a brief; the session it was run from (or, only when none is running, a replacement that inherits its harness and model in an unfocused Herdr workspace) loops render, measured review, export gate, frame check, fix on `videos/<slug>/` until long and reel both pass. Pass/fail comes only from the tool-written records in `videos/<slug>/all-check/`; each round records advisory judge status as `not-judged`. A code fix goes through a treehouse worktree and a PR, never main.
- The tool, not the prompt, keeps a run honest: a worse round is rolled back to the best film automatically, a new round needs the previous frame check recorded, `finish` restores the best round's film when nothing passed, `wait` closes a run whose agent went quiet, and files the agent creates outside `videos/<slug>/` are reported (`backend/allCheck/best.ts`).
- Every outside effect (Herdr, render, notifications, studio) is injected, so `backend/allCheck/allCheck.test.ts` covers parsing, preflight, lock, rounds and verdict with no model or window. Keep it that way for new steps.
- `backend/modelReply.ts` is the one model-reply parser: `parseModelJson(text, schema)` for JSON and `stripCodeFence` for prose. `cleanModelJsonResponse` there strips a code fence with any language tag; extend it rather than parsing model JSON anywhere else.

### Vision judge (frame review loop)

- `backend/visionJudge/` judges a designed scene film's rendered frames: `sampler.ts` renders every 5-7th frame once through `backend/scene/renderStill.ts` into `.frames/<id>/judge/` (never qlmanage, never a browser on localhost); `judge.ts` sends those stills to the connected agent as a `frame_review` task in one round (critique with opinions and concrete suggestions, repair through `aideos design build`, and one image-text score per sample), logs each score with its threshold to `design/judge/embedding-log.jsonl`, then asks Jev for the verdicts.
- Jev only ever sees text. `backend/jev.ts` holds the `frameVerdict` CHOICE (Match, WrongData, LayoutDefect, Unreadable) and the per-suggestion accept, accept-with-change, reject rating on the same shared client, confidence gating and heuristic fallback as the shot-visual pick. Do not fork a second client and do not add a Gemini step to this loop.
- The judge never writes a film: only a passing `buildDesign` does (design check plus honesty check). A failed sample comes back with its exact error text (`JudgeFailure.error`) for synthesis; `designer.ts` repairs through the agent, or through a server model only when a caller was passed in. When image reviews and embeddings are absent (no agent connected, timed out, or skipped without an embedder), the vision judge skips cleanly without evaluating text alone.

### Video model policy (`aideos.config.json`)

- Generation and fixing follow the user's own agent session (its harness and model, recorded in `videos/<slug>/origin-session.json`). Gemini 3.1 Pro is out for generation unless the captain explicitly asks. Model policy lives in the committed `aideos.config.json`, loaded by `backend/aideosConfig.ts`; never hard-code a fix or generation model.
- `aideos all-check` starts no agent when run from an agent session: that session does the fixing. A replacement agent starts only when the recorded session is verified gone, inherits the recorded harness and model, and fails loudly when none is recorded. Per-run `--agent`/`--model` override; a forbidden generation model needs `--allow-forbidden-model`. See [docs/REVIEW.md](REVIEW.md) section 3.
