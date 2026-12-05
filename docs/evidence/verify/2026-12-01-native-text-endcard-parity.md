<!-- File Description: Verification evidence log for the native end card and gradient parity change (Chrome gradient dither, 8-bit premultiplied translucent fills, resampled held Three stage under the end card). -->

# Verification Evidence: native end card and gradient parity

- **Date**: 2026-12-01
- **Branch / PR**: fm/aideos-native-text-endcard-parity (PR URL in the handoff)
- **Scope**: `native/aideos-render/src/raster/{mod,svg,chrome,hold}.rs`, `docs/NATIVE_RENDERER.md`; Feature Map rows "Export & Rendering", "Characters & 3D Three Stage", "Parity & determinism gates"
- **Risk tier**: Medium (native pixels change by design toward Chrome on every frame with a gradient, a translucent solid fill or a held Three stage under the end card)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | every frame of both formats of hello-scene, pixels-stage-pip, journey-j3-j4-dots, still-talking (story 0 to 539 and the end card) and iona-receive against a fresh Remotion PNG sequence, whole-frame ffmpeg SSIM (table in `docs/NATIVE_RENDERER.md`); native parity journeys listed below |
| Property test for new invariants | N/A | no new pure-math invariant beyond fixed kernels; the three new rules are pinned by unit tests with measured values |
| Differential test on replacement | PASS | old (origin/main) and new binaries rendered on the same IR for all films above and compared by SSIM against Chrome; hello-scene (no gradient) moves by at most 0.00005 per row |
| Expect / golden test for complex output | PASS | cargo golden test (2) passes with the goldens as committed (no golden regenerated); native golden journey in the list below |
| No sleeps in tests | PASS | new unit tests have no waits |
| No mocks of the thing under test | PASS | the unit tests draw through the real Skia raster |
| Protected suites unloosened | PASS | no assertion, tolerance, timeout or golden changed |
| Weak-test audit | PASS | none removed |
| Independent review | PENDING | no-mistakes pipeline runs after this commit |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `cargo test --locked --manifest-path native/Cargo.toml` | PASS | all crates, golden 2 passed, lib 16 passed (4 new) |
| `cargo clippy --locked --all-targets --manifest-path native/Cargo.toml -p aideos-render -p aideos-render-ir` | PASS with 2 warnings | both pre-existing on main (`raster/mod.rs` shutter check and `draw_frame_at` argument count) |
| `cargo check --locked --manifest-path native/Cargo.toml -p aideos-render --features gpu` | PASS | |
| per-frame SSIM runs (`compare.py`) | see table | `/home/mani/aideos-linux-home/data/aideos-native-text-endcard-parity/` |
| journeys: `node_graph_native`, `scene_textures`, `theme_textures`, `svg_filters`, `rail_off`, `text_cards`, `pictures_stage`, `native_character_goldens` (release binary, `AIDEOS_GL=swangle`) | PASS | 11 of 11 journey cases pass (the 8 files above include native goldens, pictures stage and node-graph) |

## Fix attempts

- One failure: `node_graph_native` long frame 250 (0.99489) with a dither phase for the node-graph cards. Attempt 1: scoped the Chrome dither to scene films and left the node-graph canvas on Skia's dither; the journey passes again.

## Weak-test removals

- None.

## Artifacts and links

- Measurements, scripts and logs: `/home/mani/aideos-linux-home/data/aideos-native-text-endcard-parity/`
