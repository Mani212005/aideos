/**
 * File Description: Regression test for the reel stage cache boundary in runProduction: resuming an
 * unchanged short long+reel film must reuse assemble and render and keep its rendered outputs
 * instead of invalidating assemble/render on the first cached-reel resume.
 * Inputs and outputs: isolated short long+reel fixture package -> assertions on stage events, fingerprints, and preserved outputs.
 * Used by: bun run test / npm test (backend glob).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import "../testSupport/fixtureVideosDir";
import { installVoiceOfChoiceForTests } from "../testSupport/fakeVcd";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import { removeFilmPackage } from "../testSupport/writeFixtureFilm";
import type { LookPlan } from "../lookPlan/schema";
import { packageDir, readFilm } from "./filmStore";
import { readReelFilm } from "../reelCut/store";
import { buildDesign } from "../designSpec/build";
import { runStatePath } from "./runState";
import { ProductionError, type ProductionProgress, type ProductionRequest, type RenderedOutput, type RunState } from "./types";

installVoiceOfChoiceForTests();

const SCRIPT = `# Reel Resume Probe

## 0:00 - 0:10 - Opening (opening)

[ON SCREEN] First beat
[NARRATION] First we introduce the idea clearly so the narration runs at a steady pace.

## 0:10 - 0:20 - Payoff (payoff)

[ON SCREEN] Second beat
[NARRATION] Then we show the payoff cleanly so the short film stays well under a minute.
`;

// Builds a minimal passing look plan + scene design with an authored soundtrack (identity reel where reelIsLongFilm is true).
function writeShortAuthoredDesign(slug: string, options: { sfx?: "authored" | "empty" } = {}): void {
  const pkg = packageDir(slug);
  const film = readFilm(slug)!;
  const words = JSON.parse(fs.readFileSync(path.join(pkg, "voiceover_words.json"), "utf8")).words as Array<{
    word?: string;
    punctuated_word?: string;
    start: number;
  }>;
  let startSec = 0;
  const cues = film.shots.map((shot) => {
    const shotWords = words.filter((w) => w.start >= startSec && w.start < startSec + shot.dur);
    const normalize = (w: { word?: string; punctuated_word?: string }) =>
      (w.punctuated_word ?? w.word ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const candidates = shotWords.map(normalize);
    const counts = new Map<string, number>();
    for (const c of candidates) counts.set(c, (counts.get(c) ?? 0) + 1);
    const cue = candidates.find((c) => c.length >= 3 && counts.get(c) === 1);
    startSec += shot.dur;
    assert.ok(cue, `shot ${shot.id} must have a unique cue word`);
    return cue;
  });
  const shotIds = film.shots.map((s) => s.id);
  const look: LookPlan = {
    schema: "aideos.look/1",
    decidedBy: { agent: "fixture", model: "fake", at: new Date().toISOString() },
    film: {
      mode: "scene",
      stage: "One carrier moves across a clean dark stage.",
      cast: [{ id: "carrier", what: "a visible carrier", enters: shotIds[0], changes: [] }],
      camera: [
        { at: shotIds[0], pose: "wide establishing view", why: "establish" },
        { at: shotIds[shotIds.length - 1], pose: "wide payoff view", why: "payoff" },
      ],
      palette: { bg: "#0A0A0B", accent: "#635BFF" },
      captions: { position: "bottom", kineticColumn: false },
      headlines: "none",
    },
    shots: shotIds.map((id, i) => ({
      id,
      treatment: "scene",
      carries: ["carrier"],
      cue: cues[i],
      criterion: "1-mechanism",
      why: "the carrier moves on the spoken cue",
    })),
  };
  fs.mkdirSync(path.join(pkg, "design"), { recursive: true });
  fs.mkdirSync(path.join(pkg, "visuals"), { recursive: true });
  fs.writeFileSync(path.join(pkg, "design/look.json"), JSON.stringify(look));
  fs.writeFileSync(
    path.join(pkg, "visuals/carrier.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-300 -200 600 400" preserveAspectRatio="xMidYMid meet"><rect id="carrier" x="-60" y="-40" width="120" height="80" fill="#635BFF"/></svg>',
  );
  fs.writeFileSync(
    path.join(pkg, "design/design.json"),
    JSON.stringify({
      brief: { concept: look.film.stage },
      accent: look.film.palette.accent,
      assets: [{ id: "carrier", file: "visuals/carrier.svg", position: [960, 760], scale: 1 }],
      clips: look.shots.map((shot, i) => ({
        id: `motion-${i}`,
        asset: "carrier",
        targets: ["carrier"],
        property: "translateX",
        from: i % 2 ? 20 : 0,
        to: i % 2 ? 0 : 20,
        start: `${shot.id}:"${shot.cue}"`,
        end: `${shot.id}@end`,
        easing: "expoOut",
      })),
      camera: [
        { at: shotIds[0], center: [960, 960], zoom: 1 },
        { at: shotIds[shotIds.length - 1], center: [980, 960], zoom: 1 },
      ],
      shots: Object.fromEntries(shotIds.map((id) => [id, { blocks: [], stage: "none" }])),
      soundtrack: {
        sections: [{ role: "explain", item: "test-music-a", start: shotIds[0], end: "end", volume: 0.4 }],
        sfx: options.sfx === "empty"
          ? []
          : [{ item: "test-sfx-impact", at: `${shotIds[1]}:"${cues[1]}"`, event: "visual-event", volume: 1 }],
      },
    }),
  );
}

test("runProduction: resuming an unchanged short long+reel film reuses assemble and render and keeps outputs", async () => {
  const slug = `probe-reel-resume-cache-${Date.now().toString(36)}`;
  try {
    const request: ProductionRequest = {
      script: SCRIPT,
      title: "Reel Resume Probe",
      slug,
      ttsBackend: "vcd",
      design: "inline",
      formats: ["long", "reel"],
      broll: false,
      skipAgent: true,
      deviceCaller: null,
      stopAfter: "render",
      resume: true,
      designJudgeRunner: async () => ({ filmId: slug, passed: true }),
    };

    // Bootstrap intake/narrate, write a short authored design, and run until render records its exact fingerprint.
    await runProduction({ ...request, stopAfter: "assemble" });
    writeShortAuthoredDesign(slug);
    await assert.rejects(
      runProduction(request),
      (err: unknown) => err instanceof ProductionError && err.stage === "render",
    );

    // Mark render done with stub outputs matching the recorded render fingerprint (as a finished render does).
    const stateFile = runStatePath(slug);
    const savedBefore = JSON.parse(fs.readFileSync(stateFile, "utf8")) as RunState;
    const rendersDir = path.join(packageDir(slug), "renders");
    fs.mkdirSync(rendersDir, { recursive: true });
    const cachedOutputs: RenderedOutput[] = (["long", "reel"] as const).map((format) => {
      const file = path.join(rendersDir, `${format}.mp4`);
      fs.writeFileSync(file, `stub-${format}-mp4`);
      return {
        format,
        path: file,
        width: format === "long" ? 1920 : 1080,
        height: format === "long" ? 1080 : 1920,
        fps: 30,
        durationSec: 15,
        sizeBytes: Buffer.byteLength(`stub-${format}-mp4`),
        videoStream: { codec: "h264", pixelFormat: "yuv420p", colorRange: "tv" },
      };
    });
    const renderBefore = savedBefore.stages.find((s) => s.stage === "render")!;
    renderBefore.status = "done";
    delete renderBefore.error;
    savedBefore.outputs = cachedOutputs;
    fs.writeFileSync(stateFile, JSON.stringify(savedBefore, null, 2));

    const assembleFingerprintBefore = savedBefore.stages.find((s) => s.stage === "assemble")?.fingerprint;
    const renderFingerprintBefore = renderBefore.fingerprint;
    assert.ok(assembleFingerprintBefore);
    assert.ok(renderFingerprintBefore);

    // Resuming unchanged must reuse every stage through render and keep both outputs.
    const events: ProductionProgress[] = [];
    const resumed = await runProduction(request, (event) => events.push(event));
    assert.equal(resumed.status, "stopped");
    assert.equal(resumed.stoppedAfter, "render");
    assert.deepEqual(
      events.filter((e) => e.stage === "assemble").map((e) => e.status),
      ["skipped"],
      "assemble must be reused on an unchanged short long+reel resume",
    );
    assert.deepEqual(
      events.filter((e) => e.stage === "render").map((e) => e.status),
      ["skipped"],
      "render must be reused on an unchanged short long+reel resume",
    );
    assert.deepEqual(resumed.outputs, cachedOutputs, "cached long and reel outputs must be kept");

    const savedAfter = JSON.parse(fs.readFileSync(stateFile, "utf8")) as RunState;
    assert.equal(savedAfter.stages.find((s) => s.stage === "assemble")?.fingerprint, assembleFingerprintBefore);
    assert.equal(savedAfter.stages.find((s) => s.stage === "render")?.fingerprint, renderFingerprintBefore);
  } finally {
    removeFilmPackage(slug);
  }
});

test("cached design rebuild keeps the reel end-card sound when design.json has soundtrack.sfx: []", async () => {
  const slug = `probe-reel-endcard-sfx-${Date.now().toString(36)}`;
  try {
    const request: ProductionRequest = {
      script: SCRIPT,
      title: "Reel Endcard SFX Probe",
      slug,
      ttsBackend: "vcd",
      design: "inline",
      formats: ["long", "reel"],
      broll: false,
      skipAgent: true,
      deviceCaller: null,
      stopAfter: "assemble",
      resume: true,
      designJudgeRunner: async () => ({ filmId: slug, passed: true }),
    };

    await runProduction(request);
    writeShortAuthoredDesign(slug, { sfx: "empty" });
    await runProduction(request);

    const beforeReel = readReelFilm(slug);
    assert.ok(beforeReel, "reel/film.json must exist after assemble");
    const beforeEndCard = beforeReel.soundtrack?.sfx.find((e) => e.event === "end-card");
    assert.ok(beforeEndCard, "initial reel build must attach the generated end-card sound");

    // A direct design rebuild (same path checkCachedDesign uses on resume) must keep the reel soundtrack identical.
    const status = buildDesign(slug, "agent");
    assert.equal(status.state, "passed", status.errors.join("; "));
    const afterDirectBuild = readReelFilm(slug);
    assert.ok(afterDirectBuild);
    assert.ok(
      afterDirectBuild.soundtrack?.sfx.some((e) => e.event === "end-card"),
      "buildDesign must keep the reel's end-card sound when design.json has sfx: []",
    );
    assert.deepEqual(afterDirectBuild.soundtrack?.sfx, beforeReel.soundtrack?.sfx);

    // Resuming the pipeline unchanged must also preserve the end-card sound and reuse assemble.
    const events: ProductionProgress[] = [];
    await runProduction(request, (event) => events.push(event));
    const afterResume = readReelFilm(slug);
    assert.ok(afterResume);
    assert.deepEqual(afterResume.soundtrack?.sfx, beforeReel.soundtrack?.sfx);
    assert.deepEqual(
      events.filter((e) => e.stage === "assemble").map((e) => e.status),
      ["skipped"],
      "assemble must stay cached when resuming a design with soundtrack.sfx: []",
    );
  } finally {
    removeFilmPackage(slug);
  }
});
