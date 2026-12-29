/**
 * File Description: Generic Layer & Clip Schema for Aideos (Phase L-1).
 * Implements OpenShot-grade generic layer architecture:
 * - Layer: User-created tracks with unique stored integer z-order (number).
 * - Clip: Universal timeline element with stored position, start (in), end (out), and derived duration.
 * - Discriminated clip payloads: 'animation' | 'video' | 'audio' | 'text' | 'subtitle' | 'image'.
 * Inputs and outputs: raw layer/clip objects -> Zod validated Layer, Clip, and LayeredFilm data structures.
 * Used by: src/dl/convertFilm.ts, backend/timeline/layer_manager.ts, editor/src/state/useLayeredTimeline.ts.
 */

import { z } from "zod";
import {
  captionPlacementByFormatSchema,
  captionSizeSchema,
  normalizedBoxSchema,
  nodeSchema,
  edgeSchema,
  themeSchema,
  blockSchema,
  dropLegacyBlocks,
  stageSchema,
  lookSchema,
  moveSchema,
  cameraAngleSchema,
  textPayloadSchema,
  imagePayloadSchema,
  subtitlePayloadSchema,
  metaphorSchema,
  timelineLayerSchema,
} from "./schema";
import type { ImagePayload, SubtitlePayload } from "./schema";

export { textPayloadSchema, imagePayloadSchema, subtitlePayloadSchema };
export type { ImagePayload, SubtitlePayload };

/** A user-created track. Pure ordering and display state: the film schema's timeline lane, defined once there. */
export const layerSchema = timelineLayerSchema;

export type Layer = z.infer<typeof layerSchema>;

/** Animation Clip Payload (procedural spatial beats and vector devices) */
export const animationPayloadSchema = z.preprocess(dropLegacyBlocks, z.object({
  shotId: z.string().regex(/^[a-z0-9-]+$/),
  captionPlacement: captionPlacementByFormatSchema.optional(),
  ch: z.string().min(1).max(30).optional(),
  stage: stageSchema,
  look: lookSchema,
  move: moveSchema.default("pan"),
  cameraAngle: cameraAngleSchema.optional(),
  drift: z.boolean().default(false),
  zoom: z.number().min(0.4).max(2.5).default(1),
  speed: z.number().min(0.25).max(4).default(1).optional(),
  scriptText: z.string().optional(),
  visualDirection: z.string().optional(),
  metaphor: metaphorSchema.optional(),
  blocks: z.array(blockSchema).max(12).default([]),
}));

/** Video Footage Clip Payload */
export const videoPayloadSchema = z.object({
  src: z.string().min(1),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  fit: z.enum(["cover", "contain"]).optional(),
  crop: normalizedBoxSchema.optional(),
  frame: normalizedBoxSchema.optional(),
  fps: z.number().positive().optional(),
  speed: z.number().min(0.25).max(4).default(1).optional(),
});

/** Audio Clip Payload */
export const audioPayloadSchema = z.object({
  src: z.string().min(1),
  channel: z.enum(["voiceover", "music", "sfx", "external"]).default("voiceover"),
  duckUnderVoiceover: z.boolean().optional(),
  speed: z.number().min(0.25).max(4).default(1).optional(),
  retimedSrc: z.string().optional(),
  role: z.string().optional(),
  itemId: z.string().optional(),
  event: z.string().optional(),
  crossfadeSec: z.number().min(0).optional(),
  gainDb: z.number().optional(),
});

/** The timeline fields every clip shares, whatever its kind. */
const clipBaseSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  layerId: z.string().min(1),

  /** Timeline placement - STORED, never derived. */
  position: z.number().min(0),
  /** Source range in-point within source material (seconds) */
  start: z.number().min(0).default(0),
  /** Source range out-point within source material (seconds) */
  end: z.number().min(0),
  /**
   * Total length of the underlying source material in seconds, when it is known.
   * Trims clamp against it so a clip can never reference media that does not exist.
   * Synthetic clips (animation, text, subtitle) leave this undefined and trim freely.
   */
  sourceDuration: z.number().positive().optional(),

  /** Cross-reference for split video/audio clip pairs */
  linkedClipId: z.string().nullable().optional(),

  /** Per-clip compositing properties */
  opacity: z.number().min(0).max(1).default(1),
  volume: z.number().min(0).max(2).default(1),
});

/**
 * Generic Universal Clip Schema. `kind` picks the one payload schema the clip is checked against:
 * a plain union tried each payload in turn, so an audio payload passed as video (stripping its
 * channel) and an image payload as video (stripping its placement), and a payload of the wrong kind passed.
 */
export const clipSchema = z.discriminatedUnion("kind", [
  clipBaseSchema.extend({ kind: z.literal("animation"), payload: animationPayloadSchema }),
  clipBaseSchema.extend({ kind: z.literal("video"), payload: videoPayloadSchema }),
  clipBaseSchema.extend({ kind: z.literal("audio"), payload: audioPayloadSchema }),
  clipBaseSchema.extend({ kind: z.literal("text"), payload: textPayloadSchema }),
  clipBaseSchema.extend({ kind: z.literal("subtitle"), payload: subtitlePayloadSchema }),
  clipBaseSchema.extend({ kind: z.literal("image"), payload: imagePayloadSchema }),
]);

export type Clip = z.infer<typeof clipSchema>;

/** Layered Film Schema */
export const layeredFilmSchema = z.object({
  captionSize: captionSizeSchema.optional(),
  captionPlacement: captionPlacementByFormatSchema.optional(),
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  fps: z.number().int().positive().default(30),
  accent: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default("#FF6B00"),
  theme: themeSchema.optional(),
  canvas: z.object({
    nodes: z.array(nodeSchema).min(1),
    edges: z.array(edgeSchema).default([]),
  }),
  chapters: z.array(z.string()).default([]),
  layers: z.array(layerSchema).min(1),
  clips: z.array(clipSchema),
});

export type LayeredFilm = z.infer<typeof layeredFilmSchema>;
export type AnimationPayload = z.infer<typeof animationPayloadSchema>;
export type AudioPayload = z.infer<typeof audioPayloadSchema>;
/** Lane that holds sound effects. Effects are mixed, not cut, so they may overlap in time. */
export const EFFECTS_LANE_ID = "layer-audio-sfx";

export type VideoPayload = z.infer<typeof videoPayloadSchema>;
