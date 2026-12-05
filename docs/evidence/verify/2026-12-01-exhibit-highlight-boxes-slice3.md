<!-- File Description: Verification evidence log for exhibit highlight boxes, slice 3 of the topical hooks stage 0 build. -->

# Verification Evidence: Exhibit highlight boxes, slice 3

- **Date**: 2026-12-01
- **Branch / PR**: fm/aideos-topical-hooks-stage0-boxes (stacked on the slice 2 branch; PR URL is added by the no-mistakes run)
- **Scope**: Picture Layer / Illustrated Stage row: `highlights` on a supplied picture (`backend/designSpec/exhibits.ts`, `backend/designSpec/spec.ts`, `backend/designSpec/buildRecord.ts`)
- **Risk tier**: Low (optional field on the new exhibit kind; films without highlights build exactly as before)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Scratch copy of the pictures-stage fixture, `design-build`, `design-check` (passed) and `--stills`: the long still shows two boxes over the zoomed chart |
| Property test for new invariants | N/A | The boxes use the picture's own transform; asserted exactly on the compiled motion |
| Differential test on replacement | N/A | Nothing replaced |
| Expect / golden test for complex output | N/A | No new structured output beyond the drawn artwork, asserted on its rectangles |
| No sleeps in tests | PASS | None used |
| No mocks of the thing under test | PASS | Real design build and scene compile |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden changed |
| Weak-test audit | N/A | No test removed |
| Independent review | PENDING | The no-mistakes pipeline reviews the diff |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `node scripts/runTests.ts backend/pictures/exhibits.test.ts` | PASS | 8 of 8 |
| pictures, designCheck, designSpec, reelCut, cli and renderIr emit test globs | PASS | 200 of 200 |
| `npm run lint` and `npm run typecheck` | PASS | after fixing a TS2550 in the new test (`.at` is not in the compile target) |

## Fix attempts

- Attempts used: 1 / 3 (the new test used `Array.at`, which the root typecheck target lacks; replaced by an index).

## Weak-test removals

- None.
