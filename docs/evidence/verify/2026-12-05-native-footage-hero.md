<!-- File Description: Verification evidence log for Phase 2 step P2.7a of the native renderer: Render IR aideos.render/9 (the pinned video asset, the video node drawn in frame space, the text shadow) and the full-screen footage hero drawn natively (ffmpeg decode with accurate seek, Remotion's compositor frame choice and colour conversion reproduced exactly), plus the caption card's exact Gaussian shadow and mirrored backdrop, behind the footage_hero journey at 0.995 on every measured frame against the swangle reference. -->

# Verification Evidence: Render IR /9 and native footage heroes (P2.7a)

- **Date**: 2026-12-05
- **Branch / PR**: `fm/aideos-native-p27-footage`
- **Scope**:
  - Render IR `aideos.render/9`: `backend/renderIr/schema.ts` (`RENDER_IR_VERSION_9`, the `video` asset with a required pin, the
    `video` node, the text `shadow`), `validate.ts` (a video node only in frame space, its asset, source frames inside the clip),
    `jsonSchema.ts`, `scripts/render_ir_schema.ts` (the committed `aideos.render.9.schema.json`; `/1` to `/8` byte for byte
    unchanged), the Rust loader (`VERSION_9`, types, the same rules in `semantic.rs`), shared fixtures (`valid/video-footage.json`,
    `invalid/v8-video.json`, `invalid/video-unpinned.json`, `invalid/video-references.json`, the unsupported-version example moved
    from `/9` to `/10`).
  - Native footage: `native/aideos-render/src/footage.rs` (pin and probe checks, ffmpeg subprocess decode with accurate seek, one
    decoder and frame cache per clip shared by the worker threads, the compositor's YUV to RGB arithmetic), `renderer.rs` (opens the
    footage a video node draws; `SharedAssets.videos`), `raster/mod.rs` (draws a video node in the overlay and the underlay; the text
    shadow from the IR; two pre-existing clippy warnings fixed), `sha256.rs` (a file hashed in chunks).
  - The caption card (`raster/chrome.rs`): its box shadow as an exact Gaussian (cached per card size), its backdrop blur of the
    card's border box mirrored across its edges.
  - Emitter: `backend/renderIr/emitFootage.ts` (hero detection and refusals, Blink's cover rect, Remotion's frame choice, the asset),
    `backend/renderIr/emit.ts` (`nativeSupport`: a full-screen footage AnalogyInset on a `frame` stage is drawn, the other forms are
    refused, `needsFootage` alone no longer refuses; the hero nodes; `/9` when a film plays footage), `backend/nativeRenderer.ts`
    (`probeFootage`, `compositorColor`), `backend/media/probe.ts` (`probeFrameTimes`).
  - The fixture `test_fixtures/packages/footage-hero` (two generated lavfi clips), the journey `backend/journeys/footage_hero.journey.ts`,
    its shard weight, `native/aideos-render/tests/footage.rs`, `backend/renderIr/emitFootage.test.ts`, docs.
- **Risk tier**: Medium. A film that plays a footage hero now renders natively in `auto` (it went to Remotion before); every other
  film emits the same document and version. The caption card change touches every native film with captions (unchanged goldens,
  journeys below).

## What Remotion does, measured against its own pieces

- Frame choice: `<OffthreadVideo>` asks Remotion's compositor (`@remotion/compositor-linux-x64-gnu`, ffmpeg 7.1) for `frame / fps`
  seconds into its Sequence. Asking the compositor directly (`ExtractFrame`) for clips at 12.5, 15, 16, 24 and 29.97 fps and matching
  each answer to ffmpeg's decoded frames (exact match every time): the nearest presentation time, the later frame on an exact tie
  (15 fps at every other 30 fps frame, 16 fps at 0.03125 s), the last frame past the end.
- Colour: the compositor's frames equal ffmpeg's swscale conversion bit for bit with: untagged limited range BT.709 from 720 rows up
  (1278 x 720, 1280 x 720, 960 x 720, 576 x 1024, 1920 x 1080) and BT.601 below (1280 x 718, 1280 x 704, 1920 x 704, 1024 x 576,
  832 x 480); tagged bt709 BT.709; smpte170m and bt470bg BT.601; full range (`yuvj420p`, or tagged `pc`) BT.601 full even when tagged
  bt709. On a 4096 x 4096 lossless grid holding every (Y, U, V) triple, the compositor and ffmpeg 4.4 gave the same bytes in each mode;
  the integer model in `footage.rs` (swscale's SIMD path: 16-bit multiply-high of the sample shifted by 3 against 3.13 coefficients)
  equals both on all 16.7 million triples.
- Native decode against the compositor, frame by frame, each frame rendered cold (so every frame after 0 is a seek): 0 differing pixels
  on every clip above, at the frames asked (0, 1, 3, 17, 40, 95; 5, 50, 95; 59, 119; and others).

## Parity: native against Remotion (swangle), stage SSIM by ffmpeg

- Without the scrim and the chrome (a scratch edit of `devices.tsx`, reverted): long 0.99995, reel (a crop clear of the caption card)
  0.99980 and 0.99993. The video draw is exact up to bilinear rounding; Mitchell, Catmull-Rom and nearest measured worse than bilinear
  (reel 70: 0.98431, 0.98156, 0.94613 against 0.98559 with the caption card still approximated).
- Before the caption card change, reel hero frames 0.984 to 0.988: the card's three-box shadow tail and its whole-backdrop clamped blur
  over bright footage (with native pixels inside the card and Remotion's outside, 0.99984; the reverse 0.98853). After: 0.9953 to
  0.9963 on the same frames.
- Every 10th frame of both delivered videos (57 long, 47 reel, 104 frames): all at or above 0.995; lowest reel 390 0.99532, reel 330
  0.99537, reel 380 0.99537. What remained was the hero scrim's gradient dither: with PR 363's Chrome dither on `rect.gradient`
  applied in scratch, the 14 frames measured were 0.99852 to 0.99918 long and 0.99816 to 0.99968 reel.
- After rebasing onto main with #363 merged: every 10th frame 0 to 470 of both formats (96 frames) all at or above 0.995, lowest
  reel 390 0.99816, reel 380 0.99825, reel 330 0.99833.
- Whole-film render (`aideos-render video`, final profile): every mp4 frame checked against its own cold still (PSNR 39 to 41 dB) and
  far from its neighbours' (21 dB), so the shared decoder is frame-exact under 12 worker threads; 24 fps long and 26 fps reel against
  41 fps for a film without footage; peak memory unchanged (about 810 MB).

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `footage_hero.journey.ts`: native chosen for both formats, all 37 frames at or above 0.995 (118 s; 237 s on a rerun under load). Regression: see below |
| Property test for new invariants | PASS | the conversion is checked on every (Y, U, V) triple, exhaustive rather than sampled (`tests/footage.rs`) |
| Differential test on replacement | PASS | `tests/footage.rs`: the conversion against ffmpeg in the three modes; frames read out of order through `Footage` against ffmpeg's sequential decode (both fixture clips); the compositor comparisons above |
| Expect / golden test for complex output | PASS | `emitFootage.test.ts` pins the measured compositor frame tables, the colour rule and the cover rects; native goldens unchanged (`cargo test`) |
| No sleeps in tests | PASS | none added |
| No mocks of thing under test | PASS | real decoder, loader, emitter, release binary and Remotion |
| Protected suites unloosened | PASS | no assertion, tolerance, timeout or golden changed; the unsupported-version example moved to `/10` with the same assertions |
| Weak-test audit | PASS | no removals |
| Independent review | PENDING | the no-mistakes pipeline review when firstmate starts it |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `npm run render-ir:schema` | PASS | writes `aideos.render.9.schema.json`; `/1` to `/8` unchanged |
| `node --import tsx --import ./backend/testSupport/fixtureVideosDir.ts --test backend/renderIr/renderIr.test.ts` | PASS (12/12) | shared fixtures, TS loader |
| `node --import tsx ... --test backend/renderIr/emitFootage.test.ts` | PASS (3/3) | |
| `node --import tsx ... --test backend/renderIr/{emit,emit.expect}.test.ts backend/{rendererSelection,nativeRenderer}.test.ts` | PASS (39/39) | |
| `node scripts/run.mjs scripts/runTests.ts "backend/**/*.test.ts" "scripts/**/*.test.ts"` (npm toolchain) | PASS (1876/1876) | the unit job's suite |
| `cargo test --locked --manifest-path native/Cargo.toml` | PASS | every crate, native goldens included; `tests/footage.rs` 3/3 (22 s) |
| `cargo clippy --locked --manifest-path native/Cargo.toml --all-targets` | PASS | no warnings (two pre-existing ones fixed) |
| `node scripts/run.mjs scripts/ci.ts static` (npm toolchain) | PASS | headers, wiring, eslint, tsc, editor build, ruff |
| `AIDEOS_GL=swangle ... scripts/runTests.ts --tap backend/journeys/footage_hero.journey.ts` | PASS (118 s; rerun on the final code 237 s under load) | |
| `AIDEOS_GL=swangle ... text_cards, scene_textures, inset_panel, native_character_goldens, pictures_stage, rail_off, plots` | PASS (10/10) | the caption card change against the existing native journeys, the strict native goldens included |
| `AIDEOS_GL=swangle ... node_graph_native, theme_textures, token_strips, layer_stacks, scale_bars, attention_arcs, svg_filters` | PASS (7/7) | the rest of the native parity journeys |
| After the rebase onto main 7d19d735 (#363 merged): `cargo test`, `cargo clippy --all-targets`, and the journeys footage_hero, text_cards, scene_textures, native_character_goldens, inset_panel | PASS (6/6 journey tests) | the merged gradient dither with this change |
| scratch `fallback_try.ts`: the hero clip swapped for one with a sound track, `auto` renderer choice | PASS | `long: Remotion renders "footage-hero"; the native renderer cannot: the native loader refused it: ... it has a sound track, which Remotion mixes into the film; footage with sound is not mixed natively yet` |

## Test changes

- New: `native/aideos-render-ir/fixtures/{valid/video-footage,invalid/v8-video,invalid/video-unpinned,invalid/video-references}.json`
  with their verdicts (risk: low, both loaders read them).
- Moved: the unsupported-version example from `aideos.render/9` to `/10` (`unsupported-version.json`, `expectations.json`,
  `tests/cli.rs`), and the supported-version text gains `/9` (`renderIr.test.ts`, `fixtures.rs`); the same assertions (risk: low).
- New: `native/aideos-render/tests/footage.rs` (risk: low; needs ffmpeg and ffprobe, which the unit job installs; about 22 s in a debug
  build), `backend/renderIr/emitFootage.test.ts` (risk: low), `backend/journeys/footage_hero.journey.ts` (risk: medium: 118 to 237 s of
  Remotion stills; lowest measured frame 0.99816 on main with #363's dither).

## Fix attempts

- Attempts used: 0 / 3 on the gates. The reel parity gap (0.984 to 0.988) was investigated before the journey existed: bilinear
  sampling confirmed, the scrim dither identified (PR 363), the caption card shadow and backdrop fixed.

## Weak-test removals

- None.

## Artifacts and links

- Scratch measurements (outside the repo): `~/aideos-linux-home/data/aideos-native-p27-footage/scratch/` (`extract.cjs` asks the
  compositor for a frame; `match.py`, `fit.py`, `decode_check.py`, `bilinear.py`; `sweep/sweep.log`).
