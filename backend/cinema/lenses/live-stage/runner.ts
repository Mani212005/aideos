/**
 * File Description: Lens 01 (live-stage) adapter wrapping the existing Cinema 3D/motion-graphics renderer with zero regressions.
 * Inputs and outputs: LiveStageSpec -> rendered H.264 MP4 (optionally post-processed through Darkroom) and LensRenderResult.
 * Used by: backend/cinema/lenses/registry.ts.
 */

import path from "node:path";
import { applyDarkroomPass } from "../../darkroom";
import { renderCinemaFilm, type CinemaRenderOptions } from "../../runner";
import type { LensAdapter, LensAvailability, LensRenderRequest, LensRenderResult } from "../types";

/** Input specification for rendering through Lens 01 (live-stage). */
export interface LiveStageSpec {
  manifestPath: string;
  wordsPath?: string;
  narrationWavPath?: string;
  backend?: CinemaRenderOptions["backend"];
  width?: number;
  height?: number;
  preferSoftwareAtlas?: boolean;
  generateSheets?: boolean;
}

const LENS_DIR = __dirname;

// Checks availability of the built-in Live Stage renderer (always available via Metal or software fallback).
async function checkLiveStageAvailability(): Promise<LensAvailability> {
  return {
    available: true,
    reason: "Built-in Cinema optical stage (Metal with automatic pure-TS software fallback).",
  };
}

// Renders a Live Stage manifest through the existing Cinema pipeline and optionally applies a Darkroom finishing pass.
async function renderLiveStage(request: LensRenderRequest<LiveStageSpec>): Promise<LensRenderResult> {
  const spec = request.spec;
  if (!spec || typeof spec.manifestPath !== "string" || !spec.manifestPath.trim()) {
    throw new Error("live-stage spec requires a non-empty manifestPath");
  }

  const rawMp4Name = request.darkroomPreset ? "live-stage-raw.mp4" : (request.mp4Name ?? "live-stage.mp4");
  const result = await renderCinemaFilm({
    manifestPath: spec.manifestPath,
    wordsPath: spec.wordsPath,
    narrationWavPath: request.audioPath ?? spec.narrationWavPath,
    outDir: request.outDir,
    mp4Name: rawMp4Name,
    backend: spec.backend ?? "auto",
    width: spec.width,
    height: spec.height,
    preferSoftwareAtlas: spec.preferSoftwareAtlas,
    generateSheets: spec.generateSheets ?? false,
  });

  let finalMp4 = result.mp4Path;
  if (request.darkroomPreset) {
    const gradedPath = path.join(request.outDir, request.mp4Name ?? "live-stage.mp4");
    const graded = await applyDarkroomPass({
      inputMp4: result.mp4Path,
      outputMp4: gradedPath,
      preset: request.darkroomPreset,
    });
    finalMp4 = graded.outputMp4;
  }

  return {
    lensId: "live-stage",
    mp4Path: finalMp4,
    width: result.timeline.manifest.width,
    height: result.timeline.manifest.height,
    fps: result.timeline.manifest.fps,
    frameCount: result.timeline.frameCount,
    durationSec: result.timeline.durationSec,
    darkroomPreset: request.darkroomPreset ?? null,
    metrics: {
      backend: result.renderMetrics.backend,
      hudPassed: result.hudCheck.passed,
      captionCollisions: result.hudCheck.captionCollisions,
    },
  };
}

/** Lens 01 adapter: wraps the existing Cinema 3D/motion-graphics engine cleanly. */
export const liveStageLens: LensAdapter<LiveStageSpec> = {
  descriptor: {
    id: "live-stage",
    lensNumber: 1,
    card: {
      id: "look/live-stage", name: "3D poster stage",
      does: "A code-built 3D studio with solid objects, poster colours and cuts between shots.",
      goodFor: "products, machines, bold design, stories told in strong separate shots",
      notFor: "hand-drawn, painted or gentle stories",
      use: 'direction "cinema": write cinema/manifest.json, and cinema/scene.ts for your own objects; the brief is cinema/BRIEF.md',
      reach: "film", direction: "cinema",
      limits: "Your own objects need a scene program in TypeScript, which needs a shell. The studio light cannot be changed from the manifest.",
    },
    folderPath: LENS_DIR,
    playbookPath: path.join(LENS_DIR, "PLAYBOOK.md"),
    referencesDir: path.join(LENS_DIR, "references"),
    optional: false,
  },
  checkAvailability: checkLiveStageAvailability,
  render: renderLiveStage,
};
