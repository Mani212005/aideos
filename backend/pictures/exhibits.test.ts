/**
 * File Description: Behavioural tests of supplied-picture exhibits, encoding the owner's decisions of 2026-11-28 (T4: an exhibit that becomes a scene picture with its real pixels untouched; T5: other people's footage only on the green list, an amber item needs the owner's yes each time). Slice 1 covers the stored original with its source record, the pin that both engines refuse to see changed, the 1.5 times enlargement limit and the scene picture the design build produces.
 * Inputs and outputs: a synthetic chart PNG and the pictures-stage fixture package in the throwaway videos directory -> asserted stored files, records, build results and design findings.
 * Used by: npm test (found by glob).
 */

import "../testSupport/fixtureVideosDir";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildDesign } from "../designSpec/build";
import { readFilm } from "../pipeline/filmStore";
import { resolvePackageDir } from "../videoPackageLoader";
import type { Scene } from "../../src/dl/scene/types";
import { exhibitFiles, storeExhibit, type ExhibitSource } from "./exhibits";
import { encodePng, sha256Hex } from "./png";
import { paint } from "../testSupport/pictureFixtures";

const SLUG = "pictures-stage";
const SOURCE: ExhibitSource = { url: "https://example.com/release", owner: "Example Lab", capturedOn: "2026-12-01", rights: "public-release-chart" };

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

test("owner decision T5 (2026-11-28): an amber exhibit needs the owner's approval recorded, and a source without a web address is refused", (t) => {
  const pkg = resolvePackageDir(SLUG);
  t.after(() => fs.rmSync(path.join(pkg, "evidence"), { recursive: true, force: true }));
  assert.throws(() => storeExhibit(pkg, "amber-shot", chart(), { ...SOURCE, rights: "owner-approved-amber" }), /approval/);
  assert.throws(() => storeExhibit(pkg, "no-link", chart(), { ...SOURCE, url: "not a link" }), /url/i);
  assert.ok(!fs.existsSync(path.join(pkg, exhibitFiles("amber-shot").png)), "a refused exhibit leaves no files");
  storeExhibit(pkg, "approved-amber", chart(), { ...SOURCE, rights: "owner-approved-amber", approval: "Owner said yes on 2026-12-01 in the terminal" });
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
  assert.deepEqual(prop.raster, { src: `videos/${SLUG}/${exhibitFiles(id).png}`, width: 600, height: 300, sha256: sha256Hex(png), exhibit: { id } });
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
