<!-- File Description: Verification evidence log for slice 5d of the Remotion removal: overlapping node-graph cards under camera angles and as a chain of three drawn natively (P2.8f), and the lit-alone case measured and kept on Remotion. -->

# Verification Evidence: native overlapping node-graph cards under camera angles and the overlap chain (slice 5d)

- **Date**: 2026-12-06
- **Branch / PR**: fm/aideos-remo-s5d-litcard (PR URL added by the no-mistakes run)
- **Scope**: `backend/renderIr/emitNodeGraph.ts` (`nodeGraphCanvasReasons` only), `backend/renderIr/emitNodeGraph.test.ts`, `backend/journeys/node_graph_blur.journey.ts`, `test_fixtures/packages/node-graph-overlap-{isometric,orbit,cinematic-tilt,low-angle,chain}`, `scripts/ciJourneyShards.ts`, `docs/NATIVE_RENDERER.md` (P2.8f), `docs/verify/FEATURE_MAP.md` (row: Export & Rendering)
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `node_graph_blur.journey.ts` with six fixtures (flat, four angles, chain), native versus Remotion swangle, renderer choice native for both formats of each |
| Property test for new invariants | N/A | no new pure invariant; the refusal shapes are pinned in `emitNodeGraph.test.ts` |
| Differential test on replacement | PASS | native versus Remotion at the 0.995 stage bar; every 15th frame of both formats swept per new fixture before the committed frames were chosen |
| Expect / golden test for complex output | N/A | no committed golden changes; Render IR stays `/12` |
| No sleeps in tests | PASS | none added |
| No mocks of the thing under test | PASS | real emitter, real binary, real Remotion |
| Protected suites unloosened | PASS | no tolerance, timeout or golden loosened; the 0.995 bar is unchanged |
| Weak-test audit | PASS | none removed |
| Independent review | PENDING | the no-mistakes pipeline review follows this commit |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `AIDEOS_GL=swangle AIDEOS_TOOLCHAIN=npm AIDEOS_NATIVE_TESTS_REQUIRED=1 node scripts/run.mjs scripts/runTests.ts --tap backend/journeys/node_graph_blur.journey.ts` | PASS (exit 0, 401 s) | 11 + 4 x 14 + 13 frames per format |
| scratch sweep, every 15th frame, both formats, the four angle fixtures (312 frames) | all >= 0.995 | lowest 0.99652 (cinematic-tilt reel 360), 0.99684 (cinematic-tilt long 330) |
| scratch sweep, every 15th frame, both formats, the chain fixture (90 frames) | all >= 0.995 | lowest 0.99552 (long 120, a shot without the overlap); 0.99604 on the chain shot |
| scratch: the later card lit alone over its resting earlier card (flat) | below the bar | long 285 0.99474, 315 0.99512, 330 0.99491, 345 0.99466; reel 0.99687 and up; the same shot with the cards apart 0.99624 to 0.99633 |
| scratch: lit-alone variants (blur deviation without the lift, copy not un-lifted, copy without its nested backdrop, copy without its shadow) | no fix | under 0.0001 change, or lower; see docs/NATIVE_RENDERER.md P2.8f for the cause |
| `node scripts/run.mjs scripts/runTests.ts scripts/ciJourneyShards.test.ts backend/renderIr/emitNodeGraph.test.ts backend/renderIr/emit.test.ts` | PASS | 38 tests |
| `node scripts/run.mjs scripts/ci.ts static` | PASS | headers, wiring, eslint, tsc, oxlint, editor build, ruff |
| `AIDEOS_VIDEOS_DIR=test_fixtures/packages npm run design:check -- --all` | PASS | the five new fixtures pass |

Note: the emitter's drawing code is unchanged (only `nodeGraphCanvasReasons` changed), so `node_graph_native.journey.ts`, whose fixtures have no overlapping cards, draws the same IR as before.

## Fix attempts

- Attempts used: 1 / 3 (the lit-alone backdrop). The measured cause is the rasters' gradient dither and large-blur pipeline, not the backdrop drawing; the shot stays refused with the measured numbers in its reason.

## Weak-test removals

- None.

## Artifacts and links

- Scratch measurements: /home/mani/aideos-linux-home/data/aideos-remo-s5d-litcard/
