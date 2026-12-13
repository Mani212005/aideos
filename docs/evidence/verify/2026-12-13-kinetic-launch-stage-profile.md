<!-- File Description: Verification evidence log for the opt-in kinetic-launch persistent-stage profile of aideos review. -->

# Verification Evidence: kinetic-launch persistent-stage profile

- **Date**: 2026-12-13
- **Branch / PR**: fm/aideos-persistence-calibration (PR created by the no-mistakes run)
- **Scope**: Feature Map row "Review Gates, Design Check & All-Check": `backend/review/{thresholds,criteria,review}.ts`, `backend/cli.ts`, `backend/designSpec/{spec,compile}.ts`, `src/dl/schema.ts`, `docs/REVIEW.md`
- **Risk tier**: Medium (a hard review gate gains an opt-in window; the default window is unchanged)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS (partial) | `aideos review` CLI on the real Bolo Reimagined round 2 mp4 and film: default FAIL (0.344 vs 0.65, 3.6 vs 2.2), `--stage-profile kinetic-launch` PASS (0.3, 4.0), and the same via a film that declares `stageProfile`. Journey `j7_review_truth` not run: `bun` is not installed on this host and the native renderer is not built |
| Property test for new invariants | N/A | No new math or parser; two thresholds and a resolver |
| Differential test on replacement | N/A | Nothing replaced; the default window is asserted equal to `THRESHOLDS.persistence` |
| Expect / golden test for complex output | PASS | `test_fixtures/expect/cli/review.help.txt` gains the `--stage-profile` option (additive, reviewed); the review report golden is unchanged because the default report shape is unchanged |
| No sleeps in tests | PASS | None added |
| No mocks of the thing under test | PASS | Tests run the real `evaluateCriteria` on hand-built facts |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden was weakened; the only golden edit adds one help line |
| Weak-test audit | PASS | None removed |
| Independent review | PENDING | The no-mistakes pipeline runs after the handoff |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `npx tsx --test backend/review/stageProfile.test.ts` | PASS | 6 tests |
| `npm test` | 1898 pass, 1 fail, 3 skipped | the one failure was the CLI help golden, fixed additively (below) |
| `AIDEOS_UPDATE_EXPECT=1 node --import tsx --import ./backend/testSupport/fixtureVideosDir.ts --test backend/cli.expect.test.ts` then the same without the flag | PASS (2 of 2) | diff is the one new option |
| `npm run typecheck`, `npx tsc -b editor/tsconfig.node.json`, `scripts/check_tests_wired.ts` | PASS | |
| `node scripts/run.mjs backend/cli.ts review <round2 mp4> --film <film> --out <dir> [--stage-profile kinetic-launch]` | before FAIL, after PASS on criterion 1 | logs in data/aideos-persistence-calibration/{before,after,declared}.log |

## Fix attempts

- Attempts used: 0 / 3 (the help golden was an expected additive change, not a failure to loosen around).

## Weak-test removals

- None.

## Artifacts and links

- data/aideos-persistence-calibration/{before,after,declared}.log, before/, after/ review.json, npm-test.log, pr-evidence.md
