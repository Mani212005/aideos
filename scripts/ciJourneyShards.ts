/**
 * File Description: Splits the journeys CI job into parallel shards. Holds the committed per-journey duration table, lists the journey files on disk, and plans a deterministic, balanced, disjoint partition of every journey file plus the studio smoke step (longest first, greedy). No clock, no randomness, no network.
 * Inputs and outputs: a shard spec such as "2/3", the repo root and the journey weight table -> the journey files and the smoke step that one shard runs.
 * Used by: scripts/ci.ts (the journeys job), scripts/ciJourneyShards.test.ts, docs/CI.md.
 */

import fs from "node:fs";
import path from "node:path";

/** Where the journeys live, relative to the repo root. The same folder the `**` glob of the journey step selects. */
export const JOURNEY_DIR = "backend/journeys";

/** The suffix that makes a file a journey (the glob of `npm run test:journeys`). */
export const JOURNEY_SUFFIX = ".journey.ts";

/** The studio smoke step is planned as one more item so it lands on exactly one shard. */
export const SMOKE_ITEM = "studio smoke and scrub";

/** Seconds assumed for a journey file that has no entry in the table, so a new journey is still assigned and costed (about the heavy end of the median). */
export const DEFAULT_WEIGHT_SECONDS = 60;

/**
 * Median seconds of each journey file on a GitHub runner, summed over its tests, from 8 journeys
 * jobs of 13 to 14 November 2026 (data: per-test `duration_ms` of the TAP log), except the P4.5 additions (the native determinism journey in
 * j1_pipeline, about 40 s, and native_character_goldens, about 40 s) the illustrated stage's pictures_stage (13 s on the Linux laptop, planned at 20 s) svg_filters (12 s on the Linux laptop, planned at 15 s) and node_graph_native (eight node-graph fixtures, six camera angles since P2.3: 362 s on the Linux laptop, planned at 450 s) and theme_textures (four theme fixtures: 204 s on the Linux laptop, planned at 230 s) and inset_panel (two fixtures: 57 s on the Linux laptop, planned at 75 s) and anchor_inset (three fixtures, 124 frames: 321 s on the Linux laptop, planned at 400 s) and text_cards (32 s on the Linux laptop, planned at 45 s) and token_strips (36 s on the Linux laptop, planned at 50 s) and layer_stacks (42 s on the Linux laptop, planned at 55 s) and scene_textures (two fixtures: 71 s on the Linux laptop, planned at 90 s) and plots (42 s on the Linux laptop, planned at 55 s) and scale_bars (41 s on the Linux laptop, planned at 55 s) and attention_arcs (47 s on the Linux laptop, planned at 60 s) and rail_off (27 s on the Linux laptop, planned at 35 s) and footage_hero (118 to 237 s on the Linux laptop under varying load, planned at 180 s) and end_card_audio (0.5 s on the Linux laptop, planned at 2 s) and legacy_audio_native (four Remotion and native audio renders: 144 s on the Linux laptop, planned at 185 s) and imported_footage (32 frames and two Remotion and native audio renders: about 200 s on the Linux laptop, planned at 250 s) and footage_stages (three fixtures, 76 frames and two Remotion and native audio renders: measured below, planned at 400 s) and code_cards (twenty-two shots, 120 frames of both formats: 120 s on the Linux laptop, planned at 150 s) and user_asset_masters (sixteen intake forms through the native loader: 27 s on the Linux laptop, planned at 45 s) and node_graph_blur (six overlap fixtures since slice 5d: 401 s on the Linux laptop, planned at 500 s), which are local measurements until a CI run replaces them. studio_examples took 10.3 s locally on 12 December 2026 with the artwork case (planned at 10 s). Keys are paths
 * relative to backend/journeys. The table only balances the shards: a stale or missing entry costs
 * balance, never coverage, because every file on disk is planned.
 */
export const JOURNEY_WEIGHTS_SECONDS: Readonly<Record<string, number>> = {
  "j3_j5_stage.journey.ts": 247,
  "j3_j4_dots.journey.ts": 197,
  "j1_pipeline.journey.ts": 174,
  "node_graph_native.journey.ts": 450,
  "node_graph_blur.journey.ts": 500,
  "theme_textures.journey.ts": 230,
  "inset_panel.journey.ts": 75,
  "anchor_inset.journey.ts": 400,
  "text_cards.journey.ts": 45,
  "token_strips.journey.ts": 50,
  "layer_stacks.journey.ts": 55,
  "scene_textures.journey.ts": 90,
  "plots.journey.ts": 55,
  "scale_bars.journey.ts": 55,
  "attention_arcs.journey.ts": 60,
  "math_lines.journey.ts": 120,
  "distribution_bars.journey.ts": 120,
  "matrix_grids.journey.ts": 120,
  "vector_spaces.journey.ts": 120,
  "code_cards.journey.ts": 150,
  "multi_block.journey.ts": 400,
  "rail_off.journey.ts": 35,
  "footage_hero.journey.ts": 180,
  "user_asset_masters.journey.ts": 45,
  "legacy_audio_native.journey.ts": 185,
  "imported_footage.journey.ts": 250,
  "footage_stages.journey.ts": 400,
  "j2_retime.journey.ts": 90,
  "j6_resume.journey.ts": 88,
  "j13_caption_placement.journey.ts": 79,
  "j7_review_truth.journey.ts": 79,
  "characters.journey.ts": 77,
  "j14_soundtrack.journey.ts": 74,
  "stage_contracts.journey.ts": 61,
  "j12_render_disk.journey.ts": 50,
  "character_dots_pixels.journey.ts": 48,
  "character_retarget.journey.ts": 46,
  "j9_template.journey.ts": 42,
  "native_character_goldens.journey.ts": 40,
  "character_pixels.journey.ts": 36,
  "j4_character_crops.journey.ts": 35,
  "stage_review_truth.journey.ts": 28,
  "j9_svg_repeatability.journey.ts": 28,
  "j3_studio_edit.journey.ts": 28,
  "studio_read_only.journey.ts": 7, // 6.84 s in local headless Chrome.
  "pictures_stage.journey.ts": 20,
  "svg_filters.journey.ts": 15,
  "character_resume.journey.ts": 22,
  "j15_legacy_sfx_preview.journey.ts": 12,
  "j8_failures.journey.ts": 7,
  "master_audio.journey.ts": 1,
  "end_card_audio.journey.ts": 2,
  "studio_examples.journey.ts": 10,
  "voice_booth_keep_narration.journey.ts": 12, // 9.2 s in local headless Chrome.
  [SMOKE_ITEM]: 27,
};

/** One shard of a job: its 1-based position and the total number of shards. */
export interface ShardSpec {
  index: number;
  total: number;
}

/** What one shard runs: its journey files (relative to the repo root), whether it owns the studio smoke step, and its planned seconds. */
export interface ShardPlan {
  shard: ShardSpec;
  journeyFiles: string[];
  runsSmoke: boolean;
  plannedSeconds: number;
}

/** One unit of planned work. */
export interface WorkItem {
  id: string;
  weight: number;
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
 * Partitions items into `total` groups, longest first: each item goes to the group with the least
 * planned time so far (ties go to the lowest group, items tie-break by id). Every item lands in exactly one group.
 */
export function partitionItems(items: WorkItem[], total: number): WorkItem[][] {
  if (!Number.isSafeInteger(total) || total < 1) throw new Error(`shard total must be a positive integer, got ${total}`);
  if (total > items.length) throw new Error(`cannot split ${items.length} work items into ${total} shards: a shard would run nothing`);
  const ids = new Set(items.map((i) => i.id));
  if (ids.size !== items.length) throw new Error("work item ids must be unique");
  const groups: WorkItem[][] = Array.from({ length: total }, () => []);
  const loads = new Array<number>(total).fill(0);
  const ordered = [...items].sort((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const item of ordered) {
    let target = 0;
    for (let i = 1; i < total; i++) if (loads[i] < loads[target]) target = i;
    groups[target].push(item);
    loads[target] += item.weight;
  }
  return groups;
}

/** Plans one shard: the journey files `journeyFiles` (repo-relative) and the smoke step are split across `shard.total` shards. */
export function planShard(
  shard: ShardSpec,
  journeyFiles: string[],
  weights: Readonly<Record<string, number>> = JOURNEY_WEIGHTS_SECONDS,
): ShardPlan {
  const prefix = `${JOURNEY_DIR}/`;
  const items: WorkItem[] = [
    ...journeyFiles.map((file) => {
      const id = file.startsWith(prefix) ? file.slice(prefix.length) : file;
      return { id, weight: weightOf(id, weights) };
    }),
    { id: SMOKE_ITEM, weight: weightOf(SMOKE_ITEM, weights) },
  ];
  const mine = partitionItems(items, shard.total)[shard.index - 1];
  return {
    shard,
    journeyFiles: mine.filter((i) => i.id !== SMOKE_ITEM).map((i) => `${prefix}${i.id}`).sort(),
    runsSmoke: mine.some((i) => i.id === SMOKE_ITEM),
    plannedSeconds: mine.reduce((sum, i) => sum + i.weight, 0),
  };
}

/** Plans one shard of the journeys that are on disk under `root`. */
export function planJourneyShard(shard: ShardSpec, root: string): ShardPlan {
  if (shard.index > shard.total) throw new Error(`shard ${shard.index}/${shard.total} is out of range`);
  return planShard(shard, listJourneyFiles(root));
}
