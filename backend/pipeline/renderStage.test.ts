/**
 * File Description: Regression tests for the render stage boundary in runProduction: failed renders
 * report ProductionError("render") and persist the failed stage without entering verify, and
 * stopAfter: "render" returns the rendered outputs without running verify.
 * Inputs and outputs: isolated fixture film packages -> assertions on ProductionError, run-state.json, progress events, and stopAfter: "render".
 * Used by: bun run test / npm test (backend glob).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import "../testSupport/fixtureVideosDir";
import { encodeWav } from "../pcm";
import type { Renderer, RenderServices } from "../renderJob";
import { installVoiceOfChoiceForTests } from "../testSupport/fakeVcd";
import { loadFixtureFilm } from "../testSupport/fixtureFilms";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import { removeFilmPackage } from "../testSupport/writeFixtureFilm";
import { packageDir } from "./filmStore";
import { renderFilmOutputs } from "./renderStage";
import { runStatePath } from "./runState";
import { ProductionError, type ProductionProgress, type RenderedOutput, type RunState } from "./types";

installVoiceOfChoiceForTests();

const SCRIPT = `# Render Stage Probe

## 0:00 - 0:12 - Opening (opening)

[VISUAL]
Dark canvas with a single accent bar.

[NARRATION]
First we introduce the problem clearly so the narration runs long enough to form a real shot.

## 0:12 - 0:24 - Payoff (payoff)

[VISUAL]
The accent bar expands into the result.

[NARRATION]
Then we show the outcome cleanly so the film completes its second beat without rushing.
`;

test("runProduction: a failed render reports stage render, records failure on disk, and never runs verify", async () => {
  const slug = `probe-render-fail-${Date.now().toString(36)}`;
  const events: ProductionProgress[] = [];

  try {
    await assert.rejects(
      runProduction(
        {
          script: SCRIPT,
          title: "Render Fail Probe",
          slug,
          ttsBackend: "vcd",
          design: "templates",
          formats: ["long"],
          stopAfter: "render",
          resume: false,
        },
        (event) => events.push(event),
      ),
      (err: unknown) => err instanceof ProductionError && err.stage === "render",
    );

    const renderStatuses = events.filter((e) => e.stage === "render").map((e) => e.status);
    assert.deepEqual(renderStatuses, ["running", "failed"]);
    assert.deepEqual(events.filter((e) => e.stage === "verify"), []);

    const saved = JSON.parse(fs.readFileSync(runStatePath(slug), "utf8")) as RunState;
    const renderRecord = saved.stages.find((s) => s.stage === "render");
    const verifyRecord = saved.stages.find((s) => s.stage === "verify");
    assert.equal(renderRecord?.status, "failed");
    assert.ok(renderRecord?.fingerprint, "failed render should still record its input fingerprint");
    assert.equal(verifyRecord, undefined);
  } finally {
    removeFilmPackage(slug);
  }
});

test("runProduction: stopAfter render returns rendered outputs and skips verify", async () => {
  const slug = `probe-render-stop-${Date.now().toString(36)}`;

  try {
    const request = {
      script: SCRIPT,
      title: "Render Stop Probe",
      slug,
      ttsBackend: "vcd" as const,
      design: "templates" as const,
      formats: ["long"] as Array<"long" | "reel">,
      stopAfter: "render" as const,
      resume: true,
    };

    // First run populates every upstream stage and records the exact render fingerprint before failing preflight.
    await assert.rejects(runProduction(request), (err: unknown) => err instanceof ProductionError && err.stage === "render");

    // Seed a cached render matching the recorded fingerprint so the resumed run completes the render stage without invoking the renderer.
    const stateFile = runStatePath(slug);
    const saved = JSON.parse(fs.readFileSync(stateFile, "utf8")) as RunState;
    const renderPath = path.join(packageDir(slug), "renders", "long.mp4");
    fs.mkdirSync(path.dirname(renderPath), { recursive: true });
    fs.writeFileSync(renderPath, "stub-mp4-bytes");
    const cachedOutput: RenderedOutput = {
      format: "long",
      path: renderPath,
      width: 1920,
      height: 1080,
      fps: 30,
      durationSec: 20,
      sizeBytes: 14,
      videoStream: { codec: "h264", pixelFormat: "yuv420p", colorRange: "tv" },
    };
    const renderRecord = saved.stages.find((s) => s.stage === "render")!;
    renderRecord.status = "done";
    delete renderRecord.error;
    saved.outputs = [cachedOutput];
    fs.writeFileSync(stateFile, JSON.stringify(saved, null, 2));

    const events: ProductionProgress[] = [];
    const result = await runProduction(request, (event) => events.push(event));

    assert.equal(result.status, "stopped");
    assert.equal(result.stoppedAfter, "render");
    assert.deepEqual(result.outputs, [cachedOutput]);
    assert.deepEqual(events.filter((e) => e.stage === "render").map((e) => e.status), ["skipped"]);
    assert.deepEqual(events.filter((e) => e.stage === "verify"), []);
  } finally {
    removeFilmPackage(slug);
  }
});

test("renderFilmOutputs: a command-line render never removes voice-booth takes", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cli-render-takes-"));
  const slug = "invented-cli-render";
  const pkgDir = path.join(parent, slug);
  const takesDir = path.join(pkgDir, "voice-booth", "takes");
  const outDir = path.join(pkgDir, "renders");
  try {
    fs.mkdirSync(takesDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, "film.json"), JSON.stringify({ id: slug, title: "Invented CLI Render" }));
    const wav = (hz: number): Buffer => {
      const sr = 48000, samples = new Float32Array(12000);
      for (let i = 0; i < samples.length; i++) samples[i] = 0.2 * Math.sin((2 * Math.PI * hz * i) / sr);
      return encodeWav(samples, sr);
    };
    const seedTake = (takeId: string, createdAt: string, withMaster: boolean, hz: number) => {
      const dir = path.join(takesDir, takeId);
      fs.mkdirSync(dir, { recursive: true });
      const raw = wav(hz);
      fs.writeFileSync(path.join(dir, "raw.wav"), raw);
      fs.writeFileSync(path.join(dir, "upload.wav"), raw);
      if (withMaster) fs.writeFileSync(path.join(dir, "master.wav"), wav(hz + 30));
      fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({
        takeId, takeKind: "long", filmId: slug, source: "recording",
        state: withMaster ? "processed" : "raw",
        createdAt, rawDurationSec: 0.25, cleanableAfterExport: true,
      }));
    };
    const t1 = "long-20270102T100001Z-aaa001";
    const t2 = "long-20270102T100002Z-aaa002";
    const t3 = "long-20270102T100003Z-aaa003";
    seedTake(t1, "2027-01-02T10:00:01.000Z", false, 200);
    seedTake(t2, "2027-01-02T10:00:02.000Z", true, 240);
    seedTake(t3, "2027-01-02T10:00:03.000Z", false, 280);
    fs.copyFileSync(path.join(takesDir, t2, "master.wav"), path.join(pkgDir, "voiceover.wav"));
    fs.writeFileSync(
      path.join(pkgDir, "voice-booth", "attach-log.jsonl"),
      `${JSON.stringify({ at: new Date(Date.now() + 60_000).toISOString(), filmId: slug, takeId: t2, takeKind: "long", attachedPath: "voiceover.wav" })}\n`,
    );

    const film = loadFixtureFilm("fixture-canvas-a");
    const renderer: Renderer = {
      name: "stub",
      checkDiskBudget: async () => {},
      render: async ({ outPath }) => {
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, "stub-mp4");
      },
    };
    const services: RenderServices = {
      checkDeliverable: () => {},
      checkRights: () => null,
      checkFootage: () => {},
      retimeAudio: () => {},
      checkFinished: () => null,
      master: async () => ({ status: "skipped", reason: "test" }),
      probe: async (format, file) => ({ format, path: file, sizeBytes: 8, durationSec: 1, width: 1920, height: 1080, fps: 30 }),
    };

    const result = await renderFilmOutputs({
      slug,
      pkgDir,
      assembled: film,
      reelFilm: false,
      formats: ["long"],
      outDir,
      customOutDir: false,
      deliver: false,
      previousOutputs: [],
      onProgress: () => {},
      renderDeps: { renderer, services, checkDeliverable: () => {}, checkFinished: async () => {} },
    });

    assert.equal(result.outputs.length, 1);
    assert.deepEqual(fs.readdirSync(takesDir).sort(), [t1, t2, t3]);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
