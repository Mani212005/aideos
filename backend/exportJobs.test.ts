/**
 * File Description: Behavioural tests for studio export jobs, using a fake renderer process in place of a
 * full native render. Pins the captain's export decisions: progress follows the renderer's real frame
 * lines, cancel mid-render stops the whole process tree and deletes the partial video, and a finished
 * job only offers a download URL.
 * Inputs and outputs: fake renderer scripts and job calls -> assertions on snapshots, files and live pids.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createExportJobs, parseRenderProgress, progressFraction } from "./exportJobs";
import { loadFixtureFilm } from "./testSupport/fixtureFilms";
import { runRenderCommand, type RenderProcessDeps } from "./renderProcess";
import type { ExportJobInput } from "./exportJobs";

const READY_LINE = "fixture renderer ready\n";

/** A renderer stand-in: writes a partial video, spawns a grandchild, reports frames, then waits for a release file. */
const FAKE_RENDERER = `
const fs = require("fs");
const { spawn } = require("child_process");
const [out, dir, mode, rendered, total] = process.argv.slice(2);
fs.writeFileSync(out, "partial");
fs.writeFileSync(dir + "/attempt-output", out);
const grandchild = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "inherit" });
const grandchildExited = new Promise((resolve) => grandchild.once("exit", resolve));
fs.writeFileSync(dir + "/pids.json", JSON.stringify({ child: process.pid, grandchild: grandchild.pid }));
if (mode === "fail") { console.log("frames 1/" + total); process.exit(3); }
const release = fs.watch(dir, async (_, filename) => {
  if (filename !== "release" || !fs.existsSync(dir + "/release")) return;
  release.close();
  fs.writeFileSync(out, "final video");
  console.log("frames " + total + "/" + total);
  grandchild.kill();
  await grandchildExited;
  process.exit(0);
});
// A graceful renderer reaps its child before closing. The signal must reach the child too.
process.on("SIGTERM", async () => {
  if (mode === "stubborn") return;
  release.close();
  await grandchildExited;
  process.exit(0);
});
for (let i = 0; i <= Number(rendered); i++) console.log("frames " + i + "/" + total);
process.stdout.write(${JSON.stringify(READY_LINE)});
`;

/** Sets up a scratch directory and a job input that runs the fake renderer. */
function fixture(mode: "run" | "stubborn" | "fail" = "run", rendered = 4, total = 10) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-export-test-"));
  const script = path.join(dir, "renderer.cjs");
  fs.writeFileSync(script, FAKE_RENDERER);
  const outPath = path.join(dir, "renders", "aideos_demo_long_1.mp4");
  const events = new EventEmitter();
  let output = "";
  let ready = false;
  let cleanedUp = 0;
  /** Signals readiness after the progress and PID records have been written. */
  const observeRenderer = (text: string) => {
    if (ready) return;
    output += text;
    if (!output.includes(READY_LINE)) return;
    ready = true;
    events.emit("ready");
  };
  const input: ExportJobInput = {
    film: loadFixtureFilm("fixture-canvas-a"),
    filmId: "demo",
    format: "long",
    filmTitle: "Demo",
    fps: 30,
    durationInFrames: 10,
    filename: "aideos_demo_long_1.mp4",
    outPath,
    downloadUrl: "/api/downloads/aideos_demo_long_1.mp4",
    cleanup: () => {
      cleanedUp += 1;
      events.emit("settled");
    },
  };
  // Exercises the actual cancellable process boundary while replacing film/media work with tiny fixture services.
  const jobs = (deps: RenderProcessDeps = {}) => createExportJobs({
    ...deps,
    renderer: () => ({
      checkDiskBudget: async () => {},
      render: async (request, context) => runRenderCommand({
        command: process.execPath,
        args: [script, request.outPath, dir, mode, String(rendered), String(total)],
        cwd: dir,
      }, request.outPath, {
        signal: context.signal,
        forceSignal: context.forceSignal,
        onOutput: (text) => {
          context.onOutput(text);
          observeRenderer(text);
        },
      }, deps),
    }),
    services: {
      checkDeliverable: () => {}, checkBroll: () => {}, retimeAudio: () => {}, checkFinished: () => null,
      master: () => ({ status: "skipped", reason: "fixture has no audio" }),
      probe: (format, file) => ({ format, path: file, width: 1920, height: 1080, fps: 30, durationSec: 1, sizeBytes: fs.statSync(file).size }),
    },
  });
  return {
    dir, input, outPath, jobs,
    /** Waits for the subprocess to finish reporting its initial frames. */
    waitForRenderer: async () => {
      if (!ready) await once(events, "ready", { signal: AbortSignal.timeout(8000) });
    },
    /** Waits for export teardown and result publication. */
    waitForSettlement: async () => {
      if (cleanedUp === 0) await once(events, "settled", { signal: AbortSignal.timeout(8000) });
    },
    cleanups: () => cleanedUp,
    attemptPath: () => fs.readFileSync(path.join(dir, "attempt-output"), "utf8"),
    pids: () => JSON.parse(fs.readFileSync(path.join(dir, "pids.json"), "utf8")) as { child: number; grandchild: number },
  };
}

/** True while a process with this pid exists. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Yields the event loop between checks until none of the pids exists, or reports false at the 8000ms deadline. */
async function treeExited(...pids: number[]): Promise<boolean> {
  const deadline = performance.now() + 8000;
  while (pids.some(alive)) {
    if (performance.now() > deadline) return false;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return true;
}

test("parseRenderProgress reads the native renderer's frame lines and ignores everything else", () => {
  assert.deepEqual(parseRenderProgress("frames 12/60\nframes 13/60"), { rendered: 13, encoded: 13, total: 60 });
  assert.deepEqual(parseRenderProgress("encoder libx264\nprofile final"), {});
  assert.equal(progressFraction(30, 0, 60), 0.25);
  assert.equal(progressFraction(60, 60, 60), 0.99);
  assert.equal(progressFraction(0, 0, 0), 0);
});

test("export progress follows the renderer's reported frames, not elapsed time", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"] });
  const f = fixture("run", 4, 10);
  const jobs = f.jobs();
  const { job } = jobs.start(f.input);
  try {
    await f.waitForRenderer();
    const early = jobs.get(job.id)!;
    assert.equal(early.renderedFrames, 4);
    assert.equal(early.status, "rendering");
    assert.equal(early.totalFrames, 10);
    assert.equal(early.progress, 0.4, "4 of 10 frames drawn and encoded: two fifths of the work");
    // Time passes with no new frame: a time estimate would move, the real progress must not.
    t.mock.timers.tick(400);
    assert.equal(jobs.get(job.id)!.progress, 0.4);
    assert.equal(jobs.get(job.id)!.downloadUrl, undefined, "nothing to download before the render finishes");
    t.mock.timers.reset();

    fs.writeFileSync(path.join(f.dir, "release"), "");
    await f.waitForSettlement();
    const done = jobs.get(job.id)!;
    assert.equal(done.status, "done");
    assert.equal(done.progress, 1);
    assert.equal(done.downloadUrl, f.input.downloadUrl);
    assert.equal(fs.readFileSync(f.outPath, "utf8"), "final video");
    assert.equal(f.cleanups(), 1);
  } finally {
    await jobs.cancel(job.id);
    jobs.killAll();
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("cancel mid-render deletes the partial video and leaves no orphan process", async () => {
  const f = fixture("run", 4, 10);
  const jobs = f.jobs();
  const { job } = jobs.start(f.input);
  try {
    await f.waitForRenderer();
    assert.equal(jobs.get(job.id)!.renderedFrames, 4);
    assert.ok(fs.existsSync(f.attemptPath()), "a partial video on disk");
    const { child, grandchild } = f.pids();
    assert.ok(alive(child) && alive(grandchild), "the render tree is running before the cancel");

    const cancelled = await jobs.cancel(job.id);

    assert.equal(cancelled!.status, "cancelled");
    assert.equal(cancelled!.downloadUrl, undefined);
    assert.equal(fs.existsSync(f.outPath), false, "the partial video is deleted");
    assert.ok(await treeExited(child, grandchild), "the whole process tree exited");
    assert.equal(jobs.current(), undefined, "no job is left in flight");
    assert.equal(f.cleanups(), 1);
  } finally {
    jobs.killAll();
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("cancel still ends a renderer that ignores SIGTERM, and removes its partial video", async () => {
  const f = fixture("stubborn", 2, 10);
  const jobs = f.jobs({ killGraceMs: 150 });
  const { job } = jobs.start(f.input);
  try {
    await f.waitForRenderer();
    assert.equal(jobs.get(job.id)!.renderedFrames, 2);
    assert.ok(fs.existsSync(f.attemptPath()), "the stubborn renderer wrote a partial video");
    const { child, grandchild } = f.pids();
    const cancelled = await jobs.cancel(job.id);
    assert.equal(cancelled!.status, "cancelled");
    assert.equal(fs.existsSync(f.attemptPath()), false);
    assert.ok(await treeExited(child, grandchild), "SIGKILL took the tree down");
  } finally {
    jobs.killAll();
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("shutdown force-kills a renderer tree without waiting for graceful escalation", async () => {
  const f = fixture("stubborn", 2, 10);
  const jobs = f.jobs({ killGraceMs: 5000 });
  const { job } = jobs.start(f.input);
  try {
    await f.waitForRenderer();
    assert.equal(jobs.get(job.id)!.renderedFrames, 2);
    assert.ok(fs.existsSync(f.attemptPath()), "the stubborn renderer wrote a partial video");
    const { child, grandchild } = f.pids();
    jobs.killAll();
    await f.waitForSettlement();
    assert.equal(jobs.get(job.id)!.status, "cancelled");
    assert.ok(await treeExited(child, grandchild), "immediate shutdown of the renderer tree");
    assert.equal(fs.existsSync(f.attemptPath()), false);
    assert.equal(fs.existsSync(f.outPath), false);
  } finally {
    jobs.killAll();
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("a render that exits with an error fails the job, reports the output and deletes the partial video", async () => {
  const f = fixture("fail", 0, 10);
  const jobs = f.jobs();
  const { job } = jobs.start(f.input);
  try {
    await f.waitForSettlement();
    const failed = jobs.get(job.id)!;
    assert.equal(failed.status, "failed");
    assert.match(failed.error ?? "", /exited with code 3/);
    assert.equal(failed.downloadUrl, undefined);
    assert.equal(fs.existsSync(f.outPath), false);
  } finally {
    jobs.killAll();
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("only one export runs at a time, and cancel works before the render has started", async () => {
  const f = fixture("run");
  let release: () => void = () => {};
  const slow: ExportJobInput = {
    ...f.input,
    prepare: () => new Promise((resolve) => {
      release = () => resolve(f.input.film);
    }),
  };
  const jobs = f.jobs();
  const first = jobs.start(slow);
  try {
    assert.equal(first.job.status, "preparing");
    const second = jobs.start(f.input);
    assert.equal(second.busy, true);
    assert.equal(second.job.id, first.job.id);

    const cancelling = jobs.cancel(first.job.id);
    release();
    assert.equal((await cancelling)!.status, "cancelled");
    assert.equal(fs.existsSync(f.outPath), false, "nothing was ever rendered");
    const next = jobs.start(f.input);
    assert.equal(next.busy, false, "the next export may start once the first is cancelled");
    await jobs.cancel(next.job.id);
  } finally {
    jobs.killAll();
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});
