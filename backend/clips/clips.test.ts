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
import { readFilm } from "../pipeline/filmStore";
import { getVideosDir } from "../videoPackageLoader";
import { buildDesign } from "../designSpec/build";
import { isFootageHeroShot } from "../renderIr/emitFootage";
import { nativeSupport } from "../renderIr/emitSupport";
import { makeClip, makeTransparentPng, refusedWith } from "../testSupport/assetFixtures";
import { filmFrom, insetSources } from "../testSupport/fixtureFilms";
import { addClip, ClipRefusal, clipTakeSchema, listClipTakes, pinClipTake } from "./clips";
import { sha256Hex } from "../sha256";

const SHOT = "hook-1";

let work: string;

before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-clips-test-"));
});

after(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

const film = (t: test.TestContext) => filmFrom(t, "sample-explainer", "clips");

// Makes a distinct synthetic clip (its size sets the bytes) and returns its path and sha256.
function clip(name: string, size: [number, number]): { file: string; sha256: string } {
  const file = makeClip(work, `${name}.mp4`, { size, seconds: 1 });
  return { file, sha256: sha256Hex(fs.readFileSync(file)) };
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

// Owner decision 2026-12-26: a clip needs no declaration to render.
test("a hand-over declares no rights, and the pinned clip passes the rights gate as it is", async (t) => {
  const { id, pkg } = film(t);
  const a = clip("rights", [160, 90]);
  const result = await addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "codex-video", pin: true });
  assert.equal(result.rights, "unknown");
  assert.equal(fs.existsSync(path.join(pkg, RIGHTS_LOG_FILE)), false, "the hand-over wrote nothing to the rights log");
  const gate = assessFilmRights(readFilm(id));
  assert.deepEqual(gate.assets.map((asset) => [asset.assetId, asset.state]), [[result.take.assetId, "unknown"]], "the gate saw the clip");
  assert.deepEqual(gate.refusals, []);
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

  const refusal = await refusedWith(ClipRefusal, addClip(pkg, id, { shot: SHOT, file: b.file, prompt: "second", tool: "t", take: 1 }));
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
  const refusal = await refusedWith(ClipRefusal, addClip(pkg, id, { shot: SHOT, file: b.file, prompt: "p", tool: "t", sha256: a.sha256 }));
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
  const refusal = await refusedWith(ClipRefusal, addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "t", take: 2 }));
  assert.equal(refusal.code, "duplicate-bytes");
  const same = await addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "t" });
  assert.equal(same.created, false, "with no take given the same clip is take 1 again");
  assert.equal(same.take.take, 1);
});

test("a shot the film does not have, an image, a missing tool or prompt, a bad take and an unknown take are refused with their reasons", async (t) => {
  const { id, pkg } = film(t);
  const a = clip("r1", [160, 90]);
  assert.equal((await refusedWith(ClipRefusal, addClip(pkg, id, { shot: "no-such-shot", file: a.file, prompt: "p", tool: "t" }))).code, "no-shot");
  assert.equal((await refusedWith(ClipRefusal, addClip(pkg, id, { shot: "../escape", file: a.file, prompt: "p", tool: "t" }))).code, "bad-input");
  assert.equal((await refusedWith(ClipRefusal, addClip(pkg, id, { shot: SHOT, file: makeTransparentPng(work, "still.png"), prompt: "p", tool: "t" }))).code, "not-a-video");
  assert.equal((await refusedWith(ClipRefusal, addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "  ", tool: "t" }))).code, "bad-input");
  assert.equal((await refusedWith(ClipRefusal, addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "" }))).code, "bad-input");
  assert.equal((await refusedWith(ClipRefusal, addClip(pkg, id, { shot: SHOT, file: a.file, prompt: "p", tool: "t", take: 0 }))).code, "bad-input");
  assert.equal((await refusedWith(ClipRefusal, addClip(pkg, id, { shot: SHOT, file: path.join(work, "absent.mp4"), prompt: "p", tool: "t" }))).code, "bad-input");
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

test("aideos design build keeps active pinned clip takes, upgrades stage:none to a native footage hero, respects design.json shot block overrides, and notes retired pins", async (t) => {
  const id = `clips-design-build-${process.pid}`;
  const pkg = path.join(getVideosDir(), id);
  fs.cpSync(path.resolve(__dirname, "../testSupport/fixtures/packages/pictures-stage"), pkg, { recursive: true });
  t.after(() => fs.rmSync(pkg, { recursive: true, force: true }));
  const filmFile = path.join(pkg, "film.json");
  fs.writeFileSync(filmFile, fs.readFileSync(filmFile, "utf8").split("pictures-stage").join(id));
  const initial = buildDesign(id, "hand-built");
  assert.equal(initial.state, "passed", initial.errors.join("\n"));

  const one = await addClip(pkg, id, { shot: "orb", file: clip("db1", [160, 90]).file, prompt: "first orb clip", tool: "codex-video", pin: true });
  const masterOf = (assetId: string) => `videos/${id}/assets/${assetId}/master.mp4`;
  const afterPin = readFilm(id)!.shots.find((s) => s.id === "orb")!;
  assert.equal(afterPin.stage, "frame", "pinning onto a stage:none shot upgrades it to stage:frame");
  assert.equal(isFootageHeroShot(afterPin), true);

  // Even without unedited-film.json and after editing design.json, buildDesign re-applies clips/orb/pin.json.
  fs.rmSync(path.join(pkg, "design/unedited-film.json"), { force: true });
  const designFile = path.join(pkg, "design/design.json");
  const spec = JSON.parse(fs.readFileSync(designFile, "utf8")) as { brief: { concept: string }; shots?: Record<string, { blocks: unknown[] }> };
  spec.brief.concept = "Updated concept after pinning take 1";
  fs.writeFileSync(designFile, JSON.stringify(spec, null, 2));
  const rebuilt = buildDesign(id, "hand-built");
  assert.equal(rebuilt.state, "passed", rebuilt.errors.join("\n"));
  assert.deepEqual(insetSources(id, "orb"), [masterOf(one.take.assetId)]);
  assert.equal(readFilm(id)!.shots.find((s) => s.id === "orb")!.stage, "frame");
  assert.deepEqual(nativeSupport(readFilm(id)!, "long"), [], "rebuilt film with pinned clip renders natively");

  // Re-pinning take 2 and rebuilding keeps take 2.
  const two = await addClip(pkg, id, { shot: "orb", file: clip("db2", [162, 90]).file, prompt: "second orb clip", tool: "codex-video", pin: true });
  spec.brief.concept = "Updated concept after pinning take 2";
  fs.writeFileSync(designFile, JSON.stringify(spec, null, 2));
  assert.equal(buildDesign(id, "hand-built").state, "passed");
  assert.deepEqual(insetSources(id, "orb"), [masterOf(two.take.assetId)]);

  // Retiring the pinned asset causes buildDesign to skip the pin and record a note.
  retireAsset(pkg, two.take.assetId);
  const afterRetire = buildDesign(id, "hand-built");
  assert.equal(afterRetire.state, "passed");
  assert.match((afterRetire.notes ?? []).join("\n"), /skipped pinned take 2 on shot "orb": asset retired/);

  // Explicit spec.shots[shot].blocks override takes precedence over an active pin.
  await pinClipTake(pkg, id, "orb", 1);
  spec.shots = { orb: { blocks: [{ c: "TextReveal", text: "Explicit headline", size: "headline" }] } };
  fs.writeFileSync(designFile, JSON.stringify(spec, null, 2));
  const overridden = buildDesign(id, "hand-built", { replace: ["scene orb (what it shows)"] });
  assert.equal(overridden.state, "passed", overridden.errors.join("\n"));
  assert.deepEqual(insetSources(id, "orb"), []);
  assert.equal(readFilm(id)!.shots.find((s) => s.id === "orb")!.blocks[0]?.c, "TextReveal");
});
