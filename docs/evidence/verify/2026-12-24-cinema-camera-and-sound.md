<!-- File Description: Verification evidence log for Cinema camera moves, library music and layered audible effects. -->

# Verification Evidence: Cinema camera moves, library music and layered audible effects

- **Date**: 2026-12-24
- **Branch / PR**: `fm/aideos-camera-and-sound`
- **Scope**: the "Cinema engine: camera moves, library music and layered effects" row, which is new in `docs/verify/FEATURE_MAP.md`. It touches:
  - the Soundtrack and Audio Library row (test library fixture, `THRESHOLDS.cinemaSound`);
  - the Review row (threshold file only; no gate changed).
- **Risk tier**: Medium. It changes the Cinema audio mix and frame packing for every Cinema film. On canvas, only the default effects change: since round 2 they take recorded foley items only (`backend/defaultSoundtrack.ts`).

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `aideos cinema render` of the cartridge-swap scene, before (origin/main) and after (this branch), on the real audio library cache. `aideos review` passed on both, with evidence verified and the HUD check passing. The production test `backend/cinema/production.test.ts` drives Cinema through the pipeline. |
| Property test for new invariants | PASS | `backend/cinema/camera.property.test.ts` (seeded `forAll`, 200 cases). |
| Differential test on replacement | PASS | Before/after render of the same scene and words, measured side by side. The proof README has the camera, pacing, stem-level and effect-level tables. The change is intentional, so the comparison is a measured diff, not a parity assertion. |
| Expect / golden test for complex output | N/A | No golden covers Cinema audio or frames. The new evidence fields are asserted structurally in `cameraSound.test.ts`. |
| No sleeps in tests | PASS | None added. |
| No mocks of thing under test | PASS | Real resolver, stage packing, soundtrack renderer and ffmpeg decode. Only the audio library is the hermetic synthetic test library. |
| Protected suites unloosened | PASS | No existing assertion, tolerance, timeout or golden changed. |
| Weak-test audit | N/A | No test removed. |
| Independent review | PENDING | The no-mistakes pipeline review runs on the PR. |
| Evidence log written | PASS | This file. |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts backend/cinema/cameraSound.test.ts` | PASS (7/7) | camera, music and audibility behaviours |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts backend/cinema/camera.property.test.ts` | PASS (1/1) | 200 seeded cases |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts "backend/cinema/**/*.test.ts" backend/preview/cinema*.test.ts "backend/designCheck/**/*.test.ts" backend/deliveryGate.test.ts backend/defaultSoundtrack*.test.ts backend/audioLibrary/*.test.ts "backend/review/**/*.test.ts" backend/cinemaDirectionContract.test.ts backend/musicSelector*.test.ts` | PASS (225/225) | affected suites |
| `npx tsx scripts/typecheck_tracked.ts` | PASS | no type errors |
| `npx eslint backend/cinema backend/pipeline/cinema.ts backend/preview/cinemaPreview.ts backend/review/thresholds.ts backend/testSupport/fixtureVideosDir.ts` | PASS | clean |
| `npx tsx scripts/check_headers.ts` | PASS | all headers present |
| `aideos cinema render <after manifest> --backend software` then `aideos review after.mp4 --direction cinema --format reel` | PASS | mean 4/4, music at least 14.9 dB under speech, all 9 effect events audible (-6 to -10 dB re speech RMS) |

## Fix attempts

Each of these was found during the work and fixed at its root cause, one attempt each:
- The short-term meter counted a truncated trailing window, which read crests about 3 dB hot. It now uses only full windows.
- A move only reached its full value on its exclusive end frame. It now lands on its last shown frame.
- Merged events could stack the same library clip twice. They are now deduplicated.
- The music margin under speech was thin with a real track (13.3 dB). A per-window guard keeps every speech span at least 15 dB under the voice.

## Weak-test removals

- None.

## Artifacts and links

- Proof clips, frames, stems, evidence and review reports (outside the repo): `/home/mani/aideos-linux-home/data/aideos-camera-and-sound/proof/` (README.md has the tables).

## Round 2 (2026-12-25): owner feedback, recorded foley only

- **Owner feedback:**
  - "clear betterment";
  - remove the robotic sound effects;
  - take every synthesized and tech or sci-fi effect out of the automatic choice, everywhere, and use natural recorded sounds instead.
- **Change:**
  - The `foley` library label is new. Ten Mixkit foley items were added and hash-locked: paper slide, page turn, paper movement, pages of paper, safe lock, shut and lock, light switch tap, typewriter click, stapler and arrow whoosh. The existing "Air woosh" is labelled foley too.
  - Cinema auto effects and the canvas default effects take only foley.
  - The synth layers are gone.
- **Fixes from the aborted run's review:**
  - zoom speed is now checked;
  - library decodes are windowed and the cache is size-bounded;
  - an authored cue's effect window covers its declared duration, with an end fade.
- **Leveling fixes found by measuring the proof:**
  - layers are leveled by their peak;
  - each event is leveled on its measured window;
  - the peak cap is relative to speech RMS (+12 dB);
  - clips are onset-aligned past their lead-in silence.
- **Evidence:** the new after clip has 9 events and 28 sounds, all recorded, at -6 to -10 dB vs speech RMS (floor -14). `aideos review` passes: music 14.9 dB under speech, -16 LUFS, -3.9 dBTP. The sound list is in `proof/SOUND-LIST.md`.
- **Tests:** `cameraSound.test.ts` (7/7) and `camera.property.test.ts` (1/1). The affected-suites result is recorded below.

### Round 2 commands

| Command | Result | Notes |
| --- | --- | --- |
| Affected suites (cinema, preview, designCheck, deliveryGate, defaultSoundtrack, audioLibrary, review, musicSelector, soundtrack) | 230/231, then 231/231 | See the test change below. |
| `backend/pipeline/pipeline.test.ts`, `backend/defaultSoundtrackMusic.test.ts` | PASS (54/54) | |
| eslint on the changed files, `scripts/check_headers.ts`, `tsc --noEmit` | PASS | |

### Test change

One existing assertion changed, and it should go to the captain for review:

- **Test:** `backend/deliveryGate.test.ts`, "default effects sit on real visual events, end with the end card cue and pass the design check".
- **Before:** it pinned the end card effect to `card-arrive` ("Software interface start", a UI sound).
- **Why it changed:** the owner's 2026-12-24 decision is that automatic effects are recorded foley only, everywhere. That rule removes `card-arrive` from the automatic choice.
- **After:** the assertion encodes exactly that rule: the end card cue must be a `foley` item with the `endcard` role. Every other assertion in the test is unchanged, and the test still passes the design check.

## Round 3 (2026-12-25): review decisions F1 to F5

- **F1:** authored cues can be `"kind": "foley"` with a library `role`. They play a cache-verified foley item. The cartridge-swap fixture's 7 synthesized cues are now foley cues, with the same ids, cue words and offsets. The paper items in `audio/library.json` gained a `paper` role. The test library gained latch, click and paper stand-ins (version 4). The agent brief steers authors away from the synthesized cue kinds.
- **F2:** a missing library item does not stop the render. It prints a warning that names the item and `aideos audio fetch`, and `cinema-evidence.json` lists it under `audio.warnings`. An event with no recorded sound stays in the plan and is never counted audible. `mix.allEffectsAudible` is false then, and also when there are no events.
- **F3:** `music: {"source": "synth"}` and `effects.auto` are removed. The synth score plays only as the warned fallback.
- **F4 and F5:** the stale comments are fixed, and an author's track must now cover the 0.75 s decode headroom at plan time.
- **Tests:** the latch peak shift (`audioSynth.test.ts`) and fx peak (`cinema.test.ts`) assertions are unchanged and pass. `renderCinemaSoundtrack` now loads the library itself. New rule test: "sound order 2026-12-25" in `cameraSound.test.ts`. Results: cinema and preview suites pass; deliveryGate, defaultSoundtrack and designCheck pass (76/76); `tsc --noEmit` and eslint are clean.
- **Not done this round:** no real-library render of the proof clip was repeated.

## Round 3 (2026-12-25): rebased onto main 1bb1a31a (the export gate)

- **Rebase:** my 3 commits are on main 1bb1a31a, none lost. Five conflicts were resolved:
  - `audioSynth.ts`: main's effects-vs-voice gain is superseded by per-event leveling.
  - `pipeline/cinema.ts`: main's draft gate and mix version were kept, and the hash covers the recorded music choice.
  - Three docs: kept both sides.
- **Integration fixes:**
  - Cinema evidence now lists camera moves as `camera` cues, which is how the gate reads cinema camera events, and the draft gate facts include them too.
  - The brief no longer says autoCutSwish covers the cuts.
  - The mix version is now `cinema-mix/3`.
  - `effectFamily` groups the foley ids (paper, latch, click, transition) so the foley-only canvas default stays within four families.
- **Real export gate on the real proof render:** `aideos gate after/after.mp4 --format reel` says FINISHED, with all 5 checks passing and nothing unchecked.
  - To get there, the proof got a closing call-to-action line ("Follow for more adapter swaps.") and an opening camera split.
  - The fixture script has no call to action. The narration is the synthesized stand-in.
- **Affected suites on the rebased branch:** 390 pass, 0 fail, and 2 skipped because the native renderer binary is not built on this host.
