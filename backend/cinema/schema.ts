/**
 * File Description: Versioned schema (aideos.cinema/1) for cue-bound, code-first Cinema shot manifests.
 * Inputs and outputs: Raw JSON or object manifests -> validated CinemaManifest data structures.
 * Used by: backend/cinema/cues.ts, backend/cinema/runner.ts, backend/cinema/evidence.ts, backend/cinema/cli.ts.
 */

import { z } from "zod";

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

/** One directed editorial shot inside a Cinema timeline. */
export const cinemaShotSchema = z.object({
  id: z.string().min(1),
  startCue: cueRefSchema,
  endCue: cueRefSchema.optional(),
  ground: z.string().min(1),
  cameraIntent: z.string().min(1).default("standard"),
  subject: z.string().min(1).default(""),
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

/** Cue-bound tactile sound effect or musical accent. */
export const cinemaAudioCueSchema = z.object({
  id: z.string().min(1),
  cue: cueRefSchema,
  kind: z.enum(["clack", "swish", "sub", "bell", "arpeggio", "paperFeed", "latchChime"]),
  gain: z.number().min(0).max(4).default(1),
  pan: z.number().min(-1).max(1).default(0),
  durationSec: z.number().positive().optional(),
  midi: z.number().int().min(12).max(120).optional(),
  direction: z.union([z.literal(1), z.literal(-1)]).optional(),
});

/** Timed caption phrase bound to narration cues. */
export const cinemaCaptionSchema = z.object({
  id: z.string().min(1),
  startCue: cueRefSchema,
  endCue: cueRefSchema,
  text: z.string().min(1),
  extendTailSec: z.number().min(0).max(1).default(0.24),
});

/** Typed numeric or factual claim displayed on screen. */
export const cinemaClaimSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  value: z.string().min(1),
  unit: z.string().optional(),
  shotId: z.string().optional(),
});

/** Musical score and loudness mastering configuration. */
export const cinemaScoreSchema = z.object({
  bpm: z.number().min(40).max(240).default(128),
  seed: z.number().int().default(576),
  chords: z
    .array(z.array(z.number().int().min(12).max(120)).min(4))
    .min(1)
    .default([
      [38, 57, 60, 64, 65, 69],
      [34, 53, 57, 60, 62, 65],
      [41, 57, 60, 64, 67, 72],
      [36, 55, 58, 62, 64, 67],
    ]),
  dropBars: z.array(z.number().int().min(0)).optional(),
  thinBars: z.array(z.number().int().min(0)).optional(),
  targetLufs: z.number().min(-24).max(-10).default(-16),
  maxTruePeakDbtp: z.number().min(-6).max(-0.5).default(-1.0),
  autoCutSwish: z.boolean().default(true),
  quantizePauses: z.boolean().default(false),
  pauseGridSubdivision: z.number().int().min(1).max(8).default(2),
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
  score: cinemaScoreSchema.default({
    bpm: 128,
    seed: 576,
    chords: [
      [38, 57, 60, 64, 65, 69],
      [34, 53, 57, 60, 62, 65],
      [41, 57, 60, 64, 67, 72],
      [36, 55, 58, 62, 64, 67],
    ],
    targetLufs: -16,
    maxTruePeakDbtp: -1.0,
    autoCutSwish: true,
    quantizePauses: false,
    pauseGridSubdivision: 2,
  }),
});

export type RgbTuple = z.infer<typeof rgbTupleSchema>;
export type ColorSpec = z.infer<typeof colorSpecSchema>;
export type CueRef = z.infer<typeof cueRefSchema>;
export type CinemaShotManifest = z.infer<typeof cinemaShotSchema>;
export type CinemaContactCue = z.infer<typeof cinemaContactCueSchema>;
export type CinemaAudioCue = z.infer<typeof cinemaAudioCueSchema>;
export type CinemaCaptionPhrase = z.infer<typeof cinemaCaptionSchema>;
export type CinemaClaim = z.infer<typeof cinemaClaimSchema>;
export type CinemaScoreConfig = z.infer<typeof cinemaScoreSchema>;
export type CinemaManifest = z.infer<typeof cinemaManifestSchema>;

// Parses and validates a raw Cinema manifest object, enforcing unique shot IDs and valid references.
export function parseCinemaManifest(raw: unknown): CinemaManifest {
  const parsed = cinemaManifestSchema.parse(raw);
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
