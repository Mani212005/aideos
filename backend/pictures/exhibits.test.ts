/**
 * File Description: Behavioural tests of supplied-picture exhibits, encoding the owner's decisions of 2026-11-28 (T4: an exhibit that becomes a scene picture with its real pixels untouched; and of 2026-12-26: no rights class and no approval). Slice 1 covers the stored original with its source record, the pin that both engines refuse to see changed, the 1.5 times enlargement limit and the scene picture the design build produces. Slice 2 covers the zoom to a region of the original. Slice 3 covers highlight boxes in the original's pixels. Slice 4 covers the credit line, on by default.
 * Inputs and outputs: a synthetic chart PNG and the pictures-stage fixture package in the throwaway videos directory -> asserted stored files, records, build results and design findings.
 * Used by: npm test (found by glob).
 */

import "../testSupport/fixtureVideosDir";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildTimeline } from "../../src/dl/camera";
import { buildDesign } from "../designSpec/build";
import { prepareExhibitDesign } from "../designSpec/exhibits";
import type { DesignSpec } from "../designSpec/spec";
import { createCues, narrationTimingForFilm } from "../sceneKit/timing";
import { checkFilmDesign } from "../designCheck/designCheck";
import { readFilm } from "../pipeline/filmStore";
import { resolvePackageDir } from "../videoPackageLoader";
import type { Scene } from "../../src/dl/scene/types";
import { compileScene } from "../../src/dl/scene/compile";
import { stateMatrix } from "../designCheck/insetRegion";
import { exhibitFiles, resolveExhibit, storeExhibit, type ExhibitSource } from "./exhibits";
import { encodePng } from "./png";
import { paint } from "../testSupport/pictureFixtures";
import { sha256Hex } from "../sha256";

const SLUG = "pictures-stage";
const SOURCE: ExhibitSource = { url: "https://example.com/release", owner: "Example Lab", capturedOn: "2026-12-01" };

/** A flat-coloured chart-like picture (wide, with bars), saved as a PNG the way a screenshot would be. */
function chart(): Buffer {
  return encodePng(paint(600, 300, (x, y) => (Math.floor(x / 75) % 2 === 0 && y > 280 - Math.floor(x / 75) * 30 ? [90, 140, 220, 255] : [245, 245, 245, 255])));
}

/** Restores design.json after a case that changed it, then drops the case's exhibit files. */
function withDesign(t: test.TestContext, id: string, edit: (design: Record<string, unknown>) => void): void {
  const pkg = resolvePackageDir(SLUG);
  const file = path.join(pkg, "design/design.json");
  const before = fs.readFileSync(file, "utf8");
  t.after(() => {
    fs.writeFileSync(file, before);
    fs.rmSync(path.join(pkg, "evidence", id), { recursive: true, force: true });
    buildDesign(SLUG, "hand-built");
  });
  const design = JSON.parse(before) as Record<string, unknown>;
  edit(design);
  fs.writeFileSync(file, JSON.stringify(design, null, 2));
}

test("owner decision T4 (2026-11-28): an exhibit is stored byte for byte with a source record, and an identical retry is accepted", (t) => {
  const pkg = resolvePackageDir(SLUG);
  const id = "stored-chart";
  t.after(() => fs.rmSync(path.join(pkg, "evidence", id), { recursive: true, force: true }));
  const png = chart();
  const record = storeExhibit(pkg, id, png, SOURCE);
  const files = exhibitFiles(id);
  assert.deepEqual(fs.readFileSync(path.join(pkg, files.png)), png, "the original is kept byte for byte");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(pkg, files.record), "utf8")), { schema: "aideos.exhibit/1", source: SOURCE, sha256: sha256Hex(png), width: 600, height: 300 });
  assert.deepEqual(storeExhibit(pkg, id, png, SOURCE), record);
  assert.throws(() => storeExhibit(pkg, id, encodePng(paint(8, 8, () => [0, 0, 0, 255])), SOURCE), /already has different bytes or source details/);
  assert.deepEqual(fs.readFileSync(path.join(pkg, files.png)), png, "a refused store leaves the first original untouched");
});

test("owner decision (2026-12-26): an exhibit needs no rights or approval, a record that has them still opens, and a source without a web address is refused", (t) => {
  const pkg = resolvePackageDir(SLUG);
  t.after(() => fs.rmSync(path.join(pkg, "evidence"), { recursive: true, force: true }));
  assert.throws(() => storeExhibit(pkg, "no-link", chart(), { ...SOURCE, url: "not a link" }), /url/i);
  assert.ok(!fs.existsSync(path.join(pkg, exhibitFiles("no-link").png)), "a refused exhibit leaves no files");

  const stored = storeExhibit(pkg, "old-amber", chart(), SOURCE);
  const file = path.join(pkg, exhibitFiles("old-amber").record);
  fs.writeFileSync(file, JSON.stringify({ ...stored, source: { ...SOURCE, rights: "owner-approved-amber", approval: "Owner said yes on 2026-12-01" } }));
  assert.deepEqual(resolveExhibit(pkg, SLUG, "old-amber", stored.sha256).record, stored, "an old film opens, and the old fields are not read");
  assert.deepEqual(storeExhibit(pkg, "old-amber", chart(), SOURCE), stored, "the same picture stored again is accepted");
});

test("owner decision T4 (2026-11-28): the design build lowers an exhibit to a pinned scene picture drawn from the untouched original", (t) => {
  const pkg = resolvePackageDir(SLUG);
  const id = "bench-chart";
  const png = chart();
  storeExhibit(pkg, id, png, SOURCE);
  withDesign(t, id, (design) => {
    design.exhibits = [{ id, sha256: sha256Hex(png), shot: "chip", position: [960, 700], scale: 1, layer: 6 }];
  });
  const status = buildDesign(SLUG, "hand-built");
  assert.equal(status.state, "passed", JSON.stringify(status.errors.concat(status.findings.map((f) => f.message))));
  const prop = (readFilm(SLUG)!.scene as unknown as Scene).props.find((p) => p.assetId === id)!;
  assert.deepEqual(prop.raster, { src: `videos/${SLUG}/${exhibitFiles(id).png}`, width: 600, height: 300, sha256: sha256Hex(png), exhibit: { id, creditAssetId: `${id}-credit` } });
  assert.deepEqual(fs.readFileSync(path.join(pkg, exhibitFiles(id).png)), png);
});

test("owner decision T4 (2026-11-28): a changed original is refused by the build, and an exhibit shown past 1.5 output pixels per source pixel is an error", (t) => {
  const pkg = resolvePackageDir(SLUG);
  const id = "soft-chart";
  const png = chart();
  storeExhibit(pkg, id, png, SOURCE);
  withDesign(t, id, (design) => {
    design.exhibits = [{ id, sha256: sha256Hex(png), shot: "chip", position: [960, 700], scale: 3, layer: 6 }];
  });
  const enlarged = buildDesign(SLUG, "hand-built");
  assert.equal(enlarged.state, "failed");
  assert.match(JSON.stringify(enlarged.findings), /"rule":"resolution","severity":"error","where":"soft-chart".*output pixels per source pixel/);

  const design = JSON.parse(fs.readFileSync(path.join(pkg, "design/design.json"), "utf8")) as { exhibits: Array<{ scale: number }> };
  design.exhibits[0].scale = 1;
  fs.writeFileSync(path.join(pkg, "design/design.json"), JSON.stringify(design, null, 2));
  fs.writeFileSync(path.join(pkg, exhibitFiles(id).png), encodePng(paint(600, 300, () => [10, 10, 10, 255])));
  const tampered = buildDesign(SLUG, "hand-built");
  assert.equal(tampered.state, "failed");
  assert.match(JSON.stringify(tampered.errors), /not the pinned/);
});

test("owner decision T4 (2026-11-28): a focus zoom lands the region of the original on the picture's position, in the image's own pixels", (t) => {
  const pkg = resolvePackageDir(SLUG);
  const id = "zoom-chart";
  const png = chart();
  storeExhibit(pkg, id, png, SOURCE);
  const region = { x: 400, y: 50, width: 150, height: 100 };
  withDesign(t, id, (design) => {
    design.exhibits = [{ id, sha256: sha256Hex(png), shot: "chip", position: [960, 700], scale: 0.5, layer: 6, focus: { region, zoom: 2.4, start: "chip@0.2", end: "chip@0.6" } }];
  });
  const status = buildDesign(SLUG, "hand-built");
  assert.equal(status.state, "passed", JSON.stringify(status.errors.concat(status.findings.map((f) => f.message))));
  const frames = compileScene(readFilm(SLUG)!.scene as unknown as Scene, { clockMs: 0 }).frames;
  const states = frames.flatMap((frame) => frame.entities.filter((e) => e.entityId === id).map((e) => e.elementStates?.[id])).filter((state) => state !== undefined);
  const final = states.reduce((best, state) => (state.scaleX > best.scaleX ? state : best));
  assert.ok(Math.abs(final.scaleX - 2.4) < 1e-9, `the zoom reaches 2.4, got ${final.scaleX}`);
  const m = stateMatrix(final);
  const cx = region.x + region.width / 2 - 600 / 2, cy = region.y + region.height / 2 - 300 / 2;
  // The easing curve rounds its last frame, so a large pan can fall about 0.01 source pixels short; 0.05 is far below one output pixel.
  assert.ok(Math.abs(m.a * cx + m.c * cy + m.e) < 0.05 && Math.abs(m.b * cx + m.d * cy + m.f) < 0.05, "the region centre sits on the picture's position");
  assert.ok(states.every((state) => state.scaleX >= 1 && state.scaleX <= 2.4 + 1e-9), "the picture is never shown smaller than its start or larger than the zoom");
});

test("owner decision T4 (2026-11-28): a focus region outside the original, or cues that do not move forward inside the shot, are refused by the build", (t) => {
  const pkg = resolvePackageDir(SLUG);
  const id = "bad-focus";
  const png = chart();
  storeExhibit(pkg, id, png, SOURCE);
  const exhibit = { id, sha256: sha256Hex(png), shot: "chip", position: [960, 700], scale: 0.5, layer: 6 };
  withDesign(t, id, (design) => {
    design.exhibits = [{ ...exhibit, focus: { region: { x: 500, y: 50, width: 150, height: 100 }, zoom: 2, start: "chip@0.2", end: "chip@0.6" } }];
  });
  const outside = buildDesign(SLUG, "hand-built");
  assert.equal(outside.state, "failed");
  assert.match(JSON.stringify(outside.errors), /focus region lies outside the 600 x 300 original/);

  const file = path.join(pkg, "design/design.json");
  const design = JSON.parse(fs.readFileSync(file, "utf8")) as { exhibits: Array<Record<string, unknown>> };
  design.exhibits = [{ ...exhibit, focus: { region: { x: 400, y: 50, width: 150, height: 100 }, zoom: 2, start: "chip@0.6", end: "chip@0.2" } }];
  fs.writeFileSync(file, JSON.stringify(design, null, 2));
  const backwards = buildDesign(SLUG, "hand-built");
  assert.equal(backwards.state, "failed");
  assert.match(JSON.stringify(backwards.errors), /focus cues must make a forward move inside the exhibit shot/);
});

test("owner decision T4 (2026-11-28): highlight boxes are drawn in the original's pixels and zoom and move with the picture", (t) => {
  const pkg = resolvePackageDir(SLUG);
  const id = "boxed-chart";
  const png = chart();
  storeExhibit(pkg, id, png, SOURCE);
  const box = { x: 400, y: 50, width: 150, height: 100 };
  withDesign(t, id, (design) => {
    design.exhibits = [{ id, sha256: sha256Hex(png), shot: "chip", position: [960, 700], scale: 0.5, layer: 6, highlights: [box], focus: { region: box, zoom: 2.4, start: "chip@0.2", end: "chip@0.6" } }];
  });
  const status = buildDesign(SLUG, "hand-built");
  assert.equal(status.state, "passed", JSON.stringify(status.errors.concat(status.findings.map((f) => f.message))));
  const scene = readFilm(SLUG)!.scene as unknown as Scene;
  const overlay = scene.props.find((p) => p.assetId === `${id}-highlights`)!;
  assert.deepEqual(overlay.position, scene.props.find((p) => p.assetId === id)!.position, "the boxes share the picture's position");
  const art = fs.readFileSync(path.join(pkg, overlay.svgSource!.replace(`videos/${SLUG}/`, "")), "utf8");
  // The original is 600 x 300 and drawn around its own centre, so the box's top left is (400 - 300, 50 - 150).
  assert.equal((art.match(/<rect [^>]*x="100"[^>]*y="-100"[^>]*width="150"[^>]*height="100"/g) ?? []).length, 2, "a dark and a light stroke at the box");
  const frames = compileScene(scene, { clockMs: 0 }).frames;
  const zoomed = frames.filter((f) => f.entities.some((e) => e.entityId === id && e.elementStates?.[id]?.scaleX === 2.4));
  const lastShown = zoomed[zoomed.length - 1];
  const picture = lastShown.entities.find((e) => e.entityId === id)!.elementStates![id];
  const boxes = lastShown.entities.find((e) => e.entityId === `${id}-highlights`)!.elementStates!.highlights;
  assert.deepEqual([boxes.scaleX, boxes.translateX, boxes.translateY], [picture.scaleX, picture.translateX, picture.translateY], "the boxes zoom and move exactly with the picture");
});

test("owner decision T4 (2026-11-28): a highlight box outside the original is refused by the build", (t) => {
  const pkg = resolvePackageDir(SLUG);
  const id = "bad-box";
  const png = chart();
  storeExhibit(pkg, id, png, SOURCE);
  withDesign(t, id, (design) => {
    design.exhibits = [{ id, sha256: sha256Hex(png), shot: "chip", position: [960, 700], scale: 0.5, layer: 6, highlights: [{ x: 500, y: 250, width: 150, height: 100 }] }];
  });
  const status = buildDesign(SLUG, "hand-built");
  assert.equal(status.state, "failed");
  assert.match(JSON.stringify(status.errors), /highlight box lies outside the 600 x 300 original/);
});

test("owner decision T4 (2026-11-28): every exhibit carries a credit line naming the source record's owner, readable with the picture for at least two seconds", (t) => {
  const pkg = resolvePackageDir(SLUG);
  const id = "credited-chart";
  const png = chart();
  storeExhibit(pkg, id, png, SOURCE);
  withDesign(t, id, (design) => {
    design.exhibits = [{ id, sha256: sha256Hex(png), shot: "chip", position: [960, 640], scale: 0.5, layer: 6 }];
  });
  const status = buildDesign(SLUG, "hand-built");
  assert.equal(status.state, "passed", JSON.stringify(status.errors.concat(status.findings.map((f) => f.message))));
  const scene = readFilm(SLUG)!.scene as unknown as Scene;
  const credit = scene.props.find((p) => p.assetId === `${id}-credit`)!;
  assert.match(fs.readFileSync(path.join(pkg, credit.svgSource!.replace(`videos/${SLUG}/`, "")), "utf8"), />Source: Example Lab</);
  assert.deepEqual(credit.position, { x: 960, y: 640 + 75 + 60 }, "by default the credit sits just under the picture");
  assert.deepEqual(checkFilmDesign(readFilm(SLUG)!).findings.filter((f) => f.rule === "exhibit-credit" || f.rule === "provenance"), []);
});

test("owner decision T4 (2026-11-28): a credit that cannot be read inside the frame, or artwork that no longer matches the source record, fails the design check", (t) => {
  const pkg = resolvePackageDir(SLUG);
  const id = "hidden-credit";
  const png = chart();
  storeExhibit(pkg, id, png, SOURCE);
  withDesign(t, id, (design) => {
    design.exhibits = [{ id, sha256: sha256Hex(png), shot: "chip", position: [960, 640], scale: 0.5, layer: 6, creditPosition: [960, 1900] }];
  });
  const hidden = buildDesign(SLUG, "hand-built");
  assert.equal(hidden.state, "failed");
  assert.match(JSON.stringify(hidden.findings), /"rule":"exhibit-credit","severity":"error","where":"hidden-credit"/);

  const file = path.join(pkg, "design/design.json");
  const design = JSON.parse(fs.readFileSync(file, "utf8")) as { exhibits: Array<Record<string, unknown>> };
  delete design.exhibits[0].creditPosition;
  fs.writeFileSync(file, JSON.stringify(design, null, 2));
  assert.equal(buildDesign(SLUG, "hand-built").state, "passed");
  const film = readFilm(SLUG)!;
  const credit = (film.scene as unknown as Scene).props.find((p) => p.assetId === `${id}-credit`)!;
  const artFile = path.join(pkg, credit.svgSource!.replace(`videos/${SLUG}/`, ""));
  const original = fs.readFileSync(artFile, "utf8");
  t.after(() => fs.writeFileSync(artFile, original));
  fs.writeFileSync(artFile, original.replace("Example Lab", "Someone Else"));
  const changed = checkFilmDesign(film).findings.filter((f) => f.rule === "provenance" && f.severity === "error");
  assert.match(JSON.stringify(changed), /source credit artwork is missing or has changed/);
});

test("owner wish (2026-12-27): a picture that names its shot is on screen from the first frame of that shot to its last, and in no other", (t) => {
  withDesign(t, "held-orb", (design) => {
    const { assets, clips } = design as { assets: Array<Record<string, unknown>>; clips: Array<{ id: string }> };
    assets.find((asset) => asset.id === "orb")!.shot = "orb";
    design.clips = clips.filter(({ id }) => id !== "orb-in");
  });
  const status = buildDesign(SLUG, "hand-built");
  assert.equal(status.state, "passed", JSON.stringify(status.errors.concat(status.findings.map((f) => f.message))));
  const film = readFilm(SLUG)!;
  const shot = buildTimeline(film, film.voiceover?.durationSec).find((timed) => timed.shot.id === "orb")!;
  const shown = compileScene(film.scene as unknown as Scene, { clockMs: 0 }).frames.flatMap(({ entities }, frame) => {
    const opacity = entities.find((entity) => entity.entityId === "orb")?.elementStates?.orb?.opacity ?? 0;
    assert.ok(opacity === 0 || opacity === 1, `frame ${frame} shows the picture at ${opacity}`);
    return opacity ? [frame] : [];
  });
  assert.deepEqual([shown[0], shown[shown.length - 1], shown.length], [shot.from, shot.to - 1, shot.to - shot.from]);
});

test("a picture that names its shot is refused with opacity clips of its own or an unknown shot, and leaves a Short together with that shot", () => {
  const spec = JSON.parse(fs.readFileSync(path.join(resolvePackageDir(SLUG), "design/design.json"), "utf8")) as DesignSpec;
  const held = (shot: string, clips = spec.clips.filter(({ id }) => id !== "orb-in")) => ({ ...spec, clips, assets: spec.assets.map((asset) => (asset.id === "orb" ? { ...asset, shot } : asset)) }) as DesignSpec;
  const film = readFilm(SLUG)!;
  const timing = narrationTimingForFilm(film, []);
  const prepare = (design: DesignSpec, collapsed?: Map<string, number>) => prepareExhibitDesign(resolvePackageDir(SLUG), SLUG, design, createCues(timing, film.fps, { collapsed }), film.fps).spec;
  assert.throws(() => prepare(held("orb", spec.clips)), /"orb" names its shot "orb".*take out its opacity clips/);
  assert.throws(() => prepare(held("nowhere")), /Picture "orb" in shot "nowhere"/);
  const short = prepare(held("orb"), new Map([["orb", 10]]));
  assert.ok(!short.assets.some(({ id }) => id === "orb") && !short.clips.some(({ asset }) => asset === "orb"));
});
