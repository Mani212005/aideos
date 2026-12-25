/**
 * File Description: Lens 02 (expressive-2d) runner rendering whiteboard, chalkboard, and sketchbook stick figures, doodles, progressive stroke draw-on, and callouts.
 * Inputs and outputs: Expressive2DSpec -> H.264 MP4 (optionally finished through Darkroom) and LensRenderResult.
 * Used by: backend/cinema/lenses/registry.ts and backend/cinema/lenses/lenses.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { smoothstep } from "../../craft/math3d";
import { applyDarkroomPass } from "../../darkroom";
import { heldFrameIndex, streamRgbaFramesToMp4 } from "../ffmpegPipe";
import type { LensAdapter, LensAvailability, LensRenderRequest, LensRenderResult } from "../types";
import { drawStickFigure, StrokeCanvas, type Point2 } from "./kit";

const pointSchema = z.tuple([z.number(), z.number()]);

const expressiveElementSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("stickFigure"),
    x: z.number(),
    y: z.number(),
    scale: z.number().positive().default(1.0),
    pose: z.enum(["idle", "wave", "point-right", "point-left", "think", "celebrate"]).default("wave"),
    expression: z.enum(["neutral", "happy", "surprised", "thinking"]).default("happy"),
    prop: z.enum(["none", "lightbulb", "question", "check", "cross"]).default("none"),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#f59e0b"),
    strokeWidth: z.number().positive().default(7),
    startSec: z.number().min(0).default(0),
    durationSec: z.number().positive().default(0.8),
  }),
  z.object({
    kind: z.literal("polyline"),
    points: z.array(pointSchema).min(2),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    strokeWidth: z.number().positive().default(6),
    startSec: z.number().min(0).default(0),
    durationSec: z.number().positive().default(0.7),
  }),
  z.object({
    kind: z.literal("circle"),
    cx: z.number(),
    cy: z.number(),
    radius: z.number().positive(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    strokeWidth: z.number().positive().default(6),
    startSec: z.number().min(0).default(0),
    durationSec: z.number().positive().default(0.6),
  }),
  z.object({
    kind: z.literal("box"),
    cx: z.number(),
    cy: z.number(),
    w: z.number().positive(),
    h: z.number().positive(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    strokeWidth: z.number().positive().default(6),
    startSec: z.number().min(0).default(0),
    durationSec: z.number().positive().default(0.6),
  }),
  z.object({
    kind: z.literal("arrow"),
    from: pointSchema,
    to: pointSchema,
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    strokeWidth: z.number().positive().default(6),
    startSec: z.number().min(0).default(0),
    durationSec: z.number().positive().default(0.55),
  }),
  z.object({
    kind: z.literal("label"),
    text: z.string().min(1),
    x: z.number(),
    y: z.number(),
    height: z.number().positive().default(46),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    strokeWidth: z.number().positive().default(5),
    startSec: z.number().min(0).default(0),
    durationSec: z.number().positive().default(0.75),
  }),
]);

const expressive2DStyles = z.enum(["whiteboard", "chalkboard", "sketchbook"]);

/** Validated specification for one Lens 02 (expressive-2d) shot. */
export const expressive2DSpecSchema = z.object({
  id: z.string().min(1).default("expressive-2d-shot"),
  width: z.number().int().positive().default(1080),
  height: z.number().int().positive().default(1920),
  fps: z.number().int().positive().default(30),
  durationSec: z.number().positive().default(3.0),
  style: expressive2DStyles.default("whiteboard"),
  background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  cadence: z.enum(["smooth", "on-2s", "on-3s"]).default("on-2s"),
  boilAmp: z.number().min(0).max(8).default(2.0),
  elements: z.array(expressiveElementSchema).min(1),
});

/** TypeScript type for a Lens 02 (expressive-2d) shot specification. */
export type Expressive2DSpec = z.input<typeof expressive2DSpecSchema>;

const LENS_DIR = __dirname;

// Checks availability of Lens 02 (always available via pure-TS stroke renderer + FFmpeg).
async function checkExpressive2DAvailability(): Promise<LensAvailability> {
  return {
    available: true,
    reason: "Built-in pure-TS Expressive 2D stroke & stick-figure renderer with FFmpeg encoding.",
  };
}

// Returns the default primary ink/chalk color for a given surface style.
function defaultInkForStyle(style: "whiteboard" | "chalkboard" | "sketchbook"): string {
  if (style === "chalkboard") return "#f4f6f0";
  if (style === "sketchbook") return "#1e1b18";
  return "#1a202c";
}

// Renders an Expressive 2D shot with progressive stroke draw-on and held-frame line boil into an H.264 MP4.
async function renderExpressive2D(request: LensRenderRequest<Expressive2DSpec>): Promise<LensRenderResult> {
  const parsed = expressive2DSpecSchema.parse(request.spec);
  fs.mkdirSync(request.outDir, { recursive: true });

  const frameCount = Math.max(1, Math.round(parsed.durationSec * parsed.fps));
  const rawName = request.darkroomPreset ? `${parsed.id}-raw.mp4` : (request.mp4Name ?? `${parsed.id}.mp4`);
  const rawMp4 = path.join(request.outDir, rawName);
  const defaultInk = defaultInkForStyle(parsed.style);

  const streamMetrics = await streamRgbaFramesToMp4({
    width: parsed.width,
    height: parsed.height,
    fps: parsed.fps,
    frameCount,
    outputMp4: rawMp4,
    audioPath: request.audioPath,
    renderFrame: (frameIndex, rgba) => {
      const timeSec = frameIndex / parsed.fps;
      const boilStep = heldFrameIndex(frameIndex, parsed.cadence);
      const canvas = new StrokeCanvas(parsed.width, parsed.height, rgba, parsed.style);
      canvas.fillSurface(parsed.background);

      parsed.elements.forEach((el, idx) => {
        const progress = smoothstep((timeSec - el.startSec) / Math.max(0.05, el.durationSec));
        if (progress <= 0.001) return;
        const color = el.color ?? defaultInk;
        const seed = (idx + 1) * 19;

        if (el.kind === "stickFigure") {
          drawStickFigure(
            canvas,
            {
              x: el.x,
              y: el.y,
              scale: el.scale,
              pose: el.pose,
              expression: el.expression,
              prop: el.prop,
              color,
              accentColor: el.accentColor,
              strokeWidth: el.strokeWidth,
            },
            { progress, timeSec, boilStep, boilAmp: parsed.boilAmp, seed },
          );
        } else if (el.kind === "polyline") {
          const pts: Point2[] = el.points.map(([x, y]) => [x, y] as const);
          canvas.drawPolyline(pts, { color, width: el.strokeWidth, progress, boilStep, boilAmp: parsed.boilAmp, seed });
        } else if (el.kind === "circle") {
          canvas.drawCircle(el.cx, el.cy, el.radius, { color, width: el.strokeWidth, progress, boilStep, boilAmp: parsed.boilAmp, seed });
        } else if (el.kind === "box") {
          canvas.drawBox(el.cx, el.cy, el.w, el.h, { color, width: el.strokeWidth, progress, boilStep, boilAmp: parsed.boilAmp, seed });
        } else if (el.kind === "arrow") {
          canvas.drawArrow(el.from, el.to, { color, width: el.strokeWidth, progress, boilStep, boilAmp: parsed.boilAmp, seed });
        } else if (el.kind === "label") {
          canvas.drawLabel(el.text, el.x, el.y, el.height, { color, width: el.strokeWidth, progress, boilStep, boilAmp: parsed.boilAmp, seed });
        }
      });
    },
  });

  let finalMp4 = rawMp4;
  if (request.darkroomPreset) {
    const outPath = path.join(request.outDir, request.mp4Name ?? `${parsed.id}.mp4`);
    const graded = await applyDarkroomPass({
      inputMp4: rawMp4,
      outputMp4: outPath,
      preset: request.darkroomPreset,
    });
    finalMp4 = graded.outputMp4;
  }

  return {
    lensId: "expressive-2d",
    mp4Path: finalMp4,
    width: parsed.width,
    height: parsed.height,
    fps: parsed.fps,
    frameCount,
    durationSec: frameCount / parsed.fps,
    darkroomPreset: request.darkroomPreset ?? null,
    metrics: {
      style: parsed.style,
      cadence: parsed.cadence,
      elementCount: parsed.elements.length,
      nonBlankFrames: streamMetrics.nonBlankFrames,
      meanFrameDelta: streamMetrics.meanFrameDelta,
      maxFrameDelta: streamMetrics.maxFrameDelta,
    },
  };
}

/** Lens 02 adapter: Stick Figures / Whiteboard / Chalkboard / Sketchbook Doodles with on-2s/on-3s boil. */
export const expressive2DLens: LensAdapter<Expressive2DSpec> = {
  descriptor: {
    id: "expressive-2d",
    lensNumber: 2,
    card: {
      id: "look/hand-drawn", name: "Hand-drawn board",
      does: "Stick figures and doodles that draw themselves, with a slightly shaky line.",
      goodFor: "lessons, jokes, simple ideas, a teacher at a board, a child's notebook",
      notFor: "realism, luxury or data that must be exact",
      use: "getLens(\"expressive-2d\") in backend/cinema/lenses; not connected to films yet",
      options: expressive2DStyles.options, reach: "none", direction: "cinema",
      limits: "Draws one silent shot at a time, with no narration timing. Handwriting covers plain English letters only.",
    },
    folderPath: LENS_DIR,
    playbookPath: path.join(LENS_DIR, "PLAYBOOK.md"),
    referencesDir: path.join(LENS_DIR, "references"),
    optional: false,
  },
  checkAvailability: checkExpressive2DAvailability,
  render: renderExpressive2D,
};
