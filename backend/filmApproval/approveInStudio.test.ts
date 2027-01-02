/**
 * File Description: Tests for the owner's rule of 2026-12-27: a film's channel, approach and music can be approved with a click in the Studio's own page, and with nothing an agent has. The click writes the same record as the owner's terminal command, for exactly the choices that were shown.
 * Inputs and outputs: requests as a browser and as other programs send them, on scratch films and channels -> assertions on the answers and on approval.json.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os, { userInfo } from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { initChannelProfile } from "../channels/store";
import { environment } from "../env";
import { createChatMcpServer } from "../mcp/chatTools";
import { createMcpServer } from "../mcp/server";
import { createStudioControlMcpServer } from "../mcp/studioControlServer";
import { packageDir } from "../pipeline/filmStore";
import { readBody, sendJson } from "../server/http";
import { handleTeamRoute } from "../team/routes";
import { isSameMachineAgentRequest } from "../agentRun/mcpRoute";
import { approvalPath, proposeFilmApproval, readFilmApproval, requireFilmApproval } from "./record";
import type { WaitingApproval } from "./types";

type Headers = Record<string, string>;

// A Studio server with only these addresses, so that they refuse by themselves, one film that waits, and an empty channel folder of its own.
async function studio(t: test.TestContext, film: string) {
  const channels = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-approve-"));
  const before = environment.AIDEOS_CHANNELS_DIR;
  environment.AIDEOS_CHANNELS_DIR = channels;
  initChannelProfile("lab", "multi-style-lab");
  initChannelProfile("explainers", "tech-explainer");
  const server = http.createServer((req, res) => {
    if (!handleTeamRoute(req, res, req.url!, { readBody, sendJson, isLocal: () => true })) sendJson(res, 418, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    if (before === undefined) delete environment.AIDEOS_CHANNELS_DIR;
    else environment.AIDEOS_CHANNELS_DIR = before;
    fs.rmSync(channels, { recursive: true, force: true });
    fs.rmSync(packageDir(film), { recursive: true, force: true });
  });
  const { port } = server.address() as AddressInfo, origin = `http://127.0.0.1:${port}`;
  // One request with exactly these headers; fetch would add its own.
  const send = (method: string, address: string, headers: Headers, body?: unknown) => new Promise<{ status: number; body: { waiting: WaitingApproval[]; error: string } }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: address, headers: { "Content-Type": "application/json", ...headers } }, (res) => {
      let text = "";
      res.on("data", (chunk) => { text += chunk; }).on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(text) }));
    });
    req.on("error", reject).end(body === undefined ? undefined : JSON.stringify(body));
  });
  const page: Headers = { Origin: origin, "Sec-Fetch-Site": "same-origin" };
  return {
    send,
    page,
    origin,
    address: `/api/approvals/${film}`,
    record: proposeFilmApproval(film, "lab", "engine-score", {
      direction: "canvas",
      reason: "Hand-drawn diagrams mixed with a 3D hardware inset fit the story.",
      about: "How CPU caches hide memory latency.",
    }),
  };
}

test("a click in the Studio's page writes the record of the terminal command, and the film may be made", async (t) => {
  const { send, page, address, record } = await studio(t, "approve-click");
  const [waiting] = (await send("GET", "/api/approvals", {})).body.waiting;
  assert.deepEqual([waiting.film, waiting.revision, waiting.started, waiting.choice], ["approve-click", record.revision, false, { channel: "lab", music: "engine-score" }]);
  assert.equal(waiting.about, "How CPU caches hide memory latency.");
  assert.equal(waiting.approach.direction, "canvas");
  assert.equal(waiting.approach.reason, "Hand-drawn diagrams mixed with a 3D hardware inset fit the story.");
  assert.deepEqual([waiting.music.exact, waiting.music.tracks.map(({ part }) => part)], [false, ["Start", "Middle", "End"]], "before a film has scenes there are examples to hear");

  assert.throws(() => requireFilmApproval("approve-click", {}), /approves it beside the chat/);
  const answer = await send("POST", address, page, { revision: record.revision });
  assert.deepEqual([answer.status, answer.body.waiting], [200, []]);
  const { approval, ...choices } = readFilmApproval("approve-click")!;
  assert.deepEqual(choices, record);
  assert.equal(approval?.by, userInfo().username);
  assert.equal(requireFilmApproval("approve-click", {}).record.revision, record.revision);
});

test("only the Studio's own page can approve or change: every other request is refused and writes nothing", async (t) => {
  const { send, page, origin, address, record } = await studio(t, "approve-refused");
  const file = fs.readFileSync(approvalPath("approve-refused"), "utf8");
  const others: Record<string, Headers> = {
    "a program without an origin": {},
    "a program that names only the origin": { Origin: origin },
    "a program that names only the browser's mark": { "Sec-Fetch-Site": "same-origin" },
    "another page": { Origin: "https://example.com", "Sec-Fetch-Site": "cross-site" },
    "another page on this machine": { Origin: "http://127.0.0.1:1", "Sec-Fetch-Site": "same-site" },
    "a page behind a proxy": { ...page, "X-Forwarded-For": "10.0.0.1" },
    "a Studio under another name": { ...page, Host: "studio.example.com" },
  };
  for (const [who, headers] of Object.entries(others)) for (const method of ["POST", "PUT"]) {
    const { status } = await send(method, address, headers, { revision: record.revision, ...(method === "PUT" ? { channel: "lab", music: "off" } : {}) });
    assert.equal(status, 403, `${method} from ${who}`);
  }
  assert.equal(isSameMachineAgentRequest({ headers: { origin }, socket: { remoteAddress: "127.0.0.1" } } as unknown as http.IncomingMessage), false, "what may approve may not use the agents' address");
  assert.equal(fs.readFileSync(approvalPath("approve-refused"), "utf8"), file);
});

test("no tool of an agent approves a film, also not by writing the record", async (t) => {
  const { record } = await studio(t, "approve-none");
  for (const make of [() => createMcpServer(), () => createChatMcpServer("approve-none"), () => createStudioControlMcpServer()] as Array<() => McpServer>) {
    const server = make(), client = new Client({ name: "approve", version: "1.0.0" });
    const [near, far] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(far), client.connect(near)]);
    const allTools = (await client.listTools()).tools.map(({ name }) => name);
    const names = allTools.filter((name) => /approv/i.test(name));
    assert.ok(names.every((name) => name === "aideos_propose_film_approval"), names.join());
    if (allTools.includes("aideos_write_file")) {
      const forged = JSON.stringify({ ...record, approval: { by: "owner", at: new Date().toISOString() } });
      const written = await client.callTool({ name: "aideos_write_file", arguments: { filmId: "approve-none", path: "approval.json", content: forged } });
      assert.equal(written.isError, true, JSON.stringify(written));
    }
    assert.deepEqual(readFilmApproval("approve-none"), record);
    await client.close();
    await server.close();
  }
});

test("an approval lands only on the choices that were shown, and a change waits for a new one", async (t) => {
  const { send, page, address, record } = await studio(t, "approve-change");
  const changed = await send("PUT", address, page, { revision: record.revision, channel: "explainers", music: "off" });
  assert.equal(changed.status, 200, changed.body.error);
  const [now] = changed.body.waiting;
  assert.deepEqual([now.choice.channel, now.choice.music, now.revision === record.revision], ["explainers", "off", false]);
  assert.equal(now.approach.reason, record.reason, "changing channel or music keeps the proposed approach and reason");
  assert.equal(now.about, record.about, "changing channel or music keeps what the film is about");
  const late = await send("POST", address, page, { revision: record.revision });
  assert.deepEqual([late.status, late.body.error], [409, "The proposal changed in the meantime. Look at the new one first."]);
  assert.equal(readFilmApproval("approve-change")?.approval, undefined);
  // Every choice on offer is one the record takes.
  for (const channel of now.channels) for (const music of channel.music) {
    const { revision } = readFilmApproval("approve-change")!;
    const { status, body } = await send("PUT", address, page, { revision, channel: channel.id, music: music.id });
    assert.equal(status, 200, body.error);
  }
});
