/**
 * File Description: Behavioural tests that encode the captain's decision of 2026-12-13 (bring-your-own hand-over through MCP: AIDeos never calls a paid image or video service; the connected agent makes images with its own tools and hands them over, with take numbering, provenance and pin wiring, and no automatic rights) for the picture take list: `pictures add` records the model, seed, take number and the prompt the agent gave its tool beside the existing provenance, a replaced image stays as an earlier take, `pictures takes` lists them as Try 1, Try 2, `pin-take` makes a chosen take the pinned one without losing another, a take number never holds two images, re-adding an archived take makes it current under its own number, and the tool must be the label the design fingerprints. Runs on a copy of the pictures-stage fixture film in the throwaway videos directory.
 * Inputs and outputs: a copy of the pictures-stage fixture package and synthetic PNG files -> asserted records, take lists, pins and files.
 * Used by: npm test (found by glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getVideosDir } from "../videoPackageLoader";
import { addPicture, pictureTakes, pinPictureTake } from "./cli";
import { pictureFingerprint, pictureFiles, requestFor, type DeclaredPictures, type PictureRecord } from "./cache";
import { encodePng, sha256Hex } from "./png";
import { chipPicture, orbPicture, platePicture } from "../testSupport/pictureFixtures";

const FIXTURE = path.resolve(__dirname, "../../test_fixtures/packages/pictures-stage");

// A fresh copy of the fixture film with its generated pictures removed, so the test starts empty.
function film(t: test.TestContext): { id: string; pkg: string; designFile: string } {
  const id = `pictures-takes-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const pkg = path.join(getVideosDir(), id);
  fs.cpSync(FIXTURE, pkg, { recursive: true });
  fs.rmSync(path.join(pkg, "visuals/generated"), { recursive: true, force: true });
  t.after(() => fs.rmSync(pkg, { recursive: true, force: true }));
  return { id, pkg, designFile: path.join(pkg, "design/design.json") };
}

// Writes a PNG outside the package, as the agent's tool would hand it over.
function png(t: test.TestContext, draw: "orb" | "chip" | "plate"): { file: string; sha256: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-picture-take-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bytes = encodePng(draw === "orb" ? orbPicture() : draw === "chip" ? chipPicture() : platePicture());
  const file = path.join(dir, `${draw}.png`);
  fs.writeFileSync(file, bytes);
  return { file, sha256: sha256Hex(bytes) };
}

// The pinned sha256 of the orb in design.json.
function pinOf(designFile: string): string | undefined {
  return (JSON.parse(fs.readFileSync(designFile, "utf8")) as { pictures: DeclaredPictures }).pictures.items.find((i) => i.id === "orb")!.sha256;
}

test("pictures add records the model, seed, take and the prompt the agent gave its tool beside the existing provenance", (t) => {
  const { id, pkg, designFile } = film(t);
  const orb = png(t, "orb");
  const declared = (JSON.parse(fs.readFileSync(designFile, "utf8")) as { pictures: DeclaredPictures }).pictures;
  const request = requestFor(declared, declared.items.find((i) => i.id === "orb")!);
  const message = addPicture(id, "orb", orb.file, { seconds: 3, model: "image-model-y", seed: "77", givenPrompt: "an orb, exactly as I typed it", tool: request.tool }).message;
  assert.match(message, /stored orb as take 1 at/);
  const record = JSON.parse(fs.readFileSync(path.join(pkg, pictureFiles(pictureFingerprint(request)).record), "utf8")) as PictureRecord;
  assert.deepEqual(
    { take: record.take, model: record.model, seed: record.seed, givenPrompt: record.givenPrompt, tool: record.tool, sha256: record.sha256, seconds: record.seconds },
    { take: 1, model: "image-model-y", seed: "77", givenPrompt: "an orb, exactly as I typed it", tool: request.tool, sha256: orb.sha256, seconds: 3 },
  );
  assert.ok(record.prompt.length > 0, "the composed prompt is still recorded");
});

test("a replaced image stays as an earlier take: the list shows Try 1 and Try 2, and pin-take chooses either without losing the other", (t) => {
  const { id, pkg, designFile } = film(t);
  const orb = png(t, "orb");
  const chip = png(t, "chip");
  addPicture(id, "orb", orb.file, { seconds: 1, model: "m1", pin: true });
  addPicture(id, "orb", chip.file, { seconds: 2, model: "m2", replace: true });

  const takes = pictureTakes(id, "orb");
  assert.deepEqual(takes.map((x) => [x.take, x.record.sha256, x.current, x.pinned, x.record.model]), [
    [1, orb.sha256, false, true, "m1"],
    [2, chip.sha256, true, false, "m2"],
  ]);
  assert.equal(pinOf(designFile), orb.sha256, "adding take 2 without --pin leaves the approved pin on take 1");

  const message = pinPictureTake(id, "orb", 2);
  assert.match(message, /pinned take 2 of orb/);
  assert.equal(pinOf(designFile), chip.sha256);
  pinPictureTake(id, "orb", 1);
  assert.equal(pinOf(designFile), orb.sha256);
  const declared = (JSON.parse(fs.readFileSync(designFile, "utf8")) as { pictures: DeclaredPictures }).pictures;
  const files = pictureFiles(pictureFingerprint(requestFor(declared, declared.items.find((i) => i.id === "orb")!)));
  assert.equal(sha256Hex(fs.readFileSync(path.join(pkg, files.png))), orb.sha256, "take 1 is the current image again");
  assert.deepEqual(pictureTakes(id, "orb").map((x) => [x.take, x.current, x.pinned]), [[1, true, true], [2, false, false]], "take 2 is kept");
  assert.throws(() => pinPictureTake(id, "orb", 9), /no take 9/);
});

test("re-adding with replace an image already stored as an archived take makes it current under its own take number", (t) => {
  const { id } = film(t);
  const orb = png(t, "orb");
  const chip = png(t, "chip");
  addPicture(id, "orb", orb.file, { seconds: 1, model: "m1" });
  addPicture(id, "orb", chip.file, { seconds: 1, model: "m2", replace: true });
  const message = addPicture(id, "orb", orb.file, { seconds: 1, model: "m3", replace: true }).message;
  assert.match(message, /stored orb as take 1 at/);
  assert.deepEqual(pictureTakes(id, "orb").map((x) => [x.take, x.record.sha256, x.current, x.record.model]), [
    [1, orb.sha256, true, "m1"],
    [2, chip.sha256, false, "m2"],
  ], "no new take number, and the original record is kept");
  assert.throws(() => addPicture(id, "orb", chip.file, { seconds: 1, take: 3, replace: true }), /already take 2 of this picture/);
  pinPictureTake(id, "orb", 2);
  assert.deepEqual(pictureTakes(id, "orb").map((x) => [x.take, x.record.sha256, x.current]), [
    [1, orb.sha256, false],
    [2, chip.sha256, true],
  ]);
});

test("a take number never holds two different images", (t) => {
  const { id } = film(t);
  addPicture(id, "orb", png(t, "orb").file, { seconds: 1, take: 2 });
  assert.throws(() => addPicture(id, "orb", png(t, "chip").file, { seconds: 1, take: 2, replace: true }), /take 2 of this picture already holds a different image/);
  assert.throws(() => addPicture(id, "orb", png(t, "chip").file, { seconds: 1, take: 0 }), /take must be a whole number/);
});

test("the tool the agent names must be the label the design fingerprints", (t) => {
  const { id, pkg } = film(t);
  assert.throws(() => addPicture(id, "orb", png(t, "orb").file, { seconds: 1, tool: "some-other-tool" }), /design declares the tool .* not "some-other-tool".*fingerprint/s);
  assert.equal(fs.existsSync(path.join(pkg, "visuals/generated")), false, "a refused hand-over stores nothing");
});

test("pictures stored before takes existed list as Try 1 and Try 2 in date order, and a new take follows them", (t) => {
  const { id, pkg } = film(t);
  addPicture(id, "orb", png(t, "orb").file, { seconds: 1 });
  addPicture(id, "orb", png(t, "chip").file, { seconds: 1, replace: true });
  for (const name of fs.readdirSync(path.join(pkg, "visuals/generated")).filter((n) => n.endsWith(".json"))) {
    const file = path.join(pkg, "visuals/generated", name);
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    delete record.take;
    fs.writeFileSync(file, JSON.stringify(record));
  }
  assert.deepEqual(pictureTakes(id, "orb").map((x) => x.take), [1, 2]);
  addPicture(id, "orb", png(t, "plate").file, { seconds: 1, replace: true });
  assert.deepEqual(pictureTakes(id, "orb").map((x) => x.take), [1, 2, 3]);
});
