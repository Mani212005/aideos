<!-- File Description: Verification evidence log for native Phase 2 step P2.7b: the editor's clip lanes (imported video clips, image and text overlay clips), footage sound and Render IR /11. -->

# Verification Evidence: native clip lanes and footage sound (P2.7b, Render IR /11)

- **Date**: 2026-12-06
- **Branch / PR**: `fm/aideos-remo-s1b-clips` (PR opened by the no-mistakes pipeline)
- **Scope**: Feature Map rows "Studio Media Upload & Imported Footage / Overlay Clips" and "Export & Rendering (native & Remotion renderers, Render IR)". Emitter (`backend/renderIr/emit.ts`, new `emitClipLanes.ts`, `emitOverlayClips.ts`, `imageFacts.ts`), Render IR `/11` (zod schema, validator, committed JSON Schema, Rust loader and semantic rule, shared fixtures), native overlay picture drawing (`native/aideos-render/src/raster/mod.rs`, `renderer.rs`), the native footage loader's sound-track refusal removed (`footage.rs`), the footage probe's sound flag, `ensureRetimedAudio` for sped up imported clips, the new parity journey and fixture.
- **Risk tier**: Medium (films with imported clips, linked footage audio, footage heroes with sound and image or text overlays move from Remotion to native in `auto`; one new IR version).

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `backend/journeys/imported_footage.journey.ts`: renderer choice `auto` picks native in both formats; 32 frames (16 per format) at or above 0.995 SSIM against Remotion (swangle), lowest long 359 at 0.99567; delivered audio of both formats within the slice 4 bars (peak, LUFS, RMS within 0.01 dB; worst steady half second 0.00 dB, worst ramp 0.09 dB; envelope correlation 0.99998) |
| Property test for new invariants | N/A | No new pure invariant beyond layout arithmetic, which the parity journey measures against Chrome directly |
| Differential test on replacement | PASS | The journey is the differential test: Remotion (`openFilm` stills, `remotion render --codec=wav`) against native (`aideos-render --frame`, `aideos-render video`) on one fixture |
| Expect / golden test for complex output | PASS | Shared Render IR fixtures for `/11` (`valid/overlay-image.json`, `invalid/v10-overlay-image.json`) checked by both loaders; existing native goldens unchanged and passing (`cargo test -p aideos-render`) |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | The journey runs the real emitter, renderer, encoder and Remotion |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden loosened. Three assertions changed with the slice's stated behaviour: the Rust footage test now expects a clip with sound to open (it was refused), and `emit.test.ts` and `rendererSelection.test.ts` swap their "still refused" stand-in from imported footage sound (now mixed) to a lower-third overlay card (still refused). The new journey renders its Remotion audio reference in one tab (see Notes) |
| Weak-test audit | N/A | No test removed |
| Independent review | PENDING | no-mistakes pipeline review on push |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render -p aideos-encode` | PASS | release binaries |
| `AIDEOS_GL=swangle AIDEOS_NATIVE_TESTS_REQUIRED=1 AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts --tap backend/journeys/imported_footage.journey.ts` | PASS (1/1, 224 s) | log line: `long: peak -9.47 / -9.47 dBFS, LUFS -15.20 / -15.20, RMS -19.79 / -19.80 dBFS`; `reel: ... RMS -19.00 / -19.01` |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts "backend/**/*.test.ts" "scripts/**/*.test.ts"` | PASS (1881/1881) | full unit suite |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/ci.ts static` | PASS | generated files, headers, wiring, eslint, tsc, editor build, ruff |
| `cargo test --locked --release --manifest-path native/Cargo.toml -p aideos-render-ir` | PASS | fixtures incl. `/11` |
| `cargo test --locked --release --manifest-path native/Cargo.toml -p aideos-render` | PASS | all integration tests incl. goldens, footage, cli |
| `cargo clippy --locked --release -p aideos-render-ir -p aideos-render` | PASS | no warnings |
| `node scripts/run.mjs scripts/render_ir_schema.ts` | PASS | wrote `aideos.render.11.schema.json` (differs from `/10` only in the version const, `$id` and title) |

## Notes

- Remotion's footage sound under the end card depends on browser tabs: Film.tsx freezes the story (`<Freeze>`), Remotion clears the registered media after every frame, and an `<OffthreadVideo>` re-registers only on a changed value, so a tab that reaches an end card frame from an unfrozen one plays it one more frame. At the default concurrency the fixture's Remotion WAV kept 33 ms of footage sound after 12.0 s; with `--concurrency=1` it cut at 12.0 s exactly, as the native mixer does. The journey's Remotion reference is rendered in one tab.
- Imported video clips never show in a 2D scene film in either renderer (SceneView paints its opaque canvas over the frame); only their sound is mixed. Under a node-graph canvas they show, and a card's backdrop blur would need the footage: those films stay on Remotion with the reason.

## Fix attempts

- Picture over a node-graph canvas: measured 0.80 to 0.99 (the card backdrop); resolved by scope (refused with its reason), not by any tolerance.
- Audio round 1: footage sound under the end card played on natively; fixed (sound stops at the end card, measured).
- Audio round 2: one-frame Remotion tail from multi-tab rendering; root cause measured (concurrency 1 cuts exactly), journey reference pinned to one tab.

## Weak-test removals

- None.

## Artifacts and links

- Scratch measurements (outside the worktree): `/home/mani/aideos-linux-home/data/aideos-remo-s1b-clips/` (`journey3.log`, `ssim-long.txt`, `ssim-reel.txt`, `unit.log`, `lint.log`).
