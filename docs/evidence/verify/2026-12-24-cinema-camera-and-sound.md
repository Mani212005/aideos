<!-- File Description: Verification evidence log for Cinema camera moves, library music and layered audible effects. -->

# Verification Evidence: Cinema camera moves, library music and layered audible effects

- **Date**: 2026-12-24
- **Branch / PR**: `fm/aideos-camera-and-sound`
- **Scope**: the "Cinema engine: camera moves, library music and layered effects" row, which is new in `docs/verify/FEATURE_MAP.md`. It touches:
  - the Soundtrack and Audio Library row (test library fixture, `THRESHOLDS.cinemaSound`);
  - the Review row (threshold file only; no gate changed).
- **Risk tier**: Medium. It changes the Cinema audio mix and frame packing for every Cinema film. Canvas is untouched.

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
