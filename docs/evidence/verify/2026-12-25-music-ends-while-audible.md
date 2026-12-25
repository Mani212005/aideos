<!-- File Description: Verification evidence log for the last music track ends while it can still be heard. -->

# Verification Evidence: The last music track ends while it can still be heard

- **Date**: 2026-12-25
- **Branch / PR**: fix/music-ends-while-audible (follow-up to #455)
- **Scope**: `musicEndSec` and `profile.endSec` in audio/library.json
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | A 3:11 film scored with mk-634 on main still ended on 3 s of the track's fade, measured at -46 to -50 dB in the exported mp4. With this change the track ends 8 s earlier in its fade, about 12 dB under its own level. |
| Property test for new invariants | N/A | The new tests state the owner's rule directly |
| Differential test on replacement | N/A | Nothing is replaced |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | Plain level data and the real library |
| Protected suites unloosened | PASS | Existing assertions pass unchanged |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | Not run by the author; left to the PR review |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| new test in musicProfile.test.ts, before the change | FAIL | the music ends at -45 dB, over 12 dB under its own level |
| musicProfile, sectionMixer, soundtrack and emit tests, bun 1.4.4 | 38 pass, 0 fail |  |
| npm run typecheck | PASS | 858 root files |

The full suite and the lint job were left to CI: this Mac allows one heavy job at a time.

## Fix attempts

- Attempts used: 0 / 3.

## Weak-test removals

- None.
