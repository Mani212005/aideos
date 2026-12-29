/**
 * File Description: Behavioural tests of the picture cache, encoding the captain's decision for the illustrated stage, phase 1 (option A of the mixed-media research), item 3: an image cache like the per-line voice cache whose fingerprint is the style paragraph, the object prompt, the aspect ratio, the tool label and the cut-out settings; each picture is stored as visuals/generated/<fingerprint>.png with a small record (prompt, date, seconds, sha256); the design pins each approved image by sha256; rebuilding with unchanged prompts makes no request; originals are kept byte for byte (provenance data included), and a different image for a fingerprint that already has one is refused unless explicitly replaced, in which case the previous original and record are kept under sha256-suffixed names so its pin can be restored (follow-up to the PR 248 review, finding review-2).
 * Also the owner's 2026-11-28 per-picture tool record: a picture may name the tool that really made it, recorded in its record, while records stored before that still load and verify.
 * Inputs and outputs: synthetic pictures in a throwaway package directory -> asserted fingerprints, files, records and build errors.
 * Used by: npm test (found by glob).
 */

import "../testSupport/fixtureVideosDir";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { archivedPictureFiles, pictureFingerprint, pictureFiles, requestFor, resolvePinnedPictures, storePicture, type DeclaredPictures } from "./cache";
import { encodePng } from "./png";
import { chipPicture, orbPicture } from "../testSupport/pictureFixtures";
import { sha256Hex } from "../sha256";

/** A throwaway package directory. */
function pkg(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-pictures-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Builds a synthetic PNG carrying a provenance tEXt chunk to verify the cache keeps bytes untouched. */
function syntheticPng(kind: "orb" | "chip"): Buffer {
  const png = encodePng(kind === "orb" ? orbPicture() : chipPicture());
  const text = Buffer.from("tEXtSource\u0000synthetic-provenance", "latin1");
  const chunk = Buffer.concat([Buffer.from([0, 0, 0, text.length - 4]), text, Buffer.from([0, 0, 0, 0])]);
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}

const PICTURES: DeclaredPictures = {
  style: "Quiet dark stage, soft violet glow from below, smooth matte surfaces.",
  tool: "codex-imagegen",
  items: [
    { id: "orb", prompt: "One smooth glass sphere glowing softly in violet.", aspect: "1:1", cutout: "generator-alpha" },
    { id: "chip", prompt: "One square matte processor die with a lighter rim.", aspect: "1:1", cutout: "generator-alpha" },
  ],
};

test("the fingerprint covers the style paragraph, the object prompt, the aspect ratio, the tool label and the cut-out settings", () => {
  const base = { style: PICTURES.style, prompt: PICTURES.items[0].prompt, aspect: "1:1" as const, tool: "codex-imagegen", cutout: "generator-alpha" };
  const fingerprint = pictureFingerprint(base);
  assert.equal(pictureFingerprint({ ...base }), fingerprint, "the same inputs give the same fingerprint");
  for (const change of [{ style: `${base.style} Brighter.` }, { prompt: `${base.prompt} Larger.` }, { aspect: "16:9" as const }, { tool: "other-tool" }, { cutout: "local-vision" }]) {
    assert.notEqual(pictureFingerprint({ ...base, ...change }), fingerprint, `changing ${Object.keys(change)[0]} changes the fingerprint`);
  }
});

test("each picture is stored as visuals/generated/<fingerprint>.png, byte for byte, with a record of prompt, date, seconds and sha256", (t) => {
  const dir = pkg(t);
  for (const [index, item] of PICTURES.items.entries()) {
    const request = requestFor(PICTURES, item);
    const stored = storePicture(dir, request, syntheticPng(index % 2 === 0 ? "orb" : "chip"), { seconds: 54.3 });
    const files = pictureFiles(pictureFingerprint(request));
    assert.equal(files.png, `visuals/generated/${stored.fingerprint}.png`);
    const bytes = fs.readFileSync(path.join(dir, files.png));
    assert.ok(bytes.includes(Buffer.from("synthetic-provenance", "latin1")), "the generator's metadata is kept: the file is never re-encoded");
    const record = JSON.parse(fs.readFileSync(path.join(dir, files.record), "utf8"));
    assert.equal(record.sha256, sha256Hex(bytes));
    assert.equal(record.seconds, 54.3);
    assert.ok(record.prompt.includes(PICTURES.style) && record.prompt.includes(item.prompt), "the record keeps the exact prompt, with the style paragraph pasted in");
    assert.ok(!Number.isNaN(Date.parse(record.createdAt)), "the record is dated");
  }
});

test("the design pins each approved image by sha256: an unpinned, missing or changed picture fails the build with what to do", (t) => {
  const dir = pkg(t);
  const none = resolvePinnedPictures(dir, PICTURES, "videos/probe");
  assert.match(none.errors.join("\n"), /picture "orb" has no image for its current prompt yet/);
  const records = Object.fromEntries(PICTURES.items.map((item, index) => {
    const record = storePicture(dir, requestFor(PICTURES, item), syntheticPng(index % 2 === 0 ? "orb" : "chip"), { seconds: 1 });
    return [item.id, record];
  }));
  const unpinned = resolvePinnedPictures(dir, PICTURES, "videos/probe");
  assert.match(unpinned.errors.join("\n"), /picture "orb" is not approved yet: .*pin it with "sha256": "[0-9a-f]{64}"/);
  const pinned: DeclaredPictures = { ...PICTURES, items: PICTURES.items.map((i) => ({ ...i, sha256: records[i.id].sha256 })) };
  const ok = resolvePinnedPictures(dir, pinned, "videos/probe");
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.sources.orb, { src: `videos/probe/${pictureFiles(records.orb.fingerprint).png}`, width: 32, height: 32, sha256: records.orb.sha256 });
  const wrong: DeclaredPictures = { ...pinned, items: [{ ...pinned.items[0], sha256: "0".repeat(64) }, pinned.items[1]] };
  assert.match(resolvePinnedPictures(dir, wrong, "videos/probe").errors.join("\n"), /picture "orb" is pinned to 0{64} but its prompt now gives/);
});

/** The request of the first test picture, and its fingerprint. */
function orbRequest() {
  const item = PICTURES.items[0];
  const request = { style: PICTURES.style, prompt: item.prompt, aspect: item.aspect, tool: PICTURES.tool, cutout: item.cutout };
  return { request, files: pictureFiles(pictureFingerprint(request)), fingerprint: pictureFingerprint(request) };
}

test("storing a different image for an existing fingerprint is refused without replace and leaves the approved original and its record untouched", (t) => {
  const dir = pkg(t);
  const { request, files } = orbRequest();
  const approved = encodePng(orbPicture());
  const first = storePicture(dir, request, approved, { seconds: 1, createdAt: new Date("2026-11-20T00:00:00Z") });
  const pngBefore = fs.readFileSync(path.join(dir, files.png));
  const recordBefore = fs.readFileSync(path.join(dir, files.record));

  assert.throws(() => storePicture(dir, request, encodePng(chipPicture()), { seconds: 2 }), /already holds a different image.*--replace/s);

  assert.deepEqual(fs.readFileSync(path.join(dir, files.png)), pngBefore, "the approved original is byte for byte unchanged");
  assert.deepEqual(fs.readFileSync(path.join(dir, files.record)), recordBefore, "its record is unchanged");
  assert.equal(sha256Hex(pngBefore), first.sha256);
  assert.deepEqual(fs.readdirSync(path.join(dir, "visuals/generated")).sort(), [path.basename(files.png), path.basename(files.record)].sort(), "no stray or archived files");

  const again = storePicture(dir, request, approved, { seconds: 9, createdAt: new Date("2027-01-01T00:00:00Z") });
  assert.deepEqual(again, first, "storing the identical bytes again is a no-op that keeps the first record");
  assert.deepEqual(fs.readFileSync(path.join(dir, files.record)), recordBefore);
});

test("with replace the previous original and record are kept under sha256-suffixed names, and copying them back restores the old pin", (t) => {
  const dir = pkg(t);
  const { request, files, fingerprint } = orbRequest();
  const first = storePicture(dir, request, encodePng(orbPicture()), { seconds: 1, createdAt: new Date("2026-11-20T00:00:00Z") });
  const oldPng = fs.readFileSync(path.join(dir, files.png));
  const oldRecord = fs.readFileSync(path.join(dir, files.record));
  const declared: DeclaredPictures = { ...PICTURES, items: [{ ...PICTURES.items[0], sha256: first.sha256 }] };
  assert.deepEqual(resolvePinnedPictures(dir, declared, "videos/probe").errors, [], "the original is approved and pinned");

  const next = storePicture(dir, request, encodePng(chipPicture()), { seconds: 2 }, { replace: true });
  assert.notEqual(next.sha256, first.sha256);
  assert.equal(sha256Hex(fs.readFileSync(path.join(dir, files.png))), next.sha256, "the new image now holds the fingerprint's name");

  const kept = archivedPictureFiles(fingerprint, first.sha256);
  assert.match(kept.png, new RegExp(`${fingerprint}\\.${first.sha256}\\.png$`));
  assert.deepEqual(fs.readFileSync(path.join(dir, kept.png)), oldPng, "the previous original is kept byte for byte");
  assert.deepEqual(fs.readFileSync(path.join(dir, kept.record)), oldRecord, "and so is its record");
  assert.match(resolvePinnedPictures(dir, declared, "videos/probe").errors.join("\n"), /picture "orb" is pinned to [0-9a-f]{64} but its prompt now gives/, "the old pin no longer matches the new image");

  fs.copyFileSync(path.join(dir, kept.png), path.join(dir, files.png));
  fs.copyFileSync(path.join(dir, kept.record), path.join(dir, files.record));
  assert.deepEqual(resolvePinnedPictures(dir, declared, "videos/probe").errors, [], "restoring the kept files restores the approved pin");

  storePicture(dir, request, encodePng(chipPicture()), { seconds: 3 }, { replace: true });
  assert.deepEqual(fs.readFileSync(path.join(dir, kept.png)), oldPng, "replacing the same original a second time keeps the first copy");
});

test("owner decision 2026-11-28: a picture names the tool that really made it, recorded in its record, overriding the film-wide label for that picture only", (t) => {
  const dir = pkg(t);
  const orb = storePicture(dir, requestFor(PICTURES, { ...PICTURES.items[0], tool: "openai-gpt-image" }), syntheticPng("orb"), { seconds: 1 });
  const chip = storePicture(dir, requestFor(PICTURES, PICTURES.items[1]), syntheticPng("chip"), { seconds: 1 });
  assert.notEqual(orb.fingerprint, pictureFingerprint(requestFor(PICTURES, PICTURES.items[0])), "the picture that names its own tool gets a new fingerprint");
  assert.equal(chip.fingerprint, pictureFingerprint(requestFor(PICTURES, PICTURES.items[1])), "a picture with no tool of its own keeps the film-wide label and its fingerprint");
  assert.equal(orb.tool, "openai-gpt-image");
  assert.equal(chip.tool, "codex-imagegen");
});

test("owner decision 2026-11-28: records stored before per-picture tools still load and verify against their pins", () => {
  const fixture = path.resolve(__dirname, "../testSupport/fixtures/packages/pictures-stage");
  const design = JSON.parse(fs.readFileSync(path.join(fixture, "design", "design.json"), "utf8")) as { pictures: DeclaredPictures };
  assert.ok(design.pictures.items.every((item) => item.tool === undefined), "the committed fixture predates per-picture tools");
  const resolved = resolvePinnedPictures(fixture, design.pictures, "videos/pictures-stage");
  assert.deepEqual(resolved.errors, []);
  assert.deepEqual(Object.keys(resolved.sources).sort(), design.pictures.items.map((item) => item.id).sort());
});
