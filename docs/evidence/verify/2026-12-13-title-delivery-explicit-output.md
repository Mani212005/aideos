<!-- File Description: Verification evidence log for the title delivery follow-up: explicit output retries, receipt bytes and library root diagnosis. -->

# Verification Evidence: Title delivery follow-up (explicit output, receipts, library root)

- **Date**: 2026-12-13
- **Branch / PR**: fm/aideos-title-delivery, https://github.com/Mani212005/aideos/pull/420
- **Scope**: Feature Map row "Export & Rendering" (`backend/renderJob.ts`, `backend/deliveredMaster.ts`) and the review lookup that uses delivery receipts.
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Real native renderer and ffmpeg in a private sandbox: explicit output retry, records beside a moved MP4, symlinked library through `bin/aideos render` |
| Property test for new invariants | N/A | No new pure math or parser; the invariants are filesystem outcomes covered by behavioural tests |
| Differential test on replacement | N/A | The legacy replacing publication path for package renders is unchanged |
| Expect / golden test for complex output | N/A | No new structured output format |
| No sleeps in tests | PASS | New tests wait on real job completion only |
| No mocks of the thing under test | PASS | Real `createRenderJob`, real `deliverMaster` and ffmpeg; only the encoder and services are injected as in the existing job tests |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden changed |
| Weak-test audit | PASS | No tests removed |
| Independent review | PENDING | no-mistakes pipeline on PR 420 |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `node --import tsx --import ./backend/testSupport/fixtureVideosDir.ts --test backend/renderJob.test.ts` before the fix | FAIL (4 of 30) | Identical-bytes retry refused, partial publication refused, records beside a moved MP4 replaced |
| same command after the fix | PASS (30 of 30) | |
| `backend/deliveredMaster.test.ts` with the old receipt lookup | FAIL (1 of 2) | Lookup returned a file whose bytes no longer matched its receipt |
| same command after the fix | PASS (2 of 2) | |
| `backend/review/review.test.ts backend/delivery.test.ts renderJob deliveredMaster` | PASS (99 of 99) | |
| `node --import tsx scripts/ci.ts static` | PASS | file headers, tests wired, eslint, tsc, oxlint, editor build, ruff |
| Real native render twice to one `--out` file | PASS | Same sha256 `0905e9a8...`, same inode, records untouched (`round2/after-retry.log`) |
| Rerun after the MP4 was moved away | PASS (refused) | Records kept, no MP4 created |
| `bin/aideos render` with a symlinked library | PASS (refused before rendering any delivery) | `DELIVERY_ROOT_SYMLINK` names the real folder, target folder stayed empty (`round2/after-symlink.log`) |

## Fix attempts

- Attempts used: 0 / 3.

## Weak-test removals

- None.

## Artifacts and links

- /home/mani/aideos-linux-home/data/aideos-title-delivery/round2/
