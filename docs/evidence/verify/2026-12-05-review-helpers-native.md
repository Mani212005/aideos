<!-- File Description: Verification evidence log for Slice 7 of the Remotion removal: review and design-check helpers on the native tools. -->

# Verification Evidence: review and design-check helpers on the native tools

- **Date**: 2026-12-05
- **Branch / PR**: fm/aideos-remo-review-tools (PR URL in the handoff)
- **Scope**: caption word measurement, the sceneKit word table, D6 music stems, design-check stills, `aideos-encode --mix-wav`; Feature Map rows "Studio Captions" and "Review Gates, Design Check & All-Check"
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `j13_caption_placement`, `j14_soundtrack`, `j7_review_truth` journeys; `aideos design-check <film> --stills` on 7 fixture films, native and Remotion routes |
| Property test for new invariants | N/A | no new tests by owner rule; a seeded 180000-layout differential stood in (below) |
| Differential test on replacement | PASS | Chrome vs native widths on 3081 words x 2 sizes: identical after the 1/64 px round-up; 180000 `buildCaptionPhrases` layouts break at identical indices; stems and stills compared with the old routes (numbers in the PR) |
| Expect / golden test for complex output | N/A | no new structured output; no golden touched |
| No sleeps in tests | PASS | no test added |
| No mocks of thing under test | PASS | real binaries, real ffmpeg, real Chrome and Remotion for the baselines |
| Protected suites unloosened | PASS | no test, tolerance, timeout or golden changed |
| Weak-test audit | PASS | none removed |
| Independent review | PENDING | no-mistakes pipeline after the commit |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `AIDEOS_TOOLCHAIN=npm AIDEOS_RENDER_BIN=<release> node scripts/run.mjs scripts/runTests.ts --tap 'backend/**/*.test.ts' 'scripts/**/*.test.ts'` | PASS | 1873 pass, 0 fail, 0 skipped |
| same, `captionPlacement.test.ts` and `captionMeasurements.test.ts` with `AIDEOS_RENDER_BIN=/nonexistent` (fallback route) | PASS | 43 pass |
| journeys `j13_caption_placement`, `j14_soundtrack`, `j7_review_truth` | PASS | 1 and 2 tests |
| `npx tsx scripts/ci.ts static` | PASS | eslint, tsc, editor build, ruff |
| `cargo clippy -p aideos-encode --all-targets` | PASS | no warnings |

## Fix attempts

- Attempts used: 0 / 3. One finding was reported rather than fixed: native narration stems read 3.01 dB louder than Remotion's (mixer difference), and native stills of some frames are under 0.995 SSIM against Remotion on the stage crop (renderer parity of earlier slices); both are in the PR description.

## Weak-test removals

- None.

## Artifacts and links

- Scratch parity scripts and outputs: /home/mani/aideos-linux-home/data/aideos-remo-review-tools/parity/
