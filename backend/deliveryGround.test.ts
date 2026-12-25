/**
 * File Description: Covers the owner's 2026-11-28 decision that a video never ships on a plain slate
 * (docs/decisions/2026-11-28-every-film-has-a-textured-ground.md): the delivery gate refuses a film with no ground, the
 * default flat canvas ground, a flat plate, or a shot where the bare canvas shows instead of the film's one ground, each
 * with a plain reason; a film on a textured plate or a code-drawn textured SVG ground is delivered (the SVG drawn into
 * pixels and held to the plate's texture floor); a plain ground is delivered only when the design declares it with a
 * written reason, which is recorded beside the render; and the render job every render path goes through refuses a
 * ground-less film before any frame is drawn. The fixture is the illustrated stage's synthetic picture film,
 * built through the real design build, with one thing changed per case.
 * Inputs and outputs: the pictures-stage fixture package, swapped pictures and a stub renderer -> delivery gate assertions.
 * Used by: npm test (found by glob).
 */

import "./testSupport/fixtureVideosDir";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Film } from "../src/dl/schema";
import type { Scene } from "../src/dl/scene/types";
import { buildDesign } from "./designSpec/build";
import { readFilm } from "./pipeline/filmStore";
import { resolvePackageDir } from "./videoPackageLoader";
import { rasterSourceOf, storePicture, pictureFiles } from "./pictures/cache";
import { encodePng } from "./pictures/png";
import { flatPlatePicture, PICTURES_STAGE } from "./testSupport/pictureFixtures";
import { assertVideoDeliverable, groundGaps } from "./deliveryGround";
import { DeliveryRefusedError } from "./deliveryGate";
import { checkGround } from "./designCheck/pictures";
import { createRenderJob, type Renderer } from "./renderJob";
import { texturedGroundSvg, TEXTURED_GROUND_FILE } from "./testSupport/texturedGround";

const SLUG = "pictures-stage";
const BOTH = ["long", "reel"] as const;

/** Gives a film owner music and an owner effect (as backend/deliveryGate.test.ts does), so only its ground decides delivery. */
function scored(film: Film): Film {
  return { ...film, music: { src: `videos/${SLUG}/audio/music.wav`, volume: 1, duckUnderVoiceover: true }, sfx: [{ src: `videos/${SLUG}/audio/pop.wav`, timeSec: 1, volume: 1 }] };
}

/** Builds the fixture film through the real design build and returns a fresh, scored copy of it. */
function builtFilm(): Film {
  const status = buildDesign(SLUG, "hand-built");
  assert.equal(status.state, "passed", JSON.stringify(status.errors.concat(status.findings.map((f) => f.message))));
  return scored(structuredClone(readFilm(SLUG)!));
}

/** The film's one scene. */
const sceneOf = (film: Film) => film.scene as unknown as Scene;

/** Rewrites the fixture's design.json with `edit` for one test (restored, and the film rebuilt, afterwards). */
function editDesign(t: test.TestContext, edit: (design: Record<string, unknown>) => void): void {
  const file = path.join(resolvePackageDir(SLUG), "design", "design.json");
  const original = fs.readFileSync(file, "utf8");
  t.after(() => {
    fs.writeFileSync(file, original);
    buildDesign(SLUG, "hand-built");
  });
  const design = JSON.parse(original);
  edit(design);
  fs.writeFileSync(file, `${JSON.stringify(design, null, 2)}\n`);
}

/** Asserts that delivering both formats of a film is refused for its ground, with a message matching `reason`. */
function assertRefusedForGround(film: Film, reason: RegExp): void {
  assert.throws(
    () => assertVideoDeliverable(BOTH.map((format) => ({ film, format }))),
    (error: unknown) => {
      assert.ok(error instanceof DeliveryRefusedError);
      assert.match(error.message, new RegExp(`Delivery refused for "${SLUG}": every video needs music, sound effects, the end card and its own textured ground, and this one is missing ground`));
      assert.ok(error.gaps.every((gap) => gap.requirement === "ground"), JSON.stringify(error.gaps));
      assert.match(error.message, reason);
      return true;
    },
  );
}

test("owner decision 2026-11-28: a film on a textured plate has its own ground and is delivered in both formats", () => {
  const film = builtFilm();
  for (const format of BOTH) assert.deepEqual(groundGaps(film, format), []);
  assertVideoDeliverable(BOTH.map((format) => ({ film, format })));
});

test("owner decision 2026-11-28: a design that names no background builds on the default canvas, and delivery refuses it", (t) => {
  const file = path.join(resolvePackageDir(SLUG), "design", "design.json");
  const original = fs.readFileSync(file, "utf8");
  t.after(() => {
    fs.writeFileSync(file, original);
    buildDesign(SLUG, "hand-built");
  });
  const design = JSON.parse(original);
  delete design.background;
  fs.writeFileSync(file, `${JSON.stringify(design, null, 2)}\n`);
  assert.equal(buildDesign(SLUG, "hand-built").state, "passed", "the design build is not where the ground is enforced");
  const film = scored(readFilm(SLUG)!);
  assert.match(sceneOf(film).background.svgSource ?? "", /\/visuals\/canvas\.svg$/);
  assertRefusedForGround(film, /ground is the default canvas \(visuals\/canvas\.svg, which the design build writes when a design names no background\): a plain slate with no texture/);
});

test("owner decision 2026-11-28: a flat plate, a plain slate with no texture, is refused on its measured pixels", () => {
  const film = builtFilm();
  const pkg = resolvePackageDir(SLUG);
  const record = storePicture(pkg, { style: PICTURES_STAGE.style, prompt: "A wide empty dark floor, perfectly smooth, lit from the middle.", aspect: "1:1", tool: PICTURES_STAGE.tool, cutout: "none" }, encodePng(flatPlatePicture()), { seconds: 1 });
  sceneOf(film).background.raster = rasterSourceOf(`videos/${SLUG}`, { file: pictureFiles(record.fingerprint).png, record });
  assertRefusedForGround(film, /plate is flat: its fine texture measures [0-9.]+ grey levels \(at least 1\.6\), so it reads as a plain slate/);
});

test("owner decision 2026-11-28: a render with no ground (the plate faded out) is refused", () => {
  const film = builtFilm();
  sceneOf(film).background.opacity = 0;
  assertRefusedForGround(film, /the ground is drawn at opacity 0\.00 \(at least 0\.9\), so the bare canvas colour shows through it/);
});

test("owner decision 2026-11-28: a shot that falls back to the bare canvas instead of the film's one ground is refused", () => {
  const film = builtFilm();
  sceneOf(film).background.scale = 20;
  assertRefusedForGround(film, /the camera sees past the edge of the ground on the stage, so the bare canvas colour shows beside it/);
});

test("owner decision 2026-11-28: the render job every render path uses refuses a ground-less film before drawing a frame", async (t) => {
  const film = builtFilm();
  sceneOf(film).background.opacity = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-ground-job-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let drawn = 0;
  const renderer: Renderer = {
    prepare: () => {},
    checkDiskBudget: async () => {},
    render: async () => {
      drawn++;
    },
  };
  const job = createRenderJob({ film, format: "long", outPath: path.join(dir, "long.mp4"), profile: "final" }, renderer);
  await assert.rejects(job.run(), (error: unknown) => error instanceof DeliveryRefusedError && /missing ground/.test(error.message));
  assert.equal(drawn, 0, "no frame is drawn for a film without its own ground");
});

test("owner decision 2026-11-28 (D1): a plain ground declared with a written reason is delivered, and the reason is recorded beside the render", async (t) => {
  const reason = "A deliberately bare stage for a one-line title test.";
  editDesign(t, (design) => {
    design.background = { plain: reason };
  });
  assert.equal(buildDesign(SLUG, "hand-built").state, "passed");
  const film = scored(readFilm(SLUG)!);
  assert.deepEqual(film.plainGround, { reason });
  assertVideoDeliverable(BOTH.map((format) => ({ film, format })));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-plain-ground-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const outPath = path.join(dir, "long.mp4");
  const renderer: Renderer = { prepare: () => {}, checkDiskBudget: async () => {}, render: async (request) => fs.writeFileSync(request.outPath, "encoded") };
  await createRenderJob({ film, format: "long", outPath, profile: "final" }, renderer, {
    services: {
      checkBroll: () => {},
      retimeAudio: () => {},
      checkFinished: () => null,
      master: () => ({ status: "skipped", reason: "synthetic audio" }),
      probe: (format, file) => ({ format, path: file, width: 16, height: 16, fps: 30, durationSec: 0.1, sizeBytes: fs.statSync(file).size }),
    },
  }).run();
  assert.deepEqual(JSON.parse(fs.readFileSync(`${outPath}.render.json`, "utf8")).plainGround, { reason });
});

test("owner decision 2026-11-28 (D1): a plain ground with an empty reason is refused, at delivery and at the design", (t) => {
  const film = builtFilm();
  film.plainGround = { reason: "" };
  sceneOf(film).background = { ...sceneOf(film).background, raster: undefined, svgSource: `videos/${SLUG}/visuals/canvas.svg`, scale: 4.8 };
  fs.writeFileSync(path.join(resolvePackageDir(SLUG), "visuals", "canvas.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-300 -200 600 400"><rect x="-300" y="-200" width="600" height="400" fill="#0A0A0B"/></svg>\n`);
  assertRefusedForGround(film, /ground is the default canvas[\s\S]*declare `background: \{ "plain": "<one-line reason>" \}`/);
  editDesign(t, (design) => {
    design.background = { plain: "   " };
  });
  const status = buildDesign(SLUG, "hand-built");
  assert.equal(status.state, "failed");
  assert.match(status.errors.join("\n"), /a plain ground needs a written one-line reason/);
});

test("owner decision 2026-11-28 (D2): a code-drawn textured SVG ground is a real ground, measured on its drawn pixels like a plate", (t) => {
  fs.writeFileSync(path.join(resolvePackageDir(SLUG), TEXTURED_GROUND_FILE), texturedGroundSvg());
  // The shared ground spans 600 x 400 units; at scale 4.8 it covers the stage square like the default canvas.
  editDesign(t, (design) => {
    design.background = { file: TEXTURED_GROUND_FILE, scale: 4.8 };
  });
  const film = builtFilm();
  for (const format of BOTH) assert.deepEqual(groundGaps(film, format), []);
  assertVideoDeliverable(BOTH.map((format) => ({ film, format })));
});

test("owner decision 2026-11-28 (D2): an SVG ground of a few flat blocks is refused on its drawn pixels", (t) => {
  const file = "visuals/blocks.svg";
  fs.writeFileSync(path.join(resolvePackageDir(SLUG), file), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-300 -200 600 400"><rect x="-300" y="-200" width="600" height="400" fill="#0A0A0B"/><rect x="-120" y="-60" width="240" height="120" fill="#16161A"/></svg>\n`);
  editDesign(t, (design) => {
    design.background = { file, scale: 4.8 };
  });
  assertRefusedForGround(builtFilm(), /SVG ground is flat: drawn at its on-screen size its fine texture measures 0\.00 grey levels \(at least 1\.6\)/);
});

test("2026-12-25: a film with its own settings may stand on any ground its design chose, never on the one nobody chose", () => {
  const film = builtFilm();
  film.production = { ...film.production, tempo: "free" };
  const sheet = '<rect x="-300" y="-200" width="600" height="400" fill="#F2F1EE"/>';
  const standOn = (file: string, art = sheet): void => {
    sceneOf(film).background = { ...sceneOf(film).background, raster: undefined, svgSource: `videos/${SLUG}/visuals/${file}`, scale: 4.8 };
    fs.writeFileSync(path.join(resolvePackageDir(SLUG), "visuals", file), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-300 -200 600 400">${art}</svg>\n`);
  };
  const refusals = (): string => BOTH.flatMap((format) => groundGaps(film, format)).map((gap) => gap.message).join("\n");
  standOn("sheet.svg");
  assert.equal(refusals(), "");
  sceneOf(film).background.opacity = 0;
  assert.match(refusals(), /the bare canvas colour shows through it/);
  sceneOf(film).background.opacity = 1;
  standOn("canvas.svg");
  assert.match(refusals(), /stands on visuals\/canvas.svg[\s\S]*choose the ground of this film/);
  standOn("sheet.svg");
  film.production = { ...film.production, background: "textured" };
  assert.match(refusals(), /a plain slate with no texture/, "the owner asked for texture");
  film.production = { ...film.production, background: undefined };
  const gradient = '<defs><linearGradient id="g"><stop offset="0" stop-color="#F2F1EE"/><stop offset="1" stop-color="#8A8A8E"/></linearGradient></defs>';
  for (const seen of [gradient + sheet.replace("#F2F1EE", "url(#g)"), sheet.replace("/>", "><title>Sky</title></rect>"), sheet.replace("/>", ' opacity="0.6"/>').repeat(2)]) {
    standOn("sheet.svg", seen);
    assert.equal(refusals(), "", seen);
  }
  const clear = sheet.replace("/>", ' opacity="0"/>');
  for (const empty of [clear, `<g fill-opacity="0">${sheet}</g>`, `${clear}<circle r="1" fill="#F2F1EE"/>`]) {
    standOn("sheet.svg", empty);
    assert.match(refusals(), /paints nothing you can see/, empty);
  }
  const advice = (): string => checkGround(film, sceneOf(film), undefined, BOTH).filter((f) => f.severity === "warning").map((f) => f.message).join();
  standOn("sheet.svg");
  assert.match(advice(), /write one line why/, "an agent chose a flat ground without a reason");
  film.plainGround = { reason: "It is a letter." };
  assert.equal(advice() + refusals(), "");
  film.plainGround = undefined;
  film.production = { ...film.production, background: "plain" };
  assert.equal(advice() + refusals(), "", "the owner asked for a plain ground");
  standOn("canvas.svg");
  assert.equal(advice() + refusals(), "", "also the bare canvas");
  standOn("sheet.svg", clear);
  assert.match(refusals(), /paints nothing you can see/, "a mistake stays a mistake");
  film.production = { ...film.production, background: undefined };
  film.scene = undefined;
  film.theme = { ...film.theme, background: "smooth-dark" };
  assert.match(refusals(), /default theme, and nobody chose it/);
  film.theme = { ...film.theme, background: "parchment" };
  assert.equal(refusals(), "");
});
