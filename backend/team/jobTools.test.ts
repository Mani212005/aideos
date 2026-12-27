/**
 * File Description: Tests for a job of the team as its agent and the Studio page meet it, over HTTP with a stand-in maker: which tools each job has, that it stays in its film and out of files somebody else is writing, and the addresses that give, watch, answer and stop work.
 * Inputs and outputs: MCP calls and requests to the work addresses on scratch film folders -> assertions on the answers, the stream and the film's files.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { handleMcpRequest } from "../agentRun/mcpRoute";
import { AgentRunner } from "../agentRun/runner";
import type { runSeat } from "../agentRun/seatRun";
import { readBody, sendJson } from "../server/http";
import { handleTeamRoute } from "./routes";
import { TeamRunner } from "./teamRunner";
import { TeamStore } from "./teamStore";
import { JOBS, type Work } from "./types";

type Outcome = Awaited<ReturnType<typeof runSeat>>;

// A Studio with a stand-in maker whose turns end when the test says so.
async function studio(t: test.TestContext, film: string) {
  const folder = path.join(TEST_VIDEOS_DIR, film);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "film.json"), "{}");
  const store = new TeamStore({ usualFile: path.join(folder, "usual.json"), everyone: () => ({ agent: "claude" }), refuseChoice: async () => null });
  const turns: Array<{ mcpUrl: string; prompt: string; end: (output?: string) => void; call: (name: string, args: object) => ReturnType<typeof rpc> }> = [];
  const owner = { local: true };
  let base = "";
  const runner = new TeamRunner({
    teams: store,
    runSeat: ({ mcpUrl, prompt }, _say, _note, signal) => new Promise((resolve) => {
      const end = (outcome: Partial<Outcome>) => resolve({ ok: true, cancelled: false, stop: "end_turn", exitCode: 0, output: "", ...outcome });
      signal.addEventListener("abort", () => end({ ok: false, cancelled: true, stop: "cancelled" }), { once: true });
      turns.push({ mcpUrl, prompt, end: (output) => end({ output }), call: (name, args) => rpc(mcpUrl, "tools/call", { name, arguments: args }) });
    }),
    turn: { env: {}, timeoutMs: 1, killGraceMs: 1, cancelWaitMs: 1, idleTimeoutMs: 1, agyMarkerFile: "" },
    toolsUrl: (id) => `${base}/api/mcp?work=${id}`,
    refuseSeat: async () => null,
    busyWith: () => null,
    prompt: (_film, work) => work.what,
    tmpDir: folder,
  });
  const chat = new AgentRunner(path.join(folder, "agent.json"));
  const server = http.createServer((req, res) => {
    if (req.url!.startsWith("/api/mcp")) void handleMcpRequest(req, res, chat, () => runner);
    else if (!handleTeamRoute(req, res, req.url!, { readBody, sendJson, isLocal: () => owner.local, store, runner })) sendJson(res, 418, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // The work list as the page hears it, and a wait for the moment it says something.
  const heard: Work[][] = [];
  const page = new AbortController();
  let news = (): void => {};
  const until = async (when: (work: Work[]) => boolean): Promise<Work[]> => {
    while (!heard.length || !when(heard[heard.length - 1])) await new Promise<void>((resolve) => { news = resolve; });
    return heard[heard.length - 1];
  };
  const stream = await fetch(`${base}/api/films/${film}/work/events`, { signal: page.signal });
  void (async () => {
    let text = "";
    for await (const piece of stream.body!) {
      text += Buffer.from(piece).toString("utf8");
      const parts = text.split("\n\n");
      text = parts.pop()!;
      heard.push(...parts.filter((part) => part.startsWith("data: ")).map((part) => JSON.parse(part.slice(6)).work));
      news();
    }
  })().catch(() => {});
  t.after(async () => {
    runner.stopAll(film);
    await runner.whenIdle();
    page.abort();
    server.closeAllConnections();
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  // Sends one request of the page.
  const post = async (address: string, body: unknown = {}) => {
    const answer = await fetch(`${base}/api/films/${film}/${address}`, { method: "POST", body: JSON.stringify(body) });
    return { status: answer.status, body: await answer.json() };
  };
  // Gives a job and waits until its maker has it; returns it with a way to call its tools.
  const give = async (job: Work["job"] | undefined, text: string) => {
    const { work } = (await post("work", { text, job })).body as { work: Work };
    await until((all) => all.some((one) => one.id === work.id && one.state === "working"));
    const turn = turns.find(({ mcpUrl }) => mcpUrl.endsWith(work.id))!;
    return { work, turn, call: turn.call };
  };
  return { folder, owner, post, give, until, turns };
}

// One MCP request, answered with its result or its HTTP refusal.
async function rpc(url: string, method: string, params: object = {}) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = await res.json();
  return { status: res.status, tools: body.result?.tools?.map((tool: { name: string }) => tool.name) as string[], isError: Boolean(body.result?.isError ?? body.error), text: String(body.result?.content?.[0]?.text ?? body.error?.message ?? body.error ?? "") };
}

test("Tools of a job: only its own ones, and only while it works", async (t) => {
  const { give, until } = await studio(t, "tools-each");
  const has: Record<string, string[]> = {};
  for (const job of JOBS) {
    const { work, turn } = await give(job, "do it");
    has[job] = (await rpc(turn.mcpUrl, "tools/list")).tools;
    turn.end("Done.");
    await until((all) => all.some((one) => one.id === work.id && one.state === "done"));
    assert.equal((await rpc(turn.mcpUrl, "tools/list")).status, 403, "work that is over has no tools");
  }
  const changing = ["aideos_write_file", "aideos_design_build", "aideos_edit_film", "aideos_add_picture", "aideos_add_clip", "aideos_pin_take"];
  const changes = Object.fromEntries(Object.entries(has).map(([job, tools]) => [job, changing.filter((name) => tools.includes(name))]));
  assert.deepEqual(changes, {
    orchestrator: [],
    script: [],
    pictures: ["aideos_write_file", "aideos_design_build", "aideos_add_picture", "aideos_add_clip", "aideos_pin_take"],
    flow: ["aideos_write_file", "aideos_design_build", "aideos_edit_film"],
    review: [],
  });
  assert.deepEqual(JOBS.filter((job) => has[job].includes("aideos_give_job")), ["orchestrator"], "only the Lead gives jobs");
  for (const tools of Object.values(has)) assert.ok(tools.includes("aideos_read_file") && tools.includes("aideos_ask_owner"));
});

test("Tools of a job: another film is refused, and so is a file somebody else is writing until they are done", async (t) => {
  const { folder, give, until } = await studio(t, "tools-files");
  const pictures = await give("pictures", "draw the lighthouse");
  const flow = await give("flow", "let it turn");
  const drawing = { filmId: "tools-files", path: "visuals/lighthouse.svg", content: "<svg/>" };

  const other = await pictures.call("aideos_write_file", { ...drawing, filmId: "tools-each" });
  assert.deepEqual([other.isError, /may not touch "tools-each"/.test(other.text)], [true, true]);
  assert.match((await pictures.call("aideos_edit_film", { slug: "tools-files" })).text, /not found/, "a tool of another job is not there");

  assert.equal((await pictures.call("aideos_write_file", drawing)).isError, false);
  assert.deepEqual((await until((all) => all[0].now !== "Thinking")).map(({ now }) => now), ["Drawing and arranging", "Thinking"], "the owner reads what it really does");
  const taken = await flow.call("aideos_write_file", { ...drawing, path: "./visuals/lighthouse.svg", content: "<svg>flow</svg>" });
  assert.ok(taken.isError);
  assert.match(taken.text, /pictures job is writing visuals\/lighthouse\.svg now \("draw the lighthouse"\)/);
  assert.equal(fs.readFileSync(path.join(folder, drawing.path), "utf8"), "<svg/>");

  pictures.turn.end("Drawn.");
  await until((all) => all[0].state === "done");
  assert.equal((await flow.call("aideos_write_file", { ...drawing, content: "<svg>flow</svg>" })).isError, false);
});

test("Tools of a job: nobody builds the film with a design somebody else is still writing", async (t) => {
  const { folder, give, until } = await studio(t, "tools-build");
  const flow = await give("flow", "let it turn");
  const pictures = await give("pictures", "draw the lighthouse");
  const filmId = "tools-build";
  const status = path.join(folder, "design/status.json");
  assert.equal((await flow.call("aideos_write_file", { filmId, path: "design/design.json", content: "{}" })).isError, false);
  assert.equal((await pictures.call("aideos_write_file", { filmId, path: "visuals/lighthouse.svg", content: "<svg/>" })).isError, false);

  const refused = await pictures.call("aideos_design_build", { filmId });
  assert.ok(refused.isError);
  assert.match(refused.text, /^Nothing was changed: the flow job is writing design\/design\.json now \("let it turn"\)/);
  assert.ok(!fs.existsSync(status), "no build ran");
  assert.equal(fs.readFileSync(path.join(folder, "film.json"), "utf8"), "{}");

  await flow.call("aideos_design_build", { filmId });
  assert.ok(fs.existsSync(status), "whoever writes the design builds it");
  fs.rmSync(status);
  flow.turn.end("Half done.");
  await until((all) => all[0].state === "done");
  await pictures.call("aideos_design_build", { filmId });
  assert.ok(fs.existsSync(status), "and so does the other one afterwards");
});

test("Work addresses: text goes to the Lead, a question comes to the page, the answer goes on, and stop ends it", async (t) => {
  const { owner, post, give, until, turns } = await studio(t, "work-page");
  const lead = await give(undefined, "Make it calmer.");
  assert.deepEqual([lead.work.job, lead.turn.prompt], ["orchestrator", "Make it calmer."]);

  await lead.call("aideos_ask_owner", { filmId: "work-page", question: "Slower, or quieter?" });
  lead.turn.end("I asked.");
  assert.equal((await until(([one]) => one.state === "needs_you"))[0].question, "Slower, or quieter?");
  assert.equal((await post(`work/${lead.work.id}/answer`, { text: "Slower." })).body.work.state, "waiting");
  await until(([one]) => one.state === "working");
  assert.match(turns[1].prompt, /Slower\./);
  assert.equal((await post(`work/${lead.work.id}/answer`, { text: "Slower." })).status, 409, "it is not asking any more");

  const given = await turns[1].call("aideos_give_job", { filmId: "work-page", job: "flow", what: "Slower." });
  const id = /id ([0-9a-f-]+)/.exec(given.text)![1];
  assert.match((await turns[1].call("aideos_job_result", { filmId: "work-page", id })).text, /^Flow: w/);
  assert.ok((await turns[1].call("aideos_give_job", { filmId: "work-page", job: "orchestrator", what: "You lead." })).isError, "a Lead makes no Leads");
  await post(`work/${id}/stop`);
  await until((all) => all[1].state === "stopped");

  await give("review", "Look at it.");
  assert.deepEqual((await post(`work/${lead.work.id}/stop`)).body, { stopped: 1 });
  assert.deepEqual((await until(([one]) => one.state === "stopped")).map(({ state }) => state), ["stopped", "stopped", "working"]);
  assert.deepEqual((await post(`work/${lead.work.id}/stop`)).body, { stopped: 0 });
  assert.deepEqual((await post("work/stop")).body, { stopped: 1 });

  assert.equal((await post("work", { text: "  " })).status, 400);
  assert.equal((await post("work", { text: "x", agent: "agy" })).status, 400, "nobody chooses the maker with the text");
  owner.local = false;
  assert.equal((await post("work", { text: "x" })).status, 403);
});
