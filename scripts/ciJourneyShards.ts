/**
 * File Description: Splits the journeys and unit CI jobs into shards. Holds the committed duration tables, lists the test files on disk, and plans a deterministic, balanced, disjoint partition of every test file and every other step of the job (longest first, greedy). No clock, no randomness, no network.
 * Inputs and outputs: a job, a shard spec such as "2/4", the repo root and the weight tables -> the test files and the steps that one shard runs.
 * Used by: scripts/ci.ts (the journeys and unit jobs), scripts/ciJourneyShards.test.ts, docs/CI.md.
 */

import fs from "node:fs";
import path from "node:path";
import { PARALLEL_SAFE } from "./testLanes";

/** Where the journeys live, relative to the repo root. The same folder the `**` glob of the journey step selects. */
export const JOURNEY_DIR = "backend/journeys";

/** The suffix that makes a file a journey (the glob of `npm run test:journeys`). */
export const JOURNEY_SUFFIX = ".journey.ts";

/** The globs of the unit test files. */
export const UNIT_TEST_GLOBS = ["backend/**/*.test.ts", "scripts/**/*.test.ts"];

/** The studio smoke step is planned as one more item so it lands on exactly one shard. */
export const SMOKE_ITEM = "studio smoke and scrub";

/** Seconds assumed for a journey file that has no entry in the table, so a new journey is still assigned and costed. */
export const DEFAULT_WEIGHT_SECONDS = 60;

/**
 * Seconds of each journey file on a GitHub runner, alone on the machine (run 51732870210, 25 December 2026). Keys are paths relative
 * to backend/journeys. The table only balances the shards: a stale or missing entry costs balance, never coverage, because every
 * file on disk is planned.
 */
export const JOURNEY_WEIGHTS_SECONDS: Readonly<Record<string, number>> = {
  "node_graph_blur.journey.ts": 132,
  "node_graph_native.journey.ts": 116,
  "footage_stages.journey.ts": 99,
  "anchor_inset.journey.ts": 89,
  "j13_caption_placement.journey.ts": 83,
  "multi_block.journey.ts": 82,
  "own_voice.journey.ts": 75,
  "theme_textures.journey.ts": 69,
  "j3_j5_stage.journey.ts": 64,
  "imported_footage.journey.ts": 47,
  "footage_hero.journey.ts": 43,
  "code_cards.journey.ts": 41,
  "j3_j4_dots.journey.ts": 38,
  "user_asset_masters.journey.ts": 34,
  "character_dots_pixels.journey.ts": 33,
  "j3_studio_edit.journey.ts": 33,
  "distribution_bars.journey.ts": 30,
  "matrix_grids.journey.ts": 30,
  "legacy_audio_native.journey.ts": 29,
  "inset_panel.journey.ts": 25,
  "native_character_goldens.journey.ts": 24,
  "stage_review_truth.journey.ts": 24,
  "j1_pipeline.journey.ts": 23,
  "characters.journey.ts": 23,
  "vector_spaces.journey.ts": 22,
  "scene_textures.journey.ts": 22,
  "math_lines.journey.ts": 21,
  "attention_arcs.journey.ts": 19,
  "j6_resume.journey.ts": 19,
  "plots.journey.ts": 19,
  "token_strips.journey.ts": 16,
  "j4_character_crops.journey.ts": 16,
  "character_pixels.journey.ts": 15,
  "stage_contracts.journey.ts": 15,
  "j2_retime.journey.ts": 15,
  "film_clash.journey.ts": 15, // 9 s to 25 s on a laptop; no GitHub run yet.
  "character_retarget.journey.ts": 14,
  "layer_stacks.journey.ts": 13,
  "scale_bars.journey.ts": 13,
  "voice_booth_keep_narration.journey.ts": 13,
  "j7_review_truth.journey.ts": 12,
  "j15_legacy_sfx_preview.journey.ts": 11,
  "studio_examples.journey.ts": 10,
  "text_cards.journey.ts": 10,
  "rail_off.journey.ts": 8,
  "character_resume.journey.ts": 7,
  "studio_read_only.journey.ts": 7,
  "j8_failures.journey.ts": 6,
  "pictures_stage.journey.ts": 6,
  "j9_template.journey.ts": 5,
  "j12_render_disk.journey.ts": 5,
  "j9_svg_repeatability.journey.ts": 2,
  "svg_filters.journey.ts": 2,
  "j14_soundtrack.journey.ts": 1,
  "master_audio.journey.ts": 1,
  "end_card_audio.journey.ts": 1,
  [SMOKE_ITEM]: 25,
};

/** The step that runs the unit test files; the shards split its files. */
export const UNIT_TESTS = "unit and feature tests";

/** Seconds assumed for a unit test file with no entry below: 163 of the 213 files take under 1.5 s, 0.3 s on average. */
export const DEFAULT_UNIT_WEIGHT_SECONDS = 0.5;

/** Seconds of the other steps of the unit job by step name, and of each unit test file over 1.5 s (same run). */
export const UNIT_WEIGHTS_SECONDS: Readonly<Record<string, number>> = {
  "native render IR and renderer (cargo test)": 95,
  "design:check fixtures": 4,
  "validate hello-scene": 1,
  "eval:look (every committed look plan parses)": 1,
  "performance:check": 1,
  "backend/cinema/production.test.ts": 147,
  "backend/pipeline/pipeline.test.ts": 47,
  "backend/review/review.test.ts": 30,
  "backend/voiceBoothRoutes.test.ts": 24,
  "backend/farm/loadTest.test.ts": 23,
  "backend/assets/assets.test.ts": 20,
  "backend/designCheck/designCheck.test.ts": 20,
  "backend/study/study.test.ts": 17,
  "backend/cinema/cinema.test.ts": 10,
  "backend/geminiReview/agyProcess.test.ts": 15,
  "backend/assets/cli.test.ts": 14,
  "backend/reelCut/build.test.ts": 13,
  "backend/voiceOfChoice.test.ts": 12,
  "backend/renderIr/dots.test.ts": 12,
  "backend/aideosLauncherMenuFirst.test.ts": 10,
  "scripts/release_channel.test.ts": 9,
  "backend/reelCut/reelCut.test.ts": 9,
  "backend/renderIr/stage3d.test.ts": 9,
  "backend/clips/clips.test.ts": 9,
  "backend/assets/rights.test.ts": 9,
  "backend/compare/compare.test.ts": 8,
  "backend/soundtrack.golden.test.ts": 8,
  "backend/cinema/sceneProgram.test.ts": 8,
  "backend/characters/dots.test.ts": 5,
  "backend/preview/cinemaPreview.test.ts": 5,
  "backend/audio/voiceBooth/voiceContinuity.test.ts": 4,
  "backend/geminiReview/geminiReview.test.ts": 4,
  "backend/blocking/blocking.test.ts": 4,
  "backend/audio/voiceBooth/autoTrim.test.ts": 4,
  "backend/channels/channels.test.ts": 4,
  "backend/themeBinding.test.ts": 3,
  "backend/soundtrackEffectDuck.test.ts": 3,
  "backend/mcp/takeTools.test.ts": 3,
  "backend/vcdClient.test.ts": 2,
  "backend/captionPlacement.test.ts": 2,
  "backend/blocking/blockingMcp.test.ts": 2,
  "backend/cinema/cameraSound.test.ts": 2,
  "backend/editPlanner/browserSafety.test.ts": 2,
  "backend/farm/farmNative.test.ts": 2,
  "backend/audio.test.ts": 2,
  "backend/deliveryGround.test.ts": 2,
  "scripts/typecheck_tracked.test.ts": 2,
  "backend/audioLibrary/library.test.ts": 2,
  "backend/characters/characters.test.ts": 2,
  "backend/pipeline/director.test.ts": 2,
  "backend/narrationCleanup.test.ts": 2,
  "backend/audio/voiceBooth/voiceBooth.test.ts": 2,
  "backend/designSpec/buildRecord.test.ts": 2,
};

/** Side by side on a 4-core runner, parallel-safe files finish this much faster than one after another, and each of them alone gets this much slower. */
const PARALLEL_SPEEDUP = 3;
const PARALLEL_SLOWDOWN = 1.3;

/** One shard of a job: its 1-based position and the total number of shards. */
export interface ShardSpec {
  index: number;
  total: number;
}

/** What one shard runs: its test files (relative to the repo root), the other steps it owns by name, and its planned seconds. */
export interface ShardPlan {
  shard: ShardSpec;
  files: string[];
  steps: string[];
  plannedSeconds: number;
}

/** One unit of planned work. */
export interface WorkItem {
  id: string;
  weight: number;
  /** A file that runs beside others (scripts/testLanes.ts). */
  parallel?: boolean;
}

/** Wall seconds of a group: its files that run alone one after another, then its parallel-safe files side by side. */
export function groupSeconds(items: WorkItem[]): number {
  const sum = (list: WorkItem[]): number => list.reduce((total, item) => total + item.weight, 0);
  const together = items.filter((item) => item.parallel);
  const longest = Math.max(0, ...together.map((item) => item.weight));
  return sum(items.filter((item) => !item.parallel)) + (together.length > 1 ? Math.max(longest * PARALLEL_SLOWDOWN, sum(together) / PARALLEL_SPEEDUP) : longest);
}

/** Parses "i/n" (for example "2/3") into a shard spec; throws a message naming the bad value. */
export function parseShardSpec(value: string): ShardSpec {
  const match = /^(\d+)\/(\d+)$/.exec(value.trim());
  if (!match) throw new Error(`invalid --shard "${value}": expected "<index>/<total>", for example 2/3`);
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || total < 1 || index < 1 || index > total) {
    throw new Error(`invalid --shard "${value}": the index must be between 1 and the total (at least 1)`);
  }
  return { index, total };
}

/** Lists every journey file under backend/journeys (any depth), as paths relative to the repo root, sorted. */
export function listJourneyFiles(root: string): string[] {
  const base = path.join(root, JOURNEY_DIR);
  if (!fs.existsSync(base)) throw new Error(`journey folder not found: ${base}`);
  const found: string[] = [];
  // Walks one folder, collecting journey files and descending into sub-folders.
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(full);
      } else if (entry.isFile() && entry.name.endsWith(JOURNEY_SUFFIX)) {
        found.push(path.relative(root, full).split(path.sep).join("/"));
      }
    }
  };
  walk(base);
  return found.sort();
}

/** The weight of a work item: its table entry, else the default for an unlisted journey file. */
export function weightOf(id: string, weights: Readonly<Record<string, number>> = JOURNEY_WEIGHTS_SECONDS): number {
  const listed = weights[id];
  return typeof listed === "number" && Number.isFinite(listed) && listed > 0 ? listed : DEFAULT_WEIGHT_SECONDS;
}

/**
 * Partitions items into `total` groups, longest first: each item goes to the group that is then the shortest
 * (ties go to the lowest group, items tie-break by id). Every item lands in exactly one group.
 */
export function partitionItems(items: WorkItem[], total: number): WorkItem[][] {
  if (!Number.isSafeInteger(total) || total < 1) throw new Error(`shard total must be a positive integer, got ${total}`);
  if (total > items.length) throw new Error(`cannot split ${items.length} work items into ${total} shards: a shard would run nothing`);
  const ids = new Set(items.map((i) => i.id));
  if (ids.size !== items.length) throw new Error("work item ids must be unique");
  const groups: WorkItem[][] = Array.from({ length: total }, () => []);
  const ordered = [...items].sort((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const item of ordered) {
    const loads = groups.map((group) => groupSeconds([...group, item]));
    groups[loads.indexOf(Math.min(...loads))].push(item);
  }
  return groups;
}

/** Plans one shard of `files` (repo-relative) and `steps`, given the seconds of each. */
export function planShard(shard: ShardSpec, files: string[], steps: string[], seconds: (id: string) => number): ShardPlan {
  const items: WorkItem[] = [
    ...files.map((id) => ({ id, weight: seconds(id), parallel: PARALLEL_SAFE.has(id) })),
    ...steps.map((id) => ({ id, weight: seconds(id) })),
  ];
  const mine = partitionItems(items, shard.total)[shard.index - 1];
  const ids = new Set(mine.map((item) => item.id));
  return { shard, files: files.filter((id) => ids.has(id)).sort(), steps: steps.filter((id) => ids.has(id)), plannedSeconds: groupSeconds(mine) };
}

/** Plans one shard of the journeys that are on disk under `root`, and the studio smoke step. */
export function planJourneyShard(shard: ShardSpec, root: string, files: string[] = listJourneyFiles(root)): ShardPlan {
  return planShard(shard, files, [SMOKE_ITEM], (id) => weightOf(id.replace(`${JOURNEY_DIR}/`, "")));
}

/** Lists every unit test file, as paths relative to the repo root, sorted: the files the globs of the unit step select. */
export function listUnitFiles(root: string): string[] {
  return UNIT_TEST_GLOBS.flatMap((glob) => fs.globSync(glob, { cwd: root })).map((file) => file.split(path.sep).join("/")).sort();
}

/** Plans one shard of the unit job: every unit test file on disk, and each of its other steps. */
export function planUnitShard(shard: ShardSpec, root: string, steps: string[], files: string[] = listUnitFiles(root)): ShardPlan {
  return planShard(shard, files, steps, (id) => UNIT_WEIGHTS_SECONDS[id] ?? DEFAULT_UNIT_WEIGHT_SECONDS);
}
