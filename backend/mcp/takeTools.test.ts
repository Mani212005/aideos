/**
 * File Description: End-to-end tests that encode the captain's decision of 2026-12-13 (bring-your-own hand-over through MCP: AIDeos never calls a paid image or video service; the connected agent hands over what its own tools made, with take numbering, provenance and pin wiring, and no automatic rights) for the take tools a connected agent calls over MCP (aideos_add_clip, aideos_add_picture, aideos_list_takes, aideos_pin_take), through a real MCP client and the confined toolset the studio serves to the agent it runs (remote: true). They show a clip handed over with its prompt, tool, model and seed becoming take 1, a second try becoming take 2, the take list, pinning wiring the clip into the film, a changed file or a different file for a taken take refused, a picture handed over and a take pinned, and that the hand-over reads only a plain file of the right type at an absolute path (a relative path, a link, a text file named like a video and a non-media file are all refused). Media is synthetic only.
 * Inputs and outputs: a copy of the sample-explainer and pictures-stage fixture films in the throwaway videos directory and generated media -> asserted tool results, files and film wiring.
 * Used by: npm test (found by glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "./server";
import { getVideosDir } from "../videoPackageLoader";
import { readFilm } from "../pipeline/filmStore";
import { makeClip } from "../testSupport/assetFixtures";
import { chipPicture, orbPicture } from "../testSupport/pictureFixtures";
import { encodePng, sha256Hex } from "../pictures/png";
import type { DeclaredPictures } from "../pictures/cache";

let work: string;
let count = 0;

before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-take-tools-"));
});

after(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

// Copies a fixture package into the throwaway videos directory under a fresh id, removed when the test ends.
function filmFrom(t: test.TestContext, fixture: string): { id: string; pkg: string } {
  const id = `take-tools-${process.pid}-${(count += 1)}`;
  const pkg = path.join(getVideosDir(), id);
  fs.cpSync(path.resolve(__dirname, "../../test_fixtures/packages", fixture), pkg, { recursive: true });
  fs.rmSync(path.join(pkg, "visuals/generated"), { recursive: true, force: true });
  t.after(() => fs.rmSync(pkg, { recursive: true, force: true }));
  return { id, pkg };
}

// Runs a body with a connected MCP client of the confined (remote) toolset.
async function withClient(body: (call: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>, client: Client) => Promise<void>): Promise<void> {
  const server = createMcpServer({ remote: true });
  const client = new Client({ name: "take-tools-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    await body(async (name, args) => {
      const result = (await client.callTool({ name, arguments: args })) as { content: Array<{ text?: string }>; isError?: boolean };
      return { text: String(result.content[0]?.text), isError: result.isError === true };
    }, client);
  } finally {
    await client.close();
    await server.close();
  }
}

// A PNG file outside the package, as an image tool would return it.
function pngFile(name: string, draw: "orb" | "chip"): { file: string; sha256: string } {
  const bytes = encodePng(draw === "orb" ? orbPicture() : chipPicture());
  const file = path.join(work, name);
  fs.writeFileSync(file, bytes);
  return { file, sha256: sha256Hex(bytes) };
}

// The AnalogyInset sources of a shot of a film as stored.
function insetSources(id: string, shot: string): string[] {
  return (readFilm(id)?.shots.find((s) => s.id === shot)?.blocks ?? []).flatMap((b) => (b.c === "AnalogyInset" ? [String(b.src)] : []));
}

test("the confined toolset offers the four take tools with the contract an agent needs", async () => {
  await withClient(async (_call, client) => {
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    for (const name of ["aideos_add_clip", "aideos_add_picture", "aideos_list_takes", "aideos_pin_take"]) assert.ok(names.includes(name), `${name} is registered`);
    const add = tools.find((tool) => tool.name === "aideos_add_clip");
    assert.match(add?.description ?? "", /never generates anything itself/);
    assert.deepEqual((add?.inputSchema as { required?: string[] }).required?.sort(), ["file", "filmId", "prompt", "shot", "tool"]);
    assert.ok(!names.includes("aideos_produce_film"), "the production tools stay out of the confined toolset");
  });
});

test("an agent hands over two tries of a clip with prompt, tool, model and seed, lists them and pins one: the film plays it", async (t) => {
  const { id, pkg } = filmFrom(t, "sample-explainer");
  const one = makeClip(work, "mcp-1.mp4", { size: [160, 90], seconds: 1 });
  const two = makeClip(work, "mcp-2.mp4", { size: [162, 90], seconds: 1 });
  const oneSha = sha256Hex(fs.readFileSync(one));
  await withClient(async (call) => {
    const first = await call("aideos_add_clip", { filmId: id, shot: "hook-1", file: one, prompt: "try one prompt", tool: "codex-video", model: "vm-1", seed: 9, sha256: oneSha });
    assert.equal(first.isError, false, first.text);
    const firstBody = JSON.parse(first.text) as { created: boolean; pinned: boolean; take: { take: number; sha256: string; prompt: string; tool: string; model: string; seed: string; assetId: string }; rights: string; rightsNotice: string | null };
    assert.deepEqual([firstBody.created, firstBody.pinned, firstBody.take.take, firstBody.take.sha256, firstBody.take.prompt, firstBody.take.tool, firstBody.take.model, firstBody.take.seed, firstBody.rights], [true, false, 1, oneSha, "try one prompt", "codex-video", "vm-1", "9", "unknown"]);
    assert.match(firstBody.rightsNotice ?? "", new RegExp(`aideos assets rights ${id} ${firstBody.take.assetId} --rights own`), "the agent is told the owner still has to declare rights");

    const second = JSON.parse((await call("aideos_add_clip", { filmId: id, shot: "hook-1", file: two, prompt: "try two prompt", tool: "codex-video" })).text) as { take: { take: number } };
    assert.equal(second.take.take, 2, "a second try is take 2");

    const listed = JSON.parse((await call("aideos_list_takes", { filmId: id, shot: "hook-1" })).text) as { shots: Array<{ shot: string; pinnedTake: number | null; takes: Array<{ take: number; prompt: string; pinned: boolean }> }> };
    assert.deepEqual(listed.shots[0].takes.map((x) => [x.take, x.prompt, x.pinned]), [[1, "try one prompt", false], [2, "try two prompt", false]]);
    assert.equal(listed.shots[0].pinnedTake, null);
    assert.deepEqual(insetSources(id, "hook-1"), [], "nothing is wired before a pin");

    const pinned = await call("aideos_pin_take", { filmId: id, shot: "hook-1", take: 2 });
    assert.equal(pinned.isError, false, pinned.text);
    assert.match((JSON.parse(pinned.text) as { rightsNotice: string | null }).rightsNotice ?? "", /--rights own/, "pinning still tells the agent rights are undeclared");
    const after = JSON.parse((await call("aideos_list_takes", { filmId: id })).text) as { shots: Array<{ pinnedTake: number | null; takes: Array<{ assetId: string }> }> };
    assert.equal(after.shots[0].pinnedTake, 2);
    assert.deepEqual(insetSources(id, "hook-1"), [`videos/${id}/assets/${after.shots[0].takes[1].assetId}/master.mp4`]);
  });
  assert.equal(fs.existsSync(path.join(pkg, "clips/hook-1/pin.json")), true);
});

test("a changed file and a different file for a taken take are refused as tool errors and store nothing", async (t) => {
  const { id, pkg } = filmFrom(t, "sample-explainer");
  const a = makeClip(work, "ref-a.mp4", { size: [160, 90], seconds: 1 });
  const b = makeClip(work, "ref-b.mp4", { size: [162, 90], seconds: 1 });
  const aSha = sha256Hex(fs.readFileSync(a));
  const bSha = sha256Hex(fs.readFileSync(b));
  await withClient(async (call) => {
    const wrong = await call("aideos_add_clip", { filmId: id, shot: "hook-1", file: b, prompt: "p", tool: "t", sha256: aSha });
    assert.equal(wrong.isError, true);
    assert.match(wrong.text, new RegExp(`${bSha}.*${aSha}`));
    assert.equal(fs.existsSync(path.join(pkg, "assets")), false);

    assert.equal((await call("aideos_add_clip", { filmId: id, shot: "hook-1", file: a, prompt: "p", tool: "t", take: 1 })).isError, false);
    const conflict = await call("aideos_add_clip", { filmId: id, shot: "hook-1", file: b, prompt: "p", tool: "t", take: 1 });
    assert.equal(conflict.isError, true);
    assert.match(conflict.text, /already holds a different clip/);
    const again = JSON.parse((await call("aideos_add_clip", { filmId: id, shot: "hook-1", file: a, prompt: "p", tool: "t", take: 1 })).text) as { created: boolean };
    assert.equal(again.created, false);
  });
});

test("the hand-over reads only a plain file of the right type at an absolute path", async (t) => {
  const { id } = filmFrom(t, "sample-explainer");
  const real = makeClip(work, "plain.mp4", { size: [160, 90], seconds: 1 });
  const link = path.join(work, "link.mp4");
  fs.symlinkSync(real, link);
  const text = path.join(work, "notes.txt");
  fs.writeFileSync(text, "secret");
  const pretend = path.join(work, "pretend.mp4");
  fs.writeFileSync(pretend, "this is not a video");
  await withClient(async (call) => {
    const refusedBecause = async (file: string, pattern: RegExp, extra: Record<string, unknown> = {}) => {
      const result = await call("aideos_add_clip", { filmId: id, shot: "hook-1", file, prompt: "p", tool: "t", ...extra });
      assert.equal(result.isError, true, `${file} should be refused`);
      assert.match(result.text, pattern);
    };
    await refusedBecause("relative/plain.mp4", /absolute path/);
    await refusedBecause(link, /is a link/);
    await refusedBecause(path.join(work, "absent.mp4"), /there is no file/);
    await refusedBecause(work, /not a regular file/);
    await refusedBecause(text, /not a video file/);
    await refusedBecause("/etc/passwd", /not a video file/);
    await refusedBecause(pretend, /ffmpeg cannot read/);
    const badFilm = await call("aideos_add_clip", { filmId: "../etc", shot: "hook-1", file: real, prompt: "p", tool: "t" });
    assert.equal(badFilm.isError, true);
    assert.match(badFilm.text, /not a film id/);
    const ok = await call("aideos_add_clip", { filmId: id, shot: "hook-1", file: real, prompt: "p", tool: "t" });
    assert.equal(ok.isError, false, ok.text);
  });
});

test("an agent hands over a picture, replaces it with a second try and pins either take", async (t) => {
  const { id, pkg } = filmFrom(t, "pictures-stage");
  const designFile = path.join(pkg, "design/design.json");
  const pinOf = () => (JSON.parse(fs.readFileSync(designFile, "utf8")) as { pictures: DeclaredPictures }).pictures.items.find((i) => i.id === "orb")!.sha256;
  const orb = pngFile("take-orb.png", "orb");
  const chip = pngFile("take-chip.png", "chip");
  await withClient(async (call) => {
    const first = await call("aideos_add_picture", { filmId: id, pictureId: "orb", file: orb.file, model: "img-1", seed: 5, prompt: "my own wording", pin: true });
    assert.equal(first.isError, false, first.text);
    assert.equal(pinOf(), orb.sha256);
    const blocked = await call("aideos_add_picture", { filmId: id, pictureId: "orb", file: chip.file });
    assert.equal(blocked.isError, true);
    assert.match(blocked.text, /already holds a different image.*--replace/s);
    const second = JSON.parse((await call("aideos_add_picture", { filmId: id, pictureId: "orb", file: chip.file, replace: true, model: "img-2" })).text) as { takes: Array<{ take: number }> };
    assert.deepEqual(second.takes.map((x) => x.take), [1, 2]);
    assert.equal(pinOf(), orb.sha256, "the approved pin stays until the agent pins the new take");

    const listed = JSON.parse((await call("aideos_list_takes", { filmId: id, pictureId: "orb" })).text) as { takes: Array<{ take: number; pinned: boolean; record: { model: string; seed?: string; givenPrompt?: string } }> };
    assert.deepEqual(listed.takes.map((x) => [x.take, x.pinned, x.record.model]), [[1, true, "img-1"], [2, false, "img-2"]]);
    assert.deepEqual([listed.takes[0].record.seed, listed.takes[0].record.givenPrompt], ["5", "my own wording"]);

    assert.equal((await call("aideos_pin_take", { filmId: id, pictureId: "orb", take: 2 })).isError, false);
    assert.equal(pinOf(), chip.sha256);
    const both = await call("aideos_pin_take", { filmId: id, take: 1 });
    assert.equal(both.isError, true, "one of shot or pictureId is required");
    const wrongTool = await call("aideos_add_picture", { filmId: id, pictureId: "orb", file: orb.file, tool: "not-the-declared-tool" });
    assert.equal(wrongTool.isError, true);
    assert.match(wrongTool.text, /fingerprint/);
  });
});
