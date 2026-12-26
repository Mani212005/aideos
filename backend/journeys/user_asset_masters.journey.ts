/**
 * File Description: Journey for slice 1 of the user-assets feature: the master that asset intake makes of every source form (turned, HDR, variable frame rate, with sound, odd size, non-square pixels, late start, full range, SD, oversize, interlaced) is accepted by the native renderer's own footage loader (`aideos-render check`, Render IR /9 to /11 `Footage::open`) in both formats when it is wired in as a full-screen footage hero of the footage-hero fixture film, and a frame of it is drawn. As a control, the untouched original of an HDR clip and of a clip with non-square pixels is refused by the same loader with the rule named, so the check is shown to bite. A second journey pins an owner's clip to a scene of a designed film and starts its export (decision of 2026-12-25): it gets as far as drawing, and is refused before that when the clip is gone. Media is synthetic ffmpeg lavfi material only.
 * Inputs and outputs: generated fixtures, test_fixtures/packages/footage-hero, the release binary and ffmpeg -> pass, or a failure naming the form and format the loader refused and its reason.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binary first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey } from "./harness";
import { nativeJourneyProblem, nativeJourneysRequired, renderNativeFrame, stageNativePackage } from "./nativeFrames";
import { journeyRequest, writeSceneDesign } from "./sceneFilm";
import { declareRights } from "../assets/rights";
import { addAsset } from "../assets/store";
import { addClip } from "../clips/clips";
import { buildDesign } from "../designSpec/build";
import { checkRenderPackage } from "../nativeRenderer";
import { FILMS_DIR, readFilm } from "../pipeline/filmStore";
import { createRenderJob, type Renderer } from "../renderJob";
import { INTAKE_FORMS, makeClip, makeIntakeForm } from "../testSupport/assetFixtures";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import { getVideosDir } from "../videoPackageLoader";
import type { Film } from "../../src/dl/schema";
import type { NativeFormat } from "../renderIr/emit";

const SLUG = "footage-hero";

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

// Returns a copy of the footage-hero film whose two footage heroes play the given clip.
function filmPlaying(film: Film, clip: string): Film {
  const copy = structuredClone(film);
  for (const shot of copy.shots) for (const block of shot.blocks) if (block.c === "AnalogyInset") block.src = clip;
  return copy;
}

journey("user assets: the master of every intake source form is accepted by the native footage loader in both formats and a frame of it is drawn", async (ctx) => {
  if (skip) return;
  const film = readFilm(SLUG);
  assert.ok(film, `the ${SLUG} fixture package is missing`);
  const pkg = path.join(ctx.workDir, "pkg");
  fs.mkdirSync(pkg);
  const refused: string[] = [];
  for (const form of INTAKE_FORMS) {
    const { record } = await addAsset(pkg, makeIntakeForm(path.join(ctx.workDir, "media"), form));
    const master = path.join(pkg, "assets", record.id, "master.mp4");
    const playing = filmPlaying(film, master);
    for (const format of ["long", "reel"] as NativeFormat[]) {
      const staged = stageNativePackage(playing, format, path.join(ctx.workDir, `stage-${format}`), { pictureOnly: true });
      const reason = checkRenderPackage(staged.irPath, staged.packageDir);
      if (reason) refused.push(`${form.name} (${format}): ${reason}`);
      else if (format === "long") {
        const png = path.join(ctx.workDir, `frame-${record.id}.png`);
        renderNativeFrame(staged, "long", 70, png);
        assert.ok(fs.statSync(png).size > 0, `${form.name}: a frame of the master is drawn`);
      }
    }
  }
  assert.deepEqual(refused, [], "the native footage loader refused a master");

  // Control: the loader refuses the originals that intake had to convert, so a pass above means something.
  const controls: Array<[string, string, RegExp]> = [
    ["an HDR original", makeClip(path.join(ctx.workDir, "media"), "control-hdr", { size: [160, 90], pixFmt: "yuv420p10le", tags: { colorspace: "bt2020nc", primaries: "bt2020", trc: "smpte2084" } }), /pixel format yuv420p10le is not drawn natively/],
    ["a non-square-pixel original", makeClip(path.join(ctx.workDir, "media"), "control-sar", { size: [120, 90], sar: "4/3" }), /sample aspect ratio 4:3 is not square/],
  ];
  for (const [name, clip, message] of controls) {
    const staged = stageNativePackage(filmPlaying(film, clip), "long", path.join(ctx.workDir, "stage-control"), { pictureOnly: true });
    assert.match(checkRenderPackage(staged.irPath, staged.packageDir) ?? "", message, `${name} is refused by the loader`);
  }
});

// Starts the export with the real checks before drawing; a stand-in renderer says that drawing began and stops there.
async function exportUntilDrawing(slug: string, workDir: string): Promise<string> {
  const renderer: Renderer = { checkDiskBudget: async () => {}, render: async () => { throw new Error("drawing began"); } };
  const job = createRenderJob({ film: readFilm(slug)!, format: "long", outPath: path.join(workDir, "out.mp4"), profile: "draft" }, renderer);
  return job.run().then(() => "done", (error: Error) => error.message);
}

journey("user assets: a film whose scene plays the owner's pinned clip can be exported, and one whose clip is gone cannot", async ({ workDir }) => {
  const slug = "pinned-clip-export";
  try {
    const request = journeyRequest(slug, { formats: ["long"], stopAfter: "assemble" });
    await runProduction({ ...request, stopAfter: "look" });
    writeSceneDesign(slug);
    assert.equal(buildDesign(slug, "hand-built").state, "passed");
    assert.equal((await runProduction(request)).status, "stopped");
    const pkg = path.join(getVideosDir(), slug), shot = readFilm(slug)!.shots[1].id;
    const { take, pinned, pinError } = await addClip(pkg, slug, { shot, file: makeClip(workDir, "own", { size: [320, 180], seconds: 12 }), prompt: "a paper glider", tool: "camera", pin: true });
    assert.ok(pinned, pinError ?? "the clip was not pinned");
    declareRights(pkg, take.assetId, { class: "own", reason: "the owner filmed it", via: "cli" });
    assert.equal(await exportUntilDrawing(slug, workDir), "drawing began");
    fs.rmSync(path.join(pkg, "assets", take.assetId, "master.mp4"));
    assert.notEqual(await exportUntilDrawing(slug, workDir), "drawing began");
  } finally {
    fs.rmSync(path.join(FILMS_DIR, `${slug}.ts`), { force: true });
  }
});
