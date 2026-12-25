<!-- File Description: Verification evidence log for camera moves and pops are not hard cuts in the review. -->

# Verification Evidence: Camera moves and pops are not hard cuts in the review

- **Date**: 2026-12-25
- **Branch / PR**: fix/review-moves-are-not-cuts
- **Scope**: `hardCuts` in backend/review (Feature Map row: review, pacing criterion)
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Measured on a real 3:11 film with no cuts: 191 hard cuts before, 4 after. The same picture spliced at 23 places reads 23 cuts after (57 before). |
| Property test for new invariants | N/A | The new tests state the owner's rule directly |
| Differential test on replacement | N/A | Nothing is replaced |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | Frame differences are plain data |
| Protected suites unloosened | PASS | Existing assertions pass unchanged |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | Not run by the author; left to the PR review |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| new test in review.test.ts, before the change | FAIL | A camera move read as 5 cuts |
| review.test.ts, cinemaAndBugs.test.ts, stageProfile.test.ts, bun 1.4.4 | 68 pass, 5 fail | The five need ffmpeg drawtext and drawbox behaviour this Mac's ffmpeg does not have; they fail while making their fixture video, before any changed code runs |
| npm run typecheck | PASS | 852 root files |
| npm run calibrate:review | NOT RUN | Its sample films are not on this Mac |

The full suite and the lint job were left to CI: this Mac allows one heavy job at a time.

## Fix attempts

- Attempts used: 1 / 3. Comparing with frames 0.2 s away missed 3 of the 23 real cuts, so only the frames beside a cut are compared.

## Weak-test removals

- None.

## Round 2 (2026-12-25, on main after the merge)

| Check | Result |
| --- | --- |
| `calibrate:review`, explainer section (A, B, RAG) | PASS, all six checks. RAG now reads 1 hard cut instead of 8: its spikes were two panel wipes. The launch section did not run (no references set). |
| 3:11 film with no cuts | 191 before, 4 after |
| Same picture spliced at 23 places | 57 before, 23 after. The first record read this as "all cuts found", which was wrong: 21 are real cuts, 2 are false, and 2 real cuts (32.0 s and 46.0 s) are missed because they sit beside a camera move as large as the cut. |
