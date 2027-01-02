/**
 * File Description: Schema and type definitions for the committed aideos.audio-library/1 manifest.
 * Inputs and outputs: Raw JSON or manifest data -> validated AudioLibrary data structure.
 * Used by: backend/audioLibrary/library.ts, backend/audioLibrary/musicProfile.ts, backend/defaultSoundtrack.ts, backend/musicSelector.ts, backend/designCheck/types.ts, scripts/release.ts.
 */

import { z } from "zod";

export const AUDIO_LIBRARY_SCHEMA_ID = "aideos.audio-library/1" as const;

export const audioLicenceSchema = z.object({
  id: z.string(),
  url: z.string().url(),
  attribution: z.string().nullable(),
  checkedAt: z.string(),
  // The licence wording quoted from the source on checkedAt, kept with the item so its terms can be read without the site.
  text: z.string().optional(),
});

export const audioLoudnessSchema = z.object({
  integratedLufs: z.number(),
  truePeakDb: z.number(),
  lra: z.number(),
  // Recorded effects only. Loudest 50 ms stereo RMS above 150 Hz (dBFS), measured by `aideos audio profile` so short foley hits normalize to one common loudness.
  maxRms50Db: z.number().optional(),
});

// One loudness rise of a music bed: it starts at startSec, peaks at endSec and gains riseDb in between (source time, seconds).
export const musicSwellSchema = z.object({
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  riseDb: z.number().positive(),
});

// How much a music bed competes with narration, measured once by `aideos audio profile` and read by the default scorer.
export const musicProfileSchema = z.object({
  // Share of the bed's energy in the 300 to 3400 Hz speech band, in dB (0 is all of it; lower leaves the voice more room).
  midrangeDb: z.number().max(0),
  swells: z.array(musicSwellSchema),
  // Where the music audibly ends (source time, seconds). Many files carry seconds of silence after it.
  endSec: z.number().positive().optional(),
});

export const audioItemIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

export const audioItemSchema = z.object({
  id: audioItemIdSchema,
  kind: z.enum(["music", "sfx"]),
  title: z.string(),
  artist: z.string(),
  source: z.string(),
  url: z.string().url().nullable(),
  archivePath: z.string().optional(),
  licence: audioLicenceSchema,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().nonnegative(),
  durationSec: z.number().nonnegative(),
  loudness: audioLoudnessSchema,
  roles: z.array(z.string()),
  moods: z.array(z.string()),
  energy: z.number().int().min(1).max(5),
  contentIdRisk: z.enum(["none", "low", "medium", "high"]),
  // Music only. false marks a bed with vocals, which the default scorer avoids; absent means not labelled.
  instrumental: z.boolean().optional(),
  // Music only. Absent means not measured, which the default scorer treats as neutral.
  profile: musicProfileSchema.optional(),
  // Effects only. true marks the sound of a real object or air movement (paper, latch, click, whoosh), set only from the
  // source's own title or an owner listen. Automatic effect choices (Cinema and the canvas default scorer) use only these.
  foley: z.boolean().optional(),
  // Recorded effects only. Where the sound becomes audible (source time, seconds); the mixer plays the file from here, so
  // the effect lands on the change it belongs to. Measured by `aideos audio profile`; absent plays the file from its start.
  onsetSec: z.number().nonnegative().optional(),
  // An item is required unless the manifest says false; only a missing required item fails `aideos audio fetch`.
  required: z.boolean().optional(),
});

export const audioLibrarySchema = z.object({
  schema: z.literal(AUDIO_LIBRARY_SCHEMA_ID),
  version: z.number().int().default(1),
  updatedAt: z.string().optional(),
  items: z.array(audioItemSchema),
});

export type MusicSwell = z.infer<typeof musicSwellSchema>;
export type MusicProfile = z.infer<typeof musicProfileSchema>;
export type AudioItem = z.infer<typeof audioItemSchema>;
export type AudioLibrary = z.infer<typeof audioLibrarySchema>;

// Parses and validates an unknown data structure against the audio library schema.
export function parseAudioLibrary(raw: unknown): AudioLibrary {
  return audioLibrarySchema.parse(raw);
}

/** Longest library effect a score lays by itself, in source seconds (the owner's rule of 2026-12-24 for the canvas scorer and the cinema planner alike). */
const AUTOMATIC_FOLEY_MAX_SEC = 4;

/** The effects a score may lay by itself, by id: recorded foley only (paper, latch, click, soft whoosh), never synthesized or tech sounds, with no credit line, and short (owner, 2026-12-24). */
export function automaticFoley(items: readonly AudioItem[]): AudioItem[] {
  return items
    .filter((item) => item.kind === "sfx" && item.foley === true && item.licence.attribution === null && item.durationSec <= AUTOMATIC_FOLEY_MAX_SEC)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
