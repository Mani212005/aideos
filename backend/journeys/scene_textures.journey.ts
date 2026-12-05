/**
 * File Description: Checks native selection and Native/Remotion stage parity on 2D scenes. Two SVG scenes exercise the inset counter and end card. Two captioned raster scenes compare the ground, exposed canvas and Reel caption card on light and dark themes.
 * Inputs and outputs: scene-paper-white and scene-blueprint fixture packages, synthetic landscape rasters, the release binary and Remotion -> each sampled stage pair meets the SSIM bar, with frames saved under .ci-artifacts/ on failure.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decodeFrame, journey } from "./harness";
import { STAGE_CROP, STAGE_SSIM_MIN, nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, ssim, stageNativePackage } from "./nativeFrames";
import { openFilm } from "./remotionFrames";
import { createSelectedRenderer } from "../rendererSelection";
import { createNativeRenderer } from "../nativeRenderer";
import { readFilm, writeFilm } from "../pipeline/filmStore";
import { encodePng, sha256Hex } from "../pictures/png";
import { paint } from "../testSupport/pictureFixtures";
import { resolvePackageDir } from "../videoPackageLoader";
import type { Film } from "../../src/dl/schema";
import { BACKGROUND_THEMES } from "../../src/dl/tokens";
import type { NativeFormat } from "../renderIr/emit";
import type { Renderer } from "../renderJob";

/** The SVG fixture frames cover the rack, the inset counter and the end card. */
const FRAMES: Record<NativeFormat, number[]> = {
  long: [45, 90, 100, 110, 130, 150, 200, 255, 330, 420, 479],
  reel: [45, 90, 100, 110, 130, 150, 200, 255, 330, 375],
};

const RASTER_COLORS = {
  "paper-white": [232, 227, 214],
  charcoal: [39, 41, 46],
} as const;
type RasterTheme = keyof typeof RASTER_COLORS;

/** Captioned story frames, one from each shot. */
const RASTER_FRAMES = [45, 130, 255];

/** Pixels inside the fixed crops, clear of foreground art and caption chrome. */
const RASTER_PROBES = {
  long: { plate: [128, 540], canvas: [24, 540] },
  reel: { plate: [1000, 360], canvas: [540, 1320] },
} as const;

/** Puts a 16:9 raster on the captioned rack scene and offsets the camera to expose the Long edge. */
function rasterFixture(base: Film, theme: RasterTheme): Film {
  assert.ok(base.scene, "the paper-white fixture has a square scene");
  const slug = `scene-raster-${theme}`;
  const width = 1920;
  const height = 1080;
  const [red, green, blue] = RASTER_COLORS[theme];
  const plate = encodePng(paint(width, height, (x, y) => {
    const line = x % 64 < 4 || y % 64 < 4 ? 7 : 0;
    return [red + line, green + line, blue + line, 255];
  }));
  const visuals = path.join(resolvePackageDir(slug), "visuals");
  fs.mkdirSync(visuals, { recursive: true });
  fs.writeFileSync(path.join(visuals, "plate.png"), plate);
  return writeFilm(slug, {
    ...base,
    id: slug,
    theme: { ...base.theme, background: theme },
    scene: {
      ...base.scene,
      sceneId: slug,
      camera: { keyframes: [{ frame: 0, center: { x: 912, y: 960 }, zoom: 1, rotation: 0 }] },
      background: {
        assetId: "background",
        position: { x: 960, y: 960 },
        scale: 1,
        opacity: 1,
        rotation: 0,
        layer: 0,
        raster: { src: `videos/${slug}/visuals/plate.png`, width, height, sha256: sha256Hex(plate) },
      },
    },
  });
}

/** Checks that both the authored ground and the exposed theme canvas are visible within the crop. */
function checkRasterEdge(file: string, format: NativeFormat, theme: RasterTheme): void {
  const rgb = decodeFrame(file);
  const probes = RASTER_PROBES[format];
  // Reads a single RGB pixel as hex.
  const pixelAt = ([x, y]: readonly [number, number]) => {
    const offset = (y * rgb.width + x) * 3;
    return rgb.data.subarray(offset, offset + 3).toString("hex");
  };
  const canvas = BACKGROUND_THEMES[theme].canvas.slice(1).toLowerCase();
  assert.equal(pixelAt(probes.canvas), canvas, `${path.basename(file)} exposes the plain ${theme} canvas`);
  const plate = Buffer.from(RASTER_COLORS[theme]).toString("hex");
  assert.equal(pixelAt(probes.plate), plate, `${path.basename(file)} shows the authored raster inside the crop`);
}

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("scene textures: vector scene films on the textured paper-white and blueprint themes are drawn natively without a texture underlay, as Chrome draws them, and match Remotion on the stage at every measured frame", async (ctx) => {
  if (skip) return;
  const below: string[] = [];
  const paper = readFilm("scene-paper-white");
  const blueprint = readFilm("scene-blueprint");
  assert.ok(paper, "the scene-paper-white fixture package is missing");
  assert.ok(blueprint, "the scene-blueprint fixture package is missing");
  const fixtures = [
    { film: paper },
    { film: blueprint },
    { film: rasterFixture(paper, "paper-white"), rasterTheme: "paper-white" as const },
    { film: rasterFixture(paper, "charcoal"), rasterTheme: "charcoal" as const },
  ];
  for (const { film, rasterTheme } of fixtures) {
    const slug = film.id;

    // The renderer choice: before P2.4c a textured theme over a scene sent the film to Remotion.
    const messages: string[] = [];
    const remotion: Renderer = { name: "remotion", prepare: () => assert.fail("Remotion must not render a film the native renderer can draw"), checkDiskBudget: async () => {}, render: async () => {} };
    const never = new AbortController().signal;
    for (const format of ["long", "reel"] as const) {
      const renderer = createSelectedRenderer({ mode: "auto", remotion: () => remotion, native: () => createNativeRenderer(), onChoice: (_c, message) => messages.push(message) });
      const out = path.join(ctx.workDir, slug, "renders", `${format}.mp4`);
      await renderer.prepare!({ film, format, outPath: out, profile: "draft" }, { signal: never, forceSignal: never, onOutput: () => {} });
      await renderer.cleanup?.();
    }
    assert.deepEqual(messages, [`long: native renderer draws "${slug}"`, `reel: native renderer draws "${slug}"`]);

    // Every measured frame of both formats is compared; the failures are collected so one run names them all.
    const remotionFilm = await openFilm(slug);
    try {
      for (const format of ["long", "reel"] as const) {
        const staged = stageNativePackage(film, format, path.join(ctx.workDir, slug, `pkg-${format}`), { pictureOnly: true });
        for (const frame of rasterTheme ? RASTER_FRAMES : FRAMES[format]) {
          const nativePng = path.join(ctx.workDir, slug, `${slug}-native-${format}-${frame}.png`);
          const remotionPng = path.join(ctx.workDir, slug, `${slug}-remotion-${format}-${frame}.png`);
          renderNativeFrame(staged, format, frame, nativePng);
          await remotionFilm.still(format === "long" ? "Long" : "Reel", frame, remotionPng);
          const score = ssim(nativePng, remotionPng, STAGE_CROP[format]);
          if (rasterTheme || score < STAGE_SSIM_MIN) {
            ctx.keep(nativePng);
            ctx.keep(remotionPng);
          }
          if (score < STAGE_SSIM_MIN) {
            below.push(`${slug} ${format} frame ${frame}: SSIM ${score.toFixed(5)}`);
          } else if (rasterTheme) {
            checkRasterEdge(nativePng, format, rasterTheme);
            checkRasterEdge(remotionPng, format, rasterTheme);
          }
        }
        if (rasterTheme === "paper-white" && format === "reel") {
          // A real render with captions off must fail on the same region and at the same bar.
          const frame = RASTER_FRAMES[0];
          const captionless = stageNativePackage({ ...film, subtitles: false }, format, path.join(ctx.workDir, slug, "pkg-reel-captionless"), { pictureOnly: true });
          const png = path.join(ctx.workDir, slug, `${slug}-native-reel-${frame}-captionless.png`);
          renderNativeFrame(captionless, format, frame, png);
          ctx.keep(png);
          const captioned = path.join(ctx.workDir, slug, `${slug}-remotion-reel-${frame}.png`);
          const score = ssim(png, captioned, STAGE_CROP.reel);
          assert.ok(score < STAGE_SSIM_MIN, `the Reel crop must detect missing captions (SSIM ${score.toFixed(5)})`);
        }
      }
    } finally {
      await remotionFilm.close();
    }
  }
  assert.deepEqual(below, [], `native frames of vector scene films on textured themes (drawn without a texture underlay) below the Remotion stage bar ${STAGE_SSIM_MIN}:\n${below.join("\n")}`);
});
