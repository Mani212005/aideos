/**
 * File Description: Behavioural test of `aideos pictures add` for the no-overwrite rule (follow-up to the PR 248 review, finding review-2): running add again for an unchanged prompt with a different image is refused unless `--replace` is given, and with it the previous original and record are kept under sha256-suffixed names so the pin can be restored. Runs on a copy of the pictures-stage fixture film inside the throwaway videos directory of the test process.
 * Inputs and outputs: a copy of the pictures-stage fixture package and two synthetic PNG files -> asserted CLI results, design.json pins and the files left in visuals/generated.
 * Used by: npm test (found by glob).
 */

import "../testSupport/fixtureVideosDir";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { addPicture } from "./cli";
import { archivedPictureFiles, pictureFingerprint, pictureFiles, requestFor, type DeclaredPictures } from "./cache";
import { picturesFilm, pngFile } from "../testSupport/pictureFixtures";
import { sha256Hex } from "../sha256";

const film = (t: test.TestContext) => picturesFilm(t, "pictures-no-overwrite");

test("pictures add refuses a different image for an unchanged prompt without --replace, and with --replace keeps the previous original and record under sha256-suffixed names", (t) => {
  const { id, pkg, designFile } = film(t);
  const orb = pngFile(t, "orb");
  const chip = pngFile(t, "chip");
  const declared = (JSON.parse(fs.readFileSync(designFile, "utf8")) as { pictures: DeclaredPictures }).pictures;
  const item = declared.items.find((i) => i.id === "orb")!;
  const fingerprint = pictureFingerprint(requestFor(declared, item));
  const files = pictureFiles(fingerprint);

  addPicture(id, "orb", orb.file, { seconds: 1, pin: true });
  const pinnedDesign = fs.readFileSync(designFile, "utf8");
  assert.equal((JSON.parse(pinnedDesign) as { pictures: DeclaredPictures }).pictures.items.find((i) => i.id === "orb")!.sha256, orb.sha256);
  const recordBefore = fs.readFileSync(path.join(pkg, files.record));

  assert.throws(() => addPicture(id, "orb", chip.file, { seconds: 2, pin: true }), /already holds a different image.*--replace/s);
  assert.equal(sha256Hex(fs.readFileSync(path.join(pkg, files.png))), orb.sha256, "the approved original is still there");
  assert.deepEqual(fs.readFileSync(path.join(pkg, files.record)), recordBefore);
  assert.equal(fs.readFileSync(designFile, "utf8"), pinnedDesign, "a refused add does not touch the pin in design.json");

  const message = addPicture(id, "orb", chip.file, { seconds: 2, replace: true }).message;
  assert.match(message, new RegExp(`kept the previous image \\(sha256 ${orb.sha256}\\)`));
  assert.equal(sha256Hex(fs.readFileSync(path.join(pkg, files.png))), chip.sha256, "the new image holds the fingerprint's name");
  const kept = archivedPictureFiles(fingerprint, orb.sha256);
  assert.equal(sha256Hex(fs.readFileSync(path.join(pkg, kept.png))), orb.sha256, "the previous original is kept");
  assert.deepEqual(fs.readFileSync(path.join(pkg, kept.record)), recordBefore, "and so is its record");
});
