<!-- File Description: Verification evidence log for lowering the simple structure primitives (Card, Divider, IconLabel, Kicker, ProgressBar, CodeBlock) and standalone devices to the native renderer. -->

# Verification Evidence: native simple primitives (Slice 5a, P2.5f)

- **Date**: 2026-12-06
- **Branch / PR**: fm/aideos-remo-s5a-cards-code (PR opened by the no-mistakes pipeline)
- **Scope**: `backend/renderIr/emitCards.ts`, `backend/renderIr/emit.ts` (nativeSupport, columnTops, textCards), `src/dl/primitives.tsx` (CodeBlock font), `backend/journeys/code_cards.journey.ts` and fixture `test_fixtures/packages/code-cards`; Feature Map row "Export & Rendering"
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `code_cards.journey.ts` (renderer choice plus native vs Remotion SSIM on 120 frames) and 11 neighbouring native journeys |
| Property test for new invariants | N/A | No new pure invariant; geometry is measured against Chrome |
| Differential test on replacement | PASS | The journey is the differential test: native vs Remotion (swangle), bar 0.995, lowest 0.99920 |
| Expect / golden test for complex output | N/A | No new golden; parity journey is the oracle |
| No sleeps in tests | PASS | None added |
| No mocks of the thing under test | PASS | Real emitter, real binary, real Remotion |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden changed |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | no-mistakes pipeline review follows this commit |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts --tap backend/journeys/code_cards.journey.ts` | PASS | 120 frames, all at or above 0.995 |
| the same for text_cards, token_strips, layer_stacks, plots, scale_bars, attention_arcs, inset_panel, math_lines, distribution_bars, matrix_grids, vector_spaces | PASS | no regression |
| `AIDEOS_TOOLCHAIN=npm npm test` | PASS after one fix | 1881 tests; the typeface guard flagged `fontFamily: "inherit"`, fixed with `MONO`, guard re-run green |
| `node scripts/run.mjs scripts/ci.ts static` | PASS | all nine steps |

## Fix attempts

- Attempts used: 1 / 3 (typeface guard: `inherit` replaced by the `MONO` constant).

## Weak-test removals

- None.

## Artifacts and links

- Scratch scores under /home/mani/aideos-linux-home/data/aideos-remo-s5a-cards-code/
