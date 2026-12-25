/**
 * File Description: Lens 04 (painters-desk) runner implementing multi-plane 2.5D parallax, rack focus, paper-cut shadows, brush reveals, and held-frame cadence.
 * Inputs and outputs: PaintersDeskSpec + agent-supplied plates (or optional plateProvider) -> H.264 MP4 and LensRenderResult.
 * Used by: backend/cinema/lenses/registry.ts and backend/cinema/lenses/lenses.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { applyDarkroomPass } from "../../darkroom";
import { streamRgbaFramesToMp4 } from "../ffmpegPipe";
import type { LensAdapter, LensAvailability, LensRenderRequest, LensRenderResult } from "../types";
import {
  compositeParallaxFrame,
  loadPlateImage,
  resolvePlatePath,
  type LoadedParallaxPlate,
  type PlateImage,
} from "./kit";

const plateRevealSchema = z.object({
  kind: z.enum(["brush-left", "brush-right", "ink-bloom", "fade"]),
  startSec: z.number().min(0).default(0),
  durationSec: z.number().positive().default(0.8),
});

const plateShadowSchema = z.object({
  offsetX: z.number().default(12),
  offsetY: z.number().default(16),
  alpha: z.number().min(0).max(1).default(0.32),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#181210"),
});

const plateLayerSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1).optional(),
  frames: z.array(z.string().min(1)).min(1).optional(),
  prompt: z.string().min(1).optional(),
  maskPath: z.string().min(1).optional(),
  z: z.number().min(-2).max(2).default(0),
  opacity: z.number().min(0).max(1).default(1),
  blendMode: z.enum(["normal", "multiply", "screen"]).default("normal"),
  cadence: z.enum(["smooth", "on-2s", "on-3s"]).default("smooth"),
  boilPx: z.number().min(0).max(12).default(0),
  shadow: plateShadowSchema.optional(),
  reveal: plateRevealSchema.optional(),
});

const cameraSchema = z.object({
  zoomStart: z.number().positive().default(1.0),
  zoomEnd: z.number().positive().default(1.08),
  panXStart: z.number().default(-20),
  panXEnd: z.number().default(20),
  panYStart: z.number().default(0),
  panYEnd: z.number().default(0),
  tiltDegStart: z.number().default(0),
  tiltDegEnd: z.number().default(0),
  driftAmp: z.number().min(0).default(4),
  parallaxStrength: z.number().min(0).max(1.5).default(0.55),
  focusZStart: z.number().default(0),
  focusZEnd: z.number().default(0),
  blurStrength: z.number().min(0).max(12).default(3),
}).default({
  zoomStart: 1.0,
  zoomEnd: 1.08,
  panXStart: -20,
  panXEnd: 20,
  panYStart: 0,
  panYEnd: 0,
  tiltDegStart: 0,
  tiltDegEnd: 0,
  driftAmp: 4,
  parallaxStrength: 0.55,
  focusZStart: 0,
  focusZEnd: 0,
  blurStrength: 3,
});

/** Validated specification for one Lens 04 (painters-desk) shot. */
export const paintersDeskSpecSchema = z.object({
  id: z.string().min(1).default("painters-desk-shot"),
  width: z.number().int().positive().default(1080),
  height: z.number().int().positive().default(1920),
  fps: z.number().int().positive().default(30),
  durationSec: z.number().positive().default(3.0),
  background: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#f5efe2"),
  camera: cameraSchema,
  plates: z.array(plateLayerSchema).min(1),
});

/** TypeScript type for a Lens 04 (painters-desk) shot specification. */
export type PaintersDeskSpec = z.input<typeof paintersDeskSpecSchema>;

const LENS_DIR = __dirname;

// Checks availability of Lens 04 (always available via pure-TS compositor + FFmpeg).
async function checkPaintersDeskAvailability(): Promise<LensAvailability> {
  return {
    available: true,
    reason: "Built-in pure-TS 2.5D parallax compositor with FFmpeg plate decoding (agent-handover default).",
  };
}

// Renders a Painter's Desk multi-plane parallax shot into an H.264 MP4 with optional Darkroom finishing.
async function renderPaintersDesk(request: LensRenderRequest<PaintersDeskSpec>): Promise<LensRenderResult> {
  const parsed = paintersDeskSpecSchema.parse(request.spec);
  fs.mkdirSync(request.outDir, { recursive: true });

  const workDir = path.join(request.outDir, ".plates-work");
  fs.mkdirSync(workDir, { recursive: true });

  const loadedPlates: LoadedParallaxPlate[] = [];
  for (const layer of parsed.plates) {
    const frameImages: PlateImage[] = [];
    if (layer.frames && layer.frames.length > 0) {
      for (let i = 0; i < layer.frames.length; i++) {
        const resolved = await resolvePlatePath({
          plateId: `${layer.id}#${i}`,
          filePath: layer.frames[i],
          assetBaseDir: request.assetBaseDir,
          width: parsed.width,
          height: parsed.height,
          workDir,
          plateProvider: request.plateProvider,
        });
        frameImages.push(loadPlateImage(resolved, parsed.width, parsed.height));
      }
    } else {
      const resolved = await resolvePlatePath({
        plateId: layer.id,
        filePath: layer.path,
        prompt: layer.prompt,
        assetBaseDir: request.assetBaseDir,
        width: parsed.width,
        height: parsed.height,
        workDir,
        plateProvider: request.plateProvider,
      });
      frameImages.push(loadPlateImage(resolved, parsed.width, parsed.height));
    }

    let mask: PlateImage | undefined;
    if (layer.maskPath) {
      const maskResolved = await resolvePlatePath({
        plateId: `${layer.id}:mask`,
        filePath: layer.maskPath,
        assetBaseDir: request.assetBaseDir,
        width: parsed.width,
        height: parsed.height,
        workDir,
        plateProvider: request.plateProvider,
      });
      mask = loadPlateImage(maskResolved, parsed.width, parsed.height);
    }

    loadedPlates.push({
      id: layer.id,
      frames: frameImages,
      mask,
      z: layer.z,
      opacity: layer.opacity,
      blendMode: layer.blendMode,
      cadence: layer.cadence,
      boilPx: layer.boilPx,
      shadow: layer.shadow,
      reveal: layer.reveal,
    });
  }

  const frameCount = Math.max(1, Math.round(parsed.durationSec * parsed.fps));
  const rawName = request.darkroomPreset ? `${parsed.id}-raw.mp4` : (request.mp4Name ?? `${parsed.id}.mp4`);
  const rawMp4 = path.join(request.outDir, rawName);
  const blurCache = new Map<string, PlateImage>();

  const streamMetrics = await streamRgbaFramesToMp4({
    width: parsed.width,
    height: parsed.height,
    fps: parsed.fps,
    frameCount,
    outputMp4: rawMp4,
    audioPath: request.audioPath,
    renderFrame: (frameIndex, rgba) => {
      compositeParallaxFrame({
        width: parsed.width,
        height: parsed.height,
        frameIndex,
        frameCount,
        fps: parsed.fps,
        backgroundHex: parsed.background,
        camera: parsed.camera,
        plates: loadedPlates,
        blurCache,
        outRgba: rgba,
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
    lensId: "painters-desk",
    mp4Path: finalMp4,
    width: parsed.width,
    height: parsed.height,
    fps: parsed.fps,
    frameCount,
    durationSec: frameCount / parsed.fps,
    darkroomPreset: request.darkroomPreset ?? null,
    metrics: {
      plateCount: loadedPlates.length,
      nonBlankFrames: streamMetrics.nonBlankFrames,
      meanFrameDelta: streamMetrics.meanFrameDelta,
      maxFrameDelta: streamMetrics.maxFrameDelta,
    },
  };
}

/** Lens 04 adapter: Watercolor / Anime / Paper-Cut / Illustrated Plates with 2.5D parallax. */
export const paintersDeskLens: LensAdapter<PaintersDeskSpec> = {
  descriptor: {
    id: "painters-desk",
    lensNumber: 4,
    card: {
      id: "look/painted-planes", name: "Painted planes",
      does: "Painted layers that slide past each other for depth, with brush and ink reveals.",
      goodFor: "storybooks, watercolour horror, anime skies, paper-cut worlds",
      notFor: "live data, interfaces, diagrams",
      use: "getLens(\"painters-desk\") in backend/cinema/lenses; not connected to films yet",
      reach: "none", direction: "cinema",
      limits: "Needs painted layers you make with your own image tool. Draws one silent shot at a time, with no narration timing.",
    },
    folderPath: LENS_DIR,
    playbookPath: path.join(LENS_DIR, "PLAYBOOK.md"),
    referencesDir: path.join(LENS_DIR, "references"),
    optional: false,
  },
  checkAvailability: checkPaintersDeskAvailability,
  render: renderPaintersDesk,
};
