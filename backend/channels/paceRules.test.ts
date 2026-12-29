/**
 * File Description: Tests that camera motion (`hasMove`), story hold length (`stage-hold`), and explainer runsheet caps
 * (25 s device cap, back-to-back devices, 3 accents, 90 s canvas/text-beat return, and minimum film length) are scoped to
 * explainer pace (`tempo: "quick"` or legacy films without own settings), while films free of that rule (`tempo: "free"`,
 * the default for channels without a `tempo` rule) may use a fixed camera without a zoom hack, calm holds, short runtimes,
 * and custom runsheets. Structural rules and the camera speed limit still apply everywhere.
 * Inputs and outputs: throwaway channels, vision answers, film manifests, and copies of pictures-stage built via
 * `buildDesign` -> assertions on `parseFilm`, `checkFilmDesign`, and `buildDesign`.
 * Used by: bun run test / npm test (backend glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { environment } from "../env";
import { requiresExplainerPace } from "../../src/dl/productionControls";
import { filmSchema, parseFilm, type Film } from "../../src/dl/schema";
import { buildDesign } from "../designSpec/build";
import { renderDesignBrief } from "../designSpec/brief";
import { checkFilmDesign } from "../designCheck/designCheck";
import { settleFilm } from "../filmSettings";
import { readFilm } from "../pipeline/filmStore";
import { answersFor as answers } from "../testSupport/visionAnswers";
import { getVideosDir } from "../videoPackageLoader";
import { EXPLAINER_RULES } from "./rules";
import { initChannelProfile, updateChannelRules } from "./store";

const channels = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-pace-rules-"));
const previous = environment.AIDEOS_CHANNELS_DIR;
environment.AIDEOS_CHANNELS_DIR = channels;
initChannelProfile("quick-explainers", "tech-explainer");
updateChannelRules("quick-explainers", () => EXPLAINER_RULES);
initChannelProfile("calm-cinema", "multi-style-lab");

after(() => {
  fs.rmSync(channels, { recursive: true, force: true });
  if (previous === undefined) delete environment.AIDEOS_CHANNELS_DIR;
  else environment.AIDEOS_CHANNELS_DIR = previous;
});

function baseFilm(production?: Film["production"]): Film {
  return {
    id: "pace-schema-test",
    title: "Pace Schema Test",
    fps: 30,
    ...(production ? { production } : {}),
    chapters: ["One"],
    canvas: {
      nodes: [
        { id: "a", label: "A", x: -200, y: 0, w: 200, h: 64 },
        { id: "b", label: "B", x: 200, y: 0, w: 200, h: 64 },
      ],
      edges: [{ from: "a", to: "b", dashed: false }],
    },
    shots: [
      {
        id: "s1",
        dur: 5,
        look: "a",
        move: "cut",
        stage: "frame",
        drift: false,
        zoom: 1,
        blocks: [{ c: "TextReveal", text: "Short", size: "headline" }],
      },
    ],
  } as Film;
}

function fixedCameraHoldPackage(t: test.TestContext, slug: string, controls: Film["production"]): { id: string; pkg: string } {
  const id = `${slug}-${process.pid}`;
  const pkg = path.join(getVideosDir(), id);
  fs.cpSync(path.resolve(__dirname, "../testSupport/fixtures/packages/pictures-stage"), pkg, { recursive: true });
  t.after(() => fs.rmSync(pkg, { recursive: true, force: true }));
  const filmPath = path.join(pkg, "film.json");
  const raw = JSON.parse(fs.readFileSync(filmPath, "utf8").split("pictures-stage").join(id)) as Record<string, unknown>;
  raw.production = controls;
  // Short 5 s film (below the 8.3 s / 10 s explainer floor) with a calm hold.
  raw.shots = [
    {
      id: "plate",
      ch: "Stage",
      dur: 5,
      stage: "none",
      look: "a",
      move: "cut",
      drift: false,
      zoom: 1,
      scriptText: "One calm fixed frame holds while the voice speaks.",
      blocks: [],
    },
  ];
  raw.voiceover = { src: `videos/${id}/voiceover.wav`, durationSec: 5 };
  fs.writeFileSync(filmPath, JSON.stringify(raw, null, 2));

  // Design with an explicit static fixed camera (two identical poses, zero 1.01 zoom hack) and a > 2.5 s hold.
  const designPath = path.join(pkg, "design/design.json");
  const design = JSON.parse(fs.readFileSync(designPath, "utf8")) as Record<string, unknown>;
  design.clips = [
    {
      id: "orb-in",
      asset: "orb",
      targets: ["orb"],
      property: "opacity",
      from: 0,
      to: 1,
      start: "plate",
      end: "plate@0.2",
    },
  ];
  design.camera = [
    { id: "fixed-start", at: "plate", center: [900, 940], zoom: 1.15 },
    { id: "fixed-end", at: "end", center: [900, 940], zoom: 1.15 },
  ];
  fs.writeFileSync(designPath, JSON.stringify(design, null, 2));
  fs.writeFileSync(path.join(pkg, "voiceover_words.json"), JSON.stringify({ words: [] }, null, 2));
  return { id, pkg };
}

test("requiresExplainerPace keeps legacy and quick-tempo films gated and frees tempo:free films", () => {
  assert.equal(requiresExplainerPace(undefined), true);
  assert.equal(requiresExplainerPace({}), true);
  assert.equal(requiresExplainerPace({ tempo: "quick" }), true);
  assert.equal(requiresExplainerPace({ tempo: "free" }), false);
});

test("filmSchema runsheet caps hold on quick/legacy films and lift on tempo:free films while structural rules still hold", () => {
  const quickControls = settleFilm(answers("quick-explainers"), undefined).controls;
  const freeControls = settleFilm(answers("calm-cinema"), undefined).controls;

  // 1) Short 5 s film
  assert.equal(filmSchema.safeParse(baseFilm(quickControls)).success, false);
  assert.equal(filmSchema.safeParse(baseFilm(undefined)).success, false);
  assert.equal(filmSchema.safeParse(baseFilm(freeControls)).success, true);

  // 2) Device > 25 s, back-to-back identical devices, > 3 accents, > 90 s away from canvas & text beat
  const makeUnrestricted = (production?: Film["production"]): Film => ({
    ...baseFilm(production),
    shots: [
      {
        id: "d1", dur: 35, look: "a", move: "cut", stage: "anchor", drift: false, zoom: 1,
        blocks: [
          { c: "TokenStrip", tokens: ["one", "two", "three"], lit: [0] },
          { c: "StatCounter", to: 10, label: "a", format: "plain" },
          { c: "StatCounter", to: 20, label: "b", format: "plain" },
          { c: "StatCounter", to: 30, label: "c", format: "plain" },
        ],
      },
      {
        id: "d2", dur: 65, look: "a", move: "pan", stage: "anchor", drift: false, zoom: 1,
        blocks: [{ c: "TokenStrip", tokens: ["four", "five", "six"], lit: [0] }],
      },
    ],
  } as Film);

  const quickRes = filmSchema.safeParse(makeUnrestricted(quickControls));
  assert.equal(quickRes.success, false);
  const quickMsgs = quickRes.success ? "" : quickRes.error.issues.map((i) => i.message).join("\n");
  assert.match(quickMsgs, /no device may hold past 25s/);
  assert.match(quickMsgs, /TokenStrip follows itself/);
  assert.match(quickMsgs, /limit is 3/);
  assert.match(quickMsgs, /without a text beat/);
  assert.match(quickMsgs, /away from the canvas/);

  assert.equal(filmSchema.safeParse(makeUnrestricted(freeControls)).success, true, "tempo:free lifts all explainer runsheet caps");

  // 3) Structural rules STILL fail on tempo:free
  const broken = baseFilm(freeControls);
  broken.shots[0].blocks = [];
  assert.equal(filmSchema.safeParse(broken).success, false, "empty blocks on stage:frame still fails");
  broken.shots[0].look = "no-such-node";
  assert.equal(filmSchema.safeParse(broken).success, false, "unknown node still fails");
});

test("real buildDesign run: quick-explainers rejects static camera, calm hold and short length; calm-cinema passes all three while keeping the camera speed limit", (t) => {
  const quickControls = settleFilm(answers("quick-explainers"), undefined).controls;
  const freeControls = settleFilm(answers("calm-cinema"), undefined).controls;

  // Quick channel: 5 s film fails schema, and even a 10 s film fails static camera + stage-hold.
  const quickShort = fixedCameraHoldPackage(t, "pace-quick-short", quickControls);
  const quickShortStatus = buildDesign(quickShort.id, "hand-built");
  assert.equal(quickShortStatus.state, "failed");
  assert.match(quickShortStatus.errors.join("\n"), /film is under/);

  const quickLong = fixedCameraHoldPackage(t, "pace-quick-long", quickControls);
  const qFilmPath = path.join(quickLong.pkg, "film.json");
  const qRaw = JSON.parse(fs.readFileSync(qFilmPath, "utf8")) as { shots: Array<{ dur: number }>; voiceover: { durationSec: number } };
  qRaw.shots[0].dur = 10;
  qRaw.voiceover.durationSec = 10;
  fs.writeFileSync(qFilmPath, JSON.stringify(qRaw, null, 2));
  const quickLongStatus = buildDesign(quickLong.id, "hand-built");
  assert.equal(quickLongStatus.state, "failed");
  assert.ok(quickLongStatus.findings.some((f) => f.rule === "camera" && /no moves/.test(f.message)), JSON.stringify(quickLongStatus.findings));
  assert.ok(quickLongStatus.findings.some((f) => f.rule === "stage-hold"), JSON.stringify(quickLongStatus.findings));

  // Free channel: 5 s film with static fixed camera (no 1.01 hack) and 4 s hold passes buildDesign cleanly!
  const freePkg = fixedCameraHoldPackage(t, "pace-free", freeControls);
  const freeStatus = buildDesign(freePkg.id, "hand-built");
  assert.equal(freeStatus.state, "passed", JSON.stringify([...freeStatus.errors, ...freeStatus.findings]));
  const builtFree = readFilm(freePkg.id)!;
  assert.deepEqual(checkFilmDesign(builtFree).findings.filter((f) => f.rule === "camera" || f.rule === "stage-hold"), []);
  assert.match(renderDesignBrief(parseFilm(builtFree)), /A fixed camera is allowed/);

  // Camera speed limit still holds on tempo:free (owned by engine worker).
  const fastFilm = structuredClone(builtFree);
  fastFilm.scene!.camera = {
    keyframes: [
      { frame: 0, center: { x: 0, y: 960 }, zoom: 1 },
      { frame: 30, center: { x: 1000, y: 960 }, zoom: 1 },
    ],
  };
  assert.ok(
    checkFilmDesign(fastFilm).findings.some((f) => f.rule === "camera" && /speed limit/.test(f.message)),
    "camera speed limit must still apply on tempo:free",
  );
});
