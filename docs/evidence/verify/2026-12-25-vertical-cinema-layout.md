<!-- File Description: Verification evidence log for the 9:16 Cinema layout that uses the whole frame (owner decision 2026-12-25, option A). -->

# Verification Evidence: 9:16 Cinema frame uses the whole frame

- **Date**: 2026-12-25
- **Branch / PR**: fm/aideos-vertical-layout-natural-voice
- **Scope**: Feature Map row "Cinema engine": `backend/cinema/portraitLayout.ts` (new), `backend/cinema/scenes/cartridgeSwap.ts`, `backend/cinema/craft/math3d.ts` (caption rise constant), `docs/PRODUCTION_PIPELINE.md`
- **Risk tier**: Medium (changes every portrait frame of the shipped cartridge-swap scene; widescreen path unchanged)
- **Bug reproduced**: the 1080x1920 proof clip from the camera-and-sound task kept scene and caption in y 10-60% and left y 62-100% as bare ground; its caption card also ended at 60.4%, just outside the reel caption safe zone.

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `aideos cinema render` of the cartridge-swap proof at 1080x1920 (software backend), with the natural clone-voice narration; `aideos gate`: FINISHED 5/5; `aideos review --format reel --direction cinema`: gates passed, mean 4/4 |
| Property test for new invariants | PASS | `portraitLayout.test.ts` checks the caption placement at three frame sizes and on every frame of the fixture (not randomized: the inputs are the fixed platform zones) |
| Differential test on replacement | PASS | The same manifest, narration and word timings rendered with the old and the new scene code (side by side); the new test fails on the old code (caption outside y 40-60%, 0.0% bottom-band cover on ticket-in) and passes on the new |
| Expect / golden test for complex output | N/A | The scene has no committed goldens; frames were reviewed by eye every half second at full size |
| No sleeps in tests | PASS | none added |
| No mocks of thing under test | PASS | the test runs the real scene program, atlas and software renderer |
| Protected suites unloosened | PASS | no assertion, tolerance or golden changed; `PORTRAIT_HUD_ZONES`, `REEL_CAPTION_SAFE_ZONE` and review thresholds untouched |
| Weak-test audit | N/A | no test removed |
| Independent review | PENDING | no-mistakes pipeline |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `tsx --test backend/cinema/*.test.ts backend/preview/cinemaPreview.test.ts backend/exportGate/exportGate.test.ts backend/design_language_palette.test.ts` (one file at a time) | PASS (34/34) | includes the 3 new portrait layout tests |
| `node scripts/run.mjs scripts/ci.ts static` | PASS | headers, wiring, eslint, tsc, editor build, ruff |
| `aideos cinema render <proof manifest> --narration ... --words ... --backend software` | PASS (exit 0) | -14.0 LUFS, -1.8 dBTP, HUD check 0 caption and 0 focal collisions |
| `aideos gate after.mp4 --format reel --words rendered-words.json` | FINISHED | all 5 checks pass |

## Fix attempts

- Review rounds on the rendered frames: bench too faint on blue and orange (darker bench), slab folding behind the camera on the yawed swap shot (narrower slab), keycap cropped by the longer lens (keycap shot keeps its lens), dock rising through the bench (bench rises with the dock). Final pass clean.
