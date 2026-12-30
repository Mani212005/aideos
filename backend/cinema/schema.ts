/**
 * File Description: Versioned schema (aideos.cinema/1) for cue-bound, code-first Cinema shot manifests.
 * Inputs and outputs: Raw JSON or object manifests -> validated CinemaManifest data structures.
 * Used by: backend/cinema/cues.ts, backend/cinema/camera.ts, backend/cinema/soundDesign.ts, backend/cinema/runner.ts, backend/cinema/evidence.ts, backend/cinema/cli.ts.
 */

import { z } from "zod";
import { DARKROOM_MANIFEST_VALUES } from "./darkroom/presets";

/** Supported schema identifier for Cinema shot manifests. */
export const CINEMA_SCHEMA_VERSION = "aideos.cinema/1" as const;

/** Normalized RGB color triplet in [0, 1]. */
export const rgbTupleSchema = z.tuple([
  z.number().min(0).max(1),
  z.number().min(0).max(1),
  z.number().min(0).max(1),
]);

/** Color value expressed either as a hex string (#rrggbb) or normalized [r, g, b] triplet. */
export const colorSpecSchema = z.union([
  z.string().regex(/^#[0-9a-fA-F]{6}$/, "hex color must be #rrggbb"),
  rgbTupleSchema,
]);

/** Cue reference binding a shot boundary, contact, caption, or SFX to narration or musical timing. */
export const cueRefSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("word"),
    word: z.string().min(1),
    occurrence: z.number().int().min(1).default(1),
    anchor: z.enum(["start", "end"]).default("start"),
    offsetSec: z.number().finite().default(0),
  }),
  z.object({
    kind: z.literal("phrase"),
    phrase: z.string().min(1),
    occurrence: z.number().int().min(1).default(1),
    anchor: z.enum(["start", "end"]).default("start"),
    offsetSec: z.number().finite().default(0),
  }),
  z.object({
    kind: z.literal("beat"),
    beat: z.number().min(0),
    offsetSec: z.number().finite().default(0),
  }),
  z.object({
    kind: z.literal("time"),
    sec: z.number().min(0),
  }),
  z.object({
    kind: z.literal("afterShot"),
    shotId: z.string().min(1),
    offsetSec: z.number().finite().default(0),
  }),
  z.object({
    kind: z.literal("shotStart"),
    shotId: z.string().min(1),
    offsetSec: z.number().finite().default(0),
  }),
  z.object({
    kind: z.literal("shotEnd"),
    shotId: z.string().min(1),
    offsetSec: z.number().finite().default(0),
  }),
]);

/**
 * One camera move a shot declares; the renderer applies it on top of the scene's own framing.
 * push and pull change the zoom by `amount` (0.12 = 12% closer or wider); pan travels `distance` of the frame
 * width in `direction` (the way the camera moves). Start and end default to the shot's start and end, so a move
 * can be bound to the spoken word it serves. A finished move holds its end framing until the shot cuts.
 */
export const cinemaCameraMoveSchema = z
  .object({
    move: z.enum(["push", "pull", "pan"]),
    startCue: cueRefSchema.optional(),
    endCue: cueRefSchema.optional(),
    amount: z.number().positive().max(1).optional(),
    direction: z.enum(["left", "right", "up", "down"]).optional(),
    distance: z.number().positive().max(0.5).optional(),
    ease: z.enum(["smooth", "expo"]).default("smooth"),
  })
  .superRefine((move, ctx) => {
    if (move.move === "pan" && !move.direction) {
      ctx.addIssue({ code: "custom", message: "a pan needs a direction (left, right, up or down)", path: ["direction"] });
    }
    if (move.move === "pan" && move.amount !== undefined) {
      ctx.addIssue({ code: "custom", message: "amount applies to push and pull; a pan uses distance", path: ["amount"] });
    }
    if (move.move !== "pan" && (move.direction !== undefined || move.distance !== undefined)) {
      ctx.addIssue({ code: "custom", message: "direction and distance apply to a pan only", path: ["move"] });
    }
  });

/** One directed editorial shot inside a Cinema timeline. */
export const cinemaShotSchema = z.object({
  id: z.string().min(1),
  startCue: cueRefSchema,
  endCue: cueRefSchema.optional(),
  ground: z.string().min(1),
  camera: z.array(cinemaCameraMoveSchema).default([]),
  flashOnCut: z.boolean().default(false),
  params: z.record(z.string(), z.unknown()).default({}),
});

/** Physical contact or motion beat inside a shot, bound to a cue. */
export const cinemaContactCueSchema = z.object({
  id: z.string().min(1),
  shotId: z.string().min(1),
  cue: cueRefSchema,
  description: z.string().default(""),
});

/** Legacy synthesized audio cue kinds removed from Cinema; older manifests carrying them drop those cues in memory with a notice. */
const LEGACY_SYNTH_CUE_KINDS: ReadonlySet<string> = new Set([
  "clack",
  "swish",
  "sub",
  "bell",
  "arpeggio",
  "paperFeed",
  "latchChime",
]);

/**
 * Cue-bound recorded foley sound effect. Plays a recorded library item marked `foley` that carries `role`
 * (for example latch, click, impact or paper).
 */
const cinemaAudioCueSchema = z.object({
  id: z.string().min(1),
  cue: cueRefSchema,
  kind: z.literal("foley"),
  role: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "role must be an audio library role"),
  gain: z.number().min(0).max(4).default(1),
  pan: z.number().min(-1).max(1).default(0),
});

/** Timed caption phrase bound to narration cues. */
export const cinemaCaptionSchema = z.object({
  id: z.string().min(1),
  startCue: cueRefSchema,
  endCue: cueRefSchema,
  text: z.string().min(1),
  extendTailSec: z.number().min(0).max(1).default(0.24),
});

/** Typed numeric or factual claim verified between long and reel manifests and recorded in cinema-evidence.json (not drawn by the renderer). */
export const cinemaClaimSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  value: z.string().min(1),
  unit: z.string().optional(),
  shotId: z.string().optional(),
});

/** Beat-grid timing and loudness mastering configuration (legacy synth fields on older manifests are ignored cleanly). */
export const cinemaScoreSchema = z.object({
  bpm: z.number().min(40).max(240).default(128),
  targetLufs: z.number().min(-24).max(-10).default(-16),
  maxTruePeakDbtp: z.number().min(-6).max(-0.5).default(-1.0),
  quantizePauses: z.boolean().default(false),
  pauseGridSubdivision: z.number().int().min(1).max(8).default(2),
});

/**
 * The film's music choice: one hash-locked track from src/dl/audio/library.json (never looped) and who chose it. When a
 * manifest omits it, the default scorer picks a cached library track and the production pipeline writes that choice
 * back into the manifest; when no cached library track fits, the music stem stays silent.
 */
export const cinemaMusicSchema = z.object({
  source: z.literal("library"),
  track: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "track must be an audio library item id"),
  offsetSec: z.number().min(0).default(0),
  gainDb: z.number().min(-12).max(12).default(0),
  chosenBy: z.enum(["author", "default-scorer"]).default("author"),
});

/** Reversible record of "cut on the beat" moves on a Cinema manifest (shots[].startCue and music.offsetSec). */
const cinemaBeatTimingSchema = z.strictObject({
  cuts: z.array(z.strictObject({
    shot: z.string().min(1),
    why: z.enum(["voice", "too-far", "no-beat", "check"]).optional(),
  })),
  changed: z.array(z.strictObject({
    at: z.string().min(1),
    was: z.number().nullable(),
    now: z.number(),
  })),
});

/** Complete versioned Cinema manifest (aideos.cinema/1). */
export const cinemaManifestSchema = z.object({
  schema: z.literal(CINEMA_SCHEMA_VERSION),
  id: z.string().min(1),
  title: z.string().min(1),
  scene: z.string().min(1),
  fps: z.number().int().min(12).max(120).default(30),
  width: z.number().int().min(240).max(3840).default(1080),
  height: z.number().int().min(240).max(3840).default(1920),
  sampleRate: z.number().int().min(16000).max(96000).default(48000),
  tailPadSec: z.number().min(0).max(5).default(0.5),
  palette: z.record(z.string(), colorSpecSchema).default({
    cream: [0.99, 0.939, 0.813],
    orange: [1.0, 0.286, 0.048],
    cobalt: [0.082, 0.228, 0.991],
    ink: [0.052, 0.055, 0.068],
    slate: [0.38, 0.389, 0.398],
    gold: [1.0, 0.703, 0.16],
    silver: [0.65, 0.71, 0.78],
  }),
  shots: z.array(cinemaShotSchema).min(1),
  contacts: z.array(cinemaContactCueSchema).default([]),
  audioCues: z.array(cinemaAudioCueSchema).default([]),
  captions: z.array(cinemaCaptionSchema).default([]),
  claims: z.array(cinemaClaimSchema).default([]),
  music: cinemaMusicSchema.optional(),
  darkroom: z
    .enum(DARKROOM_MANIFEST_VALUES)
    .optional()
    .describe("Darkroom finishing preset applied in preview and export (clean, 35mm-warm, watercolor-paper, noir-grain, chalk-board), or \"none\" to turn off a channel default."),
  score: cinemaScoreSchema.prefault({}),
  beatTiming: cinemaBeatTimingSchema.optional().describe("Written by cut on the beat so moved shot cuts and music offset can be undone."),
});

export type ColorSpec = z.infer<typeof colorSpecSchema>;
export type CueRef = z.infer<typeof cueRefSchema>;
export type CinemaCameraMove = z.infer<typeof cinemaCameraMoveSchema>;
export type CinemaShotManifest = z.infer<typeof cinemaShotSchema>;
export type CinemaMusic = z.infer<typeof cinemaMusicSchema>;
export type CinemaContactCue = z.infer<typeof cinemaContactCueSchema>;
export type CinemaAudioCue = z.infer<typeof cinemaAudioCueSchema>;
export type CinemaCaptionPhrase = z.infer<typeof cinemaCaptionSchema>;
export type CinemaClaim = z.infer<typeof cinemaClaimSchema>;
export type CinemaBeatTiming = z.infer<typeof cinemaBeatTimingSchema>;
export type CinemaManifest = z.infer<typeof cinemaManifestSchema>;

// Drops legacy synthesized audio cues in memory with plain notices so older Cinema manifests still open, play, and export without modifying the file on disk.
function stripLegacySynthCues(raw: unknown): { cleaned: unknown; notices: string[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { cleaned: raw, notices: [] };
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.audioCues)) return { cleaned: raw, notices: [] };
  const filmId = typeof obj.id === "string" && obj.id ? obj.id : "cinema manifest";
  const kept: unknown[] = [];
  const notices: string[] = [];
  for (const entry of obj.audioCues) {
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const kind = (entry as Record<string, unknown>).kind;
      if (typeof kind === "string" && LEGACY_SYNTH_CUE_KINDS.has(kind)) {
        const cueId = typeof (entry as Record<string, unknown>).id === "string" ? (entry as Record<string, unknown>).id : "unnamed";
        notices.push(
          `Dropped legacy synthesized audio cue "${cueId}" (kind "${kind}") in "${filmId}": synthesized cues were removed; use a recorded "foley" cue instead.`,
        );
        continue;
      }
    }
    kept.push(entry);
  }
  if (notices.length === 0) return { cleaned: raw, notices };
  return { cleaned: { ...obj, audioCues: kept }, notices };
}

// Strips retired beatTiming.cuts[].offMs from older Cinema manifests so they still open and undo cleanly.
function stripLegacyCinemaBeatTiming(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  const bt = obj.beatTiming;
  if (!bt || typeof bt !== "object" || Array.isArray(bt)) return raw;
  const btObj = bt as Record<string, unknown>;
  if (!Array.isArray(btObj.cuts)) return raw;
  let changed = false;
  const cuts = btObj.cuts.map((cut) => {
    if (!cut || typeof cut !== "object" || Array.isArray(cut) || !("offMs" in cut)) return cut;
    changed = true;
    const { offMs: _dropped, ...rest } = cut as Record<string, unknown>;
    return rest;
  });
  return changed ? { ...obj, beatTiming: { ...btObj, cuts } } : raw;
}

// Parses and validates a raw Cinema manifest object, dropping legacy synth cues with a plain notice and enforcing unique shot IDs and valid references.
export function parseCinemaManifest(raw: unknown, options?: { onNotice?: (notice: string) => void }): CinemaManifest {
  const { cleaned, notices } = stripLegacySynthCues(stripLegacyCinemaBeatTiming(raw));
  for (const notice of notices) {
    if (options?.onNotice) options.onNotice(notice);
    else console.warn(notice);
  }
  const parsed = cinemaManifestSchema.parse(cleaned);
  const shotIds = new Set<string>();
  for (const shot of parsed.shots) {
    if (shotIds.has(shot.id)) {
      throw new Error(`Duplicate shot id "${shot.id}" in Cinema manifest "${parsed.id}".`);
    }
    shotIds.add(shot.id);
  }
  for (const contact of parsed.contacts) {
    if (!shotIds.has(contact.shotId)) {
      throw new Error(`Contact cue "${contact.id}" references unknown shot "${contact.shotId}".`);
    }
  }
  return parsed;
}

// Converts a hex string or normalized RGB tuple into a [r, g, b] tuple in [0, 1].
export function colorSpecToRgb(spec: ColorSpec | readonly [number, number, number]): [number, number, number] {
  if (Array.isArray(spec)) {
    return [spec[0], spec[1], spec[2]];
  }
  const hex = (spec as string).slice(1);
  return [
    parseInt(hex.slice(0, 2), 16) / 255,
    parseInt(hex.slice(2, 4), 16) / 255,
    parseInt(hex.slice(4, 6), 16) / 255,
  ];
}

// Resolves a palette key or inline hex color into a normalized [r, g, b] tuple.
export function resolvePaletteColor(
  palette: Record<string, ColorSpec | readonly [number, number, number]>,
  nameOrHex: string,
): [number, number, number] {
  if (/^#[0-9a-fA-F]{6}$/.test(nameOrHex)) {
    return colorSpecToRgb(nameOrHex);
  }
  const found = palette[nameOrHex];
  if (!found) {
    throw new Error(`Unknown palette color "${nameOrHex}". Available: ${Object.keys(palette).join(", ")}`);
  }
  return colorSpecToRgb(found);
}
