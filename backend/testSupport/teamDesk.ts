/**
 * File Description: A desk for tests of a film's team: the real queue, tools and addresses over HTTP, with a stand-in maker whose turns end when the test says so, and the work list as the page hears it.
 * Inputs and outputs: a test and a film id -> ways to give jobs, call a job's tools and wait for the work list; everything is removed after the test.
 * Used by: backend/team/jobTools.test.ts, backend/team/teamChanges.test.ts, backend/team/scriptJob.test.ts, backend/team/filmCheck.test.ts.
 */

import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type test from "node:test";
import { handleMcpRequest } from "../agentRun/mcpRoute";
import { AgentRunner } from "../agentRun/runner";
import type { runSeat } from "../agentRun/seatRun";
import { readBody, sendJson } from "../server/http";
import { tryUseRecordedTake } from "../team/recordedAnswer";
import { handleTeamRoute } from "../team/routes";
import { TeamRunner, type TeamRunnerDeps } from "../team/teamRunner";
import { TeamStore } from "../team/teamStore";
import type { Team, Work } from "../team/types";
import { getVideosDir } from "../videoPackageLoader";
import { helloScene } from "./fixtureFilms";
import { removeFilmPackage } from "./writeFixtureFilm";

type Outcome = Awaited<ReturnType<typeof runSeat>>;

const REAL_TEAM: Team = {
  orchestrator: { agent: "claude", model: "opus" },
  script: { agent: "claude", model: "sonnet" },
  pictures: { agent: "claude", model: "opus" },
  flow: { agent: "claude", model: "sonnet" },
  review: { agent: "claude", model: "opus" },
};

/** A Studio with a stand-in maker whose turns end when the test says so. Without a film that is there already it makes a small one. Defaults to a two-model team so multi-job tests exercise a real team; pass `{ solo: true }` for one-worker mode. */
export async function teamDesk(
  t: test.TestContext,
  film: string,
  deps: Partial<TeamRunnerDeps> = {},
  options: { solo?: boolean } = {},
) {
  const folder = path.join(getVideosDir(), film);
  if (!fs.existsSync(folder)) helloScene(film);
  const store = new TeamStore({ usualFile: path.join(folder, "usual.json"), everyone: () => ({ agent: "claude" }), refuseChoice: async () => null });
  if (!options.solo && !fs.existsSync(path.join(folder, "team.json"))) {
    await store.save(film, { team: REAL_TEAM });
  }
  const turns: Array<{ mcpUrl: string; prompt: string; end: (output?: string) => void; call: (name: string, args: object) => ReturnType<typeof rpc> }> = [];
  const owner = { local: true };
  let base = "";
  // Makes the team of a Studio that has just started.
  const make = () => new TeamRunner({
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
    checkFilm: async () => ({ refused: "no film is drawn in this test" }),
    useRecording: tryUseRecordedTake,
    prompt: (_film, work) => work.what,
    tmpDir: folder,
    changeWaitMs: 50,
    ...deps,
  });
  const runner = make();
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
    removeFilmPackage(film);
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
  // Lets a Lead give a job, and waits until its maker has it; returns it with a way to call its tools.
  const giveFor = async (lead: { work: Work }, job: Parameters<typeof runner.give>[1], text: string) => {
    const { id } = await runner.give(lead.work.id, job, text);
    await until((all) => all.some((one) => one.id === id && one.state === "working"));
    const turn = turns.find(({ mcpUrl }) => mcpUrl.endsWith(id))!;
    return { work: runner.given(lead.work.id, id)!, turn, call: turn.call };
  };
  return { folder, store, owner, post, give, giveFor, until, turns, runner, make };
}

/** One MCP request, answered with its result or its HTTP refusal. */
export async function rpc(url: string, method: string, params: object = {}) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = await res.json();
  return { status: res.status, tools: body.result?.tools?.map((tool: { name: string }) => tool.name) as string[], isError: Boolean(body.result?.isError ?? body.error), text: String(body.result?.content?.map((one: { text?: string }) => one.text ?? "").join("\n") ?? body.error?.message ?? body.error ?? "") };
}
