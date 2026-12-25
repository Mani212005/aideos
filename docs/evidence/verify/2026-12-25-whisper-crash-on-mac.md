<!-- File Description: Verification evidence log for the narration check no longer crashes on a mac. -->

# Verification Evidence: The narration check no longer crashes on a Mac

- **Date**: 2026-12-25
- **Branch / PR**: fix/whisper-crash-on-mac
- **Scope**: `transcribeWavOffline` and the scene kit's word timing (Feature Map row: narration pronunciation check)
- **Risk tier**: Low

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Real openai-whisper on real narration, Python 3.14 on macOS: exit 139 (SIGSEGV) before, a correct transcript after, 7 s for 5 s of audio. |
| Property test for new invariants | N/A | The new tests state the owner's rule directly |
| Differential test on replacement | N/A | Nothing is replaced |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | The test replaces only the Python program, which is outside the code under test; tests may not run a real speech model |
| Protected suites unloosened | PASS | Existing assertions pass unchanged |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | Not run by the author; left to the PR review |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| new test in narrationPronunciation.test.ts, before the change | FAIL | speech recognition failed: exit null |
| narrationPronunciation.test.ts, bun 1.4.4 | 12 pass, 0 fail | The new test runs on macOS only, so CI on Linux skips it |
| npm run typecheck | PASS | 852 root files |

The full suite and the lint job were left to CI: this Mac allows one heavy job at a time.

## Fix attempts

- Attempts used: 0 / 3.

## Weak-test removals

- None.
