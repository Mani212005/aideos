<!-- File Description: Verification evidence log for the anticipation and payoff retention rule (director guide section, reel brief line, report-only retention check). -->

# Verification Evidence: Anticipation and payoff retention rule

- **Date**: 2026-12-06
- **Branch / PR**: `fm/aideos-retention-rule-build` (PR URL assigned when pushed by `no-mistakes`)
- **Scope**: Feature Map rows `Condensed Reel Cut` (one brief line, no check change), `Review Gates, Design Check & All-Check` (supplemental report-only `retentionCheck` in `backend/geminiReview/`), and the director guide doc. Adds only; no existing rule, criterion, threshold or gate changed.
- **Risk tier**: Low

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | N/A | The live Gemini review needs a login and is excluded from CI. The reviewer is injected through the runner in the new tests, and `reviewVideo` runs for real. |
| Property test for new invariants | PASS | `backend/geminiReview/retentionCheck.test.ts`: all 32 yes/no combinations of the pass rule, seeded property tests for "no timestamp counts as false" and "the model's own claims never decide", and 24 seeded random reviews showing criteria and verdict never move. |
| Differential test on replacement | N/A | Nothing replaced. The "present vs absent" comparison of reports is the differential check for the unchanged verdict. |
| Expect / golden test for complex output | PASS | `test_fixtures/expect/gemini-review/prompt-reply.json` regenerated with `AIDEOS_UPDATE_EXPECT=1`; the diff is only the added retention block and reply shape in the prompt line. The captured replies are unchanged. |
| No sleeps | PASS | None added. |
| No mocks of the thing under test | PASS | Only the reviewer boundary is injected. |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden was loosened. The one golden change is an additive prompt line. |
| Weak-test audit | PASS | No test removed. |
| Independent review | PENDING | `no-mistakes` pipeline on handoff. |
| Evidence log written | PASS | This file. |

## Commands run and results

| Command | Result | Notes |
| --- | --- | --- |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts backend/geminiReview/retentionCheck.test.ts` | PASS | 12 tests, 0 fail |
| `... "backend/geminiReview/*.test.ts" "backend/reelCut/*.test.ts" "backend/allCheck/*.test.ts" "backend/filmAcceptance/*.test.ts"` | PASS | 214 tests, 0 fail |
| `npm run ci -- static` | PASS | 9/9 steps |
| Mutation A (drop the d_worth_it requirement) | caught | 3 tests fail |
| Mutation B (a yes counts without a timestamp) | caught | 2 tests fail |
| Mutation C (4 of 5 lowered to 3) | caught | 2 tests fail |
| Mutation D (a skipped check passes) | caught | 2 tests fail |

## Fix attempts

- Attempts used: 0 / 3. No failure to fix.

## Weak-test removals

- None.

## Independent review

- Pending: `no-mistakes` pipeline.
