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

## Round 2 (2026-12-25, after the PR reading)

The reader measured that the new endings stopped the music at almost full level: no closing fade, and `mk-1167` cut in the middle of a note. Fixed by keeping up to 1 s of the track's own ring-out after its last note, and by closing the last library section with a 1 s fade.

| Check | Result |
| --- | --- |
| `sectionMixer.test.ts` with the closing fade asserted, before the change | FAIL: "mk-634 stops with a 0.00 s fade" |
| musicProfile, sectionMixer, soundtrack and emit tests, bun 1.4.4 | 40 pass, 0 fail |
| `npm run typecheck` | PASS |

Every library track, measured from its real file with the fade applied, in dB relative to the track's average level:

```
track     end    dB relative to the track average: 3 s before the end by half seconds | last second by 100 ms (with the 1 s fade)
mk-556    229.5   -4   -3   -4  -10 |  -15  -17  -18  -17  -22  -24  -25  -27  -37  -47
mk-615    133.5   -4   -5   -4   -6 |   -4   -7  -11  -17  -16  -17  -22  -30  -38  -44
mk-554    216.5  -10   -9  -10  -12 |  -13  -17  -17  -18  -16  -18  -19  -22  -30  -35
mk-184      228   -4    3   -8  -12 |  -13  -15  -18  -20  -23  -24  -27  -30  -33  -40
mk-570    250.5    2   -4  -10  -10 |  -10  -12  -13  -13  -15  -19  -20  -23  -31  -40
mk-107    221.5   -1    3    0   -6 |   -9  -10  -11  -12  -15  -17  -21  -26  -33  -42
mk-634    216.5  -10  -10  -12  -12 |  -12  -14  -15  -14  -13  -15  -19  -23  -27  -33
mk-1023     133   -9   -7  -10  -12 |  -15  -17  -17  -20  -18  -20  -26  -31  -37  -47
mk-543       83   -5   -7   -8   -9 |  -10   -9  -10  -15  -16  -19  -22  -24  -27  -36
mk-1167    92.5    3    2    3    3 |  -15  -16  -22  -23  -23  -27  -27  -33  -39  -46
mk-175     97.5  -12    5    5    5 |    7    6    6   -4    2  -12  -25  -35  -42  -48
mk-148    141.5   -8   -8   -8  -10 |  -17  -14  -16  -17  -20  -20  -22  -26  -30  -41
mk-126      111   -7  -10   -9  -11 |  -11  -13  -12  -22  -16  -15  -18  -22  -27  -32
mk-777      105   -6   -9   -2  -10 |   -6   -5   -5  -10   -6  -11  -14  -16  -20  -32
mk-1012    92.5    2    1    1   -6 |  -11  -13  -15  -17  -19  -21  -24  -28  -33  -41
```
