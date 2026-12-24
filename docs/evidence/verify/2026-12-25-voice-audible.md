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

The full suite was not run: it hangs on the shared machine. `aideos voice-setup` has not been run end to end yet; its package list was checked with a uv dry run against the working environment.

## Test changes

- None. No test was added, loosened or removed.
