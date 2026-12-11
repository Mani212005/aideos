/**
 * File Description: Behavioural tests for how the pipeline waits for an agent's design: the wait ends
 * on a build that carries the open request's id, and a build from any other cause, however new its
 * file, does not end it. Dispatch is faked, so no live agent session is reached; once the design task
 * is reported delivered, the agent's work runs as a build and the test advances the poll clock by hand.
 * Inputs and outputs: a throwaway copy of the designed demo package -> test assertions.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import type { DispatchResult } from "../agentBridge/types";
import { buildSvgSources } from "../scene/buildSvgSources";
import { buildDesign, readDesignStatus } from "./build";
import { designInputHash, fileDigest, openBuildRequest, readOpenBuildRequest, closeBuildRequest } from "./buildRecord";
import { designFilm } from "./designer";

const ROOT = path.resolve(__dirname, "../..");
const SRC = path.join(TEST_VIDEOS_DIR, "speculative-decoding-designed");
const ID = "zz-build-record-test";
const PKG = path.join(TEST_VIDEOS_DIR, ID);
const SHADOW = path.join(ROOT, "src/dl/films", `${ID}.ts`);

// Copies the designed demo as a film that has a film.json but no design of its own yet.
function setup(): string {
  fs.rmSync(PKG, { recursive: true, force: true });
  fs.cpSync(SRC, PKG, { recursive: true, filter: (f) => !f.endsWith(".wav") && !f.endsWith("status.json") && !f.endsWith("look.json") });
  const rewrite = (file: string) => {
    const text = fs.readFileSync(file, "utf8").split("videos/speculative-decoding-designed/").join(`videos/${ID}/`);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(text), id: ID }));
  };
  rewrite(path.join(PKG, "film.json"));
  rewrite(path.join(PKG, "design/base-film.json"));
  const spec = fs.readFileSync(path.join(PKG, "design/design.json"), "utf8");
  fs.rmSync(path.join(PKG, "design/design.json"));
  return spec;
}

// Removes the throwaway package and its generated shadow module.
function teardown(): void {
  fs.rmSync(PKG, { recursive: true, force: true });
  fs.rmSync(SHADOW, { force: true });
  buildSvgSources();
}

// Runs the real design waiter and lets the fake agent advance its polling clock.
async function designWithFakeAgent(
  t: test.TestContext,
  spec: string,
  timeoutMs: number,
  agentWork: (advancePoll: (elapsedMs?: number) => Promise<void>) => Promise<void>,
) {
  const pollMs = 15;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let notifyPolling!: () => void;
  const polling = new Promise<void>((resolve) => {
    notifyPolling = resolve;
  });
  // Lets the waiter read a new build record after advancing its clock.
  const advancePoll = async (elapsedMs = pollMs): Promise<void> => {
    t.mock.timers.tick(elapsedMs);
    await Promise.resolve();
  };
  const before = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    const design = designFilm(ID, {
      mode: "inline", judge: false, pollMs, agentTimeoutMs: timeoutMs,
      onProgress: (message) => {
        if (message.startsWith("design task delivered")) notifyPolling();
      },
      dispatch: async () => ({
        ok: true,
        taskId: "t-1",
        task: {} as DispatchResult["task"],
        channels: ["agent_link"],
        prompt: "",
        fallbackScheduled: false,
        fallbackTimeoutMs: 0,
        message: "",
      }),
    });
    await Promise.race([polling, design.then(() => assert.fail("design returned before waiting for the agent"))]);
    fs.writeFileSync(path.join(PKG, "design/design.json"), spec);
    await agentWork(advancePoll);
    return await design;
  } finally {
    if (before !== undefined) process.env.NODE_TEST_CONTEXT = before;
  }
}

test("BuildRecord: the wait ends on a build for its own request", async (t) => {
  const spec = setup();
  try {
    const outcome = await designWithFakeAgent(t, spec, 4000, async (advancePoll) => {
      const requestId = readOpenBuildRequest(ID)?.requestId;
      buildDesign(ID, "agent", requestId ? { requestId } : {});
      await advancePoll();
    });
    assert.equal(outcome.source, "agent");
    assert.equal(outcome.status?.state, "passed");
    assert.ok(outcome.status?.requestId, "the build is attributed to the request");
    assert.equal(readOpenBuildRequest(ID), null, "the request is closed once answered");
  } finally {
    teardown();
  }
});

test("BuildRecord: a passing build from another cause, newer than the request, does not end the wait", async (t) => {
  const spec = setup();
  try {
    const timeoutMs = 500;
    const outcome = await designWithFakeAgent(t, spec, timeoutMs, async (advancePoll) => {
      const request = readOpenBuildRequest(ID);
      assert.ok(request);
      await advancePoll();
      const build = buildDesign(ID, "hand-built");
      assert.ok(Date.parse(build.at) > Date.parse(request.openedAt), "the unrelated build is newer than the request");
      await advancePoll();
      assert.ok(readOpenBuildRequest(ID), "the unrelated build did not close the open request");
      await advancePoll(timeoutMs);
    });
    assert.equal(outcome.source, "needs_design", "no build carried the request id, so the agent never answered");
    assert.equal(readDesignStatus(ID)?.state, "passed", "the other build did pass");
    assert.equal(readDesignStatus(ID)?.requestId, null);
    assert.equal(readOpenBuildRequest(ID), null, "a request that timed out is closed");
  } finally {
    teardown();
  }
});

test("BuildRecord: polling a failed request does not rebuild files while the agent edits them", async (t) => {
  const spec = setup();
  let filmChangedBeforeAgentBuild: boolean | undefined;
  try {
    const outcome = await designWithFakeAgent(t, spec, 4000, async (advancePoll) => {
      const requestId = readOpenBuildRequest(ID)?.requestId;
      assert.ok(requestId);
      const designFile = path.join(PKG, "design/design.json");
      const filmFile = path.join(PKG, "film.json");
      const filmBefore = fs.readFileSync(filmFile, "utf8");
      fs.writeFileSync(designFile, JSON.stringify({ schema: "invalid" }));
      assert.equal(buildDesign(ID, "agent", { requestId }).state, "failed");
      await advancePoll();
      fs.writeFileSync(designFile, spec);
      await advancePoll();
      filmChangedBeforeAgentBuild = fs.readFileSync(filmFile, "utf8") !== filmBefore;
      buildDesign(ID, "agent", { requestId });
      await advancePoll();
    });
    assert.equal(outcome.status?.state, "passed");
    assert.equal(filmChangedBeforeAgentBuild, false, "the waiter only reads the failed build while the agent is editing");
  } finally {
    teardown();
  }
});

test("BuildRecord: the input hash follows what a build is made from, and requests open, supersede and close", () => {
  const spec = setup();
  try {
    fs.writeFileSync(path.join(PKG, "design/design.json"), spec);
    const before = designInputHash(ID);
    assert.equal(designInputHash(ID), before, "the same inputs hash the same");
    fs.writeFileSync(path.join(PKG, "design/design.json"), spec + " ");
    assert.notEqual(designInputHash(ID), before);

    const designFile = path.join(PKG, "design/design.json");
    const design = JSON.parse(fs.readFileSync(designFile, "utf8"));
    design.assets ??= [];
    design.assets.push({ kind: "character", character: "hash-probe" });
    fs.writeFileSync(designFile, JSON.stringify(design));
    const packageCharacters = path.join(PKG, "characters");
    fs.mkdirSync(packageCharacters, { recursive: true });
    const characterFile = path.join(packageCharacters, "hash-probe.character.json");
    fs.writeFileSync(characterFile, "first character specification");
    const withCharacter = designInputHash(ID);
    fs.writeFileSync(characterFile, "changed character specification");
    assert.notEqual(designInputHash(ID), withCharacter, "referenced character specs are build inputs");

    const baseFile = path.join(PKG, "design/base-film.json");
    const beforeBaseEdit = designInputHash(ID);
    const base = JSON.parse(fs.readFileSync(baseFile, "utf8"));
    base.title = `${base.title} changed`;
    fs.writeFileSync(baseFile, JSON.stringify(base));
    assert.notEqual(designInputHash(ID), beforeBaseEdit, "the build base film is an input");

    const filmFile = path.join(PKG, "film.json");
    const film = JSON.parse(fs.readFileSync(filmFile, "utf8"));
    film.theme = { ...(film.theme ?? {}), accentChosen: "#123456" };
    fs.writeFileSync(filmFile, JSON.stringify(film));
    const beforeThemeEdit = designInputHash(ID);
    film.theme.accentChosen = "#654321";
    fs.writeFileSync(filmFile, JSON.stringify(film));
    assert.notEqual(designInputHash(ID), beforeThemeEdit, "the active film theme is an input");

    film.endCardVoice = { src: "first.wav", durationSec: 1 };
    fs.writeFileSync(filmFile, JSON.stringify(film));
    const withEndCardVoice = designInputHash(ID);
    film.endCardVoice.src = "second.wav";
    fs.writeFileSync(filmFile, JSON.stringify(film));
    assert.notEqual(designInputHash(ID), withEndCardVoice, "the active end-card voice is a build input");

    const a = openBuildRequest(ID, "design");
    const b = openBuildRequest(ID, "motion", "m-b");
    assert.equal(readOpenBuildRequest(ID)?.requestId, "m-b", "a newer request supersedes the open one");
    closeBuildRequest(ID, a.requestId);
    assert.equal(readOpenBuildRequest(ID)?.requestId, b.requestId, "closing a superseded request leaves the open one alone");
    closeBuildRequest(ID, b.requestId);
    assert.equal(readOpenBuildRequest(ID), null);
    assert.equal(fileDigest(path.join(PKG, "design/nope.json")), null);
  } finally {
    teardown();
  }
});

test("BuildRecord: a generated default canvas does not change the authored input hash", () => {
  const spec = setup();
  try {
    const designFile = path.join(PKG, "design/design.json");
    const design = JSON.parse(spec);
    delete design.background;
    fs.writeFileSync(designFile, JSON.stringify(design));
    const canvas = path.join(PKG, "visuals/canvas.svg");
    fs.rmSync(canvas, { force: true });
    const beforeBuild = designInputHash(ID);
    buildDesign(ID, "hand-built");
    assert.equal(fs.existsSync(canvas), true, "the build creates its default canvas");
    assert.equal(designInputHash(ID), beforeBuild, "the generated default is not an authored input");
  } finally {
    teardown();
  }
});

test("BuildRecord: a passing build records the hash of the film it leaves, even when it rewrites the accent", () => {
  const spec = setup();
  try {
    fs.writeFileSync(path.join(PKG, "design/design.json"), spec);
    for (const file of ["film.json", "design/base-film.json"]) {
      const film = JSON.parse(fs.readFileSync(path.join(PKG, file), "utf8"));
      fs.writeFileSync(path.join(PKG, file), JSON.stringify({ ...film, accent: "#22C55E" }));
    }
    const built = buildDesign(ID, "hand-built");
    assert.equal(built.state, "passed", JSON.stringify(built.errors));
    assert.equal(JSON.parse(fs.readFileSync(path.join(PKG, "film.json"), "utf8")).accent, JSON.parse(spec).accent, "the build wrote the spec's accent");
    assert.equal(readDesignStatus(ID)?.inputHash, designInputHash(ID), "an unchanged design is current after its own build");
  } finally {
    teardown();
  }
});

test("BuildRecord: aideos design build --request records the request it answers", () => {
  const spec = setup();
  try {
    fs.writeFileSync(path.join(PKG, "design/design.json"), spec);
    const request = openBuildRequest(ID, "motion", "m-cli-probe");
    const result = spawnSync("bash", [path.join(ROOT, "bin/aideos"), "design", "build", ID, "--source", "agent", "--request", request.requestId], {
      cwd: ROOT,
      env: { ...process.env, AIDEOS_VIDEOS_DIR: TEST_VIDEOS_DIR },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const status = readDesignStatus(ID);
    assert.equal(status?.state, "passed");
    assert.equal(status?.source, "agent");
    assert.equal(status?.requestId, request.requestId);
    assert.equal(status?.inputHash, designInputHash(ID), "the recorded build is current for the film it left");
  } finally {
    teardown();
  }
});
