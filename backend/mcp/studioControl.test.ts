/**
 * File Description: Unit and HTTP integration tests for the external Studio Control MCP endpoint (/api/mcp/studio), Mac-local Bearer auth, browser/network refusals, Settings status endpoint, tool safety exclusions, and the full film control workflow (list, start, status, storyboard read/comment/revise, approve, ask change, export).
 * Inputs and outputs: loopback HTTP requests and MCP JSON-RPC payloads -> HTTP status assertions, tool result assertions, and file-state assertions on fixture packages.
 * Used by: npm test (backend/**\/*.test.ts).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { handleControlMcpRequest, handleControlStatusRequest } from "../agentRun/mcpRoute";
import { initChannelProfile } from "../channels/store";
import { environment } from "../env";
import { createExportJobs } from "../exportJobs";
import { proposeFilmApproval, readFilmApproval } from "../filmApproval/record";
import { readFilm } from "../pipeline/filmStore";
import { finishStoryboardDraw, readStoryboard, writeStoryboardFrame } from "../storyboard/storyboardStore";
import { guardStudioApiRequest } from "../studioApiGuard";
import type { TeamRunner } from "../team/teamRunner";
import type { Work } from "../team/types";
import { removeFilmPackage } from "../testSupport/writeFixtureFilm";
import { createChatMcpServer } from "./chatTools";
import { ControlAuthStore, hasValidControlSecret, isControlClientRequest } from "./controlAuth";
import { createMcpServer } from "./server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const VALID_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">' +
  '<rect width="1280" height="720" fill="#f7f2e8"/>' +
  '<rect x="140" y="120" width="1000" height="380" rx="24" fill="#203a43"/>' +
  '<circle cx="420" cy="310" r="90" fill="#c95b3c"/>' +
  '<text x="640" y="330" text-anchor="middle" font-family="sans-serif" font-size="44" fill="#f7f2e8">Cache Hit</text>' +
  "</svg>";

interface RpcResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

// Sends one raw HTTP request with exact headers so browser and proxy headers can be tested honestly.
function rawRequest(
  port: number,
  method: string,
  urlPath: string,
  headers: Record<string, string>,
  payload?: unknown,
): Promise<RpcResponse> {
  return new Promise((resolve, reject) => {
    const data = payload === undefined ? undefined : JSON.stringify(payload);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: urlPath,
        headers: {
          ...(data ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(data)) } : {}),
          ...headers,
        },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () => {
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(text) as Record<string, unknown>;
          } catch {
            parsed = { raw: text };
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: parsed });
        });
      },
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

function parseToolJson(rpcBody: Record<string, unknown>): Record<string, unknown> {
  const result = rpcBody.result as { content?: Array<{ type: string; text?: string }>; isError?: boolean } | undefined;
  assert.ok(result && Array.isArray(result.content), `expected MCP tool result, got: ${JSON.stringify(rpcBody)}`);
  const text = result.content.find((c) => c.type === "text")?.text ?? "";
  return JSON.parse(text) as Record<string, unknown>;
}

function toolText(rpcBody: Record<string, unknown>): string {
  const result = rpcBody.result as { content?: Array<{ type: string; text?: string }> } | undefined;
  return (result?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
}

function toolIsError(rpcBody: Record<string, unknown>): boolean {
  const result = rpcBody.result as { isError?: boolean } | undefined;
  return result?.isError === true;
}

// Builds a minimal stand-in team runner and isolated export registry for HTTP MCP tests.
async function startControlHarness(t: test.TestContext) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-ctrl-mcp-"));
  const secretPath = path.join(tmpDir, "studio-mcp-key");
  const auth = new ControlAuthStore(secretPath);

  const storyboardEvents: Array<{ filmId: string; format: string; state: string; count: number }> = [];
  const chatMessages: Array<{ filmId: string; text: string; toTeam?: boolean }> = [];
  const stoppedChats: string[] = [];
  const workByFilm = new Map<string, Work[]>();

  const fakeTeam = {
    list: (filmId: string) => {
      if (filmId === "diagram-parts") throw new Error('There is no film "diagram-parts".');
      return workByFilm.get(filmId) ?? [];
    },
    workingOn: (filmId: string) => (workByFilm.get(filmId) ?? []).find((w) => w.state === "working")?.id ?? null,
    start: async (filmId: string, job: Work["job"], what: string) => {
      const created: Work = {
        id: `work-${Date.now().toString(36)}`,
        job,
        seat: { agent: "claude" },
        state: "working",
        what,
      };
      workByFilm.set(filmId, [...(workByFilm.get(filmId) ?? []), created]);
      return created;
    },
    agree: (filmId: string, id: string) => {
      const list = workByFilm.get(filmId) ?? [];
      const item = list.find((w) => w.id === id);
      assert.ok(item, `expected work ${id}`);
      item.state = "done";
      return { ...item };
    },
    answerWithRecording: async (filmId: string, id: string, text: string) => {
      const list = workByFilm.get(filmId) ?? [];
      const item = list.find((w) => w.id === id);
      assert.ok(item, `expected work ${id}`);
      item.state = "working";
      item.now = `Answered: ${text}`;
      return { ...item };
    },
    stop: (filmId: string, id: string) => {
      const list = workByFilm.get(filmId) ?? [];
      const item = list.find((w) => w.id === id);
      if (!item || item.state === "done" || item.state === "stopped") return false;
      item.state = "stopped";
      return true;
    },
    stopAll: (filmId: string) => {
      let count = 0;
      for (const w of workByFilm.get(filmId) ?? []) {
        if (w.state === "waiting" || w.state === "working" || w.state === "needs_you") {
          w.state = "stopped";
          count += 1;
        }
      }
      return count;
    },
    storyboardChanged: async (filmId: string, format: string, state: string, commented?: unknown[]) => {
      storyboardEvents.push({ filmId, format, state, count: commented?.length ?? 0 });
      return { started: true };
    },
  } as unknown as TeamRunner;

  let releaseRender!: () => void;
  const exportJobs = createExportJobs({
    renderer: () => ({
      name: "fake-renderer",
      checkDiskBudget: async () => {},
      render: async ({ outPath }, { signal }) => {
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        await new Promise<void>((resolve, reject) => {
          releaseRender = resolve;
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
        fs.writeFileSync(outPath, "fake-mp4");
      },
    }),
    services: {
      checkDeliverable: () => {},
      checkFootage: () => {},
      retimeAudio: () => {},
      checkFinished: () => null,
    },
  });

  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? "").split("?")[0];
    const guard = guardStudioApiRequest(req, pathname);
    if (!guard.allow) {
      res.statusCode = guard.status;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: guard.error, code: guard.code }));
      return;
    }
    if (pathname === "/api/mcp/studio") {
      void handleControlMcpRequest(req, res, {
        auth,
        serverDeps: {
          team: () => fakeTeam,
          exportJobs: () => exportJobs,
          sendChat: (filmId, input) => {
            chatMessages.push({ filmId, text: input.text, toTeam: input.toTeam });
          },
          stopChat: (messageId) => {
            stoppedChats.push(messageId);
            return true;
          },
          readChat: (filmId) => ({
            filmId,
            answers: null,
            messages: chatMessages
              .filter((m) => m.filmId === filmId)
              .map((m, idx) => ({
                id: `m-test-${idx + 1}`,
                at: new Date().toISOString(),
                text: m.text,
                pictures: [],
                state: "working" as const,
              })),
            comments: [],
          }),
          ownerName: () => "test-owner",
        },
      });
      return;
    }
    if (pathname === "/api/mcp/studio/status") {
      handleControlStatusRequest(req, res, { mcpUrl: () => `http://127.0.0.1:${port}/api/mcp` }, auth);
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  t.after(() => {
    exportJobs.killAll();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const secret = auth.getOrCreateSecret();
  const authHeaders = {
    Accept: "application/json, text/event-stream",
    Authorization: `Bearer ${secret}`,
  };

  let rpcSeq = 1;
  const callTool = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await rawRequest(port, "POST", "/api/mcp/studio", authHeaders, {
      jsonrpc: "2.0",
      id: rpcSeq++,
      method: "tools/call",
      params: { name, arguments: args },
    });
    assert.equal(res.status, 200, `tool ${name} HTTP ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body;
  };

  return {
    port,
    secret,
    secretPath,
    auth,
    authHeaders,
    callTool,
    workByFilm,
    storyboardEvents,
    chatMessages,
    stoppedChats,
    exportJobs,
    releaseRender: () => releaseRender?.(),
  };
}

test("ControlAuthStore creates a 0o600 Mac-local secret, refuses corrupt key files, and verifies Bearer tokens in constant time", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-secret-"));
  const file = path.join(dir, "studio-mcp-key");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const storeA = new ControlAuthStore(file);
  const secretA = storeA.getOrCreateSecret();
  assert.ok(secretA.length >= 32, "secret should have at least 32 chars of entropy");
  const mode = fs.statSync(file).mode & 0o777;
  assert.equal(mode, 0o600, "secret file must be owner read/write only (0o600)");

  const storeB = new ControlAuthStore(file);
  assert.equal(storeB.getOrCreateSecret(), secretA, "secret persists across Studio restarts");

  // A corrupted key file throws loudly instead of silently rotating the key.
  const badFile = path.join(dir, "corrupt-key");
  fs.writeFileSync(badFile, "too-short\n", { mode: 0o600 });
  assert.throws(() => new ControlAuthStore(badFile).getOrCreateSecret(), /Invalid Studio MCP key file/);

  assert.equal(hasValidControlSecret(`Bearer ${secretA}`, secretA), true);
  assert.equal(hasValidControlSecret(`bearer ${secretA}`, secretA), true);
  assert.equal(hasValidControlSecret(`Bearer ${secretA}x`, secretA), false);
  assert.equal(hasValidControlSecret(`Basic ${secretA}`, secretA), false);
  assert.equal(hasValidControlSecret(undefined, secretA), false);
});

test("Studio Control MCP endpoint enforces Mac-local loopback, Bearer secret, no HTTP key leak, and strict browser refusal", async (t) => {
  const { port, secret, authHeaders } = await startControlHarness(t);
  const initPayload = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2.1.0" } },
  };

  // Status starts disconnected and NEVER returns the raw secret over HTTP.
  const before = await rawRequest(port, "GET", "/api/mcp/studio/status", { "Sec-Fetch-Site": "same-origin" });
  assert.equal(before.status, 200);
  assert.equal(before.body.connected, false);
  assert.equal(JSON.stringify(before.body).includes(secret), false, "status endpoint must never leak the raw secret over HTTP");
  assert.match(String(before.body.command), new RegExp(`claude mcp add --scope user --transport http aideos http://127\\.0\\.0\\.1:${port}/api/mcp/studio --header "Authorization: Bearer \\$\\(cat `));

  // Cross-site and DNS rebinding requests to status are refused.
  const crossStatus = await rawRequest(port, "GET", "/api/mcp/studio/status", { "Sec-Fetch-Site": "cross-site" });
  assert.equal(crossStatus.status, 403);
  const rebindStatus = await rawRequest(port, "GET", "/api/mcp/studio/status", {
    Host: `evil.example:${port}`,
    "Sec-Fetch-Site": "same-origin",
  });
  assert.equal(rebindStatus.status, 403);

  // Missing or wrong secret -> 401.
  const noAuth = await rawRequest(port, "POST", "/api/mcp/studio", { Accept: "application/json, text/event-stream" }, initPayload);
  assert.equal(noAuth.status, 401);
  assert.match(String(noAuth.headers["www-authenticate"] ?? ""), /Bearer/);

  const badAuth = await rawRequest(
    port,
    "POST",
    "/api/mcp/studio",
    { Accept: "application/json, text/event-stream", Authorization: "Bearer wrong-key" },
    initPayload,
  );
  assert.equal(badAuth.status, 401);

  // Browser pages (foreign AND same-origin) are refused even with the right secret.
  const foreignOrigin = await rawRequest(port, "POST", "/api/mcp/studio", { ...authHeaders, Origin: "https://evil.example" }, initPayload);
  assert.equal(foreignOrigin.status, 403);

  const sameOriginBrowser = await rawRequest(port, "POST", "/api/mcp/studio", { ...authHeaders, Origin: `http://127.0.0.1:${port}` }, initPayload);
  assert.equal(sameOriginBrowser.status, 403, "even a same-origin browser page must not call /api/mcp/studio");

  const secFetchBrowser = await rawRequest(port, "POST", "/api/mcp/studio", { ...authHeaders, "Sec-Fetch-Site": "same-origin" }, initPayload);
  assert.equal(secFetchBrowser.status, 403);

  const secFetchDestBrowser = await rawRequest(port, "POST", "/api/mcp/studio", { ...authHeaders, "Sec-Fetch-Dest": "empty" }, initPayload);
  assert.equal(secFetchDestBrowser.status, 403);

  // Proxy headers and DNS rebinding Host headers are refused.
  const proxied = await rawRequest(port, "POST", "/api/mcp/studio", { ...authHeaders, "X-Forwarded-For": "203.0.113.9" }, initPayload);
  assert.equal(proxied.status, 403);

  const dnsRebind = await rawRequest(port, "POST", "/api/mcp/studio", { ...authHeaders, Host: `evil.example:${port}` }, initPayload);
  assert.equal(dnsRebind.status, 403);

  // Non-loopback socket remoteAddress is refused.
  assert.equal(isControlClientRequest({ headers: { host: "127.0.0.1:3001" }, socket: { remoteAddress: "192.168.1.42" } }), false);
  assert.equal(isControlClientRequest({ headers: { host: "127.0.0.1:3001" }, socket: { remoteAddress: "127.0.0.1" } }), true);

  // Non-POST returns 405 with Allow: POST.
  const getRes = await rawRequest(port, "GET", "/api/mcp/studio", authHeaders);
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.allow, "POST");

  // Legitimate local app with valid secret succeeds and flips Settings status to connected.
  const okInit = await rawRequest(port, "POST", "/api/mcp/studio", authHeaders, initPayload);
  assert.equal(okInit.status, 200);
  const after = await rawRequest(port, "GET", "/api/mcp/studio/status", { "Sec-Fetch-Site": "same-origin" });
  assert.equal(after.status, 200);
  assert.equal(after.body.connected, true);
  assert.equal(after.body.clientName, "claude-code");
  assert.equal(after.body.requestCount, 1);

  // Node's built-in fetch() (undici) sends bare Sec-Fetch-Mode: cors without Origin/Sec-Fetch-Site/Sec-Fetch-Dest and must work for local MCP clients.
  const undiciRes = await fetch(`http://127.0.0.1:${port}/api/mcp/studio`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders },
    body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list", params: {} }),
  });
  assert.equal(undiciRes.status, 200, "Node fetch() with Bearer secret must succeed");
});

test("Studio Control MCP excludes publish, delete, and key-reading tools while worker toolsets stay narrow", async (t) => {
  const { port, authHeaders } = await startControlHarness(t);
  const listRes = await rawRequest(port, "POST", "/api/mcp/studio", authHeaders, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {},
  });
  assert.equal(listRes.status, 200);
  const tools = ((listRes.body.result as { tools?: Array<{ name: string }> })?.tools ?? []).map((tool) => tool.name);

  for (const expected of [
    "aideos_list_films",
    "aideos_start_film",
    "aideos_film_status",
    "aideos_get_film",
    "aideos_get_storyboard",
    "aideos_comment_storyboard",
    "aideos_revise_storyboard",
    "aideos_approve",
    "aideos_ask_change",
    "aideos_stop_work",
    "aideos_export_film",
    "aideos_export_status",
  ]) {
    assert.ok(tools.includes(expected), `expected tool ${expected} in ${tools.join(", ")}`);
  }

  for (const name of tools) {
    assert.doesNotMatch(
      name,
      /delete|trash|publish|youtube|upload|key|secret|credential|write_file|read_file/i,
      `forbidden tool exposed on /api/mcp/studio: ${name}`,
    );
  }

  // Verify the Studio's own worker servers keep their narrow toolsets without external control/approval tools.
  for (const server of [createMcpServer({ remote: true }), createChatMcpServer("node-graph-paper")]) {
    const client = new Client({ name: "worker-check", version: "1.0.0" });
    const [near, far] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(far), client.connect(near)]);
    const workerTools = (await client.listTools()).tools.map((tool) => tool.name);
    for (const controlOnly of ["aideos_approve", "aideos_start_film", "aideos_export_film", "aideos_comment_storyboard"]) {
      assert.equal(workerTools.includes(controlOnly), false, `worker server must not expose ${controlOnly}`);
    }
    await client.close();
    await server.close();
  }
});

test("Studio Control MCP drives the full workflow: list, start, status, storyboard comment/revise/approve, ask change, export", async (t) => {
  const { callTool, workByFilm, storyboardEvents, chatMessages, exportJobs } = await startControlHarness(t);
  const slug = `ctrl-flow-${Date.now().toString(36)}`;
  t.after(() => removeFilmPackage(slug));

  // 1. List films & first-page choices.
  const listed = parseToolJson(await callTool("aideos_list_films"));
  assert.ok(Array.isArray(listed.films));
  assert.ok(Array.isArray(listed.channels));
  assert.ok((listed.channels as Array<{ slug: string }>).some((c) => c.slug === "none"));
  assert.ok(listed.voices && typeof listed.voices === "object");

  // 2. Start a film with first-page choices.
  const started = parseToolJson(
    await callTool("aideos_start_film", {
      script: "Why caches make computers feel instant.\n\nA small memory close to the CPU avoids slow trips to RAM.",
      title: "Cache Magic",
      slug,
      channel: "none",
      voice: "no-voice",
      shape: "30 seconds, wide 16:9",
      style: "Clean editorial diagram",
      startTeam: false,
    }),
  );
  assert.equal(started.ok, true);
  assert.equal(started.filmId, slug);
  assert.ok(readFilm(slug), "film.json written on disk");

  // 3. Status reports storyboard required before export, and nextAction does not mislead about exporting.
  const status1 = parseToolJson(await callTool("aideos_film_status", { filmId: slug }));
  assert.equal((status1.film as { id: string }).id, slug);
  assert.equal((status1.storyboard as { required: boolean }).required, true);
  assert.match(String(status1.nextAction), /Storyboard has not been drawn yet/);

  // Export requires ownerConfirmed and is refused while storyboard is unapproved.
  const unconfirmedExport = await callTool("aideos_export_film", { filmId: slug, format: "long" });
  assert.equal(toolIsError(unconfirmedExport), true);
  const earlyExport = await callTool("aideos_export_film", { filmId: slug, format: "long", ownerConfirmed: true });
  assert.equal(toolIsError(earlyExport), true);
  assert.match(toolText(earlyExport), /Approve the storyboard before exporting/);

  // 4. Populate a 2-frame storyboard ready for review, read it, comment on picture 1, request revision.
  await writeStoryboardFrame(slug, "long", {
    id: "beat-01",
    order: 1,
    scriptLine: "Why caches make computers feel instant.",
    fromSec: 0,
    toSec: 5,
    source: "drawn",
    svg: VALID_SVG,
    plannedCount: 2,
  });
  await writeStoryboardFrame(slug, "long", {
    id: "beat-02",
    order: 2,
    scriptLine: "A small memory close to the CPU avoids slow trips to RAM.",
    fromSec: 5,
    toSec: 10,
    source: "drawn",
    svg: VALID_SVG,
    plannedCount: 2,
  });
  finishStoryboardDraw(slug, "long");

  const board = await callTool("aideos_get_storyboard", { filmId: slug, format: "long" });
  const boardContent = (board.result as { content: Array<{ type: string }> }).content;
  assert.equal(boardContent.filter((c) => c.type === "image").length, 2, "returns both storyboard stills");

  const commented = parseToolJson(
    await callTool("aideos_comment_storyboard", {
      filmId: slug,
      format: "long",
      pictureNumber: 1,
      comment: "Make the CPU block bigger",
      pin: { x: 40, y: 50 },
    }),
  );
  assert.equal(commented.ok, true);
  assert.equal(commented.frameId, "beat-01");
  assert.equal(readStoryboard(slug, "long")?.frames[0].comment?.text, "Make the CPU block bigger");

  const revised = parseToolJson(await callTool("aideos_revise_storyboard", { filmId: slug, format: "long" }));
  assert.equal(revised.ok, true);
  assert.deepEqual(revised.commentedIds, ["beat-01"]);
  assert.equal(storyboardEvents.at(-1)?.state, "revising");

  // Simulate redraw finishing, then approve when owner says so (round 2 must match).
  await writeStoryboardFrame(slug, "long", {
    id: "beat-01",
    order: 1,
    scriptLine: "Why caches make computers feel instant.",
    fromSec: 0,
    toSec: 5,
    source: "drawn",
    svg: VALID_SVG,
    plannedCount: 2,
  });
  finishStoryboardDraw(slug, "long");

  // Approve requires ownerConfirmed: true and exact round.
  const unconfirmed = await callTool("aideos_approve", { filmId: slug, what: "storyboard", format: "long", round: 2 });
  assert.equal(toolIsError(unconfirmed), true);
  const missingRound = await callTool("aideos_approve", { filmId: slug, what: "storyboard", format: "long", ownerConfirmed: true });
  assert.equal(toolIsError(missingRound), true);
  const staleRound = await callTool("aideos_approve", { filmId: slug, what: "storyboard", format: "long", round: 1, ownerConfirmed: true });
  assert.equal(toolIsError(staleRound), true);

  const approvedSb = parseToolJson(
    await callTool("aideos_approve", { filmId: slug, what: "storyboard", format: "long", round: 2, ownerConfirmed: true }),
  );
  assert.equal(approvedSb.ok, true);
  assert.equal(readStoryboard(slug, "long")?.state, "approved");
  assert.equal(storyboardEvents.at(-1)?.state, "approved");

  // 5. Proposal approval requires revision and blocks export while pending.
  const channelsDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-ctrl-ch-"));
  const prevChannelsDir = environment.AIDEOS_CHANNELS_DIR;
  environment.AIDEOS_CHANNELS_DIR = channelsDir;
  t.after(() => {
    if (prevChannelsDir === undefined) delete environment.AIDEOS_CHANNELS_DIR;
    else environment.AIDEOS_CHANNELS_DIR = prevChannelsDir;
    fs.rmSync(channelsDir, { recursive: true, force: true });
  });
  initChannelProfile("lab", "multi-style-lab");
  const proposal = proposeFilmApproval(slug, "lab", "off", { direction: "canvas", about: "CPU cache demo" });
  const exportWhileProposalPending = await callTool("aideos_export_film", { filmId: slug, format: "long", ownerConfirmed: true });
  assert.equal(toolIsError(exportWhileProposalPending), true);
  assert.match(toolText(exportWhileProposalPending), /Approve the film's channel/);

  const missingRev = await callTool("aideos_approve", { filmId: slug, what: "proposal", ownerConfirmed: true });
  assert.equal(toolIsError(missingRev), true);
  const staleApprove = await callTool("aideos_approve", {
    filmId: slug,
    what: "proposal",
    revision: "00000000-0000-0000-0000-000000000000",
    ownerConfirmed: true,
  });
  assert.equal(toolIsError(staleApprove), true);

  const approvedProposal = parseToolJson(
    await callTool("aideos_approve", {
      filmId: slug,
      what: "proposal",
      revision: proposal.revision,
      ownerConfirmed: true,
    }),
  );
  assert.equal(approvedProposal.ok, true);
  assert.equal(readFilmApproval(slug)?.approval?.by, "test-owner");

  // 6. Ask for a change: routes to chat when idle, rejects bad workId, and answers a waiting question when needs_you.
  const askedChat = parseToolJson(
    await callTool("aideos_ask_change", { filmId: slug, message: "Slow down the opening beat.", atSec: 2, format: "long" }),
  );
  assert.equal(askedChat.mode, "chat");
  assert.equal(chatMessages.at(-1)?.text, "Slow down the opening beat.");

  // Add a second chat message so we verify stop_work stops ALL open chat messages.
  await callTool("aideos_ask_change", { filmId: slug, message: "Make the title bolder." });

  const badWorkId = await callTool("aideos_ask_change", { filmId: slug, workId: "does-not-exist", message: "hello" });
  assert.equal(toolIsError(badWorkId), true);
  assert.match(toolText(badWorkId), /was not found/);

  workByFilm.set(slug, [
    { id: "w-wait-1", job: "orchestrator", seat: { agent: "claude" }, state: "needs_you", what: "Make film", question: "Warm or cool colours?" },
  ]);
  // Approving film with a non-readyToExport workId is refused.
  const wrongApproveType = await callTool("aideos_approve", { filmId: slug, what: "film", workId: "w-wait-1", ownerConfirmed: true });
  assert.equal(toolIsError(wrongApproveType), true);
  assert.match(toolText(wrongApproveType), /not waiting for finished film approval/);

  // Export is refused while team work is open.
  const exportWhileBusy = await callTool("aideos_export_film", { filmId: slug, format: "long", ownerConfirmed: true });
  assert.equal(toolIsError(exportWhileBusy), true);
  assert.match(toolText(exportWhileBusy), /team is still working/);

  const answered = parseToolJson(await callTool("aideos_ask_change", { filmId: slug, message: "Warm paper tones." }));
  assert.equal(answered.mode, "team_answer");
  assert.equal((answered.work as { state: string }).state, "working");

  const stopped = parseToolJson(await callTool("aideos_stop_work", { filmId: slug }));
  assert.equal(stopped.stoppedWork, 1);
  assert.equal(stopped.stoppedChatCount, 2, "must stop all open chat messages, not only the first");

  // 7. Export starts through shared export job registry and can be checked and cancelled.
  const exported = parseToolJson(await callTool("aideos_export_film", { filmId: slug, format: "long", ownerConfirmed: true }));
  assert.equal(exported.ok, true);
  const jobId = (exported.job as { id: string }).id;
  assert.ok(exportJobs.get(jobId));

  const expStatus = parseToolJson(await callTool("aideos_export_status", { jobId }));
  assert.equal(expStatus.active, true);

  const cancelled = parseToolJson(await callTool("aideos_export_status", { jobId, cancel: true }));
  assert.equal(cancelled.cancelled, true);
});
