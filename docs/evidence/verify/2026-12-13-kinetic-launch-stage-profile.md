<!-- File Description: Verification evidence log for the opt-in kinetic-launch persistent-stage profile of aideos review. -->

# Verification Evidence: kinetic-launch persistent-stage profile

- **Date**: 2026-12-13
- **Branch / PR**: fm/aideos-persistence-calibration (PR created by the no-mistakes run)
- **Scope**: Feature Map row "Review Gates, Design Check & All-Check": `backend/review/{thresholds,criteria,review}.ts`, `backend/allCheck/{round,types}.ts`, `backend/designSpec/{spec,compile}.ts`, `src/dl/schema.ts`, `scripts/calibrate_review.ts`, `docs/REVIEW.md`
- **Risk tier**: Medium (a hard review gate gains an opt-in window; the default window is unchanged)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS (partial) | `aideos review` CLI on the real Bolo Reimagined round 2 mp4 and film: default FAIL (0.344 vs 0.65, 3.6 vs 2.2), PASS (0.3, 4.0) via a film that declares `stageProfile` (the only opt-in after review). `calibrate:review` launch section on the real Bolo round 1, round 2 d6 (with film) and d2/d3 drafts: 6 of 6 checks ok. The explainer section could not run: the A, B and RAG mp4s are not on this host. Journey `j7_review_truth` not run: `bun` is not installed on this host and the native renderer is not built |
| Property test for new invariants | N/A | No new math or parser; two thresholds, the film declaration and a printed profile line |
| Differential test on replacement | N/A | Nothing replaced; the default window is asserted equal to `THRESHOLDS.persistence` |
| Expect / golden test for complex output | PASS | `test_fixtures/expect/cli/review.help.txt` is unchanged (the `--stage-profile` option was removed in review); the review report golden is unchanged because the default report shape is unchanged |
| No sleeps in tests | PASS | None added |
| No mocks of the thing under test | PASS | Tests run the real `evaluateCriteria`, `formatReview`, `compileDesign` and all-check `runRound` on hand-built facts |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden was weakened or edited; the all-check fake measured report now carries a `criteria` list like a real report |
| Weak-test audit | PASS | None removed |
| Independent review | PENDING | The no-mistakes pipeline runs after the handoff |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `node --import tsx --import ./backend/testSupport/fixtureVideosDir.ts --test backend/review/stageProfile.test.ts` | PASS | 7 tests (after review: no request-precedence test, design build and printed-profile tests added, including `not scored` for a skipped criterion 1) |
| the same runner over `backend/review/{stageProfile,review,reel}.test.ts`, `backend/allCheck/{allCheck,sameAgent}.test.ts`, `backend/cli.expect.test.ts`, `backend/designSpec/designSpec.test.ts` | PASS | 145 of 145, after review; the CLI help golden passes unedited |
| the same runner over `backend/review/{stageProfile,review,reel}.test.ts`, `backend/allCheck/{allCheck,sameAgent}.test.ts`, `backend/filmAcceptance/filmAcceptance.test.ts` | PASS | 148 of 148, after the second review round (the filmAcceptance round stub now carries `criteria` like a real report; an errored or unscored measured review names no window) |
| `npx tsc --noEmit -p .` | PASS except one unrelated error | `scripts/validate_film.ts` cannot find the generated `src/dl/activeFilm` (not generated in this worktree) |
| `npm test` (full suite) | not re-run after review | left to the pipeline's test step |
| `node scripts/run.mjs backend/cli.ts review <round2 mp4> --film <film> --out <dir>` (before the review round also with `--stage-profile kinetic-launch`, since removed) | before FAIL, after PASS on criterion 1 | logs in data/aideos-persistence-calibration/{before,after,declared}.log |
| `AIDEOS_CALIBRATION_LAUNCH_{ACCEPTED,ACCEPTED_FILM,ROUND1,REJECTED}=... npm run calibrate:review` (re-run after review) | PASS (6 of 6 launch checks; explainer section not run because the A, B and RAG mp4s are absent from this host) | accepted 0.344 / 3.6 / carry 1: default fail, kinetic-launch pass; round 1 0.922 / 0: pass both; d2 0.207 / 4.2 and d3 0.25 / 4.2: kinetic-launch fail |
| `npm run calibrate:review` with no reference set | exit 2 | unchanged explainer guard |

## Fix attempts

- Attempts used: 0 / 3. Review removed the `--stage-profile` option, `ReviewRequest.stageProfile` and its resolver (the film declaration is the only opt-in), so no help golden changes; review also added the printed `stage profile:` line to `aideos review` text output and the all-check round record.

## Weak-test removals

- None.

## Artifacts and links

- data/aideos-persistence-calibration/{before,after,declared}.log, before/, after/ review.json, npm-test.log, pr-evidence.md
