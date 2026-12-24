<!-- File Description: Verification record for the audible Voice Booth narration chain (whole words, natural pauses, neural denoise, narration tone, permanent enhancer home). -->
# 2026-12-25: audible Voice Booth narration

- **Branch / PR**: fm/voice-audible (contains fm/aideos-voice-cleaner)
- **Scope**: Feature Map row "Voice Booth": `backend/audio/voiceBooth/`, `backend/preview/voiceBoothRoutes.ts`, `editor/src/components/VoiceBoothModal.tsx`, new `aideos voice-setup`
- **Bug reproduced**: on two real takes the old Booth master cut the attack off the word after almost every shortened pause (17 of 17 joins on the short take resumed mid-attack), kept a 4 s stretch of rustling between two sentences, opened with the recording beep, and squeezed the loudness range from 6.1 to 1.9 LU. The neural path had never run for these takes.

## Checks run

| Command | Result |
| --- | --- |
| `NODE_ENV=test tsx --test` on voiceContinuity, autoTrim, voiceBooth and voiceBoothRoutes suites | PASS (31/31) |
| `processVoiceBoothTake` on a real browser upload, neural and with the runtime missing | PASS: neural (mps); without it the FFmpeg chain ran and the report said why |
| `cleanFilmNarration` on a real 61 s narration | PASS: same sample count, 0.04 ms offset at four places |
| Word check, raw take against master, in 18 matching windows of the 455 s take | no spoken word lost; the only voiced sounds removed are the recording beep and two knocks |
| `tsx scripts/check_headers.ts` | PASS |

## In the studio, on a copy of a real film

- "Clean current narration": neural (mps), 335.32 s in and out, 16095349 samples in and out, -15.1 LUFS. The film kept its narration until "Use for" was pressed, and the earlier narration was then kept. The result plays in the Booth.
- The Booth's own recording of a real take, handed to the upload input: 82.5 s to 61 s, neural (mps), -15 LUFS, and it plays. The same recording again made a second take, left the first unchanged and gave identical audio.
- The narration used for the timing check was an old master. Its earlier hard cuts stay, because that action never changes timing.
- `aideos voice-setup` ran end to end and its self test passed. The runs above used the enhancer it installed.

## Listening

- The strict mark of the blind listening test was not met: naturalness scored 8 against 9 on two of four excerpts when the order was swapped.
- The owner then chose the softer pauses by ear. That variant is the default, and it was not part of the blind test. The shipped code gives output identical to the softer masters on all four excerpts.

## Full suite

The full suite ran on this Mac one file at a time, on this branch rebased onto main `1bb1a31a`: 210 files, 193 passed, 17 failed or timed out. Each of the 17 was then run on plain main `1bb1a31a` on the same Mac.

| Result | Files under `backend/` unless shown |
| --- | --- |
| Caused by this branch, now fixed | `cli.expect` (the saved help text lacked the new `voice-setup` command) |
| Same tests fail on plain main (13 files) | `agentRun/agentRun` (1), `assets/assets` (23), `assets/cli` (1), `assets/rights` (1), `captionPlacement` (1), `clips/clips` (11), `envPaths` (1), `mcp/takeTools` (3), `renderJob` (15), `review/review` (5), `study/study` (1), `voiceOfChoice` (1, the test Studio did not answer in 180 s), `scripts/ci` (1, no `bun` on this Mac) |
| Freezes at the same point on plain main | `pipeline/pipeline` (a child process hangs after test 34) |
| Partly compared | `farm/loadTest`: the first of its 2 failures is the same on main; main reached the 5 minute cap before the second |
| Not compared | `aideosLauncherMenuFirst`: 10 tests fail here with "launcher hung" (403 s, before the cap was set); on main it reached the 5 minute cap with no output |

The `assets/assets` and `clips/clips` failures come from FFmpeg 9.1, see #439. On GitHub (Linux), the unit job on this branch passed 2022 tests, and `cli.expect` was its only failing file before the fix.

## Test changes

- Added 11 tests for the owner's 2026-12-24 request for a cleaner voice and the review decisions on it: 5 in `backend/voiceBoothRoutes.test.ts`, 6 in `backend/audio/voiceBooth/voiceContinuity.test.ts`.
- Updated the reviewed CLI help text for the new `voice-setup` command (one added line).
- No existing assertion, timeout or tolerance was changed or removed.
