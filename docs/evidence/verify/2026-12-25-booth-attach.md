<!-- File Description: Verification evidence log for faster Voice Booth attach (words recognised after the clean-up, in a child process). -->

# Verification Evidence: "Use for <film>" finds the words of a take ready

- **Date**: 2026-12-25
- **Branch / PR**: perf/booth-attach
- **Scope**: Voice Booth attach and word timings (Feature Map row: Voice Booth)
- **Risk tier**: Medium (it changes when the film's narration is replaced, not what is written)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Real Studio server, real clean-up and real whisper-cli on 60 s of synthetic speech |
| Property test for new invariants | N/A | No new pure rule |
| Differential test on replacement | PASS | Old and new code on the same take: the same words and captions, byte for byte, in all 15 runs |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | The tests wait for a condition |
| No mocks of thing under test | PASS | Only the recogniser program is replaced, because tests may not run a real one |
| Protected suites unloosened | PASS | No existing assertion changed |
| Weak-test audit | N/A | None removed |
| Independent review | PASS | The code was written by one agent and reviewed by another |
| Evidence log written | PASS | This file |

## Timing

Five pairs, old and new code in turn, same take, Apple M4, load 6 to 21. Middle value (lowest to highest).

| Wait | Before | After, owner listened first | After, attached at once |
| --- | --- | --- | --- |
| Attach | 7.07 s (6.25 to 12.43) | 0.04 s (0.02 to 0.07) | 7.98 s (5.38 to 9.36) |
| Longest time the server answered nobody | 7.06 s (6.24 to 12.41) | 0.02 s (0.01 to 0.06) | 0.01 s (0.00 to 0.01) |
| Clean-up before it | 23.4 s (20.5 to 42.6) | 21.7 s (15.1 to 37.4) | 19.2 s (13.5 to 28.7) |

## Bad conditions, real recogniser

| Case | Result |
| --- | --- |
| Studio stopped with SIGTERM or SIGKILL, in the background and during an attach (4 cases) | No process left, no words file, film untouched; after a restart attach works with the same words |
| Broken speech model | Attach says the captions are out of date, with the same reason as before; with a good model the next attach saves the words |
| Speech model file missing | The same message as before |
| Two recordings in a row, the older attached twice at once | Both answers come from one recognition; the newer attaches next |

## Commands run and results

- `backend/voiceBoothRoutes.test.ts`: 14 tests. 13 passed; the new "Killing the server" test failed because it could not load its own server. After fixing the test it passes, and it fails when the protection is removed.
- `voice_booth_keep_narration.journey.ts`, `voiceBooth.test.ts` and `autoTrim.test.ts`: 16 pass, 0 fail.
- `npm run typecheck`, the editor type check and ESLint on the changed files: PASS.
- On the old code the first three new tests fail.
- After review: a recognition that hears no words is not kept, and a kept empty result is not trusted. New test; all 15 tests of the file pass, and so do ESLint and `npm run typecheck`.

Not run: an 8 minute recording, and the full suite (left to CI). The Mac was short of disk space.

## Fix attempts

- Attempts used: 1 / 3 (the test above).

## Weak-test removals

- None.
