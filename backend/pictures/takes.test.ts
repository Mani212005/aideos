/**
 * File Description: Behavioural tests that encode the captain's decision of 2026-12-13 (bring-your-own hand-over through MCP: AIDeos never calls a paid image or video service; the connected agent makes images with its own tools and hands them over, with take numbering, provenance and pin wiring, and no automatic rights) for the picture take list: `pictures add` records the model, seed, take number and the prompt the agent gave its tool beside the existing provenance, a replaced image stays as an earlier take, `pictures takes` lists them as Try 1, Try 2, `pin-take` makes a chosen take the pinned one without losing another, a take number never holds two images, re-adding an archived take makes it current under its own number, and the tool must be the label the design fingerprints. Runs on a copy of the pictures-stage fixture film in the throwaway videos directory.
 * Inputs and outputs: a copy of the pictures-stage fixture package and synthetic PNG files -> asserted records, take lists, pins and files.
 * Used by: npm test (found by glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { addPicture, pictureTakes, pinPictureTake } from "./cli";
import { pictureFingerprint, pictureFiles, requestFor, type DeclaredPictures, type PictureRecord } from "./cache";
import { encodePng } from "./png";
import { picturesFilm, pngFile as png } from "../testSupport/pictureFixtures";
import { sha256Hex } from "../sha256";

const film = (t: test.TestContext) => picturesFilm(t, "pictures-takes");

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
  const third = path.join(pkg, "third.png");
  fs.writeFileSync(third, encodePng({ width: 2, height: 2, rgba: new Uint8Array(16) }));
  addPicture(id, "orb", third, { seconds: 1, replace: true });
  assert.deepEqual(pictureTakes(id, "orb").map((x) => x.take), [1, 2, 3]);
});

test("pictures stored before takes existed keep Try 1 and Try 2 even when a newer picture has the same time stamp", (t) => {
  const { id, pkg } = film(t);
  addPicture(id, "orb", png(t, "orb").file, { seconds: 1 });
  addPicture(id, "orb", png(t, "chip").file, { seconds: 1, replace: true });
  const generated = path.join(pkg, "visuals/generated");
  const records = () => fs.readdirSync(generated).filter((n) => n.endsWith(".json")).map((n) => path.join(generated, n));
  for (const file of records()) {
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    delete record.take;
    fs.writeFileSync(file, JSON.stringify(record));
  }
  const earlier = pictureTakes(id, "orb").map((x) => x.record.sha256).sort();
  // A third picture whose hash sorts between the two earlier ones: with equal time stamps it then lands between them in the list.
  let third = "";
  for (let n = 0; n < 500 && !third; n++) {
    const file = path.join(pkg, `third-${n}.png`);
    fs.writeFileSync(file, encodePng({ width: 2, height: 2, rgba: new Uint8Array(16).fill(n % 256, 0, 16).map((v, i) => (i === 0 ? n >> 8 : i === 1 ? n & 255 : v)) }));
    const sha = sha256Hex(fs.readFileSync(file));
    if (sha > earlier[0] && sha < earlier[1]) third = file;
  }
  assert.ok(third, "a picture with a hash between the two earlier ones was found");
  addPicture(id, "orb", third, { seconds: 1, replace: true });
  // One moment for every record, as when the clock gives the same millisecond to three pictures.
  for (const file of records()) {
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    record.createdAt = "2026-12-28T00:00:00.000Z";
    fs.writeFileSync(file, JSON.stringify(record));
  }
  assert.deepEqual(pictureTakes(id, "orb").map((x) => x.take), [1, 2, 3], "three pictures, three different take numbers, in order");
});
