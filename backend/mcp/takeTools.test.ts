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
import { makeClip } from "../testSupport/assetFixtures";
import { filmFrom as sharedFilmFrom, insetSources } from "../testSupport/fixtureFilms";
import { withMcpClient } from "../testSupport/mcpClient";
import { chipPicture, orbPicture } from "../testSupport/pictureFixtures";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { encodePng } from "../pictures/png";
import { execFileSyncBounded } from "../proc";
import type { DeclaredPictures } from "../pictures/cache";
import { registerTakeTools, resolveHandoverFile } from "./takeTools";
import { sha256Hex } from "../sha256";

let work: string;

before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-take-tools-"));
});

after(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

const filmFrom = (t: test.TestContext, fixture: string) => sharedFilmFrom(t, fixture, "take-tools");

// Runs a body with a connected MCP client of the confined (remote) toolset.
async function withClient(body: (call: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>, client: Client) => Promise<void>): Promise<void> {
  await withMcpClient({ remote: true }, async (client) => {
    await body(async (name, args) => {
      const result = (await client.callTool({ name, arguments: args })) as { content: Array<{ text?: string }>; isError?: boolean };
      return { text: String(result.content[0]?.text), isError: result.isError === true };
    }, client);
  });
}

// A PNG file outside the package, as an image tool would return it.
function pngFile(name: string, draw: "orb" | "chip"): { file: string; sha256: string } {
  const bytes = encodePng(draw === "orb" ? orbPicture() : chipPicture());
  const file = path.join(work, name);
  fs.writeFileSync(file, bytes);
  return { file, sha256: sha256Hex(bytes) };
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
    const firstBody = JSON.parse(first.text) as { created: boolean; pinned: boolean; take: { take: number; sha256: string; prompt: string; tool: string; model: string; seed: string; assetId: string }; rights: string };
    assert.deepEqual([firstBody.created, firstBody.pinned, firstBody.take.take, firstBody.take.sha256, firstBody.take.prompt, firstBody.take.tool, firstBody.take.model, firstBody.take.seed, firstBody.rights], [true, false, 1, oneSha, "try one prompt", "codex-video", "vm-1", "9", "unknown"]);

    const second = JSON.parse((await call("aideos_add_clip", { filmId: id, shot: "hook-1", file: two, prompt: "try two prompt", tool: "codex-video" })).text) as { take: { take: number } };
    assert.equal(second.take.take, 2, "a second try is take 2");

    const listed = JSON.parse((await call("aideos_list_takes", { filmId: id, shot: "hook-1" })).text) as { shots: Array<{ shot: string; pinnedTake: number | null; takes: Array<{ take: number; prompt: string; pinned: boolean }> }> };
    assert.deepEqual(listed.shots[0].takes.map((x) => [x.take, x.prompt, x.pinned]), [[1, "try one prompt", false], [2, "try two prompt", false]]);
    assert.equal(listed.shots[0].pinnedTake, null);
    assert.deepEqual(insetSources(id, "hook-1"), [], "nothing is wired before a pin");

    const pinned = await call("aideos_pin_take", { filmId: id, shot: "hook-1", take: 2 });
    assert.equal(pinned.isError, false, pinned.text);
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

const PNG_HEADER = encodePng({ width: 2, height: 2, rgba: new Uint8Array(2 * 2 * 4) });

test("resolveHandoverFile accepts a regular non-empty PNG with a valid signature", () => {
  const dir = fs.mkdtempSync(path.join(work, "png-ok-"));
  const file = path.join(dir, "good.png");
  fs.writeFileSync(file, PNG_HEADER);
  assert.equal(resolveHandoverFile(file, "png"), file);
});

test("resolveHandoverFile refuses relative paths, symlinks, wrong extension, empty files, oversized files, and fake PNGs", () => {
  const dir = fs.mkdtempSync(path.join(work, "png-bad-"));
  const good = path.join(dir, "good.png");
  fs.writeFileSync(good, PNG_HEADER);

  assert.throws(() => resolveHandoverFile("good.png", "png"), /absolute path/i);

  const link = path.join(dir, "link.png");
  fs.symlinkSync(good, link);
  assert.throws(() => resolveHandoverFile(link, "png"), /is a link/i);

  const wrongExt = path.join(dir, "pic.gif");
  fs.writeFileSync(wrongExt, PNG_HEADER);
  assert.throws(() => resolveHandoverFile(wrongExt, "png"), /not a PNG or JPEG/i);

  const empty = path.join(dir, "empty.png");
  fs.writeFileSync(empty, Buffer.alloc(0));
  assert.throws(() => resolveHandoverFile(empty, "png"), /empty/i);

  const fake = path.join(dir, "fake.png");
  fs.writeFileSync(fake, "not a png at all");
  assert.throws(() => resolveHandoverFile(fake, "png"), /bad signature/i);

  // Sparse file > 20 MB checks size limit without allocating 21 MB of disk blocks.
  const huge = path.join(dir, "huge.png");
  fs.writeFileSync(huge, PNG_HEADER);
  fs.truncateSync(huge, 21 * 1024 * 1024);
  assert.throws(() => resolveHandoverFile(huge, "png"), /larger than 20 MB/i);
});

// Tiny synthetic JPEG buffer with a SOF0 marker declaring width x height (no pixel data needed for header tests).
function craftedJpegHeader(width: number, height: number): Buffer {
  return Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x10, ...Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1"), // APP0
    0xff, 0xc0, 0x00, 0x0b, 0x08, // SOF0, length 11, precision 8
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xd9, // EOI
  ]);
}

test("resolveHandoverFile validates JPEG signatures, oversized pixel dimensions, and allowedDirs real paths", () => {
  const root = fs.mkdtempSync(path.join(work, "jpg-rules-"));
  const allowed = path.join(root, "run");
  const outside = path.join(root, "outside");
  fs.mkdirSync(allowed, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  const goodJpg = path.join(allowed, "ok.jpg");
  fs.writeFileSync(goodJpg, craftedJpegHeader(640, 480));
  assert.equal(resolveHandoverFile(goodJpg, "png", { allowedDirs: [allowed] }), fs.realpathSync(goodJpg));

  // Real-path confinement refuses files outside the run folder, empty allowedDirs, and directory symlinks escaping it.
  const outJpg = path.join(outside, "secret.jpg");
  fs.writeFileSync(outJpg, craftedJpegHeader(640, 480));
  assert.throws(() => resolveHandoverFile(outJpg, "png", { allowedDirs: [allowed] }), /outside this run's folder/i);
  assert.throws(() => resolveHandoverFile(goodJpg, "png", { allowedDirs: [] }), /outside this run's folder/i);
  const escapeLink = path.join(allowed, "escape");
  fs.symlinkSync(outside, escapeLink);
  assert.throws(() => resolveHandoverFile(path.join(escapeLink, "secret.jpg"), "png", { allowedDirs: [allowed] }), /outside this run's folder/i);

  // Mismatched signatures and decompression-bomb pixel dimensions are refused before conversion.
  const fakeJpg = path.join(allowed, "fake.jpg");
  fs.writeFileSync(fakeJpg, "not a jpeg");
  assert.throws(() => resolveHandoverFile(fakeJpg, "png"), /bad signature/i);

  const pngAsJpg = path.join(allowed, "png.jpg");
  fs.writeFileSync(pngAsJpg, PNG_HEADER);
  assert.throws(() => resolveHandoverFile(pngAsJpg, "png"), /bad signature/i);

  const jpgAsPng = path.join(allowed, "jpg.png");
  fs.writeFileSync(jpgAsPng, craftedJpegHeader(64, 64));
  assert.throws(() => resolveHandoverFile(jpgAsPng, "png"), /bad signature/i);

  const bombJpg = path.join(allowed, "bomb.jpg");
  fs.writeFileSync(bombJpg, craftedJpegHeader(9000, 9000));
  assert.throws(() => resolveHandoverFile(bombJpg, "png"), /exceed the allowed limit/i);

  // CLI mode (allowedDirs omitted) still accepts valid absolute files outside a run folder.
  assert.equal(resolveHandoverFile(outJpg, "png"), outJpg);
});

test("aideos_add_picture converts a real JPEG to PNG in the store and cleans up its temp folder, and picturesOnly confines it to handoverDirs", async (t) => {
  const { id, pkg } = filmFrom(t, "pictures-stage");
  // A JPEG has no transparency, so the design must not call it a cut-out.
  const designFile = path.join(pkg, "design/design.json");
  const cutOut = fs.readFileSync(designFile, "utf8");
  fs.writeFileSync(designFile, cutOut.replace(/"cutout": "generator-alpha"/g, '"cutout": "none"'));
  const runDir = fs.mkdtempSync(path.join(work, "run-dir-"));
  const outsideDir = fs.mkdtempSync(path.join(work, "outside-dir-"));
  const tmpJpg = path.join(runDir, "painted.jpg");
  const jpg = path.join(runDir, "painted%03d.jpg");
  const outsideJpg = path.join(outsideDir, "owner.jpg");
  const pngSeed = pngFile("seed-for-jpg.png", "orb").file;
  execFileSyncBounded("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", pngSeed, "-frames:v", "1", tmpJpg], { timeout: 10_000, encoding: "utf8" });
  fs.renameSync(tmpJpg, jpg);
  fs.copyFileSync(jpg, outsideJpg);

  const beforeTmp = new Set(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("aideos-pic-convert-")));
  const server = new McpServer({ name: "test", version: "1.0.0" });
  registerTakeTools(server, { handoverDirs: [runDir], picturesOnly: true });
  const tools = (server as unknown as { _registeredTools: Record<string, { handler: (args: Record<string, unknown>, extra: unknown) => Promise<{ content: Array<{ text?: string }>; isError?: boolean }> }> })._registeredTools;
  assert.ok(tools.aideos_add_picture, "picturesOnly registers aideos_add_picture");
  assert.ok(!tools.aideos_add_clip, "picturesOnly does not register aideos_add_clip");

  const refused = await tools.aideos_add_picture.handler({ filmId: id, pictureId: "orb", file: outsideJpg }, {});
  assert.equal(refused.isError, true);
  assert.match(String(refused.content[0]?.text), /outside this run's folder/i);

  const ok = await tools.aideos_add_picture.handler({ filmId: id, pictureId: "orb", file: jpg, model: "agy-img", pin: true }, {});
  assert.equal(ok.isError, undefined, String(ok.content[0]?.text));
  const afterTmp = new Set(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("aideos-pic-convert-")));
  assert.deepEqual([...afterTmp].filter((name) => !beforeTmp.has(name)), [], "temp conversion folder must always be removed");

  const stored = (JSON.parse(fs.readFileSync(path.join(pkg, "design/design.json"), "utf8")) as { pictures: DeclaredPictures }).pictures.items.find((i) => i.id === "orb")!;
  assert.match(stored.sha256 ?? "", /^[0-9a-f]{64}$/);
  const genDir = path.join(pkg, "visuals/generated");
  const pngs = fs.readdirSync(genDir).filter((name) => name.endsWith(".png"));
  assert.equal(pngs.length, 1);
  assert.deepEqual(fs.readFileSync(path.join(genDir, pngs[0])).subarray(0, 8), PNG_HEADER.subarray(0, 8));

  fs.writeFileSync(designFile, cutOut);
  const box = await tools.aideos_add_picture.handler({ filmId: id, pictureId: "orb", file: jpg, pin: true }, {});
  assert.match(String(box.content[0]?.text), /no see-through pixel and would stand in the film as a bare box/);
  assert.equal(fs.readFileSync(designFile, "utf8"), cutOut);
});
