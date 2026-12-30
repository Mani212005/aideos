/**
 * File Description: Checks native selection and the native goldens of 2D scenes on textured themes: paper-white and charcoal scenes carry real paper grain at the base of the overlay (so both the scene and exposed canvas have paper tooth, while blueprint stays without a grid over the scene). Two SVG scenes exercise the inset counter and end card. Two captioned raster scenes hold the ground, exposed grained canvas and Reel caption card on light and dark themes, and a Reel frame with captions off must fail against its captioned golden.
 * Inputs and outputs: scene-paper-white and scene-blueprint fixture packages, synthetic landscape rasters, the release binary and the committed goldens in backend/journeys/goldens/scene-textures/ -> every sampled frame matches its golden at the strict golden tolerance, with the frames and goldens saved under .ci-artifacts/ on failure.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decodeFrame, frameDiff, journey } from "./harness";
import { boxAverage, nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, stageNativePackage } from "./nativeFrames";
import { TOLERANCE, assertNativePrepares, goldenFile, matchNativeGolden } from "./nativeGoldens";
import { readFilm } from "../pipeline/filmStore";
import { writeFixtureFilm as writeFilm } from "../testSupport/writeFixtureFilm";
import { encodePng } from "../pictures/png";
import { paint } from "../testSupport/pictureFixtures";
import { resolvePackageDir } from "../videoPackageLoader";
import type { Film } from "../../src/dl/schema";
import { BACKGROUND_THEMES } from "../../src/dl/tokens";
import { sha256Hex } from "../sha256";
import type { NativeFormat } from "../renderIr/emit";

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

/** Parses a #rrggbb hex string into [r, g, b]. */
function hexRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
}

/** Checks that both the authored ground and the exposed theme canvas are visible within the crop and carry real paper grain. */
function checkRasterEdge(file: string, format: NativeFormat, theme: RasterTheme): void {
  const rgb = decodeFrame(file);
  const probes = RASTER_PROBES[format];
  const patchStats = ([cx, cy]: readonly [number, number], halfW: number, halfH: number) => {
    const x0 = Math.max(0, cx - halfW);
    const y0 = Math.max(0, cy - halfH);
    const x1 = Math.min(rgb.width - 1, cx + halfW);
    const y1 = Math.min(rgb.height - 1, cy + halfH);
    let r = 0, g = 0, b = 0, count = 0, diffSum = 0, diffCount = 0;
    const distinct = new Set<number>();
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const o = (y * rgb.width + x) * 3;
        const pr = rgb.data[o], pg = rgb.data[o + 1], pb = rgb.data[o + 2];
        r += pr; g += pg; b += pb; count++;
        distinct.add((pr << 16) | (pg << 8) | pb);
        if (x < x1) {
          const n = o + 3;
          diffSum += (Math.abs(pr - rgb.data[n]) + Math.abs(pg - rgb.data[n + 1]) + Math.abs(pb - rgb.data[n + 2])) / 3;
          diffCount++;
        }
      }
    }
    return { mean: [r / count, g / count, b / count] as const, distinct: distinct.size, neighborDiff: diffSum / Math.max(1, diffCount) };
  };
  const canvasStats = patchStats(probes.canvas, 16, 20);
  const wantCanvas = hexRgb(BACKGROUND_THEMES[theme].canvas);
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(canvasStats.mean[c] - wantCanvas[c]) <= 12, `${path.basename(file)} exposed ${theme} canvas channel ${c}: got ${canvasStats.mean[c].toFixed(1)}, want ~${wantCanvas[c]}`);
  }
  assert.ok(canvasStats.distinct >= 8 && canvasStats.neighborDiff >= 0.4, `${path.basename(file)} exposed ${theme} canvas carries real paper grain (distinct=${canvasStats.distinct}, neighborDiff=${canvasStats.neighborDiff.toFixed(2)})`);
  const plateStats = patchStats(probes.plate, 16, 20);
  const wantPlate = RASTER_COLORS[theme];
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(plateStats.mean[c] - wantPlate[c]) <= 12, `${path.basename(file)} authored raster channel ${c}: got ${plateStats.mean[c].toFixed(1)}, want ~${wantPlate[c]}`);
  }
}

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

journey("scene textures: vector and raster scene films on paper-white and charcoal carry real paper grain (and blueprint stays grid-free) and match their native goldens at every measured frame", async (ctx) => {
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

    await assertNativePrepares(ctx, film, slug);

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
