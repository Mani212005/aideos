/**
 * File Description: Shared motion and effect vocabulary for designs, saved films and native frames.
 * Inputs and outputs: JSON values -> bounded effects and tracks in film frames.
 * Used by: src/dl/schema.ts, backend/designSpec/spec.ts and backend/renderIr/schema.ts.
 */
import { z } from "zod";
import { filmDirection, type FilmDirection, type ProductionControls } from "./productionControls";

/** Cinema renders its manifest with a separate camera and compositor. */
export function canvasEffectProblem(film: {
  direction?: FilmDirection; production?: ProductionControls; cinema?: { manifest?: unknown; reelManifest?: unknown };
}, effects: unknown, roll: boolean): string | undefined {
  if (filmDirection(film) !== "cinema" && !film.cinema?.manifest && !film.cinema?.reelManifest) return;
  if (effects || roll) return "Cinema draws its own manifest. Use canvas direction for stage effects, camera cuts and camera roll.";
}

/** Largest frame index or count a document may carry (about 10 days at 30 fps), so integers stay exact. */
export const MAX_FRAME = 26_000_000;
/** Colours are `#RRGGBB` or `#RRGGBBAA`, never named or functional notation. */
const COLOR_PATTERN = "^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$";

export const frame = z.number().int().min(0).max(MAX_FRAME);
export const color = z.string().regex(new RegExp(COLOR_PATTERN));

/** Easing applied to the segment that starts at a keyframe; `spline` is the monotone cubic through neighbouring keyframes. */
const EASES = ["linear", "hold", "expoIn", "expoOut", "expoInOut", "spline"] as const;
const easeSchema = z.enum(EASES);

/** One keyframe: the value at a frame, plus the easing of the segment that follows it. */
export const keyframeSchema = z.strictObject({
  frame,
  value: z.number(),
  ease: easeSchema.optional(),
});

/** A shaped glyph, indexed in the renderer's laid-out paint order, with its own tracks. */
export const glyphTrackSchema = z.strictObject({
  glyph: frame,
  property: z.enum(["x", "y", "scale", "rotation", "opacity"]),
  keyframes: z.array(keyframeSchema).min(1),
});

const fraction = z.number().min(0).max(1);

/** Centre and size are fractions of the frame and its shorter side. Track times are absolute film frames. */
const title = z.strictObject({
  text: z.string().trim().min(1).max(300),
  fromFrame: frame, toFrame: frame,
  x: fraction, y: fraction, size: fraction.gt(0), color,
  glyphTracks: z.array(glyphTrackSchema).min(1),
}).superRefine((t, ctx) => {
  if (t.toFrame <= t.fromFrame) {
    ctx.addIssue({ code: "custom", path: ["toFrame"], message: "a title must end after it starts" });
  }
  t.glyphTracks.forEach((track, trackIndex) => {
    const keys = track.keyframes;
    keys.forEach((kf, keyIndex) => {
      const keyPath = ["glyphTracks", trackIndex, "keyframes", keyIndex];
      if (keyIndex > 0 && kf.frame <= keys[keyIndex - 1].frame) {
        ctx.addIssue({ code: "custom", path: [...keyPath, "frame"], message: "keyframe frames must strictly increase" });
      }
      if (kf.frame < t.fromFrame || kf.frame > t.toFrame) {
        ctx.addIssue({
          code: "custom",
          path: [...keyPath, "frame"],
          message: `keyframe frame ${kf.frame} must lie inside the title's time [${t.fromFrame}, ${t.toFrame}]`,
        });
      }
      if (keyIndex < keys.length - 1 && kf.ease === undefined) {
        ctx.addIssue({
          code: "custom",
          path: [...keyPath, "ease"],
          message: "every keyframe except the last must set an ease",
        });
      }
      if (keyIndex === keys.length - 1 && kf.ease !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: [...keyPath, "ease"],
          message: "the last keyframe must not set an ease",
        });
      }
    });
  });
});

export const stageEffectsSchema = z.strictObject({
  shutter: z.strictObject({ samples: z.number().int().min(2).max(16), angle: z.number().gt(0).max(360) }).optional(),
  transition: z.strictObject({
    kind: z.enum(["fade", "wipe"]), direction: z.enum(["in", "out"]),
    startFrame: frame, durationFrames: z.number().int().min(1).max(MAX_FRAME), color,
  }).optional(),
  particles: z.array(z.strictObject({
    seed: z.number().int().min(0).max(4294967295), count: z.number().int().min(1).max(1000),
    startFrame: frame, lifetimeFrames: z.number().int().min(1).max(MAX_FRAME),
    x: z.number().min(-1000000).max(1000000), y: z.number().min(-1000000).max(1000000),
    velocityX: z.number().min(-10000).max(10000), velocityY: z.number().min(-10000).max(10000),
    spread: z.number().min(0).max(10000), gravity: z.number().min(-10000).max(10000),
    radius: z.number().gt(0).max(1000), color,
  })).max(16).optional(),
  titles: z.array(title).max(128).optional(),
});

/** Older render documents can only cover the stage. */
export const filmEffectsSchema = stageEffectsSchema.extend({
  transition: stageEffectsSchema.shape.transition.unwrap().extend({ coverTitles: z.boolean().optional() }).optional(),
});
