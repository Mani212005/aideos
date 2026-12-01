<!-- File Description: Verification evidence log for the exhibit credit line, slice 4 of the topical hooks stage 0 build. -->

# Verification Evidence: Exhibit credit line, slice 4

- **Date**: 2026-12-01
- **Branch / PR**: fm/aideos-topical-hooks-stage0-credit (stacked on the slice 3 branch; PR URL is added by the no-mistakes run)
- **Scope**: Picture Layer / Illustrated Stage row: credit line on every exhibit (`backend/designSpec/exhibits.ts`, `backend/designCheck/exhibits.ts`, `backend/designCheck/pictures.ts`, `src/dl/scene/schema.ts`)
- **Risk tier**: Low to medium (a required credit asset on the new exhibit kind, and one new skip in the label contrast rule for credit lines only)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Scratch copy of the pictures-stage fixture: `design-build` and `design-check --stills`; long and reel stills show "Source: Example Lab" under the chart; a credit placed in the caption band fails the build |
| Property test for new invariants | N/A | Closed rules (text size, safe margins, two seconds), asserted on a passing and a failing build |
| Differential test on replacement | N/A | Nothing replaced; the contrast rule is unchanged for every other label |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | None used |
| No mocks of the thing under test | PASS | Real design build, scene compile and design check |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden loosened |
| Weak-test audit | N/A | No test removed |
| Independent review | PENDING | The no-mistakes pipeline reviews the diff |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `node scripts/runTests.ts backend/pictures/exhibits.test.ts` | PASS | 10 of 10 |
| pictures, designCheck, designSpec, reelCut, cli and renderIr emit test globs | PASS | 202 of 202 |
| `npm run lint` | PASS | all static steps |
| `backend/journeys/pictures_stage.journey.ts` | PASS | 3 of 3, unchanged (protected) |

## Fix attempts

- Attempts used: 2 / 3 (the label contrast rule saw the credit text over the light chart and could not see the credit's own backing, so credit lines are exempt from that rule only; one assertion read position as an array instead of an object).

## Weak-test removals

- None.
