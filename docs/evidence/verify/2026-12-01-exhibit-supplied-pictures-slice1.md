<!-- File Description: Verification evidence log for supplied-picture exhibits, slice 1 of the topical hooks stage 0 build. -->

# Verification Evidence: Supplied pictures (exhibits), slice 1

- **Date**: 2026-12-01
- **Branch / PR**: fm/aideos-topical-hooks-stage0 (PR URL is added by the no-mistakes run)
- **Scope**: Picture Layer / Illustrated Stage row: `backend/pictures/exhibits.ts`, `backend/designSpec/exhibits.ts`, `backend/designCheck/exhibits.ts`, picture resolution rule, design schema `exhibits`, `aideos pictures exhibit`
- **Risk tier**: Low (a separate picture kind; generated pictures keep their rules and sampling)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Scratch copy of the pictures-stage fixture: `aideos pictures exhibit`, `design-build`, `design-check --stills`; long and reel stills show the untouched chart; Render IR v3 emitted and valid for both formats with no native refusal |
| Property test for new invariants | N/A | No new parser or math; the checks are exact pin and threshold rules |
| Differential test on replacement | N/A | Nothing replaced; the resolution rule samples exactly as before when a film has no exhibit |
| Expect / golden test for complex output | N/A | No new structured output beyond the source record, asserted exactly in the tests |
| No sleeps in tests | PASS | None used |
| No mocks of the thing under test | PASS | The real design build runs on the fixture film |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden changed |
| Weak-test audit | N/A | No test removed |
| Independent review | PENDING | The no-mistakes pipeline reviews the diff |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `node scripts/runTests.ts backend/pictures/exhibits.test.ts` | PASS | 4 of 4 |
| pictures, designCheck, designSpec and reelCut test globs | PASS | 172 of 172 |
| `src/dl/scene/*.test.ts` and `backend/renderIr/emit.test.ts` | PASS | 22 of 22 |
| `npm run lint` | PASS (exit 0) | eslint, tsc, editor build, file headers, tests wired |
| `backend/journeys/pictures_stage.journey.ts` | PASS | 3 of 3, native goldens and Remotion parity, unchanged |

## Fix attempts

- Attempts used: 1 / 3 (a test read errors where the finding lives in findings; the test was corrected, no assertion loosened).

## Weak-test removals

- None.

## Artifacts and links

- Scratch stills were deleted after viewing.
