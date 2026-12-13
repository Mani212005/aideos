/**
 * File Description: End-to-end test of the blocking MCP tools: an agent-side client lists the tools, checks a bad and a good scene, renders reference frames into a film, and gets back paths and hashes that match the files and a second call.
 * Inputs and outputs: the fixed fixture scene over an in-memory MCP transport -> assertions on tool results and written files.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../mcp/server";
import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import { findChromeBinary } from "../scene/chromeBinary";
import { fixtureScene } from "./fixtureScene";

const FILM = "speculative-decoding-designed";

/** Reads the text payload and error flag of one MCP call result. */
function outcome(result: unknown): { text: string; isError: boolean } {
  const r = result as { content?: Array<{ text?: string }>; isError?: boolean };
  return { text: String(r.content?.[0]?.text), isError: r.isError === true };
}

/** Connects a client to a fresh in-process server; `remote` selects the studio's confined toolset. */
async function connect(remote: boolean): Promise<{ client: Client; close: () => Promise<void> }> {
  const server = createMcpServer({ remote });
  const client = new Client({ name: "blocking-mcp-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

test("blocking MCP: both toolsets list the tools, and a bad scene is refused with its problems and draws nothing", async () => {
  for (const remote of [false, true]) {
    const { client, close } = await connect(remote);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((tool) => tool.name);
      assert.ok(names.includes("aideos_blocking_check") && names.includes("aideos_blocking_render"));
      const render = tools.find((tool) => tool.name === "aideos_blocking_render");
      assert.match(render?.description ?? "", /YOUR OWN image tool/);

      const broken = fixtureScene() as Record<string, any>;
      broken.blocks[0].color = "red";
      const checked = outcome(await client.callTool({ name: "aideos_blocking_check", arguments: { scene: broken } }));
      assert.ok(checked.isError);
      assert.match(checked.text, /blocks\.0\.color/);
      const underground = fixtureScene() as Record<string, any>;
      underground.light.direction = [0, -1, 0];
      const rules = outcome(await client.callTool({ name: "aideos_blocking_check", arguments: { scene: underground } }));
      assert.ok(rules.isError);
      assert.match(rules.text, /light\.direction/);

      const rendered = outcome(await client.callTool({ name: "aideos_blocking_render", arguments: { filmId: FILM, scene: broken } }));
      assert.ok(rendered.isError);
      assert.match(rendered.text, /blocks\.0\.color/);
      assert.ok(!fs.existsSync(path.join(TEST_VIDEOS_DIR, FILM, "blocking")), "an invalid scene writes nothing");

      const badFilm = outcome(await client.callTool({ name: "aideos_blocking_render", arguments: { filmId: "../etc", scene: fixtureScene() } }));
      assert.ok(badFilm.isError);
      assert.match(badFilm.text, /not a film id/);
    } finally {
      await close();
    }
  }
});

test("blocking MCP: check passes the fixture and render writes reference frames the same way twice", { skip: findChromeBinary() === null && "no Chrome or Chromium installed" }, async () => {
  fs.rmSync(path.join(TEST_VIDEOS_DIR, FILM, "blocking"), { recursive: true, force: true });
  const { client, close } = await connect(false);
  try {
    const checked = outcome(await client.callTool({ name: "aideos_blocking_check", arguments: { scene: fixtureScene() } }));
    assert.ok(!checked.isError);
    assert.match(checked.text, /^PASS test-hall \(scene hash [0-9a-f]{64}, 2 shot\(s\)\)$/);

    const first = outcome(await client.callTool({ name: "aideos_blocking_render", arguments: { filmId: FILM, scene: fixtureScene() } }));
    assert.ok(!first.isError, first.text);
    const result = JSON.parse(first.text);
    assert.equal(result.sequenceFrameCount, 0, "the tool draws references only unless asked for the sequence");
    assert.equal(result.references.length, 2);
    assert.deepEqual(result.cast.map((c: { id: string }) => c.id), ["king", "archer"]);
    for (const reference of result.references) {
      assert.ok(reference.file.startsWith(path.join(TEST_VIDEOS_DIR, FILM, "blocking")), "written inside the film's blocking folder");
      assert.equal(fs.readFileSync(reference.file).subarray(0, 4).toString("hex"), "89504e47");
    }
    assert.equal(JSON.parse(fs.readFileSync(result.manifestFile, "utf8")).outputHash, result.outputHash);
    assert.match(path.basename(result.dir), new RegExp(`^test-hall-${result.sceneHash.slice(0, 12)}$`));

    const second = JSON.parse(outcome(await client.callTool({ name: "aideos_blocking_render", arguments: { filmId: FILM, scene: fixtureScene() } })).text);
    assert.equal(second.outputHash, result.outputHash, "the same scene gives the same output hash through the tool");

    const withSequence = JSON.parse(outcome(await client.callTool({ name: "aideos_blocking_render", arguments: { filmId: FILM, scene: fixtureScene(), sequence: true } })).text);
    assert.equal(withSequence.sequenceFrameCount, 3);
    assert.ok(fs.existsSync(path.join(withSequence.dir, "frames", "push", "0001.png")));
  } finally {
    await close();
    fs.rmSync(path.join(TEST_VIDEOS_DIR, FILM, "blocking"), { recursive: true, force: true });
  }
});
