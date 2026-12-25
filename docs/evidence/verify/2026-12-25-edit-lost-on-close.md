<!-- File Description: Verification evidence log for Studio edits lost when the page closes at once. -->

# Verification Evidence: An edit made just before the page closes is not lost

- **Date**: 2026-12-25
- **Branch / PR**: fix/save-on-close
- **Scope**: Studio Cut autosave (Feature Map row: Studio Cut / Edit)
- **Risk tier**: Medium (it decides when the owner's work is written)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | The real Studio in headless Chrome: page left, and the tab closed |
| Property test for new invariants | N/A | The sync state machine is unchanged |
| Differential test on replacement | N/A | Nothing is replaced |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | The journey polls for the file |
| No mocks of thing under test | PASS | Real page, server and disk |
| Protected suites unloosened | PASS | One journey case added, none changed |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | Left to the PR review |
| Evidence log written | PASS | This file |

## Commands run and results

| Check | Before | After |
| --- | --- | --- |
| New J3 case: split a clip, leave the page before the autosave | FAIL: the edit was lost | PASS |
| Split a clip, close the tab, 2 KB film | not run | On disk 52 ms after the close |
| The same with a 57 KB film | not run | On disk |
| An 82 KB film, too large to send from a closing page | not run | The browser asks first; the autosave lands |
| Slow network, the save still running | not run | The browser asks first; the save lands |
| No unsaved edit | not run | The browser does not ask |

- All 6 J3 Studio journeys: 6 pass, 0 fail.
- ESLint on the changed files, `npm run typecheck` and the editor type check: PASS.
- Every row but the first was checked once with a throwaway script; the full suite is left to CI.
- Not covered: the Studio server stops and the page closes before the first autosave has failed. The page cannot know yet.

## Fix attempts

- Attempts used: 0 / 3.

## Weak-test removals

- None.
