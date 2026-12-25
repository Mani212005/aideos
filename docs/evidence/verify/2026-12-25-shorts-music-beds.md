<!-- File Description: Verification evidence log for the three Mixkit Shorts music beds (mk-126, mk-777, mk-1012) checked under narration in a real Short. -->

# Verification Evidence: three Mixkit Shorts music beds

- **Date**: 2026-12-25
- **Branch / PR**: `fm/aideos-shorts-music-add-r2` (PR opened by the pipeline)
- **Scope**: Feature Map row "Soundtrack, Audio Library & Mastering": `audio/library.json` (three new music items), `backend/audioLibrary/schema.ts` (optional `licence.text`), `docs/AUDIO_LIBRARY.md`
- **Risk tier**: Low (manifest data only; how music is chosen, mixed and mastered is unchanged)

## How the beds are reached

The three beds are explicit-only. A soundtrack section has to name them. The default reel scorer (`backend/musicSelector.ts`) still prefers today's beds. On the checked 59.7 s Short it ranks the seven reel beds mk-107 -1.4, mk-1167 -0.75, mk-175 -0.63, mk-634 0.85, mk-1012 4.7, mk-126 4.9, mk-777 4.98. At the fast-cut target (energy 4) it ranks mk-1167 -2.25 first and the new beds last, at 3.2 to 3.48. The new beds are energy 5 against a reel target of 3, and none of their moods is a preferred reel mood. Whether high-energy Shorts should pick them by default is a follow-up decision for the owner, after listening.

## Real-Short check under narration

- **Short**: "How AI answers faster by guessing ahead", an existing 9:16 Short (59.7 s, recorded engine narration `voiceover.wav`, the film's own five sound effects: sweep-tech 4.2 s, whoosh-fast 12.2 s and 30.3 s, sweep-tech 44.8 s, card-arrive 56.7 s). The last word is at 56.7 s. The narration has no silence of 0.6 s or more.
- **Section**: for each bed, `film.soundtrack` carried one authored reel section naming that item: `from` 0, `to` 59.7, `volume` 1, `crossfadeSec` 1.5, `duckUnderVoiceover` true, standard mix (target -16 LUFS, duck -18 dB, pause -10 dB, music-only -8 dB, max true peak -1 dBTP). `aideos design check`'s soundtrack rule (`checkSoundtrack`, formats `reel`) reported no finding for any of them.
- **Placement**: run 1 back-times the bed to the track's end, as the scorer does. Run 2 plays mk-126 and mk-1012 from `offsetSec` 0, so their measured swells (mk-126 +6.7 dB at 3 to 11 s; mk-1012 +8.4 dB at 3 to 11 s and +8.2 dB at 27 to 31 s) play under the narration. Back-timed, those swells fall outside the played window.
- **Render**: the native renderer and the render job's mastering stage (`createRenderJob`, profile `draft`). Draft has the same encode and mastering as final. The final-export gate refuses this older film for picture pace and effect coverage reasons unrelated to music.
- **Measures**: final loudness and true peak by ffmpeg `ebur128=peak=true` on the delivered mp4. Voice over music and SII from `scripts/speech_clarity/measure_mix.py` (see `docs/SPEECH_CLARITY.md`). Ducking: the music stem (mix minus the least-squares voice), measured in 200 ms windows classified by the narration stem the same way as `src/dl/audio/voiceActivity.ts`.

| Run | Bed (offset) | Renderer output, then mastered | Final integrated / true peak / LRA | Voice over music under speech | Music under speech (median / max) | SII mean / min / seconds below 0.9 (of 56) |
| --- | --- | --- | --- | --- | --- | --- |
| baseline | mk-107 (back-timed, today's default) | -17.2 LUFS / -2.9 dBTP, +1.2 dB, not limited | -16.0 LUFS / -1.7 dBTP / 2.1 LU | 16.8 dB | -31.8 / -25.5 dB | 0.899 / 0.58 / 20 |
| 1 | mk-126 (56.07 s, back-timed) | -17.2 / -3.1, +1.2 dB, not limited | -16.0 / -1.9 / 2.1 | 18.5 dB | -33.5 / -30.2 dB | 0.855 / 0.51 / 40 |
| 1 | mk-777 (53.23 s, back-timed) | -17.2 / -3.2, +1.2 dB, not limited | -16.0 / -2.0 / 2.1 | 18.4 dB | -33.4 / -28.1 dB | 0.880 / 0.67 / 32 |
| 1 | mk-1012 (39.03 s, back-timed) | -17.2 / -3.3, +1.2 dB, not limited | -16.0 / -2.0 / 2.1 | 18.3 dB | -33.3 / -26.9 dB | 0.865 / 0.62 / 31 |
| 2 | mk-126 (0 s, swells played) | -17.1 / -2.8, +1.1 dB, not limited | -16.0 / -1.7 / 2.1 | 18.4 dB | -33.5 / -23.8 dB | 0.847 / 0.51 / 40 |
| 2 | mk-1012 (0 s, swells played) | -17.1 / -3.2, +1.1 dB, not limited | -16.0 / -2.1 / 2.2 | 18.2 dB | -33.3 / -22.7 dB | 0.857 / 0.62 / 35 |

- **True peak**: every final mix is at or below -1.7 dBTP, under the -1 dBTP limit, and the master never had to limit. The hot sources (mk-126 -9.8 LUFS / +1.3 dBTP, mk-1012 +0.9 dBTP) are turned down by the section mixer's loudness normalisation (manifest loudness to -16 LUFS) before the -18 dB speech duck, so their source peaks never reach the master.
- **Ducking**: under continuous narration (voice at -15.0 dB) each new bed sits at about -33.4 dB median, about 18 dB below the voice. Through the played swells (run 2, seconds 3 to 11 and 26 to 32) the music stem stays at or below -28.2 dB per second. The end card has no audible music in any run, the baseline included (next section).
- **Not excellent: hiss-band masking**: the new beds carry hi-hats at 4 to 6 kHz. In the 5 kHz and 6.3 kHz bands, the voice-to-rest SNR is -0.4 / -5.1 dB for mk-126, 2.8 / -3.1 dB for mk-777 and 4.7 / 0.2 dB for mk-1012, against 6.9 / 3.0 dB for mk-107. The SII mean falls from 0.899 to 0.847-0.880. The worst seconds (9 s, 19 s, 42 s) are the same in every mix: they sit on the film's transition effects, not on the music. The manifest has no per-item gain or EQ, so this change cannot fix it.
- **Not excellent: music ends before the video for every bed**: back-timing to the file's end puts each Mixkit track's fade-out on the last line. The music is gone (20 dB below its body level) at 53.9 s (mk-126), 51.8 s (mk-777, whose file ends in about 6 s of digital silence), 52.7 s (mk-1012) and 53.8 s (mk-107, today's default), against a last word at 56.7 s and a video end at 59.7 s. This is existing placement behaviour. The follow-up is to back-time to the audible end.

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | six native renders of a real narrated Short (table above); no human listen (see "Not tested") |
| Property test for new invariants | N/A | data-only change; no new invariant |
| Differential test on replacement | PASS | default reel pick with and without the three items is mk-107 on the checked Short and mk-1167 on a 55 s Short: unchanged |
| Expect / golden test for complex output | N/A | no new structured output |
| No sleeps in tests | N/A | no test added |
| No mocks of thing under test | N/A | no test added |
| Protected suites unloosened | PASS | no assertion, tolerance, timeout or golden changed |
| Weak-test audit | N/A | no test touched |
| Independent review | PENDING | `no-mistakes` pipeline |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `AIDEOS_VIDEOS_DIR=<scratch> aideos audio fetch --item mk-126` (also mk-777, mk-1012) | PASS | first run with a placeholder hash printed the real sha256; second run downloaded and verified |
| `AIDEOS_VIDEOS_DIR=<scratch> aideos audio verify --item <id>` | PASS | 3 of 3 valid; bytes match the server's content length |
| `ffmpeg -i <item>.mp3 -af ebur128=peak=true -f null -` | PASS | reproduces the committed mk-107 entry exactly (-11.1 LUFS, LRA 4.3, TP 0.5) |
| `AIDEOS_VIDEOS_DIR=<scratch> npx tsx backend/cli.ts audio profile --item <id> --write` | PASS | reproduces the committed mk-107 profile exactly |
| `python3 -I scripts/speech_clarity/measure_mix.py <label> <mix.mp4> voiceover.wav` | PASS | per run, table above |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts backend/audioLibrary/*.test.ts backend/musicSelector.test.ts backend/defaultSoundtrackMusic.test.ts backend/soundtrack*.test.ts backend/designCheck/soundtrackReel.test.ts backend/designCheck/designCheck.test.ts` | PASS | 81 tests, 0 fail |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/ci.ts static` | PASS | all 9 static steps |

## Not tested

- Nobody listened. The tool doing this check cannot hear, so vocals and feel are the owner's call. `instrumental` stays unset on all three.
- Music rising in a story silence of 0.6 s or more. This Short's narration has none. Every other narrated Short on this machine that has such gaps is refused by today's delivery gate (ground) or native renderer (an SVG attribute), for reasons unrelated to music.
- A final export through the export gate (draft profile used; same encode and mastering).
- Long (16:9) films (the beds are reel-only) and Cinema films (Cinema does not read the music library on main).

## Fix attempts

- Attempts used: 0 / 3. No failure in the final change.

## Artifacts and links

- Local evidence (not committed, nothing published): `/home/mani/aideos-linux-home/data/aideos-shorts-music-add/clips/` (renders `r0-mk-107-baseline.mp4`, `r1-mk-126.mp4`, `r1-mk-777.mp4`, `r1-mk-1012.mp4`, `r2-mk-126-from-start.mp4`, `r2-mk-1012-from-start.mp4`, with per-run clarity and ducking JSON).
