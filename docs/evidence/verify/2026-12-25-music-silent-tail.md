<!-- File Description: Verification evidence log for the film's last music track ends on its audible ending. -->

# Verification Evidence: The film's last music track ends on its audible ending

- **Date**: 2026-12-25
- **Branch / PR**: fix/music-silent-tail
- **Scope**: Last soundtrack section in src/dl/audio/sectionMixer.ts, `profile.endSec` in audio/library.json, `aideos audio profile`
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | A 3:11 film ended with about 2 s of silence under its subscribe card, because the track was timed to the end of its file. All 15 tracks were measured from their real files: 1.3 to 29.7 s of silence or ring-out after the music. |
| Property test for new invariants | N/A | The new tests state the owner's rule directly |
| Differential test on replacement | N/A | Nothing is replaced |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | Real mixer, real library |
| Protected suites unloosened | PASS | Golden soundtrack assertions pass unchanged; one assertion in sectionMixer.test.ts is replaced, see below |
| Weak-test audit | DONE | One replaced |
| Independent review | PENDING | Not run by the author; left to the PR review |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| rewritten test in sectionMixer.test.ts, before the change | FAIL | The bed played its silent tail at the end of the film |
| sectionMixer, audioLibrary, designCheck, renderIr, soundtrack and cli tests, bun 1.4.4 | 150 pass, 0 fail |  |
| npm run typecheck | PASS | 852 root files; it first failed on `findLastIndex`, which the project's language target does not have, and that was replaced |

The full suite and the lint job were left to CI: this Mac allows one heavy job at a time.

## Fix attempts

- Attempts used: 1 / 3 (the golden soundtrack test showed that a film's own file must not use the library's measured ending).

## Weak-test removals

- `the final MP3 bed stops 0.5 to 1.0 s before its source ends` became `the last track's audible ending, not its silent tail, lands on the end of the film`. The upper bound of 1.0 s forced the silent ending; the lower bound of 0.5 s (decode safety) is kept.
