<!-- File Description: Verification evidence log for the one export gate every canvas and Cinema export must pass. -->

# Verification Evidence: One export gate

- **Date**: 2026-12-24
- **Branch / PR**: fm/one-export-gate
- **Scope**: Feature Map rows "Export gate", "Export & Rendering", "Review Gates, Design Check & All-Check", "Render Farm" and the Cinema soundtrack mixer.
- **Risk tier**: High (it can refuse an export that went through before)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | A Cinema long and reel through `runDirector --final-export`; a canvas long and reel exported by the real render job with the real gate; the gate on five existing films |
| Property test for new invariants | N/A | The brief allows tests of the owner's rules only |
| Differential test on replacement | PASS | Cinema effect levels measured before and after the mixer change; default effects measured before and after with the native mixer |
| Expect / golden test for complex output | PASS | CLI help baseline gained the one `gate` line |
| No sleeps in tests | PASS | None |
| No mocks of the thing under test | PASS | The refused export in `exportGate.test.ts` runs the real gate; job tests that are about something else stub it |
| Protected suites unloosened | PASS | No assertion, timeout, tolerance or golden image changed |
| Weak-test audit | PASS | No tests removed |
| Independent review | PENDING | The author worked alone by instruction; review happens on the PR |
| Evidence log written | PASS | This file |

## Results on existing films

| Film | Call to action | First 3 s | Pace | Effects | Delivery |
| --- | --- | --- | --- | --- | --- |
| RoPE short | FAIL: last line at 0:55.3 asks nothing | FAIL: 0 changes, no impact | FAIL: 10.6 s gap from 0:07.0 | FAIL: 9 of 12 events unheard | pass |
| RoPE long | FAIL: last line at 5:27.0 asks nothing | FAIL: 0 changes, no impact | FAIL: 27.7 s gap from 0:08.8 | FAIL: 30 of 47 events unheard | pass |
| Speculative Decoding, long (canvas) | not checked: no word times | FAIL: 0 changes, no impact | FAIL: 14.9 s gap from 2:29.3 | FAIL: no effects | FAIL: music, effects, ground |
| Dimensions and Temperature, long (canvas) | FAIL: last line at 5:34.9 asks nothing | FAIL: 0 changes, no impact | FAIL: 15.4 s gap from 3:26.6 | FAIL: no effects | FAIL: music, effects, ground |
| Still Talking, long (canvas) | FAIL: last line at 2:29.9 asks nothing | FAIL: 0 changes, no impact | FAIL: 13.8 s gap from 2:01.4 | FAIL: no effects | FAIL: music, effects, ground |

The 132 files of the RoPE folder have the same SHA-1 list before and after.

## Commands run and results

| Command | Result | Notes |
| --- | --- | --- |
| `npx tsx scripts/ci.ts static` | PASS | headers, wiring, eslint, tsc, oxlint, editor build, ruff |
| `backend/exportGate/exportGate.test.ts` | PASS (8 of 8) | one test per rule |
| `backend/cinema/production.test.ts` | PASS (1 of 1, 65 s) | Cinema long and reel rendered, reviewed and gated |
| Scratch canvas film (hello-scene plus a voice, words and six moves), `createRenderJob` final, long and reel | PASS | effects placed by default, gate report `finished: true` in both sidecars |
| 21 touched test files, each with a time limit | PASS except two files | `renderJob` and `review/review` fail on this Mac exactly as on `origin/main` |
| Full unit suite on this Mac | STOPPED | hung in `pipeline.test.ts` (`cli.ts film --script`); the same two tests hang on `origin/main` here. GitHub runs the full suite |

Every failing file of the stopped run was compared with `origin/main` on the same Mac. The change caused one failure, the CLI help baseline, which gained the `gate` line. The rest also fail on main: ffmpeg without `-vsync` (assets, clips, take tools), `/private` temp paths (agentRun, envPaths), the launcher menu, caption word widths and the farm load test.

## Fix attempts

- CLI help baseline: 1 of 3.

## Weak-test removals

- None.
