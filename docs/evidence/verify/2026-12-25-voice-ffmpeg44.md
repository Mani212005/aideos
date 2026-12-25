<!-- File Description: Verification record for the Voice Booth FFmpeg compatibility fixes (FFmpeg 4.4 and 9.0). -->
# 2026-12-25: Voice Booth runs the same on FFmpeg 4.4 and FFmpeg 9

- **Branch / PR**: fm/aideos-voice-ffmpeg44-tests
- **Scope**: Feature Map row "Voice Booth": `backend/audio/voiceBooth/ffmpegCaps.ts`, `studioPolish.ts`, `cinemaDuck.ts`
- **Risk tier**: Low
- **Bug reproduced**: on main `bc689861` with FFmpeg 4.4.2, 2 of 21 Voice Booth tests failed: `cinemaDuck` (FFmpeg 4.4 sidechaincompress: "No channel layout for input 1") and the 16 kHz mic case in `autoTrim.test.ts` (loudness range 10.1 LU, limit 10). The 5 failures in the earlier report were on `1bb1a31a`, before #438 added FFmpeg option detection.

## Causes found

1. `ffmpegCaps.ts` matched only option lines indented by 2 spaces. FFmpeg 9 indents them by 3, so it found no `afftdn` `gs` and no `alimiter` `latency`, and FFmpeg 9 ran the FFmpeg 4.x path. The FFmpeg cleanup then came out 25 ms late (1200 samples, measured by cross-correlation against the take) and lost its last 25 ms.
2. The FFmpeg 4.x limiter path padded and trimmed 576 samples at 192 kHz. The limiter's delay is 575. With 575, FFmpeg 4.4 gives the same samples as FFmpeg 9 `latency=true` (max difference 0 on loud mono and stereo noise).
3. FFmpeg 4.4 sidechaincompress needs a named channel layout on the bed. `aformat=channel_layouts=mono|stereo` gives it one. On FFmpeg 9 the output does not change (same md5 for mono and stereo beds at 48 and 44.1 kHz).

## Checks run

| Command | Result |
| --- | --- |
| Voice Booth suites (`voiceBooth`, `autoTrim`, `voiceContinuity`, `voiceBoothRoutes`), npm toolchain, FFmpeg 4.4.2 | PASS 31/31 (before: 19/21 in the folder) |
| Same suites with FFmpeg 9.0.1 first on PATH | PASS 31/31 |
| `npm run lint` (9 static steps incl. editor build) | PASS |
| Full `npm test` on FFmpeg 4.4.2 | 1355 ok, 0 not ok, then stopped by the host for low memory; not finished |
| `cleanBoothTake` (the Booth cleanup) on a 20 s Kokoro TTS take with pink room noise and two breaths, main vs this branch, FFmpeg 4.4 and 9.0.1 | FFmpeg 9: this branch gives the same bytes as main with only the detection fixed. FFmpeg 4.4 and FFmpeg 9 masters are now in sync (0 sample lag); before, FFmpeg 9 lagged by 25 ms |

Master measurements of that take (noise floor / breath below speech / worst jump, dB):

| Render | Noise floor | Breath | Worst jump | Hard cuts |
| --- | --- | --- | --- | --- |
| FFmpeg 4.4, main | -78.6 | -57.5 | 19.5 | 0 |
| FFmpeg 4.4, branch | -78.6 | -57.5 | 19.2 | 0 |
| FFmpeg 9, main | -87.3 | -67.7 | 16.8 | 0 |
| FFmpeg 9, branch | -87.2 | -71.3 | 16.6 | 0 |

On FFmpeg 9, a neural-cleaned take changes only in the limiter step. The new output is the old one moved by one 192 kHz sample (5.2 us). Loudness, loudness range and peak are the same.

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PARTIAL | Booth cleanup run on a take on both FFmpeg versions; the Chrome journey `voice_booth_keep_narration` was not run (host low on memory). |
| Property test for new invariants | N/A | No new invariant; existing seeded property case passes |
| Differential test on replacement | PASS | Main vs branch and FFmpeg 4.4 vs 9 renders above |
| Expect / golden test | N/A | No structured output |
| No sleeps in tests | PASS | No test changed |
| No mocks of thing under test | PASS | No test changed |
| Protected suites unloosened | PASS | No assertion, tolerance or timeout changed |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | no-mistakes pipeline |
| Evidence log written | PASS | this file |

## Not tested

- FFmpeg 5.x to 8.x (none on this machine). The new detection reads any indentation.
- The neural enhancer path (not installed here).
- A human-recorded take. A TTS take with added room noise was used; no recording or voice data was opened.

## Fix attempts

- 1 of 3.
