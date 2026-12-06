<!-- File Description: Verification evidence log for slice 1 of the user-assets feature (asset store and intake). -->

# Verification Evidence: user assets, asset store and intake (slice 1)

- **Date**: 2026-12-06
- **Branch / PR**: fm/aideos-ua1-asset-store (PR URL in the handoff)
- **Scope**: Feature Map row "User assets: asset store and intake" (new) and "Studio Media Upload" (the `/api/media/upload` no-overwrite fix, new body cap for `/api/assets/upload`)
- **Risk tier**: Medium (new write path into film packages, new studio route, one existing route's behaviour changed; no renderer, camera, audio or font code touched)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `user_asset_masters.journey.ts` (native loader accepts 16 intake forms in both formats, draws a frame, refuses two unconverted originals); `cli.test.ts` runs the real CLI |
| Property test for new invariants | PASS | `assets.test.ts` forAll on `masterSize`, `evenRound`, `imageMasterSize` |
| Differential test on replacement | N/A | nothing replaced; rotation is checked against ffmpeg's own autorotate reading of the same file (quadrant colours) |
| Expect / golden test for complex output | PASS | CLI help golden gained exactly the three `assets-*` lines |
| No sleeps in tests | PASS | none introduced |
| No mocks of the thing under test | PASS | real ffmpeg, ffprobe and the real native binary; only free disk bytes and host filter availability are injected for refusals |
| Protected suites unloosened | PASS | no assertion, tolerance, timeout or golden loosened; only the CLI help golden grew by three lines; a journey weight was added |
| Weak-test audit | N/A | no test removed |
| Independent review | PENDING | no-mistakes pipeline |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts backend/assets/assets.test.ts` | PASS (28 of 28) | |
| `... backend/assets/cli.test.ts` | PASS (2 of 2) | |
| `... --tap backend/journeys/user_asset_masters.journey.ts` | PASS (27 s) | release binary built from this checkout |
| `... backend/cli.expect.test.ts` (with AIDEOS_UPDATE_EXPECT=1 once) | PASS | golden +3 lines |
| `... studioRequest, studioRequestLive, studioApiGuard, aideosLauncher*, probe.expect, ciJourneyShards, ci tests` | PASS | after adding the journey weight |
| `AIDEOS_TOOLCHAIN=npm npx tsx scripts/ci.ts static` | PASS | eslint, tsc root, editor build, headers, tests wired |

## Fix attempts

- The first runs found real defects, each fixed on attempt 1: a master of an odd-size clip kept a non-square pixel aspect (setsar now follows the last scale); the display-rotation fixture wrote its matrix 4 bytes off; the quadrant colour reader blended edges.

## Weak-test removals

None.

## Independent review

no-mistakes pipeline: pending.
