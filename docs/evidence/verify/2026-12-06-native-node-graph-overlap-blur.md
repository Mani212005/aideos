<!-- File Description: Verification evidence log for slice 5c of the Remotion removal: overlapping node-graph cards drawn natively (P2.8e) and the P2.1b SVG filter audit. -->

# Verification Evidence: native overlapping node-graph cards (slice 5c)

- **Date**: 2026-12-06
- **Branch / PR**: fm/aideos-remo-s5c-blur (PR URL added by the no-mistakes run)
- **Scope**: `backend/renderIr/emitNodeGraph.ts`, `backend/renderIr/emitNodeGraph.test.ts`, `backend/journeys/node_graph_blur.journey.ts`, `test_fixtures/packages/node-graph-overlap`, `scripts/ciJourneyShards.ts`, `docs/NATIVE_RENDERER.md`, `docs/verify/FEATURE_MAP.md` (row: Export & Rendering)
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `node_graph_blur.journey.ts` (new) and `node_graph_native.journey.ts` (all 11 existing fixtures, no regression), native versus Remotion swangle |
| Property test for new invariants | N/A | no new pure invariant; the geometry is checked by the parity journey |
| Differential test on replacement | PASS | native versus Remotion at the 0.995 stage bar; also an old-versus-new control (cards left out of the backdrop: 0.9906 to 0.9914 on the lit frames, with them 0.9947 and up) |
| Expect / golden test for complex output | N/A | no committed golden changes; Render IR stays `/12` |
| No sleeps in tests | PASS | none added |
| No mocks of the thing under test | PASS | real emitter, real binary, real Remotion |
| Protected suites unloosened | PASS | no assertion, tolerance, timeout or golden loosened; the 0.995 bar is unchanged |
| Weak-test audit | PASS | none removed |
| Independent review | PENDING | the no-mistakes pipeline review follows this commit |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `AIDEOS_GL=swangle AIDEOS_TOOLCHAIN=npm AIDEOS_NATIVE_TESTS_REQUIRED=1 node scripts/run.mjs scripts/runTests.ts --tap backend/journeys/node_graph_blur.journey.ts` | PASS (exit 0) | 11 frames x 2 formats; lowest long 0.99552 (a non-overlap frame), 0.99593 on overlap frames; lowest reel 0.99644 |
| same, `backend/journeys/node_graph_native.journey.ts` | PASS (exit 0) | no regression from the `drawCard` refactor and the un-lifted backdrop |
| `node scripts/run.mjs scripts/runTests.ts scripts/ciJourneyShards.test.ts backend/renderIr/*.test.ts` | PASS | 72 tests |
| `node scripts/run.mjs scripts/ci.ts static` | PASS | headers, wiring, eslint, tsc, oxlint, editor build, ruff |

Note: without `AIDEOS_GL=swangle` this host's Remotion draws differently (the existing node-graph-cases frames also score 0.989); CI uses swangle, as the journeys here did.

## Fix attempts

- Attempts used: 0 / 3. The three flat close-up frames that measured 0.9945 to 0.9947 (a later card lit alone over its resting earlier card) are refused with a precise reason instead of being measured away; see docs/NATIVE_RENDERER.md P2.8e.

## Weak-test removals

- None.

## Artifacts and links

- Scratch measurements: /home/mani/aideos-linux-home/data/aideos-remo-s5c-blur/
