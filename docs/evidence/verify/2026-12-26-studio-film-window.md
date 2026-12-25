<!-- File Description: Verification evidence log for the film window of the Studio. -->

# Verification Evidence: a large film window that is never cut or covered

- **Date**: 2026-12-26
- **Branch / PR**: feat/studio-film-window
- **Scope**: Studio Cut / Edit, Studio Captions (the place of the strip), the previews in Look and in the reel panel
- **Risk tier**: Medium (layout only; no film data changes)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | New J3 journey "the film is always whole..." here; J13 on GitHub |
| Property test for new invariants | N/A | The rules are measured in the real page at six window and format pairs |
| Differential test on replacement | N/A | |
| Expect / golden test for complex output | N/A | The pixels of the preview are unchanged |
| No sleeps in tests | PASS | Waits on the window size, the drawn frame and the page's own layout |
| No mocks of thing under test | PASS | |
| Protected suites unloosened | PASS | |
| Weak-test audit | N/A | |
| Independent review | PENDING | Not done |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `node --test --test-name-pattern="the film is always whole" backend/journeys/j3_studio_edit.journey.ts` | PASS | 17 s |
| `backend/journeys/j13_caption_placement.journey.ts` | NOT FINISHED | Every Studio step passed in both formats; stopped at the 120 s limit of this Mac during the export comparison |
| `tsc --noEmit` (root, editor app), eslint | PASS | |
| Headless Chrome by eye, light and dark, on a copy of a 56-scene film | PASS | 1280 x 720, 1440 x 900, 1920 x 1080, 1100 x 1300; wide and tall |

Film size in the wide format, before and after: at 1440 x 900 from a cropped 760 x 427 band to the whole 816 x 459; at 1280 x 720 now 602 x 338; Just watch at 1440 x 900 is 1408 x 792.

## Fix attempts

- The journey measured before the page had laid itself out after a resize: it now waits for the page's own next frames. 1 of 3 attempts.

## Weak-test removals

- None.
