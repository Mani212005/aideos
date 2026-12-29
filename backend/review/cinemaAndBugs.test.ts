/**
 * File Description: Targeted tests for the three review bug fixes (derived-reel retained-plan resolution, declared-edit vs pixel-spike separation with SHA-256 sidecar verification, short-caption OCR and HUD diagnostics) and opt-in cinema review rules.
 * Inputs and outputs: synthetic packages, sidecars, OCR samples, pixel sequences and review inputs -> unit and integration assertions.
 * Used by: npm test (discovered by glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseFilm, type Film } from "../../src/dl/schema";
import { narrationHash } from "../reelCut/constraints";
import { resolvePackageLookPlan } from "../reelCut/keptLook";
import { formatInputs } from "../reelCut/store";
import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import { loadCinemaEvidence } from "./cinemaEvidence";
import { sha256FileStreamed } from "../sha256";
import { evaluateCaptionHudCollision } from "./captionRegion";
import { evaluateCriteria, type ReviewInputs } from "./criteria";
import { analyzeSample, matchesScheduledCaption, type OcrWord } from "./ocr";
import { blankFrameRuns, classifyPixelSpikes, intraShotPersistence } from "./pixels";
import type { RenderFacts } from "./renderFacts";
import { reviewVideo } from "./review";
import { loadFilmFacts } from "./source";
import type { Narration } from "./speech";
import type { VideoFacts } from "./types";

const BASE_VIDEO: VideoFacts = {
  path: "sample.mp4",
  durationSec: 60,
  width: 1080,
  height: 1920,
  fps: 30,
  hasAudio: true,
  audioDurationSec: 60,
};

// Builds one synthetic OCR word box at full confidence.
function ocrWord(text: string, left: number, top: number, width: number, height: number, conf = 92): OcrWord {
  return { text, conf, left, top, width, height };
}

// Builds a minimal valid 4-shot scene film and matching 4-shot look plan for retained-plan tests.
function createFourShotPackage(slug: string, options: { longDurEach?: number; dropIds?: string[]; omitRetainedId?: string; mutateLongScript?: boolean; omitCutFile?: boolean } = {}) {
  const pkg = path.join(TEST_VIDEOS_DIR, slug);
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.mkdirSync(path.join(pkg, "design"), { recursive: true });
  fs.mkdirSync(path.join(pkg, "reel"), { recursive: true });
  fs.mkdirSync(path.join(pkg, "visuals"), { recursive: true });

  const dur = options.longDurEach ?? 60;
  const ids = ["beat-01", "beat-02", "beat-03", "beat-04"];
  const scripts = [
    "First alpha opens the idea clearly.",
    "Second beta explains the middle detail.",
    "Third gamma shows an optional aside.",
    "Fourth delta delivers the final payoff.",
  ];
  const cues = ["alpha", "beta", "gamma", "delta"];
  const fps = 30;

  // Builds a valid scene film for the chosen subset of shot indices.
  const makeFilm = (indices: number[], voiceoverSrc: string, shotDur: number): Film => {
    const totalFrames = indices.length * shotDur * fps;
    const clips = [
      {
        clipId: "hero-visible",
        targets: ["hero"],
        property: "opacity" as const,
        from: 1,
        to: 1,
        startFrame: 0,
        durationFrames: totalFrames,
        easing: "linear" as const,
      },
      ...indices.map((idx, pos) => ({
        clipId: `move-${idx}`,
        targets: ["hero"],
        property: "translateX" as const,
        from: pos * 10,
        to: pos * 10 + 10,
        startFrame: pos * shotDur * fps + 15,
        durationFrames: 15,
        easing: "expoOut" as const,
      })),
    ];
    const cameraKeys = indices.map((_, pos) => ({
      frame: pos * shotDur * fps + 15,
      center: { x: 960 + pos * 5, y: 960 },
      zoom: 1,
    }));
    return parseFilm({
      id: slug,
      title: `Test ${slug}`,
      fps,
      chapters: ["Story"],
      canvas: {
        nodes: [{ id: "n1", label: "N1", x: 0, y: 0 }, { id: "n2", label: "N2", x: 300, y: 0 }],
        edges: [{ from: "n1", to: "n2" }],
      },
      scene: {
        schemaVersion: "1.0.0",
        sceneId: `${slug}-scene`,
        fps,
        durationFrames: totalFrames,
        audioSource: voiceoverSrc,
        audioDurationMs: Math.round((totalFrames / fps) * 1000),
        sceneSize: { w: 1920, h: 1920 },
        camera: { keyframes: cameraKeys },
        background: { assetId: "bg", svgSource: `videos/${slug}/visuals/bg.svg`, position: { x: 960, y: 960 }, scale: 1, rotation: 0, opacity: 1 },
        props: [{ assetId: "hero", svgSource: `videos/${slug}/visuals/hero.svg`, position: { x: 960, y: 960 }, scale: 1, rotation: 0, opacity: 1, animation: { timelineId: "tl", clips } }],
        actors: [],
      },
      shots: indices.map((idx, pos) => ({
        id: ids[idx],
        ch: "Story",
        dur: shotDur,
        stage: "none",
        look: "n1",
        move: pos === 0 ? "cut" : "pan",
        scriptText: scripts[idx],
        blocks: [],
      })),
      captions: "off",
      voiceover: { src: voiceoverSrc, volume: 1, durationSec: indices.length * shotDur },
    });
  };

  const look = {
    schema: "aideos.look/1",
    decidedBy: { agent: "claude", model: "test", at: "2026-12-19T00:00:00Z" },
    film: {
      mode: "scene",
      stage: "One clean stage with a hero block.",
      cast: [{ id: "hero", what: "hero block", enters: "beat-01", changes: [] }],
      camera: [
        { at: "beat-01", pose: "wide establishing view", why: "establish" },
        { at: "beat-04", pose: "wide payoff view", why: "payoff" },
      ],
      palette: { bg: "#0A0A0B", accent: "#635BFF" },
      captions: { position: "bottom", kineticColumn: false },
      headlines: "none",
    },
    shots: ids.map((id, idx) => ({
      id,
      treatment: "scene",
      carries: ["hero"],
      cue: cues[idx],
      criterion: "1-mechanism",
      why: `shows ${cues[idx]}`,
    })),
  };

  fs.writeFileSync(path.join(pkg, "visuals/bg.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-960 -960 1920 1920"><rect x="-960" y="-960" width="1920" height="1920" fill="#0A0A0B"/></svg>\n`);
  fs.writeFileSync(path.join(pkg, "visuals/hero.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-100 -100 200 200"><rect id="hero" x="-50" y="-50" width="100" height="100" fill="#635BFF"/></svg>\n`);
  fs.writeFileSync(path.join(pkg, "design/look.json"), JSON.stringify(look, null, 2));

  const longFilm = makeFilm([0, 1, 2, 3], `videos/${slug}/voiceover.wav`, dur);
  const longHashes = Object.fromEntries(longFilm.shots.map((s) => [s.id, narrationHash(s.scriptText ?? "")]));
  if (options.mutateLongScript) {
    longFilm.shots[0] = { ...longFilm.shots[0], scriptText: "Mutated opening line after cut was written." };
  }
  fs.writeFileSync(path.join(pkg, "film.json"), JSON.stringify(longFilm, null, 2));

  const dropSet = new Set(options.dropIds ?? []);
  const keptIndices = [0, 1, 2, 3].filter((idx) => !dropSet.has(ids[idx]));
  const renderedIndices = keptIndices.filter((idx) => ids[idx] !== options.omitRetainedId);
  const reelDur = 5;
  const reelFilm = makeFilm(renderedIndices, `videos/${slug}/reel/voiceover.wav`, reelDur);
  fs.writeFileSync(path.join(pkg, "reel/film.json"), JSON.stringify(reelFilm, null, 2));

  if (!options.omitCutFile) {
    const cut = {
      schema: "aideos.reelcut/1",
      source: "agent",
      long: { shots: longHashes },
      shots: ids.map((id, idx) =>
        dropSet.has(id)
          ? { id, drop: true, reason: "cut for reel length" }
          : { id, narration: scripts[idx] },
      ),
    };
    fs.writeFileSync(path.join(pkg, "reel/cut.json"), JSON.stringify(cut, null, 2));
  }

  const reelWords = renderedIndices.flatMap((idx, pos) =>
    scripts[idx].split(/\s+/).map((w, wi) => ({
      word: w,
      start: pos * reelDur + 0.5 + wi * 0.2,
      end: pos * reelDur + 0.65 + wi * 0.2,
    })),
  );
  fs.writeFileSync(path.join(pkg, "reel/voiceover_words.json"), JSON.stringify({ words: reelWords }, null, 2));
  return { pkg, reelWords };
}

/** The plan-adherence criterion of a reel of `durationSec` with these film facts and narration, and nothing else measured. */
function adherence(film: ReviewInputs["film"], narration: Narration, durationSec: number) {
  return evaluateCriteria({
    format: "reel",
    video: { ...BASE_VIDEO, durationSec, audioDurationSec: durationSec },
    render: { persistence: null, stageClearTimes: [], hardCutTimes: [], staticRuns: [], meanCoverage: 0.1, samples: [], ocrRan: false },
    film,
    narration,
    loudness: null,
    silences: [],
  }).find((c) => c.key === "plan-adherence")!;
}

test("bug 1: retained-plan resolution handles long, identity, dropped-shot, missing-retained-shot, stale-cut and missing-cut", () => {
  const created: string[] = [];
  try {
    // 1. Long and dropped-shot derived reel
    const slugDrop = "bug1-dropped-shot";
    const { pkg: pkgDrop, reelWords } = createFourShotPackage(slugDrop, { longDurEach: 60, dropIds: ["beat-02", "beat-03"] });
    created.push(pkgDrop);

    const longInputs = formatInputs(slugDrop, "long");
    assert.equal(longInputs.plan.kind, "long");
    assert.equal(longInputs.plan.expectedShots, 4);

    const reelInputs = formatInputs(slugDrop, "reel");
    assert.equal(reelInputs.plan.kind, "kept-from-cut");
    assert.equal(reelInputs.plan.expectedShots, 2);
    assert.deepEqual(reelInputs.plan.plan?.shots.map((s) => s.id), ["beat-01", "beat-04"]);
    assert.ok(reelInputs.plan.lookHash && reelInputs.plan.cutHash);

    // Explicit --film override to reel/film.json also resolves the retained plan
    const explicitLoaded = loadFilmFacts(path.join(pkgDrop, "reel/film.json"), { width: 1080, height: 1920 });
    assert.equal(explicitLoaded.facts.lookPlanSelection?.kind, "kept-from-cut");
    assert.equal(explicitLoaded.facts.lookPlan?.shots.length, 2);
    const narration: Narration = { words: reelWords, text: reelWords.map((w) => w.word).join(" "), timed: true };
    const adherencePass = adherence(explicitLoaded.facts, narration, 10);
    assert.equal(adherencePass.status, "pass", adherencePass.summary);
    assert.equal(adherencePass.metrics.planSource, "kept-from-cut");
    assert.equal(adherencePass.metrics.expectedShots, 2);

    // 2. Identity reel (short long film <= 179 s) keeps the long plan
    const slugId = "bug1-identity-reel";
    const { pkg: pkgId } = createFourShotPackage(slugId, { longDurEach: 5, omitCutFile: true });
    created.push(pkgId);
    const idInputs = formatInputs(slugId, "reel");
    assert.equal(idInputs.plan.kind, "long");
    assert.equal(idInputs.plan.expectedShots, 4);

    // 3. Missing retained shot (omitted from reel/film.json without a cut drop) MUST STILL FAIL!
    const slugMissing = "bug1-missing-retained";
    const { pkg: pkgMissing, reelWords: missingWords } = createFourShotPackage(slugMissing, { longDurEach: 60, dropIds: ["beat-03"], omitRetainedId: "beat-02" });
    created.push(pkgMissing);
    const missingLoaded = loadFilmFacts(path.join(pkgMissing, "reel/film.json"), { width: 1080, height: 1920 });
    assert.equal(missingLoaded.facts.lookPlanSelection?.kind, "kept-from-cut");
    assert.equal(missingLoaded.facts.lookPlan?.shots.length, 3, "expected shots come from validated cut, never rendered film");
    const adherenceMissing = adherence(missingLoaded.facts, { words: missingWords, text: missingWords.map((w) => w.word).join(" "), timed: true }, 10);
    assert.equal(adherenceMissing.status, "fail");
    assert.match(adherenceMissing.summary, /planned shot "beat-02" is missing from film data/);

    // 4. Stale cut (long script changed after cut.json was written) reports stale-cut explicitly and fails
    const slugStale = "bug1-stale-cut";
    const { pkg: pkgStale } = createFourShotPackage(slugStale, { longDurEach: 60, dropIds: ["beat-02"], mutateLongScript: true });
    created.push(pkgStale);
    const stalePlan = resolvePackageLookPlan({ packageDir: pkgStale, format: "reel" });
    assert.equal(stalePlan.kind, "stale-cut");
    assert.equal(stalePlan.plan, null);
    assert.match(stalePlan.reason ?? "", /long narration hash mismatch on beat-01/);
    const staleLoaded = loadFilmFacts(path.join(pkgStale, "reel/film.json"), { width: 1080, height: 1920 });
    const staleAdherence = adherence(staleLoaded.facts, narration, 15);
    assert.equal(staleAdherence.status, "fail");
    assert.equal(staleAdherence.metrics.planSource, "stale-cut");

    // 5. Missing reel/cut.json on a derived reel reports missing-cut explicitly (never falls back to 4-shot long plan)
    const slugNoCut = "bug1-missing-cut";
    const { pkg: pkgNoCut } = createFourShotPackage(slugNoCut, { longDurEach: 60, omitCutFile: true });
    created.push(pkgNoCut);
    const noCutPlan = resolvePackageLookPlan({ packageDir: pkgNoCut, format: "reel" });
    assert.equal(noCutPlan.kind, "missing-cut");
    assert.equal(noCutPlan.plan, null);
    assert.match(noCutPlan.reason ?? "", /missing reel\/cut\.json/);
  } finally {
    for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a reel/status.json that cannot be read makes the cut stale, it is not taken as 'no build recorded'", () => {
  const { pkg } = createFourShotPackage("bug1-unreadable-status", { longDurEach: 60, dropIds: ["beat-02", "beat-03"] });
  try {
    assert.equal(resolvePackageLookPlan({ packageDir: pkg, format: "reel" }).kind, "kept-from-cut");

    fs.writeFileSync(path.join(pkg, "reel", "status.json"), '{"state": "passed", "finger');
    const damaged = resolvePackageLookPlan({ packageDir: pkg, format: "reel" });
    assert.equal(damaged.kind, "stale-cut");
    assert.equal(damaged.plan, null);
    assert.match(damaged.reason ?? "", /reel\/status\.json is unreadable/);

    fs.writeFileSync(path.join(pkg, "reel", "status.json"), JSON.stringify({ state: "failed" }));
    assert.match(resolvePackageLookPlan({ packageDir: pkg, format: "reel" }).reason ?? "", /records a failed reel build/);
  } finally {
    fs.rmSync(pkg, { recursive: true, force: true });
  }
});

test("bug 2: declared edits separate authored transitions from pixel-diff noise and sidecar SHA-256 rejects stale evidence", async () => {
  // Pure reconciliation unit check
  const classified = classifyPixelSpikes([2.8, 3.4, 3.5, 5.0, 7.2, 8.9], [2.78, 5.02, 10.0], 0.15);
  assert.equal(classified.declaredCount, 3);
  assert.equal(classified.matched.length, 2);
  assert.deepEqual(classified.unmatchedDeclaredTimes, [10.0]);
  assert.deepEqual(classified.unexplainedSpikeTimes, [3.4, 3.5, 7.2, 8.9]);

  // Real MP4 sidecar SHA-256 verification and rejection
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-ev-"));
  try {
    const mp4 = path.join(dir, "clip.mp4");
    execFileSync("ffmpeg", [
      "-v", "error",
      "-f", "lavfi", "-i", "testsrc=size=160x284:rate=10:duration=2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y", mp4,
    ]);
    const actualSha = await sha256FileStreamed(mp4);
    const sidecarPath = path.join(dir, "cinema-evidence.json");
    fs.writeFileSync(sidecarPath, JSON.stringify({
      schema: "aideos.cinema-evidence/1",
      mp4Sha256: actualSha,
      direction: "cinema",
      edits: [{ timeSec: 1.0, kind: "cut" }],
    }));
    const ok = await loadCinemaEvidence(mp4);
    assert.equal(ok.status, "verified");
    assert.equal(ok.evidence?.edits.length, 1);

    // Stale SHA-256 must be rejected
    fs.writeFileSync(sidecarPath, JSON.stringify({
      schema: "aideos.cinema-evidence/1",
      mp4Sha256: "0".repeat(64),
      direction: "cinema",
      edits: [{ timeSec: 1.0, kind: "cut" }],
    }));
    const stale = await loadCinemaEvidence(mp4);
    assert.equal(stale.status, "stale");
    assert.equal(stale.evidence, null);
    assert.match(stale.reason, /stale/);

    // Review with stale explicit sidecar records stale status and refuses certification in cinema mode
    const staleReport = await reviewVideo({ target: mp4, evidence: sidecarPath, direction: "cinema", skipOcr: true, noWrite: true });
    assert.equal(staleReport.sources.cinemaEvidenceStatus, "stale");
    const stageGate = staleReport.criteria.find((c) => c.key === "persistent-stage")!;
    assert.equal(stageGate.status, "fail");
    assert.match(stageGate.summary, /stale/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("bug 3: short 1-2 word captions qualify against scheduled text while missing captions fail and unrelated labels cannot impersonate captions", () => {
  const rect = { x: 240, y: 1450, w: 600, h: 110 };

  // 1-word and 2-word scheduled captions pass
  const matrixA = analyzeSample([], null, 1080, 1920, 29, rect, [ocrWord("Matrix", 340, 1480, 180, 52), ocrWord("A", 540, 1480, 40, 52)], "Matrix A");
  assert.equal(matrixA.hasCaption, true);
  assert.equal(matrixA.captionText, "Matrix A");

  const num65536 = analyzeSample([], null, 1080, 1920, 61, rect, [ocrWord("65,536", 400, 1480, 200, 52)], "65,536");
  assert.equal(num65536.hasCaption, true);
  assert.equal(num65536.captionText, "65,536");

  const pct039 = analyzeSample([], null, 1080, 1920, 65, rect, [ocrWord("0.39%", 420, 1480, 180, 52)], "0.39%");
  assert.equal(pct039.hasCaption, true);
  assert.equal(pct039.captionText, "0.39%");

  const billing = analyzeSample([], null, 1080, 1920, 10.5, rect, [ocrWord("Billing.", 420, 1480, 180, 52)], "Billing.");
  assert.equal(billing.hasCaption, true);

  // Numeric spoken-word narration equivalence works too
  assert.equal(matchesScheduledCaption("65,536", "sixty five thousand five hundred thirty six"), true);
  assert.equal(matchesScheduledCaption("0.39%", "zero point three nine percent"), true);

  // Unrelated scene labels CANNOT impersonate scheduled captions
  const impersonator1 = analyzeSample([], null, 1080, 1920, 29, rect, [ocrWord("FULL", 340, 1480, 140, 52), ocrWord("MATRIX", 500, 1480, 180, 52)], "Matrix A");
  assert.equal(impersonator1.hasCaption, false, "scene label 'FULL MATRIX' must not pass as 'Matrix A'");

  const impersonator2 = analyzeSample([], null, 1080, 1920, 61, rect, [ocrWord("ADAPTER", 400, 1480, 220, 52)], "65,536");
  assert.equal(impersonator2.hasCaption, false, "unrelated scene label 'ADAPTER' must not pass as '65,536'");

  // Genuinely missing caption fails
  const missing = analyzeSample([], null, 1080, 1920, 61, rect, [], "65,536");
  assert.equal(missing.hasCaption, false);

  // Platform HUD collision diagnostics evaluate Shorts/Reels zones separately
  const bottomHud = evaluateCaptionHudCollision({ x: 240, y: 1450, w: 600, h: 110 }, 1080, 1920, "reel");
  assert.equal(bottomHud.collides, true);
  assert.deepEqual(bottomHud.zones, ["bottom-info"]);

  const topHud = evaluateCaptionHudCollision({ x: 100, y: 40, w: 600, h: 90 }, 1080, 1920, "reel");
  assert.equal(topHud.collides, true);
  assert.deepEqual(topHud.zones, ["top-header"]);

  const rightHud = evaluateCaptionHudCollision({ x: 700, y: 900, w: 340, h: 100 }, 1080, 1920, "reel");
  assert.equal(rightHud.collides, true);
  assert.deepEqual(rightHud.zones, ["right-actions"]);

  const safeZone = evaluateCaptionHudCollision({ x: 100, y: 860, w: 740, h: 120 }, 1080, 1920, "reel");
  assert.equal(safeZone.collides, false);
  assert.deepEqual(safeZone.zones, []);

  // Criteria evaluation reports visible caption coverage honestly AND surfaces HUD-collision diagnostics separately
  const narration: Narration = {
    words: [
      { word: "Matrix", start: 0.5, end: 0.9 },
      { word: "A.", start: 0.9, end: 1.2 },
      { word: "Sixty", start: 2.5, end: 2.7 },
      { word: "five", start: 2.7, end: 2.9 },
      { word: "thousand", start: 2.9, end: 3.1 },
      { word: "five", start: 3.1, end: 3.3 },
      { word: "hundred", start: 3.3, end: 3.5 },
      { word: "thirty", start: 3.5, end: 3.7 },
      { word: "six.", start: 3.7, end: 3.9 },
    ],
    text: "Matrix A. Sixty five thousand five hundred thirty six.",
    timed: true,
  };
  const s1 = analyzeSample([], null, 1080, 1920, 1, rect, [ocrWord("Matrix", 340, 1480, 180, 52), ocrWord("A", 540, 1480, 40, 52)]);
  const s2 = analyzeSample([], null, 1080, 1920, 3, rect, [ocrWord("65,536", 400, 1480, 200, 52)]);
  const capRes = evaluateCriteria({
    format: "reel",
    video: { ...BASE_VIDEO, durationSec: 5, audioDurationSec: 5 },
    render: { persistence: null, stageClearTimes: [], hardCutTimes: [], staticRuns: [], meanCoverage: 0.2, samples: [s1, s2], ocrRan: true },
    film: null,
    narration,
    loudness: null,
    silences: [],
  }).find((c) => c.key === "captions")!;
  assert.equal(capRes.status, "pass", capRes.summary);
  assert.equal(capRes.metrics.coverage, 1);
  assert.equal(capRes.metrics.hudCollisionFrames, 2);
  assert.equal(capRes.metrics.hudCollisionZones, "bottom-info");
  assert.match(capRes.summary, /HUD collision diagnostic/);
});

test("cinema direction review: allows deliberate multi-ground cuts and fast edit cadence while keeping objective gates strict", () => {
  // Synthetic cinema render with 37 declared transitions across 91.5 s (24.3 cuts/min), low 2s layout correlation (0.25), high stage clears (13),
  // strong intra-shot stability (0.82), zero blank frames, and 105 extra animated pixel spikes.
  const declaredTimes = Array.from({ length: 37 }, (_, k) => 2 + k * 2.4);
  const rawSpikes = [...declaredTimes, ...Array.from({ length: 105 }, (_, k) => 0.5 + k * 0.85)];
  const classified = classifyPixelSpikes(rawSpikes, declaredTimes, 0.15);
  const render: RenderFacts = {
    persistence: { median: 0.25, p10: 0.05, min: -0.1, weakest: [{ t: 10, corr: -0.1 }], samples: 180 },
    stageClearTimes: Array.from({ length: 13 }, (_, k) => 4 + k * 6),
    hardCutTimes: rawSpikes,
    declaredEdits: { ...classified, source: "sidecar" },
    blankRuns: [],
    intraShotPersistence: { median: 0.82, p10: 0.65, min: 0.45, weakest: [], samples: 200 },
    staticRuns: [],
    meanCoverage: 0.3,
    samples: [],
    ocrRan: false,
  };
  const baseInputs: ReviewInputs = {
    format: "reel",
    direction: "cinema",
    video: { ...BASE_VIDEO, durationSec: 91.5, audioDurationSec: 91.5 },
    render,
    film: null,
    narration: null,
    loudness: { integratedLufs: -15.2, truePeakDb: -3.6 },
    silences: [],
  };

  // Cinema passes persistent-stage and pacing
  const cinemaCriteria = evaluateCriteria(baseInputs);
  const cinemaStage = cinemaCriteria.find((c) => c.key === "persistent-stage")!;
  const cinemaPacing = cinemaCriteria.find((c) => c.key === "pacing")!;
  assert.equal(cinemaStage.status, "pass", cinemaStage.summary);
  assert.equal(cinemaStage.metrics.direction, "cinema");
  assert.equal(cinemaStage.metrics.declaredTransitions, 37);
  assert.equal(cinemaPacing.status, "pass", cinemaPacing.summary);
  assert.equal(cinemaPacing.metrics.hardCuts, 37);
  assert.equal(cinemaPacing.metrics.pixelSpikes, rawSpikes.length);
  assert.ok((cinemaPacing.metrics.unexplainedPixelDisruptions as number) > 0);

  // Canvas passes the stage of the same render, for no frame is blank, and STILL fails pacing on the jumps nobody declared
  const canvasCriteria = evaluateCriteria({ ...baseInputs, direction: "canvas" });
  assert.equal(canvasCriteria.find((c) => c.key === "persistent-stage")!.status, "pass");
  assert.equal(canvasCriteria.find((c) => c.key === "pacing")!.status, "fail");

  // Cinema STILL fails persistent-stage on blank/corrupt frames or unstable intra-shot layout
  const blankCinema = evaluateCriteria({
    ...baseInputs,
    render: { ...render, blankRuns: [{ start: 12.0, end: 12.5 }] },
  }).find((c) => c.key === "persistent-stage")!;
  assert.equal(blankCinema.status, "fail");
  assert.match(blankCinema.summary, /blank or corrupt/);

  const unstableCinema = evaluateCriteria({
    ...baseInputs,
    render: { ...render, intraShotPersistence: { median: 0.15, p10: 0.05, min: 0, weakest: [{ t: 5, corr: 0 }], samples: 50 } },
  }).find((c) => c.key === "persistent-stage")!;
  assert.equal(unstableCinema.status, "fail");
  assert.match(unstableCinema.summary, /intra-shot layout stability/);

  // Cinema STILL fails pacing on frozen static holds and dead air, and fails loudness/audio-sync
  const frozenCinema = evaluateCriteria({
    ...baseInputs,
    render: { ...render, staticRuns: [{ start: 20, end: 24 }] },
    loudness: { integratedLufs: -22, truePeakDb: -0.2 },
    video: { ...BASE_VIDEO, durationSec: 91.5, audioDurationSec: 90.0 },
  });
  assert.equal(frozenCinema.find((c) => c.key === "pacing")!.status, "fail");
  assert.equal(frozenCinema.find((c) => c.key === "loudness")!.status, "fail");
  assert.equal(frozenCinema.find((c) => c.key === "audio-sync")!.status, "fail");
});

test("pixels: blankFrameRuns ignores single-frame flashes and intraShotPersistence excludes cut boundaries", () => {
  const flatLevels = new Uint32Array(256);
  flatLevels[10] = 1000;
  const richLevels = new Uint32Array(256);
  richLevels[10] = 500;
  richLevels[220] = 500;
  const flat = { coverage: 0, levels: flatLevels, measured: 1000 };
  const rich = { coverage: 0.5, levels: richLevels, measured: 1000 };

  // 1-frame flash at 10 fps (0.1 s) is ignored; 3-frame blank run (0.3 s) is caught
  const runs = blankFrameRuns([rich, flat, rich, flat, flat, flat, rich], 10, 0.0005, 8, 0.2);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].start, 0.3);
  assert.equal(runs[0].end, 0.6);

  // Two distinct shots separated by a declared cut at t = 1.0 s: intra-shot stability is 1.0 despite opposite patterns across the cut
  const a = new Float32Array([1, 0, 1, 0]);
  const b = new Float32Array([0, 1, 0, 1]);
  const grids = [...Array.from({ length: 10 }, () => a), ...Array.from({ length: 10 }, () => b)];
  const intra = intraShotPersistence(grids, 10, [1.0], 0.2, 0.2, 0.15);
  assert.ok(intra);
  assert.ok(intra.median > 0.99, `expected intra-shot correlation near 1.0, got ${intra.median}`);
});
