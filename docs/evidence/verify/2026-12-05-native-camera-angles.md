<!-- File Description: Verification evidence log for Phase 2 step P2.3 of the native renderer: Render IR aideos.render/10 (the 3D projection of a stage svg node with its composited layers) and node-graph films seen through the CSS 3D camera angles (isometric, cinematic-tilt, low-angle, orbit, plus top-down) drawn natively, with Chrome's per-layer raster scale, GPU tile grid and render pass bypass reproduced, behind the node_graph_native journey at 0.995 on every measured frame against the swangle reference. -->

# Verification Evidence: Render IR /10 and native node-graph camera angles (P2.3)

- **Date**: 2026-12-05
- **Branch / PR**: `fm/aideos-remo-s3-camera`
- **Scope**:
  - Render IR `aideos.render/10`: `backend/renderIr/schema.ts` (`RENDER_IR_VERSION_10`, the optional `projection` of an svg node:
    keyframes of the CSS perspective and a column-major 4 x 4, and the layers with per-frame bounds and an optional render surface),
    `validate.ts` (a projection only on the stage, its keyframes, its layers' elements and bounds), `jsonSchema.ts`,
    `scripts/render_ir_schema.ts` (the committed `aideos.render.10.schema.json`; `/1` to `/9` byte for byte unchanged), the Rust loader
    (`VERSION_10`, `SvgProjection`, `ProjectionKeyframe`, `ProjectionLayer`, `LayerBounds`, the same rules in `semantic.rs`), shared
    fixtures (`valid/projection.json`, `invalid/v9-projection.json`, `invalid/projection-references.json`, the unsupported-version
    example moved from `/10` to `/11`).
  - `src/dl/camera.ts`: the camera angles as data (`cameraAngleView`); `getCameraPerspective` writes the same CSS strings as before
    (checked for every angle at frames 0, 37 and 250).
  - Emitter: `backend/renderIr/emitNodeGraph.ts` (the angle as a 4 x 4 per frame where it changes; the edges grouped as one layer;
    each card a layer with a render surface; their bounds as Chrome lays them out; the camera-angle refusal removed from
    `nodeGraphCanvasReasons`), `backend/renderIr/emit.ts` (`/10` for a film seen through an angle).
  - Native: `native/aideos-render/src/raster/projection.rs` (perspective, camera, placement and the angle composed with Skia's `M44`;
    each layer rastered at cc's perspective raster scale and drawn through the projection with bilinear sampling; a card's
    one-pixel-per-unit render pass unless its visible part lies in one GPU raster tile), `raster/mod.rs`, `raster/svg.rs`
    (`draw_top_level`), `eval/mod.rs` (`projection_at`).
  - The fixtures `test_fixtures/packages/node-graph-{top-down,isometric,cinematic-tilt,low-angle,orbit}` (node-graph-flat seen
    through each angle), the journey `backend/journeys/node_graph_native.journey.ts`, its shard weight, docs.
- **Risk tier**: Medium. A node-graph film seen through a camera angle other than `flat` or `top-down` (every new studio project:
  `newProjectFilmTheme` sets `isometric`) now renders natively in `auto` (it went to Remotion before); every other film emits the same
  document and version.

## What Chrome does, measured

Tools (scratch, outside the repo): a DevTools trace of Remotion's own browser under swangle while it renders a still
(`disabled-by-default-cc.debug`, `cc.debug.picture`, `cc.debug.quads`, `viz.quads`), which gives every cc layer (bounds, screen-space
4 x 4, ideal and raster scale, tiles), the recorded picture of each layer (SKP) and viz's render passes with their quads; Chromium
149 (`chrome-headless-shell` 149.0.7790.0); cc and viz source read for the rules below.

- Geometry: one 4 x 4 per frame (the perspective about the frame centre, the camera's translate and scale, the angle's functions)
  reproduces the screen quad Chrome reports for every card layer to the printed digit (isometric long 240, the lit card:
  (-239, -2), (2140, -180), (2133, 1082), (-372, 1200) in both).
- Layers: the edges' `<svg>` (`Transform3DSceneLeaf`) and each card (`BackdropFilter`, `Transform3DSceneLeaf`) are layers of their
  own. A card's layer is its border box grown by its box shadows (272 x 136 resting, 340 x 184 lit for a 200 and a 220 wide card).
- Raster scale: `cc::LayerImpl::GetIdealContentsScale` (perspective branch): every traced layer's scale matched (edges 1; cards 2 at
  the wide shots, 4 or 5 at the close-ups; a 28 x 488 edge layer 3).
- The 1x look of the close-ups: viz draws each card through a render pass in the card's plane at one pixel per unit
  (`ComputeTransform2dScaleComponents` falls back to the device scale under perspective; the passes' output rects and the tile quads'
  0.25 and 0.5 transforms in the trace). `SkiaRenderer::CanPassBeDrawnDirectly` skips a pass with one quad, so at the wide shots
  (one tile per card) the texture is drawn directly and at a close-up (the lit 4x card spans three 1408 x 288 GPU tiles) it is not.
  Sharpness on the stage (mean squared gradient) confirms it: long 570 Chrome 1160, native direct 1158, native through the pass 632;
  long 240 Chrome 110, native through the pass 112, native direct 329. Removing the card's `backdrop-filter` in Chrome (scratch
  edit, reverted) left long 240 unchanged (0.99792 against the reference), so the step is not the backdrop.
- The tile grid: `cc::TileSizeCalculator` (GPU raster: the viewport as base tile, height divided by 4, 2 or 1 by the content width,
  one border texel, rounded to 32, clamped to the content rounded to 64) and `cc::TilingData` reproduce every traced tile rect
  (1408 x 288 for the 1360 x 736 lit card, 128 x 1088 for the 84 x 1464 edge layer).

## Parity: native against Remotion (swangle), stage SSIM by ffmpeg

- Vector drawing through the 4 x 4 (no layers), isometric long every 30th frame: lowest 0.92002 (frame 270).
- With layers at Chrome's raster scale, no render pass: lowest 0.94022. With the pass at every frame: lowest 0.99306 (the wide
  shots fell). With the bypass rule (this change): every 30th frame 0 to 720 of both delivered videos, each angle:

| Fixture | long lowest | reel lowest |
| --- | --- | --- |
| node-graph-isometric | 0.99600 (270) | 0.99778 (390) |
| node-graph-cinematic-tilt | 0.99648 (270) | 0.99762 (90) |
| node-graph-low-angle | 0.99742 (270) | 0.99763 (90) |
| node-graph-orbit | 0.99644 (270) | 0.99769 (390) |
| node-graph-top-down | 0.99542 (270) | 0.99705 (270) |

- Isometric long, the zoom transitions frame by frame (80 to 150 and 480 to 530 every 5th frame, 22 frames): lowest 0.99851.
- Outside the committed fixtures (scratch packages, removed): node-graph-cases seen isometric (a bright amber accent, small nodes at
  a zoom above 9, a StatCounter over the canvas), every 15th frame of both videos: lowest 0.99565; node-graph-blueprint seen
  isometric (the `/7` texture under a `/10` canvas): lowest 0.99631; node-graph-flat with a different angle per shot (flat,
  isometric, cinematic-tilt, low-angle, orbit, isometric), every shot boundary and its neighbours in both formats (46 frames):
  lowest 0.99682.

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `node_graph_native.journey.ts`: native chosen for both formats of all eight fixtures, all 162 frames at or above 0.995 (362 s) |
| Property test for new invariants | N/A | no new pure invariant beyond what the parity sweep and the shared fixtures cover |
| Differential test on replacement | PASS | native against Remotion's Chrome on every 30th frame of five angle fixtures and three scratch layouts (above) |
| Expect / golden test for complex output | PASS | the shared IR fixtures (both loaders); native goldens unchanged (`cargo test`), the flat path draws the same |
| No sleeps in tests | PASS | none added |
| No mocks of thing under test | PASS | real loader, emitter, release binary and Remotion |
| Protected suites unloosened | PASS | no tolerance, timeout or golden changed; see Test changes for the two refusal assertions the captain's decision turns into native assertions |
| Weak-test audit | PASS | no removals |
| Independent review | PENDING | the no-mistakes pipeline review when firstmate starts it |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `npm run render-ir:schema` | PASS | writes `aideos.render.10.schema.json`; `/1` to `/9` unchanged |
| `scripts/runTests.ts --tap backend/renderIr/{renderIr,emit,emitNodeGraph,emit.expect}.test.ts` (npm toolchain) | PASS (41/41) | |
| `cargo test --release -p aideos-render-ir` and `-p aideos-render` | PASS | shared fixtures both loaders; native goldens included |
| `cargo clippy --locked --release --manifest-path native/Cargo.toml --all-targets` | PASS | no warnings |
| `node scripts/run.mjs scripts/ci.ts static` (npm toolchain) | PASS | headers, wiring, eslint, tsc, editor build, ruff |
| `node scripts/run.mjs scripts/runTests.ts "backend/**/*.test.ts" "scripts/**/*.test.ts"` (npm toolchain) | PASS (1877/1877) | the unit job's suite |
| `cargo test --release --manifest-path native/Cargo.toml` (every crate) | PASS | rerun on the final code |
| `AIDEOS_GL=swangle AIDEOS_NATIVE_TESTS_REQUIRED=1 ... scripts/runTests.ts --tap backend/journeys/node_graph_native.journey.ts` | PASS (1/1, 362 s) | |

## Test changes

- `backend/renderIr/emit.test.ts` and `backend/renderIr/emitNodeGraph.test.ts`: the assertion that an isometric node-graph film is
  refused becomes `assert.deepEqual(nativeSupport(isometric film, "reel"), [])`, the captain's decision for this slice (all six
  angles drawn natively); stricter than before (an empty reason list) (risk: low).
- Moved: the unsupported-version example from `aideos.render/10` to `/11` (`unsupported-version.json`, `expectations.json`,
  `tests/cli.rs`, the version lists in `renderIr.test.ts` and `fixtures.rs`), and the supported-version text gains `/10`; the same
  assertions (risk: low).
- New: `native/aideos-render-ir/fixtures/{valid/projection,invalid/v9-projection,invalid/projection-references}.json` with their
  verdicts (risk: low, both loaders read them, as PR 368 added for `/9`).
- `native/aideos-render/tests/render.rs`: the hand-built `SvgNode` gains `projection: None` (risk: low, compile only).
- Grown: `backend/journeys/node_graph_native.journey.ts` adds the five angle fixtures (94 frames; risk: medium: the journey
  grows from about 130 s to 362 s of Remotion stills, its shard weight raised to 450 s; lowest swept frame among them top-down long
  270 at 0.99542, the flat path as before).

## Fix attempts

- Attempts used: 0 / 3 on the gates.

## Weak-test removals

- None.

## Artifacts and links

- Scratch measurements (outside the repo): `~/aideos-linux-home/data/aideos-remo-s3-camera/` (`tools/remotion-sweep.ts`,
  `tools/compare.ts`, `tools/trace.ts`, `tools/side.py`; `trace/` holds the layer snapshots, SKP pictures and render passes of
  isometric long 240 and 570; `remotion/` and `native/` the sweep stills).
