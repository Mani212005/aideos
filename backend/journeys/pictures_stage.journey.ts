/**
 * File Description: Journey for the illustrated stage, phase 1, encoding the captain's acceptance (option A of the mixed-media research): the synthetic picture fixture film (pictures-stage: a plate and two objects with alpha, pinned through the picture cache, SVG labels and captions over them) is built through the real design build, emitted as `aideos.render/3`, drawn by the release `aideos-render` binary and compared with its committed native golden frames under the strict golden tolerance; the same frames rendered by Remotion match the native frames on the stage (SSIM at least 0.995, the bar of the earlier native parity reports); a picture film whose reel must be cut (a long past the 179 s cap) builds its reel cut with the same pinned pictures and draws it natively matching Remotion; and the latent fault the research measured is reproduced end to end and shown fixed: a PNG wrapped inside SVG artwork is refused by the design check, and when a render is asked for anyway the renderer choice falls back to Remotion visibly, naming the native loader's refusal, instead of failing.
 * Inputs and outputs: the pictures-stage fixture, native goldens, the release binary and Remotion -> coverage, golden and parity assertions.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary and installs tesseract first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decodeFrame, frameDiff, journey, type JourneyContext } from "./harness";
import { TOLERANCE } from "./goldenCompare";
import { STAGE_CROP, STAGE_SSIM_MIN, boxAverage, nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, ssim, stageNativePackage } from "./nativeFrames";
import { openFilm } from "./remotionFrames";
import { buildDesign } from "../designSpec/build";
import { groundGaps } from "../deliveryGround";
import { readFilm } from "../pipeline/filmStore";
import { reelForRender } from "../reelCut/store";
import { checkFilmDesign } from "../designCheck/designCheck";
import { createSelectedRenderer } from "../rendererSelection";
import { createNativeRenderer } from "../nativeRenderer";
import { encodePng } from "../pictures/png";
import { buildReel } from "../reelCut/build";
import { picturePackage, silentWav, stretchPastReelCap, writePictureCut } from "../testSupport/pictureReelCut";
import { offPalettePicture } from "../testSupport/pictureFixtures";
import { resolvePackageDir } from "../videoPackageLoader";
import type { Renderer } from "../renderJob";
import type { NativeFormat } from "../renderIr/emit";
import type { Film } from "../../src/dl/schema";

const SLUG = "pictures-stage";
const GOLDEN_ROOT = path.resolve(__dirname, "../../native/aideos-render/fixtures/golden");

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

/** Builds the fixture through the real design build (picture cache, pins and every picture rule) and returns its film per format. */
function buildFixture(): Record<NativeFormat, Film> {
  silentWav(path.join(resolvePackageDir(SLUG), "voiceover.wav"), 10);
  const built = buildDesign(SLUG, "hand-built");
  assert.equal(built.state, "passed", `the fixture builds: ${JSON.stringify(built.errors.concat(built.findings.filter((f) => f.severity === "error").map((f) => f.message)))}`);
  return { long: readFilm(SLUG)!, reel: reelForRender(SLUG)! };
}

/** The golden frames of one format of the fixture, from the committed cases. */
function goldenFrames(format: NativeFormat): number[] {
  const cases = JSON.parse(fs.readFileSync(path.join(GOLDEN_ROOT, "cases.json"), "utf8")) as Array<{ film: string; format: string; frames: number[] }>;
  const found = cases.find((c) => c.film === SLUG && c.format === format);
  assert.ok(found, `the native golden set holds ${SLUG} ${format}`);
  return found.frames;
}

// Proves that both renderers draw the pinned plate at the Reel's lower edge through the portrait crop.
async function checkPortraitPlate(ctx: JourneyContext) {
  const slug = "pictures-stage-cover";
  const { pkg, long } = picturePackage(slug);
  const original = long.scene?.background.raster;
  assert.ok(original, "the fixture has a pinned backdrop");
  silentWav(path.join(pkg, "voiceover.wav"), 10);
  const designFile = path.join(pkg, "design/design.json");
  const design = JSON.parse(fs.readFileSync(designFile, "utf8"));
  // Rebuilds identical source art with the requested framing.
  const writeBackground = (framing: { scale: number } | { fit: "cover" }) => {
    fs.writeFileSync(designFile, JSON.stringify({ ...design, background: { picture: design.background.picture, ...framing } }));
    const built = buildDesign(slug, "hand-built");
    assert.equal(built.state, "passed", JSON.stringify(built.errors.concat(built.findings.filter((f) => f.severity === "error").map((f) => f.message))));
    return readFilm(slug)!;
  };
  const undersized = writeBackground({ scale: 1080 / original.height });
  assert.match(groundGaps(undersized, "reel")[0]?.message ?? "", /camera sees past the edge/);

  const covered = writeBackground({ fit: "cover" });
  assert.deepEqual(covered.scene?.background.raster, original);
  assert.deepEqual(groundGaps(covered, "long"), []);
  assert.deepEqual(groundGaps(covered, "reel"), []);
  const staged = stageNativePackage(covered, "reel", path.join(ctx.workDir, "pkg-reel-cover"), { pictureOnly: true, showRail: false });
  const nativePng = path.join(ctx.workDir, "native-reel-cover.png");
  const remotionPng = path.join(ctx.workDir, "remotion-reel-cover.png");
  const film = await openFilm(slug, { inputProps: { showRail: false } });
  try {
    renderNativeFrame(staged, "reel", 0, nativePng);
    ctx.keep(nativePng);
    await film.still("Reel", 0, remotionPng);
    ctx.keep(remotionPng);
    for (const png of [nativePng, remotionPng]) {
      const { data, width, height } = decodeFrame(png);
      const bottomRow = data.subarray((height - 1) * width * 3);
      assert.ok(bottomRow.some((value, index) => value !== bottomRow[index % 3]), `${path.basename(png)} shows grain at the bottom edge`);
    }
    const score = ssim(nativePng, remotionPng, "crop=1080:300:0:1620");
    assert.ok(score >= STAGE_SSIM_MIN, `the lower Reel backdrop matches at SSIM ${score.toFixed(5)}`);
  } finally {
    await film.close();
  }
}

journey("pictures stage: native frames match the native goldens and the Remotion frames on the stage", async (ctx) => {
  if (skip) return;
  const films = buildFixture();
  const film = await openFilm(SLUG);
  try {
    for (const format of ["long", "reel"] as const) {
      const staged = stageNativePackage(films[format], format, path.join(ctx.workDir, `pkg-${format}`), { pictureOnly: true });
      const ir = JSON.parse(fs.readFileSync(staged.irPath, "utf8")) as { schema: string; stage: Array<{ kind: string }> };
      assert.equal(ir.schema, "aideos.render/3", "a film with pictures is emitted as aideos.render/3");
      assert.equal(ir.stage.filter((n) => n.kind === "image").length, 3, "the plate and both objects are image nodes");
      for (const frame of goldenFrames(format)) {
        const nativePng = path.join(ctx.workDir, `native-${format}-${frame}.png`);
        const remotionPng = path.join(ctx.workDir, `remotion-${format}-${frame}.png`);
        renderNativeFrame(staged, format, frame, nativePng);
        ctx.keep(nativePng);
        const golden = path.join(GOLDEN_ROOT, "frames", SLUG, `${format}-${frame}.png`);
        const diff = frameDiff(boxAverage(decodeFrame(nativePng)), decodeFrame(golden));
        assert.ok(diff.meanAbs <= TOLERANCE.meanAbs && diff.changedShare <= TOLERANCE.changedShare, `${format} frame ${frame} differs from its native golden: mean ${diff.meanAbs.toFixed(4)}, changed ${(diff.changedShare * 100).toFixed(3)}%`);
        await film.still(format === "long" ? "Long" : "Reel", frame, remotionPng);
        ctx.keep(remotionPng);
        const score = ssim(nativePng, remotionPng, STAGE_CROP[format]);
        assert.ok(score >= STAGE_SSIM_MIN, `${format} frame ${frame}: the native stage matches Remotion at SSIM ${score.toFixed(5)}, below ${STAGE_SSIM_MIN}`);
      }
    }
  } finally {
    await film.close();
  }
  await checkPortraitPlate(ctx);
});

journey("pictures stage: a PNG wrapped inside SVG fails the design check, and a render falls back to Remotion visibly instead of failing", async (ctx) => {
  if (skip) return;
  const films = buildFixture();
  const label = path.join(resolvePackageDir(SLUG), "visuals", "label.svg");
  const original = fs.readFileSync(label, "utf8");
  try {
    const dataUri = `data:image/png;base64,${encodePng(offPalettePicture()).toString("base64")}`;
    fs.writeFileSync(label, original.replace("</g>", `<image id="sneak" x="0" y="0" width="32" height="32" href="${dataUri}"/></g>`));
    const report = checkFilmDesign(films.long);
    assert.ok(report.findings.some((f) => f.rule === "static-art" && /embeds a raster image/.test(f.message)), "the design check refuses the hidden raster");
    // Asked to render anyway: the native loader refuses the staged film and `auto` hands it to Remotion, saying why.
    const out = path.join(ctx.workDir, "renders", "long.mp4");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const messages: string[] = [];
    let remotionPrepared = false;
    const remotion: Renderer = { name: "remotion", prepare: () => { remotionPrepared = true; }, checkDiskBudget: async () => {}, render: async () => {} };
    const renderer = createSelectedRenderer({ mode: "auto", remotion: () => remotion, native: () => createNativeRenderer(), onChoice: (_c, message) => messages.push(message) });
    const never = new AbortController().signal;
    await renderer.prepare!({ film: films.long, format: "long", outPath: out, profile: "draft" }, { signal: never, forceSignal: never, onOutput: () => {} });
    assert.ok(remotionPrepared, "Remotion renders the film");
    assert.equal(messages.length, 1);
    assert.match(messages[0], /Remotion renders "pictures-stage"; the native renderer cannot: the native loader refused it: .*unsupported element <image>/);
    await renderer.cleanup?.();
  } finally {
    fs.writeFileSync(label, original);
  }
});

journey("pictures stage: a cut reel of a picture film draws its pinned pictures natively and matches Remotion on the stage", async (ctx) => {
  if (skip) return;
  const slug = "pictures-stage-cut";
  const { long } = picturePackage(slug);
  const synthesize = writePictureCut(slug, stretchPastReelCap(slug, long));
  const reel = await buildReel(slug, { synthesize });
  assert.equal(reel.voiceover?.src, `videos/${slug}/reel/voiceover.wav`, "the reel is the cut build, not the long reused");
  const staged = stageNativePackage(reel, "reel", path.join(ctx.workDir, "pkg-reel-cut"), { pictureOnly: true });
  const ir = JSON.parse(fs.readFileSync(staged.irPath, "utf8")) as { schema: string; stage: Array<{ kind: string }> };
  assert.equal(ir.schema, "aideos.render/3", "the cut reel is emitted as aideos.render/3");
  assert.equal(ir.stage.filter((n) => n.kind === "image").length, 3, "the cut reel draws the plate and both objects");
  const film = await openFilm(slug);
  try {
    // The orb has arrived at frame 150 and the chip has joined it by frame 270 of the cut reel.
    for (const frame of [150, 270]) {
      const nativePng = path.join(ctx.workDir, `native-cut-${frame}.png`);
      const remotionPng = path.join(ctx.workDir, `remotion-cut-${frame}.png`);
      renderNativeFrame(staged, "reel", frame, nativePng);
      ctx.keep(nativePng);
      await film.still("Reel", frame, remotionPng);
      ctx.keep(remotionPng);
      const score = ssim(nativePng, remotionPng, STAGE_CROP.reel);
      assert.ok(score >= STAGE_SSIM_MIN, `cut reel frame ${frame}: the native stage matches Remotion at SSIM ${score.toFixed(5)}, below ${STAGE_SSIM_MIN}`);
    }
  } finally {
    await film.close();
  }
});
