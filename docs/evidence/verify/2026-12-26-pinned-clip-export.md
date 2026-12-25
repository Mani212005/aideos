<!-- File Description: Verification evidence log for exporting a film that plays the owner's own pinned clip. -->

# Verification Evidence: A film that plays the owner's pinned clip can be exported

- **Date**: 2026-12-26
- **Branch / PR**: fix/pinned-clip-export (#518)
- **Scope**: the footage check before an export and before a farm submit, and the Studio's "generate all" request (Feature Map row: Generated clips and takes)
- **Risk tier**: Medium

## The fault, reproduced first

A designed film gets a clip of the owner pinned to its second scene, with its rights declared. The export then stops with
"GPU B-Roll footage is still pending for 1 shot(s) (beat-02)". The check only looked for the generated clip
`footage/<shot>.mp4`, never at the clip the scene plays.

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PARTIAL | Real pipeline, hand-over, pin, rights and export checks; a stand-in renderer stops the export when drawing starts |
| Property test for new invariants | N/A | The journey states the rule directly |
| Differential test on replacement | PASS | The same test on the code of main fails with the message above |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | Only the drawing itself is replaced |
| Protected suites unloosened | PASS | No existing assertion changed |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | Left to the PR review |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes |
| --- | --- | --- |
| The new journey on the code of main, CI | FAIL as expected | https://github.com/Mani212005/aideos/actions/runs/51852510584/job/160308610883 (then in a file of its own) |
| The new journey with the fix, and the full suite | See the checks of the PR | Nothing was run on the Mac |

The Studio's "generate all" uses the same function; no test drives it, because it would start a real GPU job.

## Fix attempts

- Attempts used: 0 / 3.

## Weak-test removals

- None.
