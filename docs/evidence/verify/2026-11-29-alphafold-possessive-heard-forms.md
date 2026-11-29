<!-- File Description: Verification evidence log for the AlphaFold possessive heard forms in the narration pronunciation lexicon. -->

# Verification Evidence: AlphaFold possessive heard forms

- **Date**: 2026-11-29
- **Branch / PR**: fm/aideos-lexicon-alphafold-possessive
- **Scope**: `backend/narrationPronunciation.ts` (AlphaFold gains `possessiveAcceptedHeard` "alpha falls" and "alfa falls", counted only up to the number of possessive AlphaFold's script occurrences; plain AlphaFold heard as "alpha falls" still fails) and its test. The Feature Map has no row for the pronunciation lexicon (not covered), so no Feature Map row was changed.
- **Risk tier**: Low

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | N/A | Matching logic only, no user-facing workflow or voice synthesis; exercised through `verifyPronunciationTranscript`, the function the narration gate calls |
| Property test for new invariants | N/A | Matching change confined to possessive script occurrences; the one invariant (no shared accepted heard phrase between entries) is asserted over the whole default lexicon in the new test |
| Differential test on replacement | N/A | Nothing replaced or ported |
| Expect / golden test for complex output | N/A | No structured or rendered output |
| No sleeps in tests | PASS | New test is synchronous and pure |
| No mocks of thing under test | PASS | The real lexicon and verifier run; no injection |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden changed |
| Weak-test audit | N/A | No test removed |
| Independent review | PENDING | To be run by the no-mistakes pipeline |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `npm run test` on the unmodified tree | 1856 tests, 1854 pass, 1 fail, 1 skipped | Failure: "D6 golden soundtrack" timed out after 30000ms setting up the headless browser (environmental, machine under load) |
| `npm run test` on the patched tree | 1857 tests, 1855 pass, 1 fail, 1 skipped | Failure: "studio Export encodes yuv420p with the pipeline's exact colour range tag" hit "Timed out loading Google Font" (environmental, network). A first patched run earlier passed 1856 of 1857 with 1 skipped and 0 failed |
| Sorted test-name diff, before vs after | Only difference is the one new test; the two failing names above swap between runs and each passes in the other run | Logs kept outside the repo |

## Fix attempts

- Attempts used: 0 / 3. The two failures are unrelated flakes (headless browser start, Google Font fetch) and appear in different tests per run, so nothing in this change fixes them.

## Weak-test removals

- None.

## Artifacts and links

- Logs and patch: `/home/mani/aideos-linux-home/data/aideos-lexicon-alphafold-possessive/` (`before.out`, `after.out`, `change.patch`)
