<!-- File Description: Verification evidence log for native Phase 2 step P2.7c (slice 1c of the Remotion removal): the footage hero on an anchored panel, imported video clips under a Three stage, and Render IR /12 (the group clip). -->

# Verification Evidence: anchored footage heroes and clips under a Three stage (P2.7c, Render IR /12)

- **Date**: 2026-12-06
- **Branch / PR**: `fm/aideos-remo-s1c-heroforms` (PR opened by the no-mistakes pipeline)
- **Scope**: Feature Map rows "Studio Media Upload & Imported Footage / Overlay Clips" and "Export & Rendering (native & Remotion renderers, Render IR)". Emitter (`backend/renderIr/emit.ts` `footageHeroGroups`, `backend/renderIr/emitFootage.ts` `heroPanelAt`, `snappedPanelRect` and the panel-origin `heroMediaRect`, `backend/renderIr/emitClipLanes.ts` `videoClipReasons`), Render IR `/12` (zod schema, validator and its `clip_misplaced` rule, committed JSON Schema, Rust loader, types and semantic rule, shared fixtures), the native overlay group clip (`native/aideos-render/src/raster/mod.rs`), the new parity journey and its three fixtures.
- **Risk tier**: Medium (films with a footage hero on an anchored panel and films with imported clips under a Three stage move from Remotion to native in `auto`; one new IR version).

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `backend/journeys/footage_stages.journey.ts`: renderer choice `auto` picks native in both formats for all three fixtures; 60 frames of the anchored-hero films and 16 of the Three film at or above 0.995 stage SSIM against Remotion (swangle); the Three film's delivered audio within the slice 4 bars (peak within 0.03 dB, LUFS and RMS equal, worst steady and ramp half second 0.00 dB, envelope correlation 0.99998) |
| Property test for new invariants | N/A | No new pure invariant beyond layout arithmetic, which the parity journey measures against Chrome directly |
| Differential test on replacement | PASS | The journey is the differential test: Remotion (`openFilm` stills, `remotion render --codec=wav`) against native (`aideos-render --frame`, `aideos-render video`) |
| Expect / golden test for complex output | PASS | Shared Render IR fixtures for `/12` (`valid/group-clip.json`, `invalid/v11-group-clip.json`, `invalid/group-clip-misplaced.json`) checked by both loaders; existing native goldens unchanged |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | The journey runs the real emitter, renderer, encoder and Remotion |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden loosened. The version-string tests move their unsupported example from `/12` to `/13` (`renderIr.test.ts`, `fixtures.rs`, `cli.rs`, `invalid/unsupported-version.json`), as every version bump does |
| Weak-test audit | N/A | No test removed |
| Independent review | PENDING | no-mistakes pipeline review on push |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render -p aideos-encode` | PASS | release binaries |
| `node scripts/run.mjs scripts/render_ir_schema.ts` | PASS | wrote `aideos.render.12.schema.json` (differs from `/11` only in the group's optional `clip`, the version const, `$id` and title) |
| `AIDEOS_GL=swangle AIDEOS_NATIVE_TESTS_REQUIRED=1 AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts --tap backend/journeys/footage_stages.journey.ts` | PASS (2/2, 296 s) | anchored heroes 103 s; Three film 193 s; log line: `three-stage-clips long: peak -20.00 / -19.97 dBFS, LUFS -21.40 / -21.40, RMS -27.78 / -27.78 dBFS` |
| `AIDEOS_TOOLCHAIN=npm npm run lint` (`scripts/ci.ts static`) | PASS | generated files, headers, wiring, eslint, tsc, editor build, ruff |
| `AIDEOS_TOOLCHAIN=npm npm run test` | PASS (1893/1893) | full unit suite |
| `cargo test --locked --release --manifest-path native/Cargo.toml` | PASS | every native crate, including goldens, footage and the `/12` fixtures |
| `cargo clippy --locked --release -p aideos-render-ir -p aideos-render` | PASS | no warnings |

## Notes

- A footage hero on an `inset` stage is not a valid film: `src/dl/schema.ts` refuses any full-screen AnalogyInset in the inset region, so Remotion cannot render it and there is no reference to measure. It stays refused with that reason.
- Imported clips under a node-graph canvas stay refused: the footage shows through the translucent cards, whose `backdrop-filter` blurs it; that needs native backdrop blur (the node-graph blur slice).
- The node-graph fixture looks at both nodes on its anchored shots: a close-up of a single lit card measured 0.9944 with no footage at all (the lit card's glow, a canvas parity gap outside this slice), which would have hidden the hero's own measure.
- Frame SSIM must be measured with `AIDEOS_GL=swangle` (as CI does); the default GL backend leaves Remotion's footage scaling different (0.98 on the merged footage-hero fixture).

## Fix attempts

- Round 1: anchored hero shots were skipped before the hero branch of the text cards (no hero drawn); fixed.
- Round 2: the release binary predated `/12`; rebuilt.

## Weak-test removals

- None.

## Artifacts and links

- Scratch measurements (outside the worktree): `/home/mani/aideos-linux-home/data/aideos-remo-s1c-heroforms/` (`footage_stages_journey.log`, `lint.log`, `unit.log`, `cargo-test.log`, `probe/out/`).
