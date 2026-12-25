<!-- File Description: Verification evidence log for edits lost after a dropped connection in the Studio. -->

# Verification Evidence: An edit made while the connection is down is not lost

- **Date**: 2026-12-25
- **Branch / PR**: fix/save-after-reconnect
- **Scope**: Studio Cut autosave and film preview (Feature Map row: Studio Cut / Edit)
- **Risk tier**: Medium (it decides when the owner's work is written)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | The real Studio in headless Chrome: network off and on, and the Studio server stopped and started again |
| Property test for new invariants | N/A | The sync state machine is unchanged |
| Differential test on replacement | N/A | Nothing is replaced |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | The journey polls for the file and page state |
| No mocks of thing under test | PASS | Only the browser's network switch is used |
| Protected suites unloosened | PASS | One journey case added, none changed |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | Left to the PR review |
| Evidence log written | PASS | This file |

## Commands run and results

| Check | Before | After |
| --- | --- | --- |
| New J3 case: network off, split a clip, network on | FAIL: not on disk after 15 s | PASS |
| Studio server stopped, split a clip, server started | The page reloaded by itself, the edit was gone | The browser asked, the page stayed, the edit was on disk 3.7 s after the server answered |
| The same, while someone else changed the film on disk | not run | Nothing overwritten, the Studio offered "Keep mine" or "Use theirs" |

- All 5 J3 Studio journeys and the sync state machine tests: 34 pass, 0 fail.
- ESLint on the changed files, `npm run typecheck` and the editor type check: PASS.
- The server restart was checked once per row with a throwaway script; the full suite is left to CI.

## Fix attempts

- Attempts used: 0 / 3.

## Weak-test removals

- None.
