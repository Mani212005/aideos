<!-- File Description: Verification evidence log for the mock keychain in every headless Chrome launch. -->

# Verification Evidence: A test Chrome never opens a keychain dialog

- **Date**: 2026-12-25
- **Branch / PR**: fix/chrome-mock-keychain
- **Scope**: every headless Chrome launch (Studio driver, character pages, caption and word measuring, stills, CI warm-up)
- **Risk tier**: Low

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | The real Chrome was started with a changed HOME through the Studio driver, the character page, both caption routes and the CI warm-up. No dialog window, no keychain error. |
| Property test for new invariants | N/A | No new logic beyond a fixed argument list |
| Differential test on replacement | N/A | Nothing is replaced |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | The test reads the real source files |
| Protected suites unloosened | PASS | No existing test changed |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | Left to the PR review |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| macOS log of the old launch, 10:53:11 | 4 x error -25307 | "A default keychain could not be found", the cause of the dialog the owner saw |
| macOS log of the new launches with a changed HOME | 0 errors | Same log query over each run |
| on-screen windows of the macOS dialog processes, read every 0.2 s | 0 windows | During all of the new launches |
| chromeBinary.test.ts | 2 pass, 0 fail | |
| chromeBinary.test.ts with one launcher put back | 1 fail | It names backend/characters/browser.ts |
| eslint on the changed files | PASS | |

Not run here: the stills and the Google Fonts word measuring with a changed HOME (the test covers their arguments), the type
check and the full suite (left to CI: this Mac allows one heavy job at a time and the queue was full).

## Fix attempts

- Attempts used: 0 / 3.

## Weak-test removals

- None.
