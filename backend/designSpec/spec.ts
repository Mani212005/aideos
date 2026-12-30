/**
 * File Description: The design spec - the data a bespoke film design is written as.
 * An agent (or the server-model fallback) designs a film by writing videos/<id>/design/design.json
 * plus the SVG artwork it names. Frames are never written by hand: every clip and camera pose is
 * timed with a cue that names a shot or a spoken phrase, and `aideos design build` resolves the cues
 * against the measured narration, holds the continuity rules and runs the design check before anything ships.
 * A design may also declare generated pictures (the illustrated stage: one plate and a few objects) by prompt,
 * placed like SVG assets and pinned by sha256; every word, number, line and motion stays SVG.
 * Inputs and outputs: TypeScript definitions -> types and schemas for DesignSpec and visual cues.
 * Used by: backend/designSpec/designer.ts, backend/designSpec/compile.ts, backend/designSpec/soundtrack.ts.
 *
 * Cue grammar (a string, or a frame number):
 *   "jupiter"                shot start          "jupiter@0.4"      40% through the shot
 *   "jupiter@end"            shot end            "end"              the film's last frame
 *   'jupiter:"the storm"'    phrase start        'jupiter:"the storm"@end'   phrase end
 *   any of the above + "+12" or "-6"             offset in frames
 */

import { z } from "zod";
import { cutSchema } from "../../src/dl/cameraCuts";
import { filmEffectsSchema } from "../../src/dl/filmEffects";
import { blockSchema } from "../../src/dl/schema";
import { filmDirectionSchema } from "../../src/dl/productionControls";
import { MAX_HOLD_PUSH, MIN_HOLD_PUSH } from "../../src/dl/holdPush";
import { SCENE_SIZE } from "../../src/dl/scene/projection";
import { PICTURE_ASPECTS } from "../pictures/policy";
import { exhibitIdSchema, STAGE_OBJECT_MOTION_PROPERTIES, STAGE_OBJECT_SHAPES } from "../../src/dl/scene/schema";

/** File the build writes when a spec has no background: the plain canvas colour. */
export const DEFAULT_BACKGROUND_FILE = "visuals/canvas.svg";

/** Message returned when an old character design spec is opened. */
const REMOVED_CHARACTER_DESIGN_MESSAGE =
  "characters were removed from aideos; aideos.design/2 character designs and performances are no longer supported";

/** Detects removed character fields on a raw design.json value before structural schema parsing. */
export function removedCharacterDesignError(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.schema === "aideos.design/2") return REMOVED_CHARACTER_DESIGN_MESSAGE;
  if (Array.isArray(obj.performances) && obj.performances.length > 0) return REMOVED_CHARACTER_DESIGN_MESSAGE;
  if (
    Array.isArray(obj.assets) &&
    obj.assets.some((a) => typeof a === "object" && a !== null && ("character" in a || (a as Record<string, unknown>).kind === "character"))
  ) {
    return REMOVED_CHARACTER_DESIGN_MESSAGE;
  }
  return null;
}

const vec2 = z.tuple([z.number(), z.number()]);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "an accent is a #rrggbb colour");
const cue = z.union([z.string().min(1).max(120), z.number().int().min(0)]);

/** One piece of artwork placed on the stage. */
export const specAssetSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "asset ids are lowercase letters, digits and dashes"),
  /** Path inside the film's package, e.g. "visuals/probe.svg". */
  file: z.string().regex(/^visuals\/[a-z0-9-]+\.svg$/, 'artwork lives at "visuals/<name>.svg"'),
  /** Refused here: an asset names either SVG artwork (`file`) or a declared picture (`picture`), never both. */
  picture: z.never({ message: "an asset names either a file or a picture, not both" }).optional(),
  /** Where the artwork's centre sits in the 1920 x 1920 scene. */
  position: vec2,
  scale: z.number().positive().max(20).default(1),
  layer: z.number().int().min(0).max(50).optional(),
  plane: z.enum(["background", "foreground"]).optional(),
  rotation: z.number().default(0),
  opacity: z.number().min(0).max(1).default(1),
});

const groundReason = z.string().trim().min(1, "a plain ground needs a written one-line reason").max(200).describe("why the ground has no texture; not needed when the owner asked for a plain one");
const pictureId = z.string().regex(/^[a-z0-9-]+$/, "picture ids are lowercase letters, digits and dashes");
const sha256 = z.string().regex(/^[0-9a-f]{64}$/, "a pin is the approved image's sha256 (64 lowercase hex digits)");

/**
 * One generated picture of the illustrated stage (the plate or one object). Its file comes from the picture
 * cache (backend/pictures/cache.ts) by the fingerprint of the film's style paragraph, this prompt, the aspect,
 * the tool and the cut-out; `sha256` pins the approved image so a render is as repeatable as an SVG render.
 */
export const specPictureSchema = z.strictObject({
  id: pictureId,
  /** What the picture shows: no logos, brands, named artists or realistic real people (backend/pictures/policy.ts). */
  prompt: z.string().min(10).max(1200),
  /** The words this picture shows on purpose. Any other text read in it fails the build. */
  words: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  aspect: z.enum(PICTURE_ASPECTS),
  /** How the transparent background is obtained ("none" for the plate); part of the fingerprint. */
  cutout: z.string().min(1).max(80).default("none"),
  /** The approved image's sha256. A build refuses an unpinned or changed picture. */
  sha256: sha256.optional(),
  /**
   * The generator that really made this picture, when it is not the film-wide `pictures.tool` (for example a plate made with
   * Codex in a film whose objects came from Antigravity). Recorded in the picture's record; like the film-wide label it is part
   * of the fingerprint, so a picture that names its own tool is stored under a new fingerprint and added again.
   */
  tool: z.string().min(1).max(80).optional(),
});

/** The film's pictures: one style paragraph pasted into every prompt and one tool label. */
export const specPicturesSchema = z.strictObject({
  style: z.string().min(20).max(1500),
  /** Which generator makes them, e.g. "codex-imagegen"; a label recorded and fingerprinted, never called by aideos. A picture's own `tool` overrides it. */
  tool: z.string().min(1).max(80),
  items: z.array(specPictureSchema).min(1).max(40),
});

/** A declared picture placed on the stage, like an SVG asset; clips move, scale, rotate and fade it by its asset id. */
export const specPictureAssetSchema = z.strictObject({
  id: specAssetSchema.shape.id,
  /** The id of an entry in `pictures.items`. */
  picture: pictureId,
  /** The one beat this picture belongs to: the build shows it from the first frame of that beat to its last. */
  shot: z.string().min(1).optional(),
  ...specAssetSchema.pick({ position: true, scale: true, layer: true, plane: true, rotation: true, opacity: true }).shape,
});

/** A rectangle in an exhibit's own source pixels, measured from the original image's top left. */
export const exhibitRegionSchema = z.strictObject({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

/** A supplied picture and its on-stage treatment during one narrated shot. */
export const specExhibitSchema = z.strictObject({
  id: exhibitIdSchema,
  sha256,
  shot: z.string().min(1),
  position: vec2,
  scale: specPictureAssetSchema.shape.scale,
  layer: z.number().int().min(1).max(48),
  /** Push in so the region of the original lands on the picture's position, between two narration cues of the shot. */
  focus: z.strictObject({ region: exhibitRegionSchema, zoom: z.number().gt(1).max(8), start: cue, end: cue }).optional(),
  /** Boxes drawn over the picture, in the original's own pixels; they follow the picture's zoom. */
  highlights: z.array(exhibitRegionSchema).max(8).default([]),
  /** Where the source credit sits; by default just under the picture. The credit is always shown with the picture. */
  creditPosition: vec2.optional(),
});

export type SpecExhibit = z.infer<typeof specExhibitSchema>;

/** One animation clip, timed by cues instead of frames. */
export const specClipSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  asset: z.string(),
  targets: z.array(z.string().min(1)).min(1),
  property: z.enum(["translateX", "translateY", "scale", "scaleX", "scaleY", "rotate", "opacity", "drawOn"]),
  from: z.number(),
  to: z.number(),
  start: cue,
  end: cue,
  easing: z.enum(["linear", "expoOut", "expoIn", "expoInOut", "hold"]).optional(),
  stagger: z.number().int().min(0).optional(),
  origin: vec2.optional(),
  /** Allow starting from a value the last clip did not leave, for a jump made while hidden. */
  allowJump: z.boolean().optional(),
});

/**
 * One camera pose, timed by a cue. The camera flows from the previous pose to this one, arriving at
 * `at`; repeat a pose to hold it. `easing` shapes that arrival: leave it off so the camera runs
 * smoothly through its poses (a named easing stops at both ends of the move, which reads as a jerk).
 */
export const specCameraSchema = z.object({
  /** Names this pose in build errors; defaults to "camera-<n>" (its position in the list). */
  id: z.string().regex(/^[a-z0-9-]+$/, "camera ids are lowercase letters, digits and dashes").optional(),
  at: cue,
  /** Where the camera looks, in the 1920 x 1920 scene. */
  center: vec2.refine(([x, y]) => x >= 0 && x <= SCENE_SIZE.w && y >= 0 && y <= SCENE_SIZE.h, "the camera looks at a point inside the scene"),
  zoom: z.number().min(0.5).max(4),
  /** Clockwise roll in degrees. */
  rotation: z.number().optional(),
  /** The named look-plan cast object this pose is meant to keep in focus. */
  focus: z.string().regex(/^[a-z0-9-]+$/).optional(),
  easing: z.enum(["linear", "expoOut", "expoIn", "expoInOut", "hold"]).optional(),
});

/** One story act section of background music, timed with cues. */
const specSoundtrackSectionSchema = z.object({
  role: z.enum(["hook", "explain", "tension", "payoff", "outro"]).default("explain"),
  item: z.string().min(1),
  start: cue,
  end: cue,
  offsetSec: z.number().min(0).optional(),
  volume: z.number().min(0).max(2).optional(),
});

/** One sound effect timed to land on an on-screen visual event. */
export const specSoundtrackSfxSchema = z.object({
  item: z.string().min(1),
  at: cue,
  gainDb: z.number().optional(),
  event: z.string().optional(),
  volume: z.number().min(0).max(2).optional(),
});

/** Soundtrack definition in design.json: sections and sound effects. */
export const specSoundtrackSchema = z.object({
  sections: z.array(specSoundtrackSectionSchema).default([]),
  sfx: z.array(specSoundtrackSfxSchema).default([]),
  /** Visual moments that stay without a sound effect on purpose, each with a written reason (docs/EXPORT_GATE.md). */
  quiet: z.array(z.strictObject({ at: cue, why: z.string().trim().min(3).max(200) })).optional(),
});

/** One cue-timed motion clip on a 3D stage object. */
const specStage3dMotionSchema = z.strictObject({
  property: z.enum(STAGE_OBJECT_MOTION_PROPERTIES),
  from: z.number(),
  to: z.number(),
  start: cue,
  end: cue,
  easing: z.enum(["linear", "expoOut", "expoIn", "expoInOut", "hold"]).optional(),
});

/** One simple real 3D object placed on the 3D stage. */
const specStage3dObjectSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/, "stage3d object ids are lowercase letters, digits and dashes"),
  shape: z.enum(STAGE_OBJECT_SHAPES),
  /** Size in scene units: one number (all shapes), [diameter, height] (cylinder/cone), [diameter, tube] (torus), or [width, height, depth] (box). */
  size: z.union([
    z.number().positive().max(1920),
    z.tuple([z.number().positive().max(1920), z.number().positive().max(1920)]),
    z.tuple([z.number().positive().max(1920), z.number().positive().max(1920), z.number().positive().max(1920)]),
  ]),
  color: hex,
  /** Centre in the 1920 x 1920 scene (`[x, y]` or `[x, y, z]`; z defaults to 0). */
  position: z.union([vec2, z.tuple([z.number(), z.number(), z.number()])]),
  /** Starting Euler rotation in degrees `[rx, ry, rz]`. */
  rotation: z.tuple([z.number(), z.number(), z.number()]).optional(),
  motion: z.array(specStage3dMotionSchema).max(40).optional(),
});

/** Optional 3D stage: simple real 3D objects rendered with the cel, dots or lit look. */
const specStage3dSchema = z.strictObject({
  look: z.enum(["cel", "dots", "lit"]).default("cel"),
  objects: z.array(specStage3dObjectSchema).min(1).max(24),
});

/** The design of a film drawn in SVG and pictures. */
export const designSpecSchema = z.object({
  brief: z.object({
    concept: z.string().min(1).max(600),
    throughLine: z.string().max(300).optional(),
    motifs: z.array(z.string().max(80)).max(12).optional(),
  }),
  /** The film's one accent colour; everything else uses the locked palette. */
  accent: hex.optional(),
  /** Opts the film into `cinema` shot-directed mode instead of the default `canvas` continuous-stage mode. */
  direction: filmDirectionSchema.optional(),
  effects: filmEffectsSchema.optional(),
  cuts: z.array(cutSchema.extend({ at: cue })).min(1).max(1500).optional(),
  /**
   * Full-bleed backdrop, the film's own textured ground: SVG artwork, or the illustrated stage's generated plate (a declared
   * picture, with either an authored scale or `fit: "cover"` for both formats), or `{ "plain": "<one-line reason>" }`
   * to keep the plain canvas colour on purpose. Omitted, the build writes the
   * plain canvas, which the delivery gate refuses to render.
   */
  background: z.union([
    z.object({ file: specAssetSchema.shape.file, scale: z.number().positive().default(4.8), why: groundReason.optional() }),
    z.strictObject({ picture: pictureId, scale: z.number().positive().default(1), why: groundReason.optional() }),
    z.strictObject({ picture: pictureId, fit: z.literal("cover"), why: groundReason.optional() }),
    z.strictObject({ plain: groundReason }),
  ]).optional(),
  assets: z.array(z.union([specPictureAssetSchema, specAssetSchema])).max(40),
  /** Optional 3D stage placing simple real objects under the cel, dots or lit look. */
  stage3d: specStage3dSchema.optional(),
  /** The illustrated stage's generated pictures. Omit for an SVG-only film. */
  pictures: specPicturesSchema.optional(),
  exhibits: z.array(specExhibitSchema).max(12).optional(),
  clips: z.array(specClipSchema).max(1500),
  /** Optional camera poses in time order (at least two). Omit for a fixed, centred camera. */
  camera: z.array(specCameraSchema).min(2).max(60).optional(),
  /** Opt-in slow camera push-in over every hold (1% to 3% extra zoom, never past the camera caps). Omit for none. Needs `camera`. */
  holdPush: z.number().min(MIN_HOLD_PUSH).max(MAX_HOLD_PUSH).optional(),
  /** Optional per-shot overrides of the on-screen blocks drawn over the scene. */
  shots: z
    .record(
      z.string(),
      z.object({
        transition: z.never().optional(),
        blocks: z.array(blockSchema).max(4),
        /**
         * Defaults to "frame" for text cards, "none" for no blocks, and the shot's own stage when a chart remains.
         * "inset" puts one device in the format's fixed inset region (`getInsetRegion`) with the scene still in view;
         * the design check fails any scene art visible inside that region while the shot plays.
         */
        stage: z.enum(["frame", "anchor", "none", "inset"]).optional(),
      }),
    )
    .optional(),
  /** Optional soundtrack block choosing music sections and visual sound effects. */
  soundtrack: specSoundtrackSchema.optional(),
  /** Written by earlier versions; still read so that old design.json files open. */
  schema: z.literal("aideos.design/1").optional(),
  renderer: z.literal("svg").optional(),
});

export type DesignSpec = z.infer<typeof designSpecSchema>;
export type SpecClip = z.infer<typeof specClipSchema>;
export type SpecCamera = z.infer<typeof specCameraSchema>;
export type SpecSoundtrackSection = z.infer<typeof specSoundtrackSectionSchema>;
export type SpecSoundtrackSfx = z.infer<typeof specSoundtrackSfxSchema>;
export type SpecSoundtrack = z.infer<typeof specSoundtrackSchema>;
export type SpecPictures = z.infer<typeof specPicturesSchema>;
export type SpecPictureAsset = z.infer<typeof specPictureAssetSchema>;
export type SpecStage3d = z.infer<typeof specStage3dSchema>;
