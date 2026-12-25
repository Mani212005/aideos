<!-- File Description: Verification evidence log for the check that every script line is said once in the narration. -->

# Verification Evidence: A missing, cut-off or repeated line never passes the narration check

- **Date**: 2026-12-25
- **Branch / PR**: fix/narration-line-check
- **Scope**: `checkNarrationPronunciation` and where its result is shown (Feature Map row: Voiceover & Narration)
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Real openai-whisper `small` on synthetic, cloned and self-recorded voice, 3 rounds each; the Studio Check screen in a real browser in three states |
| Property test for new invariants | N/A | The new tests state the owner's rule directly |
| Differential test on replacement | PASS | Old and new check judged the same hearing in every run below |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | Only the speech recogniser is replaced; tests may not run a real one |
| Protected suites unloosened | PASS | Existing assertions pass unchanged |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | Left to the PR review |
| Evidence log written | PASS | This file |

## Measurements

Three rounds each, same verdict in every round. Machine load 2 to 6 (18 to 52 for the raw take, so its times are not used).

| Set | Before | After |
| --- | --- | --- |
| 12 seeded faults (synthetic voice) | 3 rejected | 6 rejected, 2 shown as "check this word" |
| 12 real narrations with a line removed, cut off or doubled (4 voices, English) | 2 rejected | 12 rejected, each names the line |
| The same three faults in a Hindi line | 0 rejected | 1 rejected (silence); the line is shown as not checked |
| A raw self-recorded take with 3 real restarts | 0 of the 3 named | all 3 named |
| 12 narrations without a known fault | 1 rejected | 0 rejected; that one shows 2 words to check |

- The 4 seeded faults that still pass are single words: two ordinary words (reported or heard correctly) and two where
  the recogniser wrote the right word for a wrong sound. The old check passes them too.
- Rule changed on review (2026-12-25): a listed name that both listens hear as another word is shown with its moment and
  no longer rejects. A name that is left out, or heard in a form its entry lists as wrong, still rejects. The verdicts above
  are the recorded listens of the three rounds judged by the final code; no new recognition was run for that change.
- Rule changed on review (2026-12-26). Both listens are the same recogniser, once on the whole file and once on the cut-out
  line, so they are not two independent opinions. A listed name now rejects when either listen left it out, or when either
  heard a form listed as wrong and the cut-out listen is wrong too. A form listed as wrong in the whole listen only is shown.
  The recorded listens that still have their audio (12 good and 9 cut English narrations) were judged again: the
  good ones all pass, the cut ones are all rejected, and one good one shows 2 words to check. In it the whole listen had dropped a name that the cut-out listen heard
  with the next word's s ("Anthropics says"), so that form is shown and does not reject.
- A self-recorded narration is rejected by both checks because a listed name is really not said in it.
- Added time on a clean narration: 0.1 to 1.2 s when it has listed names. Without listed names nothing was heard before,
  so the whole listen is new: about 3 s for 10 s of voice, 7 s for 60 s, 32 s for 340 s.
- Added time for each line that looks wrong: 2 to 6 s.

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| narrationLines, narrationPronunciation and narrationCleanup tests, bun | 30 pass, 0 fail | 2026-12-26; the 3 new tests failed before the change |
| eslint on the changed files | PASS | On the rebased commit |
| typecheck | PASS | 861 files, before the last small edits and the rebase; the repeat run was stopped |
| Audio, design check, review, acceptance and pipeline tests | 288 of 295 pass | Before the last small edits. 2 needed the fixture preload and pass with it; 5 review tests also fail on main on this Mac, because its FFmpeg has no `drawtext` |
| Studio Check screen in a real browser: check off, a Hindi line, all checked | PASS | The row shows in the first two and is absent in the third; the "Check this word" row was looked at on 2026-12-26 at 1440 and 480 px: complete, no overflow |

The editor type check and the full suite were left to CI: this Mac was kept quiet.

## Fix attempts

- Attempts used: 1 / 3 (spelled-out letters and a possessive without its apostrophe were rejected at first).

## Weak-test removals

- None.
