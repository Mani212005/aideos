<!-- File Description: Verification evidence log for the cleaner Voice Booth and film narration (shared cleanup, room tone, breath taming, crossfaded cuts, truthful report). -->

# Verification Evidence: Cleaner voice in Voice Booth takes and film narration

- **Date**: 2026-12-24
- **Branch / PR**: fm/aideos-voice-cleaner (PR URL added by the pipeline)
- **Scope**: Feature Map row "Voice Booth (takes, Use for <film>, kept narration, captions status, voice cleanup)": `backend/preview/voiceBoothRoutes.ts`, `backend/audio/voiceBooth/` (autoTrim, studioPolish, neuralEnhance, localWhisper, new voiceContinuity and ffmpegCaps), `editor/src/components/VoiceBoothModal.tsx`, `aideos voice-clean` (`--keep-timing`, `--no-continuity`)
- **Risk tier**: Medium (changes how every Booth take is processed and adds a route; originals are only read; no render, review or golden path touched)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `voice_booth_keep_narration.journey.ts` in real Chrome; plus a manual Studio run (Voice Booth: "Clean current narration" and an uploaded take) with screenshots |
| Property test for new invariants | PASS | `voiceContinuity.test.ts` property case: 40 seeded takes, never boosts outside digital-silence runs, same length, no interior digital silence when room tone exists |
| Differential test on replacement | PASS | The old Booth chain (exact filters) and the new cleanup ran on the same real take; measured table in the PR (improvement, not parity, is the goal) |
| Expect / golden test for complex output | N/A | No new rendered or IR output; measured properties are asserted instead |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | Real FFmpeg and the real cleanup run; only the recognizer is injected (`align`), and tests never run whisper-cli or the neural enhancer |
| Protected suites unloosened | PASS | No existing assertion, tolerance, timeout or golden changed |
| Weak-test audit | PASS | None removed |
| Independent review | PENDING | no-mistakes pipeline review |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `NODE_ENV=test tsx --test backend/audio/voiceBooth/voiceContinuity.test.ts` | PASS (6/6) | |
| `NODE_ENV=test tsx --test backend/voiceBoothRoutes.test.ts` | PASS (7/7) | includes the cleanup report and film-narration cleanup cases |
| `NODE_ENV=test tsx --test backend/audio/voiceBooth/autoTrim.test.ts backend/audio/voiceBooth/voiceBooth.test.ts` | 2 FAIL, rest PASS | Host FFmpeg 4.4 only: `cinemaDuck` (sidechaincompress format negotiation) and the 16 kHz mic loudness-range case (10.1 LU against a 10 LU ceiling, same with the continuity pass off). Before this change every polish case failed on this host (`afftdn` has no `gs`). CI's newer FFmpeg is the reference |
| `tsx --test --import ./backend/testSupport/fixtureVideosDir.ts backend/journeys/voice_booth_keep_narration.journey.ts` | PASS (1/1) | real Chrome |
| `tsx scripts/check_headers.ts`, `tsx scripts/check_tests_wired.ts` | PASS | |
| `eslint` on changed files | PASS | |
| `tsx scripts/typecheck_tracked.ts` | PASS | 825 files, no type errors |
| `tsc -b` (editor), `oxlint` | PASS | no findings in changed files |

## Fix attempts

- FFmpeg 4.4 length drift (old `afftdn` drops its last partial block; old `alimiter` has no latency option): fixed by flushing and trimming to the exact source length, and compensating the limiter delay. 1 attempt.
- Room strength misread on trimmed edits (shortened pauses made a quiet room look moderate): the room is now measured on the uncut take. 1 attempt.

## Weak-test removals

- None.

## Artifacts and links

- Before/after samples, measurements, table and screenshots (local only, never published): `/home/mani/aideos-linux-home/data/aideos-voice-cleaner/evidence/`

## Round 2 (review fixes F1-F3, decided by Firstmate)

- F1: attach claims "kept" timings only when the last attach of that narration left its timing files valid (`saved` or `kept`); new route test for the out-of-date-then-cleaned sequence.
- F2: the Booth cleanup (autoTrim, continuity pass, 16-bit master, before/after measurements) runs in a child process (`voice-clean --booth-room`, hidden option), spawned asynchronously with a 45 min timeout; the route's own FFmpeg calls are async too. New tests: the event loop keeps ticking during a cleanup, and a failed or timed-out child is reported truthfully with no master left behind.
- F3: `--no-continuity` and the `continuity` option are gone (the cleanup is always on); the `clean` mode is no longer offered on the `voice-clean` / `voice-polish` CLI.

| Command | Result |
| --- | --- |
| `NODE_ENV=test tsx --test backend/voiceBoothRoutes.test.ts` | PASS (10/10) |
| `NODE_ENV=test tsx --test` voiceContinuity, autoTrim, voiceBooth suites | 19 PASS, 2 FAIL (the same two FFmpeg 4.4 host cases as round 1) |
| `voice_booth_keep_narration.journey.ts` (real Chrome, through the dev server and the child process) | PASS |
| `tsx scripts/typecheck_tracked.ts`, editor `tsc -b`, eslint, headers | PASS |
