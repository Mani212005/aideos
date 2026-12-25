<!-- File Description: Verification evidence log for keeping the owner's own recording as the voice of a film. -->

# Verification Evidence: The owner's own recording is never replaced without a clear choice

- **Date**: 2026-12-26
- **Branch / PR**: fix/own-voice-kept, on top of #500 (`0c9feba1`); #501 is merged
- **Scope**: `produceAudioPipeline`, the Voice Booth's "Use for <film>", `/api/generate-voiceover`, the Short's narration, the end card line (Feature Map row: Voiceover & Narration)
- **Risk tier**: High. Every narration of a film goes through the changed code.

## The faults, reproduced first

Every voice in these runs is made up: tones for the recording, the fake voice service for the computer voice.

| Case | Before | After |
| --- | --- | --- |
| Use a recording for a film, then run the same command again | The film stays 18.1 s long under 25.95 s of voice | The film lasts as long as the recording at once, and the artwork lands on the spoken word |
| Run again with another speed, or without reuse | The computer voice replaces the recording | The recording stays, sample for sample |
| Change one line of the script | The computer voice replaces the whole recording | The run stops and names that line; a take of only that line is joined in, the other lines keep their samples |
| Make a Short that needs its own narration | It is narrated by the computer voice | Its sentences are cut from the recording; a line that is worded differently is named |
| Press the Studio's voice button | It replaces the recording without asking | It asks: "Keep my recording" or "Replace it with <voice>"; a copy of the recording is kept |

Two more faults were found while looking at the screens and fixed: the Voice Booth always opened with an empty script
(it read a field the server does not send), and the new "Record this line" panel did not show when the Booth opened.

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PARTIAL | Five journeys through the real pipeline, design build and Studio server; the Booth and Check screens in a real browser. Not run with a real microphone or real speech recognition in the Booth |
| Property test for new invariants | N/A | The journeys state the owner's rule directly |
| Differential test on replacement | PASS | Each journey was run on the old code and fails there, see below |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | Only word recognition and the voice service are replaced |
| Protected suites unloosened | PASS | No existing test changed |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | Left to the PR review |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes |
| --- | --- | --- |
| `backend/journeys/own_voice.journey.ts`, this branch | 5 pass | The fifth ran on its own, because this Mac's test queue allows 120 s |
| The same journeys on the code of #500 and #501 | 5 fail | See the next table |
| narrationLines, narrationPronunciation, voiceOfChoice and voiceLines tests, bun | 47 pass, 0 fail | |
| endCard, audio and pcm tests, bun | 27 pass, 0 fail | Before the last small edits |
| eslint on the changed files; type checks of the root, the editor and its Node part | PASS | |
| voiceBoothRoutes tests, bun | 12 pass, 3 fail | On a loaded Mac (load 12 to 23). The base fails 10 of the same 15 in the same way: most run over bun's 5 s limit. Left to CI |
| pipeline tests, bun | NOT JUDGED | Ran over their 26 s limit on the loaded Mac and were stopped. Left to CI |
| Booth "Record this line" and Check "Check this word", browser at 1440 and 480 px | PASS | Complete, no sideways overflow |

| Journey | How it fails on the old code |
| --- | --- |
| Using a recording times the film | The attach reports "The film itself has not been re-timed" |
| Another voice setting | The run is not spoken by the recording |
| A changed line | The run does not stop; the computer voice speaks everything |
| A Short from the recording | The function does not exist there. The old Short builder always calls the voice service, which was read in the code and not run |
| The voice button | The server goes on to make a new voice (and finds no engine in the test) instead of asking |

The runs above were made before main (with the cuts on the beat) was merged in. After the merge only CI has run.

## Known limits

- A line that is not English cannot be compared. It is placed between its neighbours by length and shown as not checked.
- A film whose scenes do not match the script's lines is stretched evenly, and the Booth says so.

- A film that cuts on the beat of its music gets its cuts back in the old places when its voice changes, because they were
  placed between the words of the old voice. They move to the beat again when the soundtrack is next prepared (a new run, or `aideos beat`).

## Fix attempts

- Attempts used: 2 / 3 (an existing test showed that a built-in voice must leave the pipeline's narration record alone).

## Weak-test removals

- None.
