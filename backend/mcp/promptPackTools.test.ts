/**
 * File Description: End-to-end test of the aideos_prompt_pack MCP tool over an in-memory MCP client. It encodes the captain's 2026-12-13 decision that AIDeos must not call paid hosted image or video services and that a connected agent uses its own image and video tools: the tool returns per-shot prompts read from a real film package (shots, design style, blocking render, handed-over takes), is in both the full and the studio's confined toolset, writes nothing into the package and has no network or provider code behind it.
 * Inputs and outputs: a temporary film package under the test videos directory and MCP tool calls -> the returned JSON and markdown packs and an unchanged package folder.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "./server";
import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import type { PromptPack } from "../promptPack/promptPack";

const STYLE = "Flat painterly illustration of ancient India, warm sandstone and gold, soft window light.";

/** Reads the text payload from one MCP call result. */
function toolText(result: unknown): string {
  if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content)) return "";
  return String((result.content[0] as { text?: string } | undefined)?.text);
}

/** Writes a JSON file, making its folder. */
function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

/** Lists every file under a folder with its size, so a test can prove nothing was written. */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(`${path.relative(dir, full)}:${fs.statSync(full).size}`);
    }
  };
  walk(dir);
  return out.sort();
}

/** Makes a film package with two shots, a style, a blocking render and a handed-over take. */
function makePackage(filmId: string): string {
  const dir = path.join(TEST_VIDEOS_DIR, filmId);
  const base = JSON.parse(fs.readFileSync(path.join(TEST_VIDEOS_DIR, "sample-explainer", "film.json"), "utf8"));
  const template = base.shots[0];
  writeJson(path.join(dir, "film.json"), {
    ...base,
    id: filmId,
    title: "Palace archery",
    shots: [
      { ...template, id: "hall", ch: "Hall", dur: 4, scriptText: "The court waits.", visualDirection: "The king sits at the far end of the hall. Light falls through the lattice." },
      { ...template, id: "draw", dur: 3, scriptText: "She draws.", visualDirection: "The archer draws the bow." },
    ],
  });
  writeJson(path.join(dir, "design", "design.json"), { pictures: { style: STYLE } });
  const render = path.join(dir, "blocking", "palace-hall-abc123def456");
  writeJson(path.join(render, "manifest.json"), {
    name: "palace-hall",
    cast: [{ id: "king", label: "the king", color: "green" }, { id: "archer", label: "the archer", color: "yellow" }],
    shots: [
      { id: "hall", reference: { file: "blocking/palace-hall-abc123def456/references/hall.png" } },
      { id: "draw", reference: { file: "blocking/palace-hall-abc123def456/references/draw.png" } },
    ],
  });
  writeJson(path.join(render, "scene.json"), {
    shots: [
      { id: "hall", camera: { fov: 50, keyframes: [{ t: 0, position: [0, 1.6, 20], lookAt: [0, 1.3, -5] }, { t: 4, position: [0, 1.1, 11], lookAt: [0, 1.3, -5] }] } },
      { id: "draw", camera: { fov: 35, keyframes: [{ t: 0, position: [0, 1.5, 3], lookAt: [0, 1.4, -5] }] } },
    ],
  });
  writeJson(path.join(dir, "clips", "hall", "take-1.json"), { take: 1, tool: "codex-video", model: "m1", seed: "7" });
  writeJson(path.join(dir, "clips", "hall", "take-2.json"), { take: 2, tool: "codex-video" });
  writeJson(path.join(dir, "clips", "hall", "pin.json"), { take: 2 });
  return dir;
}

/** Connects an in-memory client to a server, runs the body, and closes both. */
async function withClient(remote: boolean, body: (client: Client) => Promise<void>): Promise<void> {
  const server = createMcpServer({ remote });
  const client = new Client({ name: "prompt-pack-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    await body(client);
  } finally {
    await client.close();
    await server.close();
  }
}

test("aideos_prompt_pack: an agent gets per-shot image and video prompts read from the film package, and the package is not written", async () => {
  const filmId = `prompt-pack-${Date.now().toString(36)}`;
  const dir = makePackage(filmId);
  try {
    const before = snapshot(dir);
    await withClient(false, async (client) => {
      const { tools } = await client.listTools();
      const tool = tools.find((t) => t.name === "aideos_prompt_pack");
      assert.ok(tool, "the tool is in the full toolset");
      assert.match(tool.description ?? "", /aideos generates nothing and calls no image or video service/);

      const result = await client.callTool({
        name: "aideos_prompt_pack",
        arguments: { filmId, characters: [{ id: "king", label: "the king", description: "An elderly king in a green silk robe" }, { id: "archer", label: "the archer" }] },
      });
      assert.ok(!("isError" in result && result.isError), toolText(result));
      const pack = JSON.parse(toolText(result)) as PromptPack;
      assert.equal(pack.schema, "aideos.promptpack/1");
      assert.equal(pack.film, filmId);
      assert.equal(pack.style, STYLE, "the style comes from design/design.json");
      assert.equal(pack.blocking, "palace-hall");
      assert.deepEqual(pack.shots.map((s) => s.id), ["hall", "draw"]);
      const hall = pack.shots[0];
      assert.equal(hall.image.set.referenceImage, "blocking/palace-hall-abc123def456/references/hall.png");
      assert.match(hall.image.set.prompt, /no people, no figures, no creatures and no silhouettes/);
      assert.match(hall.camera ?? "", /^push in over 4 s/);
      assert.deepEqual(hall.image.characters.map((c) => c.id), ["king"]);
      assert.match(hall.video.prompt, /\nSOUND RULE: .*No speech, no singing, no music/);
      assert.match(hall.video.prompt, /\nAUDIO:\n0-2 s: .*\n2-4 s: /);
      assert.equal(hall.log.nextTake, 3);
      assert.deepEqual(hall.log.handedOver.map((t) => [t.take, t.pinned ?? false]), [[1, false], [2, true]]);
      assert.equal(pack.shots[1].camera, "locked off, 35 degree vertical field of view");
      assert.deepEqual(pack.problems, []);
    });
    assert.deepEqual(snapshot(dir), before, "the tool wrote nothing into the package");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("aideos_prompt_pack: the studio's confined toolset has it too, and markdown is the owner-readable form", async () => {
  const filmId = `prompt-pack-${Date.now().toString(36)}-r`;
  const dir = makePackage(filmId);
  try {
    await withClient(true, async (client) => {
      const { tools } = await client.listTools();
      assert.ok(tools.some((t) => t.name === "aideos_prompt_pack"), "the confined toolset lists the tool");
      assert.ok(!tools.some((t) => t.name === "aideos_produce_film"), "the confined toolset still has no production run");
      const result = await client.callTool({ name: "aideos_prompt_pack", arguments: { filmId, format: "markdown" } });
      assert.match(toolText(result), /^# Prompt pack: Palace archery\n/);
      assert.match(toolText(result), /## Shot 2: `draw` \(3 s\)/);
      assert.match(toolText(result), /no characters were given/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("aideos_prompt_pack: a missing film, a bad film id and an unknown blocking render are refused with a reason", async () => {
  await withClient(false, async (client) => {
    const missing = await client.callTool({ name: "aideos_prompt_pack", arguments: { filmId: "no-such-film-anywhere" } });
    assert.equal(missing.isError, true);
    assert.match(toolText(missing), /there is no film "no-such-film-anywhere"/);
    const bad = await client.callTool({ name: "aideos_prompt_pack", arguments: { filmId: "../etc" } });
    assert.equal(bad.isError, true);
    assert.match(toolText(bad), /is not a film id/);
  });
  const filmId = `prompt-pack-${Date.now().toString(36)}-b`;
  const dir = makePackage(filmId);
  try {
    await withClient(false, async (client) => {
      const result = await client.callTool({ name: "aideos_prompt_pack", arguments: { filmId, blocking: "nope" } });
      assert.equal(result.isError, true);
      assert.match(toolText(result), /there is no blocking render "nope"/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
