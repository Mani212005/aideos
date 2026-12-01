<!-- File Description: Verification evidence log for the exhibit focus zoom, slice 2 of the topical hooks stage 0 build. -->

# Verification Evidence: Exhibit focus zoom, slice 2

- **Date**: 2026-12-01
- **Branch / PR**: fm/aideos-topical-hooks-stage0-zoom (stacked on PR 357; PR URL is added by the no-mistakes run)
- **Scope**: Picture Layer / Illustrated Stage row: `focus` on a supplied picture (`backend/designSpec/exhibits.ts`, `backend/designSpec/spec.ts`)
- **Risk tier**: Low (optional field on the new exhibit kind; films without a focus build exactly as before)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Scratch copy of the pictures-stage fixture, `design-build` and `design-check --stills`: the long still shows the chart zoomed on the region |
| Property test for new invariants | N/A | One closed-form rule (region centre lands on the position), asserted on the compiled motion |
| Differential test on replacement | N/A | Nothing replaced |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | None used |
| No mocks of the thing under test | PASS | Real design build and scene compile |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden changed |
| Weak-test audit | N/A | No test removed |
| Independent review | PENDING | The no-mistakes pipeline reviews the diff |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `node scripts/runTests.ts backend/pictures/exhibits.test.ts` | PASS | 6 of 6 |

## Fix attempts

- Attempts used: 2 / 3 (cue offsets are fractions of a shot, and the easing curve rounds its last frame, so the new test uses 0.05 source pixels; no existing assertion touched).

## Weak-test removals

- None.
