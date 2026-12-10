/**
 * File Description: Checks native selection and the native goldens of 2D scenes on textured themes (frozen from the last Remotion parity run, where every frame met the 0.995 SSIM stage bar of the native parity reports). Two SVG scenes exercise the inset counter and end card. Two captioned raster scenes hold the ground, exposed canvas and Reel caption card on light and dark themes, and a Reel frame with captions off must fail against its captioned golden.
 * Inputs and outputs: scene-paper-white and scene-blueprint fixture packages, synthetic landscape rasters, the release binary and the committed goldens in backend/journeys/goldens/scene-textures/ -> every sampled frame matches its golden at the strict golden tolerance, with the frames and goldens saved under .ci-artifacts/ on failure.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decodeFrame, frameDiff, journey } from "./harness";
import { boxAverage, nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, stageNativePackage } from "./nativeFrames";
import { TOLERANCE, goldenFile, matchNativeGolden } from "./nativeGoldens";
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

journey("scene textures: vector scene films on the textured paper-white and blueprint themes are drawn natively without a texture underlay, as Chrome draws them, and match their native goldens at every measured frame", async (ctx) => {
  if (skip) return;
  const changed: string[] = [];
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
    for (const format of ["long", "reel"] as const) {
      const staged = stageNativePackage(film, format, path.join(ctx.workDir, slug, `pkg-${format}`), { pictureOnly: true });
      for (const frame of rasterTheme ? RASTER_FRAMES : FRAMES[format]) {
        const problem = matchNativeGolden(ctx, `scene-textures/${slug}-${format}-${frame}`, (out) => renderNativeFrame(staged, format, frame, out));
        if (problem) {
          changed.push(problem);
        } else if (rasterTheme) {
          const nativePng = path.join(ctx.workDir, slug, `${slug}-native-${format}-${frame}.png`);
          renderNativeFrame(staged, format, frame, nativePng);
          ctx.keep(nativePng);
          checkRasterEdge(nativePng, format, rasterTheme);
        }
      }
      if (rasterTheme === "paper-white" && format === "reel") {
        // A real render with captions off must fail against the captioned golden at the golden tolerance.
        const frame = RASTER_FRAMES[0];
        const captionless = stageNativePackage({ ...film, subtitles: false }, format, path.join(ctx.workDir, slug, "pkg-reel-captionless"), { pictureOnly: true });
        const png = path.join(ctx.workDir, slug, `${slug}-native-reel-${frame}-captionless.png`);
        renderNativeFrame(captionless, format, frame, png);
        ctx.keep(png);
        const diff = frameDiff(decodeFrame(goldenFile(`scene-textures/${slug}-reel-${frame}`, ".png")), boxAverage(decodeFrame(png)), 8);
        assert.ok(diff.meanAbs > TOLERANCE.meanAbs || diff.changedShare > TOLERANCE.changedShare, `the golden comparison must detect missing captions (${(diff.changedShare * 100).toFixed(3)}% of pixels changed, mean difference ${diff.meanAbs.toFixed(3)})`);
      }
    }
  }
  assert.deepEqual(changed, [], `native frames of vector scene films on textured themes (drawn without a texture underlay) that no longer match their native goldens:\n${changed.join("\n")}`);
});
