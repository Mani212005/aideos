/**
 * File Description: Behavioural tests that encode the captain's decision of 2026-12-13 (bring-your-own hand-over through MCP: AIDeos never calls a paid image or video service; the connected agent hands over what its own tools made, with take numbering, provenance and pin wiring, and no automatic rights). They check the provenance a take records, the per-shot take list (Try 1, Try 2, Final), pinning through the one footage rule, the refusal of a different file for a taken take number or of a file whose sha256 is not the expected one, that a hand-over never declares rights (the rights gate refuses the clip until the owner declares it own), that concurrent hand-overs of one shot get distinct takes, and the other refusals. Media is synthetic ffmpeg lavfi material only.
 * Inputs and outputs: a copy of the sample-explainer fixture film in the throwaway videos directory and generated clips -> asserted take records, files, film wiring and refusals.
 * Used by: npm test (found by glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { assessFilmRights } from "../assets/rightsGate";
import { declareRights, RIGHTS_LOG_FILE } from "../assets/rights";
import { retireAsset } from "../assets/store";
import { assetFiles } from "../assets/schema";
import { getVideosDir } from "../videoPackageLoader";
import { readFilm } from "../pipeline/filmStore";
import { makeClip, makeTransparentPng } from "../testSupport/assetFixtures";
import { sha256Hex } from "../pictures/png";
import { addClip, ClipRefusal, clipTakeSchema, listClipTakes, pinClipTake, rightsReminder } from "./clips";

const FIXTURE = path.resolve(__dirname, "../../test_fixtures/packages/sample-explainer");
const SHOT = "hook-1";

let work: string;
let count = 0;

before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-clips-test-"));
});

after(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

// A fresh copy of the fixture film in the throwaway videos directory, removed when the test ends.
function film(t: test.TestContext): { id: string; pkg: string } {
  const id = `clips-${process.pid}-${(count += 1)}`;
  const pkg = path.join(getVideosDir(), id);
  fs.cpSync(FIXTURE, pkg, { recursive: true });
  t.after(() => fs.rmSync(pkg, { recursive: true, force: true }));
  return { id, pkg };
}

// Makes a distinct synthetic clip (its size sets the bytes) and returns its path and sha256.
function clip(name: string, size: [number, number]): { file: string; sha256: string } {
  const file = makeClip(work, `${name}.mp4`, { size, seconds: 1 });
  return { file, sha256: sha256Hex(fs.readFileSync(file)) };
}

// The AnalogyInset sources of a shot in the film as stored.
function insetSources(id: string, shot: string): string[] {
  const stored = readFilm(id);
  assert.ok(stored);
  return (stored.shots.find((s) => s.id === shot)?.blocks ?? []).flatMap((b) => (b.c === "AnalogyInset" ? [String(b.src)] : []));
}

// Awaits a call that must be refused and returns the refusal.
async function refused(promise: Promise<unknown>): Promise<ClipRefusal> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ClipRefusal, `expected a ClipRefusal, got ${error instanceof Error ? error.stack : String(error)}`);
    return error;
  }
  throw new assert.AssertionError({ message: "expected the call to be refused" });
}

test("a handed-over clip is stored byte for byte with its prompt, tool, model, seed, take and sha256", async (t) => {
  const { id, pkg } = film(t);
  const a = clip("prov", [160, 90]);
  const result = await addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "a slow dolly into a sandstone hall, lattice light", tool: "codex-video", model: "video-model-x", seed: 4242, take: 1 });

  assert.equal(result.created, true);
  assert.equal(result.take.sha256, a.sha256, "the record names the sha256 of the file as the agent made it");
  const stored = clipTakeSchema.parse(JSON.parse(fs.readFileSync(path.join(pkg, "clips", SHOT, "take-1.json"), "utf8")));
  assert.deepEqual(
    { shot: stored.shot, take: stored.take, prompt: stored.prompt, tool: stored.tool, model: stored.model, seed: stored.seed, film: stored.film },
    { shot: SHOT, take: 1, prompt: "a slow dolly into a sandstone hall, lattice light", tool: "codex-video", model: "video-model-x", seed: "4242", film: id },
  );
  const original = path.join(pkg, assetFiles(stored.assetId, "mp4", "video").original);
  assert.deepEqual(fs.readFileSync(original), fs.readFileSync(a.file), "the original is kept byte for byte");
  assert.equal(stored.width > 0 && stored.durationSec > 0, true);
});

test("a hand-over never declares rights: the pinned clip is refused by the rights gate as unknown and renders only after the owner declares it own", async (t) => {
  const { id, pkg } = film(t);
  const a = clip("rights", [160, 90]);
  const result = await addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "codex-video", pin: true });
  assert.equal(result.rights, "unknown");
  assert.equal(fs.existsSync(path.join(pkg, RIGHTS_LOG_FILE)), false, "the hand-over wrote nothing to the rights log");
  const refusedGate = assessFilmRights(readFilm(id));
  assert.equal(refusedGate.refusals.length, 1, "the rights gate refuses the handed-over clip");
  assert.equal(refusedGate.assets.length, 1);
  assert.equal(refusedGate.assets[0].state, "unknown");
  assert.match(rightsReminder(pkg, id, result.take.assetId) ?? "", new RegExp(`aideos assets rights ${id} ${result.take.assetId} --rights own`));

  declareRights(pkg, result.take.assetId, { class: "own", reason: "the owner made it with their agent", via: "cli" });
  const cleared = assessFilmRights(readFilm(id));
  assert.deepEqual(cleared.refusals, []);
  assert.equal(cleared.assets[0].state, "own");
  assert.equal(rightsReminder(pkg, id, result.take.assetId), null);
});

test("concurrent hand-overs of one shot get distinct take numbers and every record survives", async (t) => {
  const { id, pkg } = film(t);
  const files = [clip("k1", [160, 90]), clip("k2", [162, 90]), clip("k3", [164, 90])];
  const results = await Promise.all(files.map((f, i) => addClip(pkg, id, { shot: SHOT, file: f.file, prompt: `try ${i + 1}`, tool: "codex-video" })));
  assert.deepEqual(results.map((r) => r.take.take).sort((x, y) => x - y), [1, 2, 3]);
  const [list] = listClipTakes(pkg, SHOT);
  assert.deepEqual(list.takes.map((x) => x.sha256).sort(), files.map((f) => f.sha256).sort(), "each clip has its own take record");
});

test("a rights class the owner already declared for the bytes is never overridden by the hand-over", async (t) => {
  const { id, pkg } = film(t);
  const a = clip("blocked", [160, 90]);
  const first = await addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "t" });
  declareRights(pkg, first.take.assetId, { class: "blocked", reason: "not usable", via: "cli" });
  const again = await addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "t" });
  assert.equal(again.rights, "blocked");
  await pinClipTake(pkg, id, SHOT, 1);
  assert.equal(assessFilmRights(readFilm(id)).refusals.length, 1, "the rights gate still refuses the blocked clip once the film plays it");
});

test("a shot keeps every take it was handed in order; the next take number follows the highest, and nothing is wired until a take is pinned", async (t) => {
  const { id, pkg } = film(t);
  const before = JSON.stringify(readFilm(id));
  const takes = [clip("t1", [160, 90]), clip("t2", [162, 90]), clip("t3", [164, 90])];
  await addClip(pkg, id, { shot: SHOT, file: takes[0].file, prompt: "try one", tool: "codex-video", take: 1 });
  await addClip(pkg, id, { shot: SHOT, file: takes[1].file, prompt: "try two", tool: "codex-video", take: 2 });
  const third = await addClip(pkg, id, { shot: SHOT, file: takes[2].file, prompt: "final", tool: "codex-video" });
  assert.equal(third.take.take, 3, "no take given: one more than the highest");

  const [list] = listClipTakes(pkg, SHOT);
  assert.deepEqual(list.takes.map((x) => [x.take, x.prompt, x.pinned, x.state]), [[1, "try one", false, "ok"], [2, "try two", false, "ok"], [3, "final", false, "ok"]]);
  assert.equal(list.pinnedTake, null);
  assert.equal(JSON.stringify(readFilm(id)), before, "handing clips over does not touch the film until one is pinned");
});

test("pinning a take wires its master through the footage rule, re-pinning another replaces it in place, and the list marks the pinned take", async (t) => {
  const { id, pkg } = film(t);
  const one = await addClip(pkg, id, { shot: SHOT, file: clip("p1", [160, 90]).file, prompt: "one", tool: "t", take: 1 });
  const two = await addClip(pkg, id, { shot: SHOT, file: clip("p2", [162, 90]).file, prompt: "two", tool: "t", take: 2, pin: true });

  const masterOf = (assetId: string) => `videos/${id}/assets/${assetId}/master.mp4`;
  assert.deepEqual(insetSources(id, SHOT), [masterOf(two.take.assetId)]);
  assert.equal(listClipTakes(pkg, SHOT)[0].pinnedTake, 2);
  const pinFile = JSON.parse(fs.readFileSync(path.join(pkg, "clips", SHOT, "pin.json"), "utf8")) as { take: number; sha256: string };
  assert.deepEqual([pinFile.take, pinFile.sha256], [2, two.take.sha256]);

  await pinClipTake(pkg, id, SHOT, 1);
  assert.deepEqual(insetSources(id, SHOT), [masterOf(one.take.assetId)], "one inset, now playing take 1");
  assert.equal(listClipTakes(pkg, SHOT)[0].pinnedTake, 1);
  assert.equal(fs.existsSync(path.join(pkg, assetFiles(one.take.assetId, "mp4", "video").master)), true, "the pinned master is on disk");
});

test("handing a different file over for a take number that is taken is refused and changes nothing; the same file again is a no-op", async (t) => {
  const { id, pkg } = film(t);
  const a = clip("c1", [160, 90]);
  const b = clip("c2", [162, 90]);
  await addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "first", tool: "t", take: 1, pin: true });
  const recordBefore = fs.readFileSync(path.join(pkg, "clips", SHOT, "take-1.json"));
  const filmBefore = JSON.stringify(readFilm(id));
  const assetsBefore = fs.readdirSync(path.join(pkg, "assets")).sort();

  const refusal = await refused(addClip(pkg, id, { shot: SHOT, file: b.file, prompt: "second", tool: "t", take: 1 }));
  assert.equal(refusal.code, "take-conflict");
  assert.match(refusal.message, new RegExp(`take 1 .* already holds a different clip \\(sha256 ${a.sha256}\\).*${b.sha256}`));
  assert.deepEqual(fs.readFileSync(path.join(pkg, "clips", SHOT, "take-1.json")), recordBefore);
  assert.equal(JSON.stringify(readFilm(id)), filmBefore);
  assert.deepEqual(fs.readdirSync(path.join(pkg, "assets")).sort(), assetsBefore, "the refused file left no asset behind");

  const again = await addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "first", tool: "t", take: 1 });
  assert.equal(again.created, false);
  assert.deepEqual(fs.readFileSync(path.join(pkg, "clips", SHOT, "take-1.json")), recordBefore);
});

test("a file whose sha256 is not the one the hand-over expected is refused before anything is stored", async (t) => {
  const { id, pkg } = film(t);
  const a = clip("m1", [160, 90]);
  const b = clip("m2", [162, 90]);
  const refusal = await refused(addClip(pkg, id, { shot: SHOT, file: b.file, prompt: "p", tool: "t", sha256: a.sha256 }));
  assert.equal(refusal.code, "sha-mismatch");
  assert.match(refusal.message, new RegExp(`${b.sha256}.*${a.sha256}`));
  assert.equal(fs.existsSync(path.join(pkg, "assets")), false, "nothing was stored");
  assert.equal(fs.existsSync(path.join(pkg, "clips")), false);
  const ok = await addClip(pkg, id, { shot: SHOT, file: b.file, prompt: "p", tool: "t", sha256: b.sha256 });
  assert.equal(ok.created, true);
});

test("the same bytes are never two takes", async (t) => {
  const { id, pkg } = film(t);
  const a = clip("d1", [160, 90]);
  await addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "t", take: 1 });
  const refusal = await refused(addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "t", take: 2 }));
  assert.equal(refusal.code, "duplicate-bytes");
  const same = await addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "t" });
  assert.equal(same.created, false, "with no take given the same clip is take 1 again");
  assert.equal(same.take.take, 1);
});

test("a shot the film does not have, an image, a missing tool or prompt, a bad take and an unknown take are refused with their reasons", async (t) => {
  const { id, pkg } = film(t);
  const a = clip("r1", [160, 90]);
  assert.equal((await refused(addClip(pkg, id, { shot: "no-such-shot", file: a.file, prompt: "p", tool: "t" }))).code, "no-shot");
  assert.equal((await refused(addClip(pkg, id, { shot: "../escape", file: a.file, prompt: "p", tool: "t" }))).code, "bad-input");
  assert.equal((await refused(addClip(pkg, id, { shot: SHOT, file: makeTransparentPng(work, "still.png"), prompt: "p", tool: "t" }))).code, "not-a-video");
  assert.equal((await refused(addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "  ", tool: "t" }))).code, "bad-input");
  assert.equal((await refused(addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "" }))).code, "bad-input");
  assert.equal((await refused(addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "t", take: 0 }))).code, "bad-input");
  assert.equal((await refused(addClip(pkg, id, { shot: SHOT, file: path.join(work, "absent.mp4"), prompt: "p", tool: "t" }))).code, "bad-input");
  await assert.rejects(pinClipTake(pkg, id, SHOT, 7), (error) => error instanceof ClipRefusal && error.code === "unknown-take");
  assert.equal(fs.existsSync(path.join(pkg, "clips")), false, "no refusal left a record");
});

test("a take whose asset was retired can be listed but not pinned", async (t) => {
  const { id, pkg } = film(t);
  const a = await addClip(pkg, id, { shot: SHOT, file: clip("x1", [160, 90]).file, prompt: "p", tool: "t" });
  retireAsset(pkg, a.take.assetId);
  assert.equal(listClipTakes(pkg, SHOT)[0].takes[0].state, "asset retired");
  await assert.rejects(pinClipTake(pkg, id, SHOT, 1), (error) => error instanceof ClipRefusal && error.code === "asset-unusable");
});

test("a hand-over whose pin is refused still stores the take, reports it unpinned with the exact reason, writes no pin and leaves the film unchanged", async (t) => {
  const { id, pkg } = film(t);
  await addClip(pkg, id, { shot: "conv-1", file: clip("adj1", [160, 90]).file, prompt: "conv one", tool: "codex-video", pin: true });
  const filmBefore = fs.readFileSync(path.join(pkg, "film.json"));

  const result = await addClip(pkg, id, { shot: "conv-2", file: clip("adj2", [162, 90]).file, prompt: "conv two", tool: "codex-video", pin: true });
  assert.equal(result.created, true, "the take was stored");
  assert.equal(result.take.take, 1);
  assert.equal(result.pinned, false);
  assert.match(result.pinError ?? "", /AnalogyInset follows itself/);

  const [list] = listClipTakes(pkg, "conv-2");
  assert.deepEqual(list.takes.map((x) => [x.take, x.pinned]), [[1, false]], "the take is listed, unpinned");
  assert.equal(list.pinnedTake, null);
  assert.equal(fs.existsSync(path.join(pkg, "clips", "conv-2", "pin.json")), false, "no pin was written");
  assert.deepEqual(fs.readFileSync(path.join(pkg, "film.json")), filmBefore, "film.json is unchanged");
});
