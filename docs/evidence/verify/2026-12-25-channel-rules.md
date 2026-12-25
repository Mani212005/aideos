<!-- File Description: Verification evidence log for channel rules (the request, the speed and the quick pace belong only to channels that ask for them). -->

# Verification Evidence: channel rules

- **Date**: 2026-12-25
- **Branch / PR**: feat/channel-rules (on top of feat/vision)
- **Scope**: the `rules` block of a channel, `aideos channel rule`, the settings of a new film (`backend/filmSettings.ts`), the export gate, the voice check, narration speed in the pipeline, `aideos produce`, the end card line, the cut reel and the Studio. Feature Map row: Channel rules.
- **Risk tier**: High (it decides what an export is refused for)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | See "Films made" |
| Property test for new invariants | N/A | A closed set of settings |
| Differential test on replacement | PASS | A film started before, run without and then with the owner's answers: `voiceover.wav` and `film.json` have the same hashes, and the end card stays |
| Expect / golden test for complex output | N/A | No golden covers it |
| No sleeps in tests | PASS | none |
| No mocks of thing under test | PASS | real channel store, real gate |
| Protected suites unloosened | PASS | no existing assertion changed |
| Weak-test audit | N/A | none removed |
| Independent review | PASS | A separate agent found 14 problems; see below |
| Evidence log written | PASS | this file |

## Films made

The same two-sentence story, up to the finished draft, on scratch channels with a test voice.

| Channel | Speech | End card | Gate |
| --- | --- | --- | --- |
| no rules | 13.12 s, as spoken | none | request, first 3 seconds, pace and effects "switched off"; delivery rules still hold |
| `--explainer` | 10.93 s, 1.2x | yes | all five checks hold |

- `aideos produce` with a local computer voice: 11.07 s without rules, 9.24 s with them; both films carry their settings.
- `--speed 0.9` on the explainer channel stays 1.2x. A `narrator` in the production settings is refused.
- `aideos channel rule`: an unknown area, two rules that fix one setting differently, and `--remove` without an area are refused in plain words; a new sentence keeps the settings of its rule.

## Commands run and results

| Command | Result | Notes |
| --- | --- | --- |
| rules, channels, vision, toolbox, voiceOfChoice, exportGate, themeBinding, cli.expect | 46 pass, 0 fail | on the final code |
| the same plus pipeline, cinema, reelCut, designCheck, audio, endCard | 210 pass, 0 fail | before the review fixes; CI runs them on the final code |
| `tsc`, editor `tsc -b`, eslint | PASS | |

Not run here: a rendered video, a Cinema render, a cut reel and a Studio session.

## Review findings

Fixed: an old film changed when its owner answered the questions later; `aideos produce` ignored the rules; a cut reel of the
owner's own recording passed with an unchosen computer voice; `--speed` won over a rule without a word; Cinema passed with
music off while music played (now refused at the start for a film with these settings); an old Cinema film was judged by new rules; the gate read a second copy
of the settings; "another voice" accepted a missing name and the test tone; a new sentence dropped the settings of its rule;
the design and Cinema briefs stated the quick rules to every film.

Left open, on purpose:
- The owner's own recording plays as recorded, also on a 1.2x channel. The Voice Booth timing work decides that.
- A Cinema film cannot leave out music or effects yet: its mixer always plays them.
- The tools a rule allows reach the agent as text. The plan step will hold a film to them.
- `aideos direct` still asks its draft for the quick rules. PR 496 rewrites that text, and the settings are wired in after it.

## Fix attempts

- Attempts used: 1 / 3.

## Weak-test removals

- None.
