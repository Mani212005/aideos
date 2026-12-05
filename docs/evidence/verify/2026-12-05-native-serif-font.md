<!-- File Description: Verification evidence log for Phase 2 step P2.8d of the native renderer: the italic serif (Source Serif 4 Italic) vendored under native/fonts and the four blocks that set it (Math, Distribution, MatrixGrid, VectorSpace) drawn natively, each behind its own parity journey against Remotion. -->

# Verification Evidence: the italic serif and its four blocks (P2.8d)

- **Date**: 2026-12-05
- **Branch / PR**: `fm/aideos-native-serif-font`
- **Scope**: `native/fonts/SourceSerif4-Italic-latin.ttf`, `SourceSerif4-OFL.txt`, `README.md` (new font, its licence and provenance); `backend/renderIr/emitSerifFlow.ts`, `emitMath.ts`, `emitDistribution.ts`, `emitMatrixGrid.ts`, `emitVectorSpace.ts` (new); `backend/renderIr/emit.ts` (`nativeSupport` accepts the four blocks in the measured forms, the serif font asset is declared only by a film that uses it, card layout for each block); `backend/rendererSelection.ts` (a layout refusal in `auto` renders on Remotion, as a loader refusal does); four journeys, four fixtures, `scripts/ciJourneyShards.ts` weights, `docs/NATIVE_RENDERER.md`, `docs/verify/FEATURE_MAP.md`.
- **Risk tier**: Medium (films with these blocks now render natively in `auto`; a film without them emits a byte-identical document, which `emit.expect.test.ts` pins).

## Why this slice

The owner's standing goal is that the native renderer draws everything. MatrixGrid, Math, VectorSpace and the serif Distribution were
refused only because the italic serif the Chrome path loads (`SERIF` in `src/dl/tokens.ts`) was not vendored. The owner chose option A:
keep that face and bundle it.

## The font, identified and licensed

- `@remotion/google-fonts/SourceSerif4` `getInfo()` (v14): `italic`, one `latin` file for every weight, `wght` 200 to 900:
  `https://fonts.gstatic.com/s/sourceserif4/v14/vEFH2_tTDB4M7-auWDN0ahZJW1ge6NmXpVAHV83Bfb_US0r6aX0.woff2`, sha256
  `663e7ef3037a56dce81dfc33f68c1e6445995ffd8887991b3c0b68a7689c9da5`. Unpacked to sfnt with fontTools as the other two fonts were.
- Licence: SIL Open Font License 1.1 (name table, and upstream `adobe-fonts/source-serif` `LICENSE.md`, copied as `SourceSerif4-OFL.txt`).
  The OFL allows bundling, embedding and redistribution with software when the font is not sold by itself and the copyright and licence
  travel with it. The unpack changes the container only, so the Reserved Font Name rule for modified versions does not apply.

## Parity: native against Remotion (swangle), stage SSIM by ffmpeg

Each fixture is a scene film (7 shots, 792 frames): the three cards entering and settled, the shots around them, the end card.
Measured on 31 frames per format (the journeys' frame lists), none under 0.995. A tight crop of the device region alone was also
measured on 6 to 10 frames per family: all at or above 0.9986. Re-run on the branch rebased onto main 7d19d735 (#363: gradient dither, 8-bit fills), same numbers. Lowest per family (stage crop):

| Family (fixture) | Lowest frame | Stage SSIM |
| --- | --- | --- |
| Math (`math-lines`) | long 285 | 0.99852 |
| Distribution (`distributions`) | long 150 | 0.99831 |
| MatrixGrid (`matrix-grids`) | long 130 | 0.99835 |
| VectorSpace (`vector-spaces`) | long 108 | 0.99832 |

Chrome facts found: the native shaper's advances for the face need no corrected size (Geist 33.6 px and mono 16.8 px did); the
Math, Distribution and MatrixGrid layouts follow Blink's flex baseline alignment and its floored half leading; the bars and cells
are pixel-snapped boxes (one snapped rect per distinct width); svg text in the serif matches at the device's meet scale.

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `CI=true AIDEOS_GL=swangle npx tsx backend/journeys/{math_lines,distribution_bars,matrix_grids,vector_spaces}.journey.ts`: native chosen for both formats of each fixture, every measured frame at or above 0.995 |
| Property test for new invariants | N/A | the layouts are fixed geometry; the frame sweeps are the differential |
| Differential test on replacement | PASS | the frame sweeps above (scratch harness outside the repo) |
| Expect / golden test for complex output | PASS | no golden or expect change; `emit.expect.test.ts` passes unchanged, so films without the blocks emit the same documents |
| No sleeps in tests | PASS | none added |
| No mocks of thing under test | PASS | real emitter, release binary and Remotion |
| Protected suites unloosened | PASS | the stage bar unchanged |
| Weak-test removals | PASS | none |
| Independent review | PENDING | the no-mistakes pipeline review |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes |
| --- | --- | --- |
| `npm run lint` (`scripts/ci.ts static`) | PASS | includes the editor build (`tsc -b`), tests-wired and file-header checks |
| `backend/renderIr/*.test.ts`, `nativeRenderer.test.ts`, `rendererSelection.test.ts`, `ciJourneyShards.test.ts`, `design_language_palette.test.ts`, `check_tests_wired.test.ts` | PASS (91) | |
| `AIDEOS_VIDEOS_DIR=test_fixtures/packages npm run design:check -- <fixture>` for the four fixtures | PASS | honest-data warnings on the illustrative labels |
| the four journeys | PASS | each 2.5 to 3.5 minutes on this loaded laptop |

## Still refused

- Any text outside printable ASCII in these blocks (the vendored face is the latin subset and font fallback is off); a Math or
  Distribution prompt word with an internal hyphen or slash; a Distribution label wider than its 90 px column or a note that would
  wrap; ragged MatrixGrid rows; a Distribution or MatrixGrid that does not fit its panel (refused at layout, rendered on Remotion in
  `auto`). A theme `fontFamily` other than Geist is a separate, older gap (the emitter always sets Geist).

## Test changes

- `backend/renderIr/emit.test.ts` "a film the native renderer cannot draw is refused with every reason": its one refused block was
  a MatrixGrid in an inset, which is now drawn; the block is now an AnalogyInset in an inset (still refused), and the assertion
  names "AnalogyInset blocks". Same assertion shape and reasons; risk: low.
- New journeys `math_lines`, `distribution_bars`, `matrix_grids`, `vector_spaces` (weight 120 s each in `scripts/ciJourneyShards.ts`)
  and fixtures `test_fixtures/packages/{math-lines,distributions,matrix-grids,vector-spaces}`; risk: low.
- No assertion, tolerance, threshold, bar or golden is edited, loosened or removed.

## Fix attempts

- Attempts used: 1 / 3 (the editor build flagged an unused parameter; removed).
