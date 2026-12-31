/**
 * File Description: Compare the Studio Cinema frame with a complete, short Cinema export using the selected finish.
 * Inputs and outputs: Channel approval and manifest overrides -> matching frames for each finish.
 * Used by: backend/journeys/formatReaders.journey.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { initChannelProfile } from "../channels/store";
import { DARKROOM_PRESET_IDS, type DarkroomManifestChoice } from "../cinema/darkroom/presets";
import { renderCinemaFilm } from "../cinema/runner";
import { proposeFilmApproval, readFilmApproval } from "../filmApproval/record";
import { assertDiskHeadroom } from "../journeys/harness";
import { encodeWav } from "../pcm";
import { planCinema } from "../pipeline/cinema";
import { packageDir, readFilm, writeFilm } from "../pipeline/filmStore";
import { createCinemaPreviewEngine } from "../preview/cinemaPreview";
import { cinemaInputs } from "../reelCut/store";
import { difference, pixels, previewPixels } from "./pixels";

const scene = `/**
 * File Description: A warm block against a blue ground.
 * Used by: Cinema finish comparisons.
 */
export default {
  id: "block",
  buildAtlasSpec() { return { atlasWidth: 256, atlasHeight: 256, cards: [], texts: [] }; },
  renderFrame(ctx, stage) {
    stage.cam({ bg: ctx.palette[ctx.shot.manifest.ground], cx: 160, cy: 120, zoom: 0.2, rz: 0.4 });
    stage.box([0,0,0], [2,1,0.1], [1,0.32,0.1]);
  }
};`;

export async function checkCinema(root: string) {
  const slug = "proof-cinema";
  const { manifestPath, wordsPath, narrationWavPath } = cinemaInputs(slug, "long");
  const dir = path.dirname(manifestPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "scene.mjs"), scene);
  fs.writeFileSync(wordsPath, JSON.stringify({ words: [{ word: "blue", start: 0, end: 0.4 }] }));
  fs.writeFileSync(narrationWavPath, encodeWav(new Float32Array(24000), 48000));
  const base = readFilm("code-cards")!;
  writeFilm(slug, { ...base, id: slug, direction: "cinema", scene: undefined, effects: undefined, cuts: undefined },
    { baseRev: null, owner: true });
  const film = readFilm(slug)!;
  const engine = createCinemaPreviewEngine();
  const outDir = path.join(root, "cinema-output");
  const keys = new Set<string>();
  async function draw(darkroom?: DarkroomManifestChoice, shotId?: string) {
    const claims = [{ id: "blocks", text: "One block", value: "1", ...(shotId ? { shotId } : {}) }];
    assertDiskHeadroom([root]);
    fs.writeFileSync(manifestPath, JSON.stringify({
      schema: "aideos.cinema/1", id: slug, title: "Block", scene: "block", width: 320, height: 240, fps: 12,
      tailPadSec: 0.1, claims, shots: [{ id: "blue", ground: "cobalt", startCue: { kind: "time", sec: 0 } }], darkroom,
    }));
    const plan = await planCinema(slug, "long", false, undefined, readFilmApproval(slug)?.darkroom);
    assert("sceneProgram" in plan);
    const session = await engine.openSession(film, "long");
    assert(session.supported, JSON.stringify(session));
    const preview = previewPixels(root, (await engine.frame(session.session, 0, { encoding: "png" })).bytes);
    assertDiskHeadroom([root]);
    const exportFilm = await renderCinemaFilm({
      manifestPath, wordsPath, narrationWavPath, outDir, generateSheets: false, sceneProgram: plan.sceneProgram,
      darkroom: plan.darkroom, backend: "software",
    });
    const evidence = JSON.parse(fs.readFileSync(exportFilm.evidencePath, "utf8"));
    assert.deepEqual(evidence.claims, claims, "cinema.claims[].shotId");
    const video = pixels(exportFilm.mp4Path);
    fs.rmSync(outDir, { recursive: true, force: true });
    const error = difference(preview, video);
    assert(error < 6, `${plan.darkroom}: preview/export error ${error}`);
    return { preview, video };
  }
  try {
    const raw = await draw("none");
    const samples = new Map([["none", raw]]);
    for (const preset of DARKROOM_PRESET_IDS) {
      // The previous channel default must not mask an ignored manifest choice.
      const explicit = await draw(preset);
      for (const [other, sample] of samples) {
        for (const side of ["preview", "video"] as const) {
          assert(difference(sample[side], explicit[side]) > 0, [side, preset, "matches", other].join(" "));
        }
      }
      samples.set(preset, explicit);
      initChannelProfile(`finish-${preset}`, "multi-style-lab", { force: true, darkroomPreset: preset });
      const approval = proposeFilmApproval(slug, `finish-${preset}`, "engine-score", { direction: "cinema", reason: "Compare finishes" });
      assert.equal(approval.darkroom, preset);
      const inherited = await draw();
      for (const side of ["preview", "video"] as const) {
        assert(difference(inherited[side], explicit[side]) === 0, preset);
      }
      keys.add(`cinema.darkroom="${preset}"`);
      keys.add(`channel.visual.darkroomPreset="${preset}"`);
    }
    const disabled = await draw("none", "blue");
    assert.deepEqual(disabled, raw);
    keys.add("cinema.claims[].shotId");
    keys.add('cinema.darkroom="none"');
    keys.add("cinema.darkroom");
    keys.add("channel.visual.darkroomPreset");
    return keys;
  } finally {
    engine.close();
    fs.rmSync(packageDir(slug), { recursive: true, force: true });
  }
}
