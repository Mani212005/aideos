/**
 * File Description: Tests for the reel_cut MCP tools (aideos_write_reel_cut validation, approval stripping, confinement)
 * and running reel_cut tasks through AgentRunner (decideAgent, Stop/cancel, plain error when nobody can take it).
 * Inputs and outputs: throwaway fixture film copy in temp dir -> Node test assertions.
 * Used by: `npx tsx --test backend/mcp/reelTools.test.ts`, CI test suite.
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { taskQueue } from "../agentBridge/taskQueue";
import { AgentRunner } from "../agentRun/runner";
import { loadReelContext } from "../reelCut/brief";
import { VIDEOS_DIR } from "../pipeline/filmStore";
import { writeAndCheckReelCut } from "./reelTools";

function withFilmCopy(body: (filmId: string, pkgDir: string) => Promise<void> | void): Promise<void> {
  const filmId = `reel-tool-test-${process.pid}-${Date.now().toString(36)}`;
  const src = path.resolve(__dirname, "../../test_fixtures/packages/speculative-decoding-designed");
  const dst = path.join(VIDEOS_DIR, filmId);
  fs.mkdirSync(VIDEOS_DIR, { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
  // Re-key the copy's film.json to the throwaway slug so all asset paths stay inside the copy.
  const filmFile = path.join(dst, "film.json");
  const raw = fs.readFileSync(filmFile, "utf8").split("speculative-decoding-designed").join(filmId);
  fs.writeFileSync(filmFile, raw);
  return Promise.resolve()
    .then(() => body(filmId, dst))
    .finally(() => fs.rmSync(dst, { recursive: true, force: true }));
}

describe("reelTools and reel_cut runner integration", () => {
  it("validates, strips approval, stamps source, writes atomically, and checks reel/cut.json", async () => {
    await withFilmCopy((filmId, pkgDir) => {
      const ctx = loadReelContext(filmId);
      const cut = {
        schema: "aideos.reelcut/1",
        source: "owner",
        long: {
          shots: Object.fromEntries(ctx.shots.map((shot) => [shot.id, shot.hash])),
        },
        approved: { by: "captain", at: "2026-12-27T00:00:00Z" },
        shots: ctx.shots.map((shot) => ({
          id: shot.id,
          narration: shot.narration.split(/\s+/).slice(0, 6).join(" "),
        })),
      };

      const res = writeAndCheckReelCut(filmId, cut);
      assert.equal(res.written, true);
      assert.equal(res.path, "reel/cut.json");
      const saved = JSON.parse(fs.readFileSync(path.join(pkgDir, "reel/cut.json"), "utf8")) as { approved?: unknown; source?: string };
      assert.equal(saved.approved, undefined, "owner approval must always be stripped");
      assert.equal(saved.source, "agent");
      // Six words of each shot cannot carry the look plan's phrases and numbers: the check fails on exactly those two rules.
      assert.equal(res.ok, false);
      assert.deepEqual([...new Set(res.findings.map((finding) => finding.rule))].sort(), ["numbers", "phrase"]);
      assert.match(res.report, /^FAIL reel /);
    });
  });

  it("refuses path-traversal film ids and invalid cut schemas", async () => {
    assert.throws(() => writeAndCheckReelCut("../escape", {}), /not a film id/i);
    await withFilmCopy((filmId) => {
      assert.throws(() => writeAndCheckReelCut(filmId, { version: 99 }), /Invalid reel cut/);
    });
  });

  it("runs reel_cut through decideAgent, cancels cleanly, and fails with a plain sentence when blocked", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-rc-runner-"));
    try {
      const agentJson = path.join(tmp, "agent.json");
      const runner = new AgentRunner(agentJson, {
        env: { PATH: tmp },
        tmpDir: tmp,
        decide: async () => ({
          blocked: {
            agent: "codex",
            state: "allowance_empty",
            message: "Allowance empty, back at 03:47.",
            alternatives: [{ id: "agy", name: "Gemini" }],
          },
        }),
      });
      runner.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 4000 });
      const blockedId = `rc-blocked-${Date.now()}`;
      taskQueue.createTask({ id: blockedId, eventType: "reel_cut", filmId: "demo", filmTitle: "Demo", prompt: "cut", context: { filmId: "demo", filmTitle: "Demo" }, dispatchedChannels: ["agent_run"] });
      assert.equal(runner.enqueue({ id: blockedId, eventType: "reel_cut", filmId: "demo", prompt: "cut" }), true);
      await runner.whenIdle();
      assert.equal(taskQueue.getTask(blockedId)!.status, "failed");
      assert.match(taskQueue.getTask(blockedId)!.error ?? "", /Allowance empty/i);
      assert.deepEqual(runner.status().lastResult?.alternatives, [{ id: "agy", name: "Gemini" }]);

      // Stop/cancel while waiting in decide()
      let release!: (d: { agent: "agy" }) => void;
      const runner2 = new AgentRunner(path.join(tmp, "agent2.json"), {
        env: { PATH: tmp },
        tmpDir: tmp,
        decide: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      });
      runner2.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 4000 });
      const cancelId = `rc-cancel-${Date.now()}`;
      taskQueue.createTask({ id: cancelId, eventType: "reel_cut", filmId: "demo", filmTitle: "Demo", prompt: "cut", context: { filmId: "demo", filmTitle: "Demo" }, dispatchedChannels: ["agent_run"] });
      runner2.enqueue({ id: cancelId, eventType: "reel_cut", filmId: "demo", prompt: "cut" });
      await new Promise((r) => setImmediate(r));
      assert.equal(runner2.cancel(cancelId), true);
      release({ agent: "agy" });
      await runner2.whenIdle();
      assert.equal(runner2.status().lastResult?.cancelled, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
