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

Still to be run on the rebased branch.

## Test changes

- None. No test was added, loosened or removed.
