<!-- File Description: Verification evidence log for saving a film after a scene with a sound effect is deleted. -->

# Verification Evidence: deleting a scene no longer blocks every later save

- **Date**: 2026-12-26
- **Branch / PR**: feat/studio-list
- **Scope**: Studio Cut / Edit (autosave), the sound check's list of visual events
- **Risk tier**: Medium (what a Studio save accepts)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PENDING | New J3 journey; it runs on GitHub, this Mac was reserved |
| Fails without the change | PASS | On the old code the journey stopped at "Autosave failed" |
| Property test for new invariants | N/A | |
| Differential test on replacement | PASS | On the owner's film, before and after a deletion, the end card the check looks for equals the frame it is drawn at |
| No sleeps in tests | PASS | Waits on the saved file |
| No mocks of thing under test | PASS | |
| Protected suites unloosened | PASS | |
| Independent review | PENDING | Not done |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `j3_studio_edit.journey.ts`, "deleting a scene", old code | FAIL as expected | The save was refused by the sound check |
| The same journey, new code | NOT FINISHED | The save passed; the last assertion failed on the test film, whose scenes were shorter than its voice. The test film is corrected and runs on GitHub |
| Soundtrack, design check and delivery gate suites, `tsc`, eslint | PENDING | On GitHub |

## Fix attempts

- 2 of 3, both on the test film (too short, then not as long as its voice).

## Weak-test removals

- None.
