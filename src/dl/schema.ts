/**
 * File Description: Defines the core Zod schema contracts, film data structures, block types, and theme definitions for Aideos.
 * Inputs and outputs: raw film JSON objects -> Zod validated Film, Shot, CanvasNode, and Block instances.
 * Used by: backend/pipeline/run.ts, backend/renderIr/emit.ts and every module that reads a film.
 */

import { z } from "zod";
import { buildTimeline } from "./camera";
import { cutProblem, cutsSchema } from "./cameraCuts";
import { canvasEffectProblem, filmEffectsSchema } from "./filmEffects";
import { filmDirectionSchema, productionControlsSchema, requiresExplainerPace } from "./productionControls";
import { SCENE_TRACK_IDS, sceneSchema } from "./scene/schema";
import { MAX_HOLD_PUSH, MIN_HOLD_PUSH } from "./holdPush";
import { NARRATION_RATE, minFilmSecAt } from "./pacingProfile";

/**
 * ---------------------------------------------------------------------------
 * DESIGN LANGUAGE: THE SCHEMA CONTRACT
 * ---------------------------------------------------------------------------
 * Implements §09. Three rules hold this together, and they are the reason there
 * is no per-video animation logic anywhere in `src/dl`:
 *
 *   1. Shots reference nodes, not coordinates. Layout solves the graph once; a
 *      shot just names what to look at. Reorder the script and the camera path
 *      re-solves itself.
 *   2. Order defines stagger. Block n enters at n × 70ms. No block declares its
 *      own delay, so nothing can drift out of rhythm with its siblings.
 *   3. Format only scales. "reel" vs "long" changes type scale and margin.
 *      Nothing structural.
 *
 * Shot `start` times are *derived* from durations rather than authored. The
 * older episode schema stored both and needed a validator to catch the gaps;
 * the fix is to make the invalid state unrepresentable.
 */

export const nodeSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and dashes"),
  label: z.string().min(1).max(28),
  sub: z.string().max(34).optional(),
  /** Canvas-space position. One canvas per film; these never change. */
  x: z.number(),
  y: z.number(),
  w: z.number().min(80).max(640).default(190),
  h: z.number().min(48).max(320).default(62),
});

export const edgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  /** Dashed reads as "reused / cached / skipped" everywhere in the system. */
  dashed: z.boolean().default(false).optional(),
  label: z.string().optional(),
});

/**
 * The block library. A closed union, so a generator cannot name a component
 * that does not exist and silently produce an empty frame.
 *
 * `c` is the component. Everything else is its data: no styling, no timing,
 * no colour. A block that could specify its own colour would be a block that
 * could break §01.
 */
/** Video file endings accepted by a full-screen `AnalogyInset` clip block. */
export const FOOTAGE_VIDEO_SRC_RE = /\.(mp4|webm|mov)$/i;

export const blockSchema = z.discriminatedUnion("c", [
  z.object({
    c: z.literal("Kicker"),
    text: z.string().min(1).max(48),
  }),
  z.object({
    c: z.literal("TextReveal"),
    text: z.string().min(1).max(180),
    size: z.enum(["display", "headline", "subhead"]).default("headline"),
    /** The one word carrying accent. Underlines itself as it lands. */
    accentWord: z.string().max(40).optional(),
  }),
  z.object({
    c: z.literal("Body"),
    text: z.string().min(1).max(340),
  }),
  z.object({
    c: z.literal("Math"),
    /** Set in italic serif. Wrap a token in *stars* to accent it. */
    text: z.string().min(1).max(90),
  }),
  z.object({
    c: z.literal("StatCounter"),
    to: z.number(),
    label: z.string().min(1).max(44),
    format: z.enum(["plain", "compact"]).default("plain"),
    suffix: z.string().max(10).optional(),
  }),
  z.object({
    c: z.literal("ProgressBar"),
    value: z.number().min(0).max(1),
    label: z.string().max(44).optional(),
    /** Segmented for long-form, continuous for reels. */
    chapters: z.number().int().min(2).max(12).optional(),
  }),
  z.object({
    c: z.literal("Plot"),
    /** Points in unit space, origin bottom-left. One line, one dot. */
    points: z.array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)])).min(2).max(24),
    xLabel: z.string().max(16).optional(),
    yLabel: z.string().max(16).optional(),
    endLabel: z.string().max(16).optional(),
  }),
  z.object({
    c: z.literal("MatrixGrid"),
    values: z.array(z.array(z.number().min(0).max(1)).min(2).max(10)).min(2).max(8),
    rowLabel: z.string().max(18).optional(),
    colLabel: z.string().max(18).optional(),
    valueLabel: z.string().max(18).optional(),
    /** Sweep one row at a time, never all cells at once. */
    sweep: z.enum(["row", "cell"]).default("row"),
  }),
  z.object({
    c: z.literal("Distribution"),
    /** Use `___` to mark the blank being predicted. */
    prompt: z.string().max(80).optional(),
    items: z
      .array(z.object({ label: z.string().min(1).max(16), p: z.number().min(0).max(1) }))
      .min(2)
      .max(6),
    note: z.string().max(60).optional(),
  }),
  z.object({
    c: z.literal("TokenStrip"),
    tokens: z.array(z.string().min(1).max(14)).min(3).max(16),
    /** Indices already computed. The rest light up one by one. */
    lit: z.array(z.number().int().min(0)).default([]),
    caption: z.string().max(60).optional(),
  }).strict(),
  z.object({
    c: z.literal("AttentionArcs"),
    tokens: z.array(z.string().min(1).max(14)).min(3).max(9),
    /** Index of the token doing the looking. */
    focus: z.number().int().min(0),
    /** Indices it looks back at, strongest first. */
    links: z.array(z.number().int().min(0)).min(1).max(4),
    note: z.string().max(60).optional(),
  }),
  z.object({
    c: z.literal("VectorSpace"),
    points: z
      .array(
        z.object({
          x: z.number().min(0).max(1),
          y: z.number().min(0).max(1),
          label: z.string().max(12).optional(),
        }),
      )
      .min(3)
      .max(14),
    /** The single labelled arrow. Never more than one. */
    arrow: z
      .object({ from: z.number().int().min(0), to: z.number().int().min(0), label: z.string().max(14) })
      .optional(),
    xLabel: z.string().max(16).optional(),
    yLabel: z.string().max(16).optional(),
  }),
  z.object({
    c: z.literal("LayerStack"),
    count: z.number().int().min(4).max(48).default(32).optional(),
    bottomLabel: z.string().max(22).optional(),
    topLabel: z.string().max(22).optional(),
    prompt: z.string().optional(),
    layers: z.array(z.union([z.string(), z.object({ label: z.string(), dim: z.string().optional() })])).optional(),
  }),
  z.object({
    c: z.literal("ScaleBar"),
    /** Log-spaced tick labels, e.g. ["1M", "1B", "100B", "1T"]. */
    ticks: z.array(z.string().min(1).max(8)).min(2).max(6),
    value: z.number().min(0).max(1),
    label: z.string().max(20).optional(),
  }),
  z.object({
    c: z.literal("AnalogyInset"),
    caption: z.string().min(1).max(80),
    /** Video clip path (`.mp4`, `.webm`, `.mov`). For a still picture, use `imagery/exhibit`. */
    src: z
      .string()
      .regex(
        FOOTAGE_VIDEO_SRC_RE,
        "AnalogyInset plays a video clip (.mp4, .webm, .mov); for a still picture use imagery/exhibit",
      )
      .optional(),
    /** Full-screen video hero plate; non-hero picture insets are retired. */
    fullScreenHero: z.literal(true, {
      error: "AnalogyInset only supports fullScreenHero: true video clips; for a still picture use imagery/exhibit",
    }),
  }),
  z.object({
    c: z.literal("Card"),
    title: z.string().min(1).max(30),
    body: z.string().max(80).optional(),
    tag: z.string().max(30).optional(),
    state: z.enum(["idle", "active"]).default("idle"),
  }),
  z.object({ c: z.literal("Divider") }),
  z.object({
    c: z.literal("IconLabel"),
    text: z.string().min(1).max(60),
  }),
  z.object({
    c: z.literal("CodeBlock"),
    code: z.string().min(1).max(300),
    language: z.string().max(20).optional(),
    caption: z.string().max(60).optional(),
  }),
]);

export type Block = z.infer<typeof blockSchema>;

/**
 * Retired block kinds an older film can still carry. Both drew nothing (CharacterBeat no element,
 * MetaphorViewer an empty panel), so a film that names them still opens: parsing drops them.
 */
export const LEGACY_BLOCK_KINDS = ["MetaphorViewer", "CharacterBeat"] as const;

/** Dead legacy fields once accepted on `AnalogyInset` and ignored or refused; stripped on parse so old films still open. */
const LEGACY_ANALOGY_INSET_FIELDS = ["framesDir", "totalFrames", "delayFrames"] as const;
/** Removed shot-level fields once saved in older films and ignored by every renderer; stripped on read and parse. */
const LEGACY_SHOT_FIELDS = ["inSec", "ground", "metaphor", "speed", "transition"] as const;
/** Removed theme keys once saved in older films and ignored by every renderer; stripped on read and parse. */
const LEGACY_THEME_FIELDS = ["fontFamily", "videoType", "storyStyle"] as const;
/** Removed film-level fields once saved in older films and ignored by every renderer; stripped on read and parse. */
const LEGACY_FILM_FIELDS = ["endCard", "stageProfile"] as const;

// Returns `obj` untouched when none of `keys` are present; otherwise returns a shallow copy with those keys deleted.
function omitKeys(obj: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  if (!keys.some((key) => key in obj)) return obj;
  const next: Record<string, unknown> = { ...obj };
  for (const key of keys) delete next[key];
  return next;
}

// True for retired saved `AnalogyInset` forms (missing/false `fullScreenHero`, or a still-image / non-video `src`).
// Older films could carry these before non-hero and still-image modes were retired, so parsing drops them like other retired blocks.
function isRetiredAnalogyInset(block: unknown): boolean {
  if (!block || typeof block !== "object") return false;
  const record = block as { c?: unknown; fullScreenHero?: unknown; src?: unknown };
  if (record.c !== "AnalogyInset") return false;
  if (record.fullScreenHero !== true) return true;
  if (typeof record.src === "string" && !FOOTAGE_VIDEO_SRC_RE.test(record.src)) return true;
  return false;
}

// Strips dead legacy fields from a raw `AnalogyInset` block, returning the input untouched when none are present.
function stripLegacyAnalogyInsetFields(block: unknown): unknown {
  if (!block || typeof block !== "object" || (block as { c?: unknown }).c !== "AnalogyInset") return block;
  return omitKeys(block as Record<string, unknown>, LEGACY_ANALOGY_INSET_FIELDS);
}

// Normalizes a raw theme object: maps the removed "top-down" alias to "flat" and strips retired theme keys.
function normalizeLegacyTheme(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  const stripped = omitKeys(obj, LEGACY_THEME_FIELDS);
  if (stripped.cameraAngle !== "top-down") return stripped === obj ? raw : stripped;
  return { ...stripped, cameraAngle: "flat" };
}

// Normalizes a raw shot (or layered animation clip payload): drops retired block kinds and retired AnalogyInset forms,
// strips dead AnalogyInset and shot fields, and maps the removed "top-down" cameraAngle alias to "flat". A shot whose
// only blocks were dropped shows the bare canvas (stage "none"), not an empty panel.
export function dropLegacyBlocks(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const shot = raw as Record<string, unknown>;
  let next = omitKeys(shot, LEGACY_SHOT_FIELDS);
  if (next.cameraAngle === "top-down") {
    next = next === shot ? { ...shot, cameraAngle: "flat" } : { ...next, cameraAngle: "flat" };
  }
  if (Array.isArray(shot.blocks)) {
    let blocksChanged = false;
    const blocks: unknown[] = [];
    for (const block of shot.blocks) {
      const kind = block && typeof block === "object" ? (block as { c?: unknown }).c : undefined;
      if ((LEGACY_BLOCK_KINDS as readonly unknown[]).includes(kind) || isRetiredAnalogyInset(block)) {
        blocksChanged = true;
        continue;
      }
      const cleaned = stripLegacyAnalogyInsetFields(block);
      if (cleaned !== block) blocksChanged = true;
      blocks.push(cleaned);
    }
    if (blocksChanged) {
      next = { ...next, blocks, ...(blocks.length === 0 ? { stage: "none" } : {}) };
    }
  }
  return next === shot ? raw : next;
}

// Strips retired `continuity` and drops unknown `trackId` entries on read so older films open, save and draw identically.
function stripLegacyAssetTrackFields(asset: unknown): unknown {
  if (!asset || typeof asset !== "object" || Array.isArray(asset)) return asset;
  const obj = asset as Record<string, unknown>;
  if (!Array.isArray(obj.tracks)) return asset;
  let changed = false;
  const tracks: unknown[] = [];
  for (const track of obj.tracks) {
    if (!track || typeof track !== "object" || Array.isArray(track)) {
      tracks.push(track);
      continue;
    }
    const rec = track as Record<string, unknown>;
    if (typeof rec.trackId === "string" && !(SCENE_TRACK_IDS as readonly string[]).includes(rec.trackId)) {
      changed = true;
      continue;
    }
    const cleaned = omitKeys(rec, ["continuity"]);
    if (cleaned !== track) changed = true;
    tracks.push(cleaned);
  }
  return changed ? { ...obj, tracks } : asset;
}

// Strips retired track fields from a scene's background and props.
function stripLegacySceneFields(scene: unknown): unknown {
  if (!scene || typeof scene !== "object" || Array.isArray(scene)) return scene;
  const obj = scene as Record<string, unknown>;
  let next = obj;
  if (obj.background !== undefined) {
    const background = stripLegacyAssetTrackFields(obj.background);
    if (background !== obj.background) next = next === obj ? { ...obj, background } : { ...next, background };
  }
  if (Array.isArray(obj.props)) {
    const props = obj.props.map(stripLegacyAssetTrackFields);
    if (!props.every((prop, i) => prop === (obj.props as unknown[])[i])) {
      next = next === obj ? { ...obj, props } : { ...next, props };
    }
  }
  return next === obj ? scene : next;
}

// Strips retired beatTiming.format and beatTiming.cuts[].offMs so older films open and undo identically.
function stripLegacyBeatTiming(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  let next = omitKeys(obj, ["format"]);
  if (Array.isArray(obj.cuts)) {
    let cutsChanged = false;
    const cuts = obj.cuts.map((cut) => {
      if (!cut || typeof cut !== "object" || Array.isArray(cut)) return cut;
      const cleaned = omitKeys(cut as Record<string, unknown>, ["offMs"]);
      if (cleaned !== cut) cutsChanged = true;
      return cleaned;
    });
    if (cutsChanged) next = next === obj ? { ...obj, cuts } : { ...next, cuts };
  }
  return next === obj ? raw : next;
}

// Applies the single legacy film normalizer (film-level fields, theme, scene tracks, beatTiming, and every shot) for paths that read film.json unparsed.
export function dropLegacyFilmBlocks<T>(raw: T): T {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const film = raw as Record<string, unknown>;
  let next = omitKeys(film, LEGACY_FILM_FIELDS);
  const nextTheme = film.theme !== undefined ? normalizeLegacyTheme(film.theme) : film.theme;
  if (nextTheme !== film.theme) {
    next = next === film ? { ...film, theme: nextTheme } : { ...next, theme: nextTheme };
  }
  const nextScene = film.scene !== undefined ? stripLegacySceneFields(film.scene) : film.scene;
  if (nextScene !== film.scene) {
    next = next === film ? { ...film, scene: nextScene } : { ...next, scene: nextScene };
  }
  const nextBeatTiming = film.beatTiming !== undefined ? stripLegacyBeatTiming(film.beatTiming) : film.beatTiming;
  if (nextBeatTiming !== film.beatTiming) {
    next = next === film ? { ...film, beatTiming: nextBeatTiming } : { ...next, beatTiming: nextBeatTiming };
  }
  if (Array.isArray(film.shots)) {
    const shots = film.shots.map(dropLegacyBlocks);
    if (!shots.every((shot, i) => shot === (film.shots as unknown[])[i])) {
      next = next === film ? { ...film, shots } : { ...next, shots };
    }
  }
  return (next === film ? raw : next) as T;
}

/** Blocks that can hold the frame on their own. §07's device library. */
export const DEVICE_BLOCKS = [
  "MatrixGrid",
  "Distribution",
  "TokenStrip",
  "AttentionArcs",
  "VectorSpace",
  "LayerStack",
  "ScaleBar",
  "AnalogyInset",
  "Plot",
] as const;

const isDevice = (b: Block) =>
  (DEVICE_BLOCKS as readonly string[]).includes(b.c);

/** Blocks an inset shot may carry: every non-hero device plus the counter (a precise number the narrator says). */
export const INSET_BLOCKS = [
  "MatrixGrid",
  "Distribution",
  "TokenStrip",
  "AttentionArcs",
  "VectorSpace",
  "LayerStack",
  "ScaleBar",
  "Plot",
  "StatCounter",
] as const;

/** Blocks that spend one of the frame's three accents. */
const accentCost = (b: Block): number => {
  if (b.c === "TextReveal") return b.accentWord ? 1 : 0;
  if (b.c === "Card") return b.state === "active" ? 1 : 0;
  if (b.c === "StatCounter") return 1;
  if (b.c === "Math") return b.text.includes("*") ? 1 : 0;
  // Every device carries exactly one internal highlight by construction.
  return isDevice(b) ? 1 : 0;
};

/**
 * How a shot's blocks sit on the film's canvas. `anchor` grows a panel out of a node, `frame` prints
 * text straight onto the canvas, `none` shows the bare canvas, and `inset` (scene films only) puts
 * one device in the format's fixed inset region (`getInsetRegion`) while the scene stays at full
 * strength around it.
 */
export const stageSchema = z.enum(["anchor", "frame", "none", "inset"]).default("anchor");
/** What a shot looks at: "all" (the whole canvas), one node id, or several. The film check resolves each id to a node. */
export const lookSchema = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);
export const moveSchema = z.enum(["pan", "zoom-in", "zoom-out", "hold", "cut"]).default("pan");

export const backgroundPresetSchema = z.enum([
  "paper-white",
  "parchment",
  "blueprint",
  "charcoal",
  "dot-grid",
  "smooth-dark",
]);

export const cameraAngleSchema = z.enum([
  "flat",
  "isometric",
  "cinematic-tilt",
  "low-angle",
  "orbit",
]);

export const themeSchema = z.preprocess(normalizeLegacyTheme, z.object({
  background: backgroundPresetSchema.optional(),
  cameraAngle: cameraAngleSchema.optional(),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  /** True only when the user chose this theme and accent when creating the project; only then is the accent binding (src/projectTheme.ts). */
  accentChosen: z.boolean().optional(),
  /** The accents the design was made with, once the owner picked another: the film then draws these colours in the new accent (src/projectTheme.ts). A colour that was only tried is not here. */
  drawnWith: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).optional(),
}));

/** Caption size for the whole film in both formats. An absent size means usual. */
export const captionSizeSchema = z.enum(["small", "usual", "large"]);
export type CaptionSize = z.infer<typeof captionSizeSchema>;

/** An owner-controlled caption placement; absent w keeps the content-sized auto card. */
export const captionPlacementSchema = z.object({
  x: z.number().min(0).max(1).default(0.5),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1).optional(),
  locked: z.boolean().default(false),
}).strict();
export const captionPlacementByFormatSchema = z.object({
  long: captionPlacementSchema.optional(),
  reel: captionPlacementSchema.optional(),
}).strict();
export type CaptionPlacement = z.infer<typeof captionPlacementSchema>;
export type CaptionPlacementByFormat = z.infer<typeof captionPlacementByFormatSchema>;

/** Shortest duration a scene may have, in seconds. Shared with the timeline engine and narration cuts so edits never produce an unreadable scene. */
export const MIN_SCENE_DURATION_SEC = 0.5;

export const shotSchema = z.preprocess(dropLegacyBlocks, z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  captionPlacement: captionPlacementByFormatSchema.optional(),
  ch: z.string().min(1).max(30).optional(),
  /** Timeline position where the clip sits (seconds). Stored data! */
  position: z.number().min(0).optional(),
  /** Source media in-point (seconds). Defaults to 0 */
  start: z.number().min(0).optional(),
  /** Source media out-point (seconds). Defaults to start + dur */
  end: z.number().min(0).optional(),
  /** Track / layer index (0 = main shots, 1 = b-roll/overlay, 2 = subtitles, etc.) */
  layer: z.number().int().min(0).max(10).optional(),
  /** Editor timeline lane this shot sits on. See timelineLayerSchema. */
  layerId: z.string().optional(),
  /** Legacy alias for position */
  startSec: z.number().min(0).optional(),
  dur: z.number().min(MIN_SCENE_DURATION_SEC).max(90),
  /** Legacy alias for layer */
  track: z.number().int().min(0).max(10).optional(),
  stage: stageSchema,
  look: lookSchema,
  move: moveSchema.default("pan"),
  /** Camera angle & 3D perspective preset */
  cameraAngle: cameraAngleSchema.optional(),
  /** Hold the frame alive with a 100 → 104% push. */
  drift: z.boolean().default(false),
  /** Opt-in slow camera push-in over this shot's hold, as a fraction of zoom (0.01 to 0.03). Absent means off. Scene films set `scene.camera.holdPush` instead. */
  holdPush: z.number().min(MIN_HOLD_PUSH).max(MAX_HOLD_PUSH).optional(),
  /** Tighten or loosen the framing. 1 fits the target with standard padding. */
  zoom: z.number().min(0.4).max(2.5).default(1),
  /** Optional script/narration block that will be read aloud. */
  scriptText: z.string().optional(),
  /** Human or LLM visual direction notes for this shot. */
  visualDirection: z.string().optional(),
  /** Flag for visual pipeline B-roll generation */
  needsFootage: z.boolean().optional(),
  blocks: z.array(blockSchema).max(12).default([]),
}));

export type CanvasNode = z.infer<typeof nodeSchema>;
export type CanvasEdge = z.infer<typeof edgeSchema>;
export type Shot = z.infer<typeof shotSchema>;
export type BackgroundPreset = z.infer<typeof backgroundPresetSchema>;
export type CameraAngle = z.infer<typeof cameraAngleSchema>;
export type ThemeConfig = z.infer<typeof themeSchema>;

export const sfxItemSchema = z.object({
  timeSec: z.number().min(0),
  src: z.string().min(1),
  volume: z.number().min(0).max(2).default(1),
  /** Length of the effect in seconds; bounds its playback so it unmounts when it ends. */
  durationSec: z.number().positive().optional(),
});

export const musicTrackSchema = z.object({
  src: z.string().min(1),
  volume: z.number().min(0).max(2).default(1),
  duckUnderVoiceover: z.boolean().default(true).optional(),
});

/**
 * Speech interval for Remotion sidechain ducking (Report Section 4.4 and Decision D6).
 * Measured from voiceover narration audio to detect real speech vs breath gaps.
 */
export const speechIntervalSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().min(0),
}).superRefine((interval, ctx) => {
  if (interval.endSec <= interval.startSec) {
    ctx.addIssue({ code: "custom", path: ["endSec"], message: "endSec must be greater than startSec" });
  }
});

/**
 * A story-act soundtrack section (Report Sections 4.1, 4.9 and Decision D3).
 * Represents one musical stretch playing under a section of the narrative.
 */
export const soundtrackSectionSchema = z.object({
  /** Story act role: hook, explain, tension, payoff, outro (or custom). */
  role: z.string().default("explain"),
  /** Item id referencing the audio library (e.g. mk-554) or media path. */
  item: z.string().min(1),
  /** Optional SHA-256 hash for asset locking and reproducible renders. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  /** Resolved timeline start time in seconds. */
  from: z.number().min(0).default(0),
  /** Resolved timeline end time in seconds. */
  to: z.number().min(0),
  /** Offset seconds into the source audio track to start playback (used for back-timing outro). */
  offsetSec: z.number().min(0).default(0),
  /** The design or the owner chose offsetSec for the last section; without it that section is timed back from the track's ending. Sections before it always start at offsetSec. */
  startChosen: z.boolean().optional(),
  /** Frames the track starts later (negative: earlier) than its timing above says, so its beats fall on the cuts. Written by backend/beatTiming/. */
  beatShiftFrames: z.number().int().optional(),
  /** Equal-power crossfade duration in seconds centered on section boundary (3s long, 1.5s reel). */
  crossfadeSec: z.number().min(0).default(0),
  /** Optional source file path for legacy or direct file media playback. */
  src: z.string().optional(),
  /** Volume multiplier gain (default 1). */
  volume: z.number().min(0).max(2).default(1).optional(),
  /** Whether this section ducks under voiceover speech (default true). */
  duckUnderVoiceover: z.boolean().default(true).optional(),
}).superRefine((section, ctx) => {
  if (section.to <= section.from) {
    ctx.addIssue({ code: "custom", path: ["to"], message: "to must be greater than from" });
  }
});

/**
 * Mix levels, ducking depths, and target loudness settings (Report Sections 4.4, 4.5 and Decision D6).
 */
export const soundtrackMixSchema = z.object({
  /** Integrated loudness target in LUFS (-16 LUFS recommendation). */
  targetLufs: z.number().default(-16),
  /** Attenuation level in dB while voiceover speech is active (-18 dB under speech). */
  duckDb: z.number().default(-18),
  /** Extra attenuation after the transition peak cap. Older scores follow the music duck. */
  transitionDuckDb: z.number().min(-120).max(0).optional(),
  /** Attenuation level in dB during narration breath pauses (-10 dB in pauses). */
  pauseGainDb: z.number().default(-10),
  /** Level in dB during music-only moments such as the end card or pre-roll (-8 dB). */
  musicOnlyGainDb: z.number().default(-8),
  /** True peak ceiling in dBTP (-1 dBTP maximum ceiling). */
  maxTruePeakDb: z.number().default(-1).optional(),
  /** Optional master gain offset in dB applied at mastering. */
  masterGainDb: z.number().default(0).optional(),
  /**
   * The level a quieter effect is counted from. "played": the level it is heard at, under the peak ceiling, so -6 dB is 6 dB quieter.
   * "request": the level before the ceiling, which can swallow the cut. This and `effectStart` changed on 2026-12-25. Scoring a film
   * records them, so it keeps the sound it was finished with; `knownEffectRules` reads films scored before they were recorded.
   */
  effectCutsFrom: z.enum(["request", "played"]).optional(),
  /** Where a library effect starts to play: "onset", where its recording becomes audible, or "file", at the start of the recording. */
  effectStart: z.enum(["file", "onset"]).optional(),
  /** How a library effect is leveled: "rms50" brings recorded foley to one common 50 ms loudness under the voice, "peak" keeps the older true-peak cap for saved films. */
  effectLevel: z.enum(["peak", "rms50"]).optional(),
});

/**
 * Sound effect tied to an on-screen visual event (Report Sections 4.7, 4.9 and Decision D5).
 */
export const soundtrackSfxSchema = z.object({
  /** Identifier of the sound effect from the audio library. */
  item: z.string().min(1),
  /** Optional SHA-256 hash of the sound effect asset. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  /** Timeline trigger position in seconds. */
  timeSec: z.number().min(0),
  /** Gain offset in decibels for this effect (-8 dB for hits/whooshes, -14 dB for UI ticks). */
  gainDb: z.number().default(0),
  /** The on-screen visual event this sound effect is bound to (e.g. camera-pan, chapter-cut, stat-counter). */
  event: z.string().optional(),
  /** Optional source file path for legacy or direct file media playback. */
  src: z.string().optional(),
  /** Volume multiplier gain (default 1). */
  volume: z.number().min(0).max(2).default(1).optional(),
  /** Length of a direct-file effect in seconds; library effects take theirs from the library item. */
  durationSec: z.number().positive().optional(),
  /** Set when the default scorer placed this effect (backend/defaultSoundtrack.ts); it is recomputed on every build, never owner data. */
  generated: z.boolean().optional(),
});

export const soundtrackMixDefault = {
  targetLufs: -16,
  duckDb: -18,
  pauseGainDb: -10,
  musicOnlyGainDb: -8,
};

/**
 * Recorded per-film soundtrack manifest (Report Section 4.9 and Decision D6).
 * Captures music sections, speech ducking intervals, mix levels, sound effects, and description credits.
 */
export const soundtrackSchema = z.object({
  /** SHA-256 hash of the src/dl/audio/library.json manifest used for this film. */
  library: z.string().optional(),
  /** Provenance permits a generated long score to be recomputed for a derived reel. */
  defaultScore: z.object({ format: z.enum(["long", "reel"]) }).optional(),
  /** Ordered list of story act music sections. */
  sections: z.array(soundtrackSectionSchema).default([]),
  /** Measured speech activity intervals for Remotion sidechain ducking. */
  speech: z.array(speechIntervalSchema).default([]),
  /** Backend fingerprint of narration bytes and edits whose RMS intervals are recorded above. */
  speechSource: z.string().optional(),
  /** Narration sample peak after stereo upmix, used to keep effect true peaks below the voice. */
  narrationPeakDb: z.number().optional(),
  /** Mix levels, ducking depths, and target loudness settings. */
  mix: soundtrackMixSchema.default(soundtrackMixDefault),
  /** Sound effects tied to visual events on the timeline. */
  sfx: z.array(soundtrackSfxSchema).default([]),
  /** Visual moments left without a sound effect on purpose, each with a written reason; the export gate shows them and limits their share. */
  quiet: z.array(z.strictObject({ timeSec: z.number().min(0), why: z.string().trim().min(3).max(200) })).optional(),
  /** Description credit text lines for YouTube or public display. */
  credits: z.union([z.array(z.string()), z.string()]).default([]),
});

/**
 * What "cut on the beat" did to a film: why any cut stayed off the beat, and every value it changed with what it was, so
 * switching the option off gives back the same film. `at` is the address of the value; `was` is null when it did not exist.
 */
export const beatTimingSchema = z.preprocess(
  stripLegacyBeatTiming,
  z.strictObject({
    cuts: z.array(z.strictObject({
      shot: z.string(),
      /** Why the cut is not on a beat; absent when it is. */
      why: z.enum(["voice", "too-far", "no-beat", "check"]).optional(),
    })),
    changed: z.array(z.strictObject({ at: z.string(), was: z.number().nullable(), now: z.number() })),
    /** The caption setting before the captions were tied to the voice (null when it was absent), and the sha256 of what was written, so later caption edits are kept. */
    captions: z.strictObject({ was: z.string().nullable(), wrote: z.string() }).optional(),
  }),
);
export type BeatTiming = z.infer<typeof beatTimingSchema>;

/**
 * The artwork of a film as it was before the timeline was cut, and the clock it was timed to: which part of the voice or of a
 * scene played when. src/dl/scene/followCut.ts writes it with the first cut and places the artwork from it after every later one.
 */
const artworkBeforeCutSchema = z.strictObject({
  scene: sceneSchema.optional(),
  /** Captions with times of their own (WebVTT), which move with the voice. */
  captions: z.string().optional(),
  /** The picture moments left without a sound, which move with the pictures. */
  quiet: soundtrackSchema.shape.quiet,
  clock: z.array(z.strictObject({
    line: z.enum(["voice", "scene"]),
    /** The voice file, or the scene as it was before it was split. */
    key: z.string(),
    /** When it plays in the film and for how long, in seconds. */
    at: z.number(),
    length: z.number(),
    /** Where it starts in the voice file or in the scene, in seconds at the normal speed. */
    from: z.number(),
    speed: z.number().positive(),
  })),
});
export type ArtworkBeforeCut = z.infer<typeof artworkBeforeCutSchema>;

export type SpeechInterval = z.infer<typeof speechIntervalSchema>;
export type SoundtrackSection = z.infer<typeof soundtrackSectionSchema>;
export type SoundtrackMix = z.infer<typeof soundtrackMixSchema>;
export type SoundtrackSfx = z.infer<typeof soundtrackSfxSchema>;
export type Soundtrack = z.infer<typeof soundtrackSchema>;

// Maps legacy file-backed `film.sfx` entries into soundtrack effects.
function legacySfxOf(sfx: Array<{ src: string; timeSec: number; volume?: number; durationSec?: number }> | undefined): SoundtrackSfx[] {
  return (sfx ?? []).map((s) => ({
    item: s.src,
    src: s.src,
    timeSec: s.timeSec,
    gainDb: 0,
    volume: s.volume ?? 1,
    ...(s.durationSec !== undefined ? { durationSec: s.durationSec } : {}),
  }));
}

const libraryEffects = (soundtrack: Soundtrack | undefined): SoundtrackSfx[] =>
  (soundtrack?.sfx ?? []).filter(({ item, src, sha256 }) => Boolean(sha256) || item !== src);

type EffectRules = Required<Pick<SoundtrackMix, "effectCutsFrom" | "effectStart" | "effectLevel">>;

const EFFECT_RULES: EffectRules = { effectCutsFrom: "played", effectStart: "onset", effectLevel: "rms50" };

// Every src/dl/audio/library.json from before the rules changed, by the hash a scored film records. The change itself edited that file, so a later score names another one.
const LIBRARIES_OF_OLD_RULES = new Set([
  "a37ddc389417ed7f6e672c02e4f0557f4aba7876c7be8382384b5053650b7c16",
  "70d06a6f2eb5f8f0da5762f23bed1270272e64c46b0ce9ee99bba6f83c082325",
  "e558c9bf568878977b97ce49a2fbea78a7e44a083bf4a81c46ba7f780c0af3e0",
  "d87a07190cd097eb344ac1e315d92c1c6bedde4e43996b71d8f889c8068ce0c4",
  "24e2317f008037002253e32f0a894d08d5e6f0d909ad7a263c4e27a08f573cb5",
  "6a07e2647280e5a0d40c0aad0b4ea515489716544be1d4c1c76ff9d2ad0e85cc",
]);

// Versions of src/dl/audio/library.json scored with onset/played rules before recorded foley normalized by 50 ms RMS, so saved films keep their exact level.
const LIBRARIES_OF_PEAK_LEVEL = new Set([
  "3f7d784a9ec37395b1af7f46522ef945c790587a8c0453fcc5df57c10ce5748b",
  "776ec91a957268ad1c48921afc717106a21233d192aec91e34e06de0f3a84812",
]);

/** How a film's library effects play, as the film records it or as the library it was scored from shows; undefined when it has neither. */
function knownEffectRules(soundtrack: Soundtrack | undefined): EffectRules | undefined {
  const { effectCutsFrom, effectStart, effectLevel } = soundtrack?.mix ?? {};
  if (effectCutsFrom && effectStart) return { effectCutsFrom, effectStart, effectLevel: effectLevel ?? "peak" };
  if (!soundtrack?.library) return undefined;
  if (LIBRARIES_OF_PEAK_LEVEL.has(soundtrack.library)) return { effectCutsFrom: "played", effectStart: "onset", effectLevel: "peak" };
  if (!LIBRARIES_OF_OLD_RULES.has(soundtrack.library)) return EFFECT_RULES;
  // Where no effect is made quieter both ways of counting sound the same, so a cut made later counts the new way.
  const quieter = libraryEffects(soundtrack).some(({ gainDb, volume = 1 }) => volume > 0 && gainDb + 20 * Math.log10(volume) < 0);
  return { effectCutsFrom: quieter ? "request" : "played", effectStart: "file", effectLevel: "peak" };
}

/** Records how a film's library effects play: as in the film it was made from, by today's rules when that one had none. Nothing is recorded where nothing shows it. */
export function keepEffectRules(film: Film, madeFrom: Film | undefined): Film {
  const { soundtrack } = film;
  if (!soundtrack || libraryEffects(soundtrack).length === 0) return film;
  const source = madeFrom ?? film;
  const rules = libraryEffects(source.soundtrack).length > 0
    ? knownEffectRules(source.soundtrack)
    : { ...EFFECT_RULES, transitionDuckDb: soundtrack.mix?.transitionDuckDb ?? 0 };
  return rules ? { ...film, soundtrack: { ...soundtrack, mix: { ...soundtrack.mix, ...rules } } } : film;
}

// Normalizes legacy music, audio, and sfx fields or existing soundtrack into a unified Soundtrack structure.
export function normalizeFilmSoundtrack(film: {
  soundtrack?: Soundtrack;
  music?: { src: string; volume?: number; duckUnderVoiceover?: boolean };
  audio?: { src: string; trimBefore?: number };
  sfx?: Array<{ src: string; timeSec: number; volume?: number; durationSec?: number }>;
  shots?: Array<{ dur?: number }>;
}): Soundtrack {
  // Authored sections win over the legacy music and audio fields; without them one section is derived from those fields.
  const sections = film.soundtrack && film.soundtrack.sections.length > 0 ? film.soundtrack.sections : legacySectionsOf(film);
  return {
    library: film.soundtrack?.library,
    defaultScore: film.soundtrack?.defaultScore,
    sections,
    speech: film.soundtrack?.speech ?? [],
    speechSource: film.soundtrack?.speechSource,
    narrationPeakDb: film.soundtrack?.narrationPeakDb,
    mix: {
      targetLufs: film.soundtrack?.mix?.targetLufs ?? -16,
      duckDb: film.soundtrack?.mix?.duckDb ?? -18,
      transitionDuckDb: film.soundtrack?.mix?.transitionDuckDb,
      pauseGainDb: film.soundtrack?.mix?.pauseGainDb ?? -10,
      musicOnlyGainDb: film.soundtrack?.mix?.musicOnlyGainDb ?? -8,
      maxTruePeakDb: film.soundtrack?.mix?.maxTruePeakDb ?? -1,
      masterGainDb: film.soundtrack?.mix?.masterGainDb ?? 0,
      ...(knownEffectRules(film.soundtrack) ?? EFFECT_RULES),
    },
    // Legacy effects keep playing, also under authored sections, when the soundtrack names none of its own.
    sfx: film.soundtrack?.sfx?.length ? film.soundtrack.sfx : legacySfxOf(film.sfx),
    credits: film.soundtrack?.credits ?? [],
  };
}

// Derives the one-section soundtrack of the legacy music or audio fields; the soundtrack's own (empty) sections when there are none.
function legacySectionsOf(film: Parameters<typeof normalizeFilmSoundtrack>[0]): SoundtrackSection[] {
  const effectiveMusicSrc = (film.music?.src || film.audio?.src || "").trim();
  if (!effectiveMusicSrc) return film.soundtrack?.sections ?? [];
  const totalDur = film.shots?.reduce((acc, s) => acc + (s.dur || 3), 0) ?? 0;
  return [
    {
      role: "explain",
      item: effectiveMusicSrc,
      src: effectiveMusicSrc,
      from: 0,
      to: totalDur,
      offsetSec: film.audio?.trimBefore ?? 0,
      crossfadeSec: 0,
      volume: film.music?.volume ?? 1,
      duckUnderVoiceover: film.music?.duckUnderVoiceover ?? true,
    },
  ];
}

export const audioClipSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  src: z.string().min(1),
  position: z.number().min(0).default(0),
  start: z.number().min(0).default(0),
  end: z.number().min(0),
  volume: z.number().min(0).max(2).default(1),
  speed: z.number().min(0.25).max(4).default(1).optional(),
  retimedSrc: z.string().optional(),
  channel: z.enum(["voiceover", "music", "sfx", "external"]).default("voiceover"),
  /** Timeline lane this clip sits on. See timelineLayerSchema. */
  layerId: z.string().optional(),
  /** Id of the linked `videoClips` entry, kept symmetric on both sides (imported footage audio). */
  linkedClipId: z.string().optional(),
});

/** Normalized `[0, 1]` rectangle inside a source video or output frame. */
export const normalizedBoxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().gt(0).max(1),
  h: z.number().gt(0).max(1),
}).refine((b) => b.x + b.w <= 1 + 1e-6 && b.y + b.h <= 1 + 1e-6, {
  message: "box must stay inside [0, 1] on both axes",
});

/**
 * An imported footage picture clip. Mirrors `audioClipSchema`: the layer model is the authority
 * for video clips once any exist, and this array is how the picture survives the round trip back
 * into the manifest instead of being silently dropped (the confirmed Phase 0 defect).
 */
export const videoClipSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  src: z.string().min(1),
  position: z.number().min(0).default(0),
  start: z.number().min(0).default(0),
  end: z.number().min(0),
  /** Total length of the source file, when known. Trims clamp against it. */
  sourceDuration: z.number().positive().optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  /** How the clip fills its destination box (`cover` crops overflow, `contain` fits inside). */
  fit: z.enum(["cover", "contain"]).optional(),
  /** Normalized `[0, 1]` crop rectangle inside the source picture (default: full source). */
  crop: normalizedBoxSchema.optional(),
  /** Normalized `[0, 1]` destination rectangle on the output frame (default: full frame). */
  frame: normalizedBoxSchema.optional(),
  opacity: z.number().min(0).max(1).default(1),
  volume: z.number().min(0).max(2).default(1),
  speed: z.number().min(0.25).max(4).default(1).optional(),
  muted: z.boolean().optional(),
  /** Timeline lane this clip sits on. See timelineLayerSchema. */
  layerId: z.string().optional(),
  /** Id of the linked `audioClips` entry, kept symmetric on both sides. */
  linkedClipId: z.string().optional(),
});

export type VideoClip = z.infer<typeof videoClipSchema>;

/** Typography overlay payload: standalone in `overlayClips`, and inside a layered `text` clip. */
export const textPayloadSchema = z.object({
  text: z.string().min(1),
  size: z.enum(["kicker", "headline", "body", "caption"]).default("headline"),
  accentWord: z.string().optional(),
  subtitle: z.string().optional(),
  lowerThird: z.boolean().optional(),
  position: z.enum(["top", "center", "bottom"]).optional(),
  x: z.number().optional(),
  y: z.number().optional(),
});

/** Static image overlay payload: standalone in `overlayClips`, and inside a layered `image` clip. */
export const imagePayloadSchema = z.object({
  src: z.string().min(1),
  x: z.number().optional(),
  y: z.number().optional(),
  scale: z.number().positive().default(1),
});

/** A caption cue payload: standalone in `overlayClips`, and inside a layered `subtitle` clip. */
export const subtitlePayloadSchema = z.object({
  text: z.string().min(1),
  startFrame: z.number().int().min(0).optional(),
  endFrame: z.number().int().min(0).optional(),
});

export type ImagePayload = z.infer<typeof imagePayloadSchema>;
export type SubtitlePayload = z.infer<typeof subtitlePayloadSchema>;

export const overlayClipKindSchema = z.enum(["text", "image", "subtitle"]);
export type OverlayClipKind = z.infer<typeof overlayClipKindSchema>;

/**
 * A text/image/standalone-subtitle clip the shot list has no field for. Mirrors `audioClips`: the
 * layer model is the authority for these once any exist, and this array is how they survive the
 * round trip back into the manifest. A subtitle *derived* from the voiceover words stays derived
 * (regenerated by `generateWordsFromFilm`); only a standalone caption cue lands here.
 */
const overlayClipBaseSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  position: z.number().min(0).default(0),
  start: z.number().min(0).default(0),
  end: z.number().min(0),
  opacity: z.number().min(0).max(1).default(1),
  /** Timeline lane this clip sits on. See timelineLayerSchema. */
  layerId: z.string().optional(),
});

/** `kind` picks the payload schema, so a subtitle cue keeps its frames and a payload of the wrong kind is refused. */
export const overlayClipSchema = z.discriminatedUnion("kind", [
  overlayClipBaseSchema.extend({ kind: z.literal("text"), payload: textPayloadSchema }),
  overlayClipBaseSchema.extend({ kind: z.literal("image"), payload: imagePayloadSchema }),
  overlayClipBaseSchema.extend({ kind: z.literal("subtitle"), payload: subtitlePayloadSchema }),
]);

export type OverlayClip = z.infer<typeof overlayClipSchema>;

/**
 * A timeline lane the editor draws clips on. Carries z-order and the per-lane visibility, lock and
 * mute flags honoured by both Studio preview and export.
 * Optional on a film so every existing manifest keeps working with the default lane set.
 */
export const timelineLayerSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** Z-order. Higher numbers paint on top. */
  number: z.number().int().min(0).max(100),
  label: z.string().min(1).max(40),
  locked: z.boolean().default(false),
  hidden: z.boolean().default(false),
  muted: z.boolean().default(false),
  height: z.number().min(20).max(200).default(56),
});

export type SfxItem = z.infer<typeof sfxItemSchema>;
export type MusicTrack = z.infer<typeof musicTrackSchema>;
export type AudioClip = z.infer<typeof audioClipSchema>;
export type TimelineLayer = z.infer<typeof timelineLayerSchema>;

/** True when an audio clip belongs to the narration channel (missing channel defaults to voiceover). */
export function isVoiceoverClip(clip: { channel?: AudioClip["channel"] }): boolean {
  return (clip.channel ?? "voiceover") === "voiceover";
}

/** One authored editorial transition declared in film data for deterministic cut verification. */
export const declaredEditSchema = z.object({
  timeSec: z.number().min(0),
  kind: z.enum(["cut", "dissolve", "camera-cut", "wipe", "match-cut"]).default("cut").optional(),
  shotId: z.string().min(1).optional(),
  note: z.string().max(200).optional(),
});
export type DeclaredEdit = z.infer<typeof declaredEditSchema>;

export const filmBaseSchema = z.object({
  schemaVersion: z.string().default("1.0.0").optional(),
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  fps: z.union([z.literal(24), z.literal(30), z.literal(60)]),
  /** Overrides the one colour. Everything else in §01 is fixed. */
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  /** Comprehensive studio appearance and customization config */
  theme: themeSchema.optional(),
  chapters: z.array(z.string().min(1).max(30)).min(1),
  canvas: z.object({
    nodes: z.array(nodeSchema).min(2),
    edges: z.array(edgeSchema).min(1),
  }),
  /**
   * A vector stage that replaces the node graph as this film's canvas. Present means the film is
   * drawn from committed SVG assets driven by declarative animation clips; absent is the default
   * node-graph film.
   */
  scene: sceneSchema.optional(),
  /**
   * A plain ground declared on purpose, with its one-line written reason (design.json `background: { "plain": "<reason>" }`).
   * Every delivered video stands on its own textured ground; the delivery gate accepts the plain default canvas only when
   * this is present with a non-empty reason, and records the reason beside the render.
   */
  plainGround: z.object({ reason: z.string().trim().min(1).max(200) }).optional(),
  /**
   * Opt-in creative direction mode. Default "canvas" keeps the continuous persistent-stage explainer contract.
   * "cinema" enables shot-directed multi-ground editing, declared transitions and closely timed authored SFX clusters.
   */
  direction: filmDirectionSchema.optional(),
  effects: filmEffectsSchema.optional(),
  cuts: cutsSchema.optional(),
  /** Optional authored edit transition list used by review to distinguish intentional cuts from pixel-diff noise. */
  declaredEdits: z.array(declaredEditSchema).optional(),
  /** Optional relative path to a hash-verified cinema-evidence.json sidecar for this film's render. */
  cinemaEvidence: z.string().min(1).optional(),
  /** Optional Cinema manifest and Style Scout state kept in Studio undo history for live minute tweaks. */
  cinema: z
    .object({
      lookPreset: z.string().min(1).optional(),
      manifest: z.record(z.string(), z.unknown()).optional(),
      reelManifest: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  /**
   * Who made this film's design. "agent" and "server-model" are bespoke designs built from
   * videos/<id>/design/design.json and passed by the design check; "templates" means both bespoke
   * paths failed and the studio flags the film as a template fallback. Absent on older films.
   */
  design: z
    .object({
      source: z.enum(["agent", "server-model", "hand-built", "templates"]),
      note: z.string().max(500).optional(),
      brief: z
        .object({
          concept: z.string().min(1).max(600),
          throughLine: z.string().max(300).optional(),
          motifs: z.array(z.string().max(80)).max(12).optional(),
        })
        .optional(),
    })
    .optional(),
  shots: z.array(shotSchema).min(1),
  production: productionControlsSchema.optional(),
  /** Record of `production.cutOnBeat` at work; absent when the option is off or has not run yet. */
  beatTiming: beatTimingSchema.optional(),
  /** The artwork before the timeline was cut; absent while the artwork plays at the times it was made for. */
  artworkBeforeCut: artworkBeforeCutSchema.optional(),
  audio: z.object({ src: z.string().min(1), trimBefore: z.number().min(0).default(0) }).optional(),
  voiceover: z
    .object({
      src: z.string().min(1),
      volume: z.number().min(0).max(2).default(1),
      speed: z.number().min(0.25).max(4).default(1).optional(),
      retimedSrc: z.string().optional(),
      version: z.string().optional(),
      durationSec: z.number().min(0).optional(),
      /** Voice id selected for this project (for example "vcd-my-voice" or "kokoro-am_adam") so existing projects keep their voice. */
      voice: z.string().optional(),
      /** Language preference used when synthesizing the voiceover ("auto", "en", or "hi"). */
      language: z.enum(["auto", "en", "hi"]).optional(),
    })
    .optional(),
  audioClips: z.array(audioClipSchema).optional(),
  /** Imported footage pictures. See `videoClipSchema`. */
  videoClips: z.array(videoClipSchema).optional(),
  /** Standalone text/image/subtitle clips the shot list cannot represent. See `overlayClipSchema`. */
  overlayClips: z.array(overlayClipSchema).optional(),
  /** Editor timeline lanes. Absent means the editor derives its default lane set. */
  layers: z.array(timelineLayerSchema).optional(),
  captionPlacement: captionPlacementByFormatSchema.optional(),
  captionSize: captionSizeSchema.optional(),
  /** Burned-in captions rendering. Default is "bottom". Legacy "kinetic" and "auto" values normalize to "bottom" on parse. */
  captions: z.preprocess(
    (value) => (value === "kinetic" || value === "auto" ? "bottom" : value),
    z
      .union([
        z.enum(["bottom", "off"]),
        z.literal(""),
        z.string().refine((value) => value.includes("-->"), {
          message: 'captions must be "bottom", "off" or inline WebVTT text with a "-->" cue',
        }),
      ])
      .default("bottom")
      .optional(),
  ),
  /**
   * Burn kinetic subtitles into the picture. Omit to keep the long-standing default of on.
   * Set false for a film that puts its own words on screen: §04 leaves subtitles to the platform,
   * and a second line of type fighting a text card for the same space reads as a mistake.
   */
  subtitles: z.boolean().optional(),
  sfx: z.array(sfxItemSchema).optional(),
  music: musicTrackSchema.optional(),
  /**
   * Film soundtrack data describing story act music sections, sound effects, speech ducking intervals,
   * mix loudness targets, and description credits (Decision D6 and Report Section 4.9).
   */
  soundtrack: soundtrackSchema.optional(),
  /**
   * The end card's spoken line, synthesized once in this film's own narration voice. Derived data:
   * the narrate stage and `ensureEndCardVoice` (backend/endCard/voice.ts) write it, nobody authors
   * it. Word times are relative to the line's own start; `src/dl/delivery.ts` places them in the card.
   */
  endCardVoice: z
    .object({
      src: z.string().min(1),
      text: z.string().min(1),
      durationSec: z.number().positive(),
      /** Hash of the line and the voice settings it was synthesized with, so a stale line is re-made. */
      fingerprint: z.string().min(1),
      words: z.array(z.object({ word: z.string().min(1), start: z.number().min(0), end: z.number().min(0) })),
    })
    .optional(),
});

// The film-level rules, with the shortest film allowed (seconds) as the one pace-dependent input.
const refineFilm = (minFilmSec: number) => (film: z.infer<typeof filmBaseSchema>, ctx: z.core.$RefinementCtx): void => {
    const problem = canvasEffectProblem(film, film.effects ?? film.cuts, !!film.scene?.camera?.keyframes.some(p => p.rotation));
    if (problem) ctx.addIssue({ code: "custom", path: [film.effects ? "effects" : film.cuts ? "cuts" : "scene"], message: problem });
    if (film.cuts) {
      const error = cutProblem(film.cuts, Math.max(...buildTimeline(film).map(shot => shot.to)));
      if (error) ctx.addIssue({ code: "custom", path: ["cuts"], message: error });
    }
    const ids = new Set(film.canvas.nodes.map((n) => n.id));

    const dupes = film.canvas.nodes
      .map((n) => n.id)
      .filter((id, i, all) => all.indexOf(id) !== i);
    if (dupes.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["canvas", "nodes"],
        message: `duplicate node ids: ${Array.from(new Set(dupes)).join(", ")}`,
      });
    }

    film.canvas.edges.forEach((e, i) => {
      if (!ids.has(e.from))
        ctx.addIssue({
          code: "custom",
          path: ["canvas", "edges", i, "from"],
          message: `no node "${e.from}"`,
        });
      if (!ids.has(e.to))
        ctx.addIssue({
          code: "custom",
          path: ["canvas", "edges", i, "to"],
          message: `no node "${e.to}"`,
        });
    });

    // ---- §08 Runsheet. Structural shot rules always hold; style-specific explainer
    // pace caps apply only when `requiresExplainerPace(film.production)` is true
    // (explainer channels with `tempo: "quick"` and legacy films without own settings).
    const explainerPace = requiresExplainerPace(film.production);
    let clock = 0;
    let lastDevice: string | null = null;
    let sinceBeat = 0;
    let sinceCanvas = 0;

    film.shots.forEach((shot, i) => {
      const at = ["shots", i] as const;

      const targets =
        shot.look === "all" ? [] : Array.isArray(shot.look) ? shot.look : [shot.look];
      targets.forEach((t) => {
        if (!ids.has(t))
          ctx.addIssue({ code: "custom", path: [...at, "look"], message: `no node "${t}"` });
      });

      const device = shot.blocks.find(isDevice);
      const isBeat = shot.stage === "frame";
      const isSpine = shot.stage === "none";

      if (device) {
        if (explainerPace) {
          // No device holds the frame past 25 seconds: attention decays after
          // roughly twenty on the same visual device.
          if (shot.dur > 25)
            ctx.addIssue({
              code: "custom",
              path: [...at, "dur"],
              message: `${device.c} holds for ${shot.dur}s; no device may hold past 25s`,
            });
          // Never the same device twice in a row.
          if (device.c === lastDevice)
            ctx.addIssue({
              code: "custom",
              path: [...at, "blocks"],
              message: `${device.c} follows itself; put the canvas or another device between them`,
            });
        }
        lastDevice = device.c;
      } else if (isSpine || isBeat) {
        // Returning to the spine or to a beat resets the device rotation.
        lastDevice = null;
      }

      // At most three accents per frame on explainer pace.
      const accents = shot.blocks.reduce((sum, b) => sum + accentCost(b), 0);
      if (explainerPace && accents > 3)
        ctx.addIssue({
          code: "custom",
          path: [...at, "blocks"],
          message: `${accents} accents in one frame; the limit is 3`,
        });

      if (shot.stage !== "none" && shot.blocks.length === 0)
        ctx.addIssue({
          code: "custom",
          path: [...at, "blocks"],
          message: `stage "${shot.stage}" with no blocks renders an empty panel`,
        });

      if (shot.stage === "inset") {
        if (!film.scene)
          ctx.addIssue({
            code: "custom",
            path: [...at, "stage"],
            message: 'stage "inset" shares a scene stage, so only a scene film can use it',
          });
        const bad = shot.blocks.find((b) => !(INSET_BLOCKS as readonly string[]).includes(b.c));
        if (bad)
          ctx.addIssue({
            code: "custom",
            path: [...at, "blocks"],
            message: `${bad.c} cannot sit in the inset region: an inset carries one device or counter, never a card or a full-screen hero`,
          });
        if (shot.blocks.length > 1)
          ctx.addIssue({
            code: "custom",
            path: [...at, "blocks"],
            message: "an inset shot carries exactly one device; split the beat or use the scene itself",
          });
      }

      if (shot.stage === "anchor" && shot.look === "all")
        ctx.addIssue({
          code: "custom",
          path: [...at, "stage"],
          message: 'cannot anchor a panel to "all": name the node it grows out of',
        });

      sinceBeat = isBeat ? 0 : sinceBeat + shot.dur;
      sinceCanvas = isSpine ? 0 : sinceCanvas + shot.dur;

      // A persistent scene carries the beat through motion without requiring a text card.
      if (explainerPace && !film.scene && sinceBeat > 90)
        ctx.addIssue({
          code: "custom",
          path: [...at, "dur"],
          message: `${Math.round(sinceBeat)}s without a text beat; the viewer needs a breather every 60-90s`,
        });
      if (explainerPace && sinceCanvas > 90)
        ctx.addIssue({
          code: "custom",
          path: [...at, "look"],
          message: `${Math.round(sinceCanvas)}s away from the canvas; return to the spine to re-anchor`,
        });

      clock += shot.dur;
    });

    if (film.shots.length > 0 && film.shots[0].move !== "cut")
      ctx.addIssue({
        code: "custom",
        path: ["shots", 0, "move"],
        message: 'the first shot has nothing to move from: use move: "cut"',
      });

    if (explainerPace && clock < minFilmSec)
      ctx.addIssue({ code: "custom", path: ["shots"], message: filmUnderFloorMessage(minFilmSec) });
  };

/** The schema message for a film shorter than the floor, stating the floor so the 1.2x pace shows 8.3s and not 10s. */
export const filmUnderFloorMessage = (minFilmSec: number): string => `film is under ${minFilmSec}s`;

/** The film schema for a narration rate: the 10 s minimum scaled by that rate (see minFilmSecAt). */
export const filmSchemaAtPace = (narrationRate: number) => filmBaseSchema.superRefine(refineFilm(minFilmSecAt(narrationRate)));

/** The film schema at the house pace, the one every writer and reader of a film uses. */
export const filmSchema = filmSchemaAtPace(NARRATION_RATE);

export type Film = z.infer<typeof filmSchema>;

/** Throws with a readable field path if the film is malformed. */
export const parseFilm = (input: unknown): Film => {
  const result = filmSchema.safeParse(input);
  if (!result.success) {
    const lines = result.error.issues.map(
      (issue) => `  ${issue.path.join(".") || "(root)"}: ${issue.message}`,
    );
    throw new Error(`Invalid film:\n${lines.join("\n")}`);
  }
  return result.data;
};
