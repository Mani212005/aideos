<!-- File Description: Verification evidence log for slice 8, the Studio editor preview drawn by the native renderer. -->

# Verification Evidence: native Studio editor preview (slice 8)

- **Date**: 2026-12-05
- **Branch / PR**: fm/aideos-remo-editor-preview
- **Scope**: Studio Cut / Edit, Studio Captions, Studio Look (shot loop), Hosted Studio Deployment, Export & Rendering (preview vs export parity gates). New: `native/aideos-render/src/preview.rs`, `backend/preview/`, `editor/src/preview/`.
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `scripts/smoke_studio.ts`, `j3_studio_edit`, `j13_caption_placement`, `j3_j4_dots`, `j3_j5_stage` (J3, J5, J8), all through the real editor server, the real worker and headless Chrome |
| Property test for new invariants | N/A | The new invariant is preview equals export, checked differentially below; no new pure math, parser or planner |
| Differential test on replacement | PASS | The preview canvas against a cold native export frame on every compared frame: SSIM 1.000 and at most 0.01% of pixels differing (J3 both formats incl. cold, forward, reverse and repeated seeks; dots film; smoke frame 45; studio edit reload; J13 both formats) |
| Expect / golden test for complex output | PASS | `cargo test` native goldens pass after the caption layout refactor (pixels unchanged) |
| No sleeps in tests | PASS | New waits poll real conditions (`data-stage-frame`, `data-preview-state="ready"`) |
| No mocks of thing under test | PASS | Real renderer binary, real emitter, real Chrome |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden loosened; the Remotion oracle of J3 is replaced by the native export (the preview is native); SSIM >= 0.995 assertions added |
| Weak-test audit | N/A | No test removed. J8's "visible Player WebGL error" half is replaced (the preview needs no WebGL), listed in the PR under Test changes |
| Independent review | PENDING | no-mistakes pipeline review |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `AIDEOS_TOOLCHAIN=npm npm run lint` | PASS (exit 0) | every static step passed |
| `AIDEOS_TOOLCHAIN=npm npm run test` | PASS (exit 0) | 1873 tests, 0 failed |
| `cargo test --locked --manifest-path native/Cargo.toml` | PASS (exit 0) | 26 result groups, 0 failed |
| `tsx scripts/smoke_studio.ts` | PASS (exit 0) | canvas vs native export at frame 45: SSIM 1.000 |
| `AIDEOS_GL=swangle AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts --tap backend/journeys/j3_studio_edit.journey.ts` | PASS (exit 0) | 3/3 |
| same for `j13_caption_placement.journey.ts` | PASS (exit 0) | 1/1, both formats |
| same for `j3_j4_dots.journey.ts` | PASS (exit 0) | 1/1 |
| same for `j3_j5_stage.journey.ts` | PASS (exit 0) | J5, J3, J8 |
| `docker build --target native` (isolated context) | PASS (exit 0) | the new Rust stage of the Dockerfile builds `aideos-render` |

## Fix attempts

- Seek before the first session clamped the playhead to 0 (smoke): fixed in 1 attempt (the playhead moves before a film binds).
- The path guard refused the audio library cache (J13): fixed in 1 attempt (the cache is an explicit root).
- Caption reads raced asynchronous staging (J13) and the smoke captured before the first draw: fixed with the `data-preview-state` readiness signal.
- A repeated equal visibility override never redrew (J5): fixed in 2 attempts (the first hypothesis, emit cost, was wrong; instrumentation showed the missing redraw).

## Weak-test removals

None.
