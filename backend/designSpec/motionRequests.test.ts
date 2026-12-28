/**
 * File Description: Tests for Motion you describe: a request goes to the connected agent (or the
 * server model, or is reported as not sent), is settled from the next design build, and can be
 * reverted to the design it replaced. Dispatch is always faked: a real one would reach a live
 * agent session.
 * Inputs and outputs: motion requests and SVG asset fixtures -> test assertions.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { copyDesignedDemo, demoFolder, removeDemo } from "../testSupport/designedDemo";
import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import { parseFilm } from "../../src/dl/schema";
import { listMotionRequests, requestMotion, revertMotion } from "./motionRequests";
import { buildDesign, readDesignStatus } from "./build";
import { designInputHash, readOpenBuildRequest } from "./buildRecord";
import { buildDirectingPrompt } from "../agentBridge/contextBuilder";
import { runTaskPrompt } from "../agentRun/prompt";
import type { DispatchOptions } from "../agentBridge/types";

const ID = "zz-motion-requests-test";
const SRC = path.join(TEST_VIDEOS_DIR, "speculative-decoding-designed");
const PKG = demoFolder(ID);

// Copies the designed demo under a throwaway id and returns its film.
function setup() {
  copyDesignedDemo(ID);
  return parseFilm(JSON.parse(fs.readFileSync(path.join(PKG, "film.json"), "utf8")));
}

// Removes the throwaway package and its generated shadow module.
const teardown = () => removeDemo(ID);

const agentDispatch = async () => ({ taskId: "task-1", channels: ["mcp_queue", "agent_run"] });
const nobody = async () => ({ taskId: "task-2", channels: ["mcp_queue", "file_inbox"] });

test("MotionRequests: an agent request is settled by the next design build", async () => {
  const film = setup();
  try {
    const r = await requestMotion(film, "beat-02", "drop a tile per word", { dispatch: agentDispatch });
    assert.deepEqual([r.by, r.state, r.hadDesign], ["agent", "sent", true]);
    assert.ok(fs.existsSync(path.join(PKG, "design/history", `${r.id}.json`)), "the replaced design is kept");
    assert.equal(listMotionRequests(ID)[0].state, "sent", "no build yet");

    // The agent's first build fails; it is still working, so that is not the answer yet.
    // A build answers a request by carrying its id, as `aideos design build --request` does for the open request.
    const status = (state: string, errors: string[], offset: number, requestId: string = r.id) =>
      fs.writeFileSync(path.join(PKG, "design/status.json"), JSON.stringify({ state, source: "agent", at: new Date(Date.now() + offset).toISOString(), errors, findings: [], requestId, inputHash: designInputHash(ID) }));
    status("failed", ["clips.9.easing: invalid"], 1000);
    const [working] = listMotionRequests(ID);
    assert.equal(working.state, "sent");
    assert.match(working.message ?? "", /still working; its last build failed: clips\.9\.easing/);

    status("passed", [], 2000);
    const [settled] = listMotionRequests(ID);
    assert.equal(settled.state, "passed");

    // An agent that never gets it right is given up on after 30 minutes.
    const second = await requestMotion(film, "beat-03", "another", { dispatch: agentDispatch });
    status("failed", ["still wrong"], 3000, second.id);
    assert.equal(listMotionRequests(ID)[0].state, "sent");
    const late = listMotionRequests(ID, () => Date.parse(second.at) + 31 * 60 * 1000)[0];
    assert.deepEqual([late.state, late.message], ["failed", "still wrong"]);
  } finally {
    teardown();
  }
});

test("MotionRequests: a damaged request log stops a new request and is never written over", async () => {
  const film = setup();
  try {
    await requestMotion(film, "beat-02", "first", { dispatch: agentDispatch });
    const log = path.join(PKG, "design/motion-requests.json");
    fs.writeFileSync(log, "{ not json");
    let sent = 0;
    await assert.rejects(
      requestMotion(film, "beat-03", "second", { dispatch: async () => { sent += 1; return { taskId: "t", channels: ["agent_run"] }; } }),
      /motion request log .* is damaged/,
    );
    assert.equal(sent, 0, "nothing was sent to the agent");
    assert.equal(fs.readFileSync(log, "utf8"), "{ not json", "the log is left as it was");
  } finally {
    teardown();
  }
});

test("MotionRequests: with no agent it uses the server model, or says it was not sent", async () => {
  const film = setup();
  try {
    const none = await requestMotion(film, "beat-02", "pulse it", { dispatch: nobody, llmCaller: null });
    assert.equal(none.state, "undelivered");
    assert.match(none.message ?? "", /Connect a subscription in the Studio/);

    let told = "";
    let finishModel!: (result: { state: string; errors: string[] }) => void;
    const modelResult = new Promise<{ state: string; errors: string[] }>((resolve) => {
      finishModel = resolve;
    });
    const r = await requestMotion(film, "beat-02", "pulse it", {
      dispatch: nobody,
      llmCaller: async () => "{}",
      runServerModel: (_id, instruction) => {
        told = instruction;
        return modelResult;
      },
    });
    assert.equal(r.by, "server-model");
    assert.match(told, /shot beat-02/);
    finishModel({ state: "passed", errors: [] });
    await modelResult;
    assert.equal(listMotionRequests(ID).find((x) => x.id === r.id)?.state, "passed");
    await assert.rejects(requestMotion(film, "beat-99", "x", { dispatch: nobody }), /no shot/);
    await assert.rejects(requestMotion(film, "beat-02", "  ", { dispatch: nobody }), /describe what should move/);
  } finally {
    teardown();
  }
});

test("MotionRequests: the described-motion task carries the checked shot treatment and cast", async () => {
  const film = setup();
  try {
    fs.copyFileSync(path.join(SRC, "design/look.json"), path.join(PKG, "design/look.json"));
    let told = "";
    const r = await requestMotion(film, "beat-02", "pulse the cache", {
      dispatch: nobody,
      llmCaller: async () => "{}",
      runServerModel: async (_id, instruction) => {
        told = instruction;
        return { state: "passed", errors: [] };
      },
    });
    assert.equal(r.by, "server-model");
    assert.match(told, /planned treatment is/);
    assert.match(told, /carried cast is/);
    assert.match(told, /editing design\/look\.json and passing aideos look check first/);
  } finally {
    teardown();
  }
});

test("MotionRequests: revert puts the replaced design back and rebuilds the film", async () => {
  const film = setup();
  try {
    const spec = path.join(PKG, "design/design.json");
    const before = fs.readFileSync(spec, "utf8");
    const r = await requestMotion(film, "beat-02", "change it", { dispatch: agentDispatch });
    // The agent's change: drop the last clip.
    const changed = JSON.parse(before);
    changed.clips = changed.clips.slice(0, -1);
    fs.writeFileSync(spec, JSON.stringify(changed));
    const reverted = revertMotion(ID, r.id);
    assert.equal(reverted.state, "reverted");
    assert.deepEqual(JSON.parse(fs.readFileSync(spec, "utf8")), JSON.parse(before));
    assert.equal(JSON.parse(fs.readFileSync(path.join(PKG, "design/status.json"), "utf8")).state, "passed");
    assert.equal(JSON.parse(fs.readFileSync(path.join(PKG, "film.json"), "utf8")).design.source, "hand-built", "a revert keeps who made the design");
    assert.throws(() => revertMotion(ID, "m-missing"), /no motion request/);
  } finally {
    teardown();
  }
});

test("MotionRequests: only a build that carries the request's id settles it", async () => {
  const film = setup();
  try {
    let dispatchedInstruction = "";
    const r = await requestMotion(film, "beat-02", "drop a tile per word", {
      dispatch: async (input) => { dispatchedInstruction = runTaskPrompt("task-1", buildDirectingPrompt(input as DispatchOptions)); return agentDispatch(); },
    });
    assert.equal(readOpenBuildRequest(ID)?.requestId, r.id, "the request is open before the agent is asked");
    assert.match(dispatchedInstruction, new RegExp(`request ${r.id}`));
    assert.match(dispatchedInstruction, new RegExp(`aideos design build ${ID} --source agent --request ${r.id}`));

    // A build from any other cause (a pipeline resume, a hand build) is not the agent's answer.
    const other = buildDesign(ID, "hand-built");
    assert.equal(other.state, "passed");
    assert.equal(other.requestId, null);
    assert.equal(listMotionRequests(ID)[0].state, "sent", "a passing build with no request id does not settle it");
    const wrongRequest = buildDesign(ID, "agent", { requestId: "different-request" });
    assert.equal(wrongRequest.requestId, null, "an explicit id that is not open cannot be attributed");
    assert.equal(listMotionRequests(ID)[0].state, "sent");

    // A build run on the agent's behalf takes the open request's id and does.
    const answer = buildDesign(ID, "agent", { requestId: r.id });
    assert.equal(answer.requestId, r.id);
    assert.equal(readDesignStatus(ID)?.requestId, r.id);
    assert.equal(listMotionRequests(ID)[0].state, "passed");
    assert.equal(readOpenBuildRequest(ID), null, "a settled request is closed");

    // A later rebuild of identical inputs keeps the attribution; a rebuild of changed inputs does not.
    assert.equal(buildDesign(ID, "agent").requestId, r.id);
    const spec = path.join(PKG, "design/design.json");
    const changed = JSON.parse(fs.readFileSync(spec, "utf8"));
    changed.clips = changed.clips.slice(0, -1);
    fs.writeFileSync(spec, JSON.stringify(changed));
    assert.equal(buildDesign(ID, "agent").requestId, null);
  } finally {
    teardown();
  }
});

test("MotionRequests: a newer request supersedes the open one, and a build answers only the newest", async () => {
  const film = setup();
  try {
    const first = await requestMotion(film, "beat-02", "one", { dispatch: agentDispatch });
    const second = await requestMotion(film, "beat-03", "two", { dispatch: agentDispatch });
    assert.equal(readOpenBuildRequest(ID)?.requestId, second.id);
    buildDesign(ID, "agent", { requestId: second.id });
    const states = Object.fromEntries(listMotionRequests(ID).map((x) => [x.id, x.state]));
    assert.deepEqual(states, { [first.id]: "sent", [second.id]: "passed" });
  } finally {
    teardown();
  }
});

test("MotionRequests: a request no current build answered is still given up on", async () => {
  const film = setup();
  try {
    const r = await requestMotion(film, "beat-02", "drop a tile per word", { dispatch: agentDispatch });
    assert.equal(listMotionRequests(ID)[0].state, "sent");
    const late = listMotionRequests(ID, () => Date.parse(r.at) + 31 * 60 * 1000)[0];
    assert.deepEqual([late.state, late.message], ["failed", "no current design build answered this request"]);
    assert.equal(readOpenBuildRequest(ID), null, "a request given up on is closed");

    const second = await requestMotion(film, "beat-03", "another", { dispatch: agentDispatch });
    buildDesign(ID, "hand-built");
    const unattributed = listMotionRequests(ID, () => Date.parse(second.at) + 31 * 60 * 1000)[0];
    assert.equal(unattributed.state, "failed", "a build that does not carry the request's id does not keep it waiting forever");
  } finally {
    teardown();
  }
});
