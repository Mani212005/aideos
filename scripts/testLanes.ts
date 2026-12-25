/**
 * File Description: The test files that may run beside each other in one checkout, and how many at once. Every other file keeps the checkout to itself.
 * Inputs and outputs: a repo-relative test file and the machine's CPU count -> its lane, the number of parallel workers.
 * Used by: scripts/bunTest.ts (runs the lanes), scripts/ciJourneyShards.ts (plans with them), scripts/testLanes.test.ts.
 */

import os from "node:os";

/**
 * Files measured on a CI runner to write nothing inside the checkout or in a shared folder of the home directory, to use no fixed port or
 * shared process, and to take over a second. (`npx` from outside the checkout is such a shared folder: it installs into the npm cache.)
 * A file that is not listed runs alone, so a new test is slow at worst, never flaky. To add one, run it and check that
 * `git status --ignored` and the modification times under src/, editor/, public/ and state/ stay as they were.
 */
export const PARALLEL_SAFE: ReadonlySet<string> = new Set([
  "backend/assets/assets.test.ts",
  "backend/audio/voiceBooth/autoTrim.test.ts",
  "backend/audio/voiceBooth/voiceContinuity.test.ts",
  "backend/channels/channels.test.ts",
  "backend/characters/dots.test.ts",
  "backend/cinema/cinema.test.ts",
  "backend/cinema/production.test.ts",
  "backend/cinema/sceneProgram.test.ts",
  "backend/compare/compare.test.ts",
  "backend/geminiReview/geminiReview.test.ts",
  "backend/journeys/anchor_inset.journey.ts",
  "backend/journeys/attention_arcs.journey.ts",
  "backend/journeys/character_dots_pixels.journey.ts",
  "backend/journeys/character_retarget.journey.ts",
  "backend/journeys/code_cards.journey.ts",
  "backend/journeys/distribution_bars.journey.ts",
  "backend/journeys/end_card_audio.journey.ts",
  "backend/journeys/footage_hero.journey.ts",
  "backend/journeys/inset_panel.journey.ts",
  "backend/journeys/j9_svg_repeatability.journey.ts",
  "backend/journeys/layer_stacks.journey.ts",
  "backend/journeys/master_audio.journey.ts",
  "backend/journeys/math_lines.journey.ts",
  "backend/journeys/matrix_grids.journey.ts",
  "backend/journeys/multi_block.journey.ts",
  "backend/journeys/node_graph_blur.journey.ts",
  "backend/journeys/node_graph_native.journey.ts",
  "backend/journeys/plots.journey.ts",
  "backend/journeys/rail_off.journey.ts",
  "backend/journeys/scale_bars.journey.ts",
  "backend/journeys/stage_review_truth.journey.ts",
  "backend/journeys/text_cards.journey.ts",
  "backend/journeys/theme_textures.journey.ts",
  "backend/journeys/token_strips.journey.ts",
  "backend/journeys/vector_spaces.journey.ts",
  "backend/preview/cinemaPreview.test.ts",
  "backend/reelCut/reelCut.test.ts",
  "backend/soundtrack.golden.test.ts",
  "backend/study/study.test.ts",
  "backend/voiceBoothRoutes.test.ts",
]);

/** The most files that run at once. The heavy ones draw frames on one core each and take up to 0.8 GB. */
export const MAX_PARALLEL = 4;

// Number of parallel workers: one per core, at most MAX_PARALLEL.
export function parallelWorkers(cpus: number = os.availableParallelism()): number {
  return Math.max(1, Math.min(MAX_PARALLEL, cpus));
}
