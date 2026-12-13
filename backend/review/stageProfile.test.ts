/**
 * File Description: Tests for the opt-in `kinetic-launch` persistent-stage profile of criterion 1.
 * Encodes the captain's decision: a kinetic launch film that declares the profile is scored against its own
 * layout-correlation floor and stage-clear ceiling, and an explainer keeps the calibrated default. The numbers
 * are the measured reviews of Bolo Reimagined round 1 (30 s) and round 2 (50 s, the cut the owner approved).
 * Inputs and outputs: synthetic render facts and film facts -> test assertions.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { evaluateCriteria, type ReviewInputs } from "./criteria";
import { THRESHOLDS, type StageProfileName } from "./thresholds";
import { formatReview } from "./review";
import type { ReviewReport, VideoFacts } from "./types";
import type { FilmFacts } from "./source";
import { filmBaseSchema, parseFilm } from "../../src/dl/schema";
import { designSpecSchema, type LegacyDesignSpec } from "../designSpec/spec";
import { compileDesign } from "../designSpec/compile";
import type { TimedWord } from "../pcm";
import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";

const VIDEO: VideoFacts = { path: "x.mp4", durationSec: 50, width: 1920, height: 1080, fps: 30, hasAudio: true, audioDurationSec: 50 };

// Builds long review inputs whose picture measures `median` layout correlation and `clears` stage clears over `sec` seconds.
function inputs(median: number, clears: number, sec: number, over: Partial<ReviewInputs> = {}): ReviewInputs {
  return {
    format: "long", video: { ...VIDEO, durationSec: sec, audioDurationSec: sec }, narration: null, film: null, silences: [], loudness: { integratedLufs: -16, truePeakDb: -3 }, ...over,
    render: {
      persistence: { median, p10: median / 3, min: 0, weakest: [], samples: 100 },
      stageClearTimes: Array.from({ length: clears }, (_, i) => 3 + i * 5),
      hardCutTimes: [], staticRuns: [], meanCoverage: 0.04, samples: [], ocrRan: true,
    },
  };
}
// Film facts with `kept` of `outgoing` elements surviving each of five beat boundaries.
function film(kept: number, outgoing: number): FilmFacts {
  return {
    filmId: "launch", kind: "scene", durationSec: 50, fps: 30, shotBoundaries: [], shotDurations: [5, 5, 5, 5, 5, 5, 5, 5, 5, 5],
    camera: { available: false, kind: "none", moves: [], driftOnly: 0, maxSpeed: 0 },
    boundaries: Array.from({ length: 5 }, (_, i) => ({ t: 5 * (i + 1), outgoing, kept, transformed: 1 })),
    clipStarts: [], performanceContacts: [], nodeOverlaps: [], voiceoverSec: null,
  };
}
// Runs criterion 1 under a profile.
const stage = (i: ReviewInputs, profile?: StageProfileName) => evaluateCriteria({ ...i, stageProfile: profile }).find((c) => c.key === "persistent-stage")!;

// Bolo Reimagined round 2 (the owner's "really, really good"): median 0.344, 6 clears in 50 s, every boundary keeps its elements.
const ROUND_2 = () => inputs(0.344, 6, 50, { film: film(3, 3) });
// Bolo Reimagined round 1 (one object on one stage): median 0.941, no clears.
const ROUND_1 = () => inputs(0.941, 0, 30, { film: film(3, 3) });

test("kinetic-launch: Bolo round 2 fails the explainer window and passes its own", () => {
  const before = stage(ROUND_2());
  assert.equal(before.status, "fail");
  assert.match(before.summary, /layout correlates 0\.34 with two seconds earlier \(needs 0\.65\)/);
  assert.match(before.summary, /6 stage clears \(3\.6 per 30 s, max 2\.2\)/);
  const after = stage(ROUND_2(), "kinetic-launch");
  assert.equal(after.status, "pass", after.summary);
  assert.equal(after.gate, true);
  assert.equal(after.threshold.layoutCorrelationMedianMin, 0.3);
  assert.equal(after.threshold.stageClearsPer30sMax, 4);
  assert.equal(after.metrics.stageProfile, "kinetic-launch");
});

test("kinetic-launch: an explainer review (no profile, or default) keeps the calibrated 0.65 and 2.2", () => {
  for (const profile of [undefined, "default"] as const) {
    const r = stage(ROUND_2(), profile);
    assert.equal(r.status, "fail");
    assert.equal(r.threshold.layoutCorrelationMedianMin, 0.65);
    assert.equal(r.threshold.stageClearsPer30sMax, 2.2);
    assert.equal(r.metrics.stageProfile, undefined, "the default report shape is unchanged");
  }
  assert.equal(stage(ROUND_1()).status, "pass");
  assert.equal(stage(ROUND_1(), "kinetic-launch").status, "pass", "the profile does not turn away a film that is one steady stage");
  assert.deepEqual(THRESHOLDS.persistenceProfiles.default, { medianMin: THRESHOLDS.persistence.medianMin, clearsPer30sMax: THRESHOLDS.persistence.clearsPer30sMax });
});

test("kinetic-launch: explainer references stay where they were calibrated under the default window", () => {
  // A 0.85 / 1.7 per 30 s passes, B 0.69 / 2.6 fails on clears, RAG 0.50 / 5.5 fails (recorded in docs/REVIEW.md Calibration).
  assert.equal(stage(inputs(0.85, 1, 18)).status, "pass");
  assert.equal(stage(inputs(0.69, 3, 35)).status, "fail");
  assert.equal(stage(inputs(0.5, 5, 27)).status, "fail");
});

test("kinetic-launch: the profile is not a blanket loosening", () => {
  // The same 0.30 floor and 4.0 ceiling still fail a stage that is cleared like RAG, a layout with nothing in common, and a film that drops its elements.
  assert.equal(stage(inputs(0.5, 5, 27), "kinetic-launch").status, "fail", "RAG's 5.5 clears per 30 s");
  assert.equal(stage(inputs(0.207, 6, 43), "kinetic-launch").status, "fail", "the round 2 cut-between-panels draft d2 (0.207 / 4.2)");
  assert.equal(stage(inputs(0.344, 6, 50, { film: film(1, 3) }), "kinetic-launch").status, "fail", "boundary carry keeps its 60% floor");
  assert.equal(stage(inputs(0.299, 0, 50), "kinetic-launch").status, "fail");
  assert.equal(stage(inputs(0.3, 7, 50), "kinetic-launch").status, "fail", "7 clears in 50 s is 4.2 per 30 s");
  assert.equal(stage(inputs(0.3, 6, 50), "kinetic-launch").status, "pass");
});

test("kinetic-launch: only criterion 1 changes, overlap and pacing keep their gates", () => {
  const hardCuts = inputs(0.344, 6, 50, { film: film(3, 3) });
  hardCuts.render.hardCutTimes = Array.from({ length: 27 }, (_, i) => 1 + i);
  const plain = evaluateCriteria(hardCuts);
  const launch = evaluateCriteria({ ...hardCuts, stageProfile: "kinetic-launch" });
  assert.equal(launch.find((c) => c.key === "pacing")!.status, "fail");
  for (const c of plain.filter((c) => c.key !== "persistent-stage")) assert.deepEqual(launch.find((l) => l.key === c.key), c, c.key);
});

test("kinetic-launch: a film or its design declares it, and design build copies it into the film", () => {
  assert.equal(filmBaseSchema.shape.stageProfile.safeParse("kinetic-launch").success, true);
  assert.equal(filmBaseSchema.shape.stageProfile.safeParse("explainer").success, false);
  assert.equal(filmBaseSchema.shape.stageProfile.safeParse(undefined).success, true);
  const pkg = path.join(TEST_VIDEOS_DIR, "speculative-decoding-designed");
  const raw = JSON.parse(fs.readFileSync(path.join(pkg, "design/design.json"), "utf8"));
  const declared = designSpecSchema.safeParse({ ...raw, stageProfile: "kinetic-launch" });
  assert.equal(declared.success, true, declared.success ? "" : declared.error.message);
  assert.equal(designSpecSchema.safeParse({ ...raw, stageProfile: "explainer" }).success, false);
  const base = parseFilm(JSON.parse(fs.readFileSync(path.join(pkg, "design/base-film.json"), "utf8")));
  const words: TimedWord[] = JSON.parse(fs.readFileSync(path.join(pkg, "voiceover_words.json"), "utf8")).words;
  const launch = compileDesign(base, declared.data as LegacyDesignSpec, words, "agent");
  assert.deepEqual(launch.errors, []);
  assert.equal(launch.film?.stageProfile, "kinetic-launch");
  const explainer = compileDesign(base, designSpecSchema.parse(raw) as LegacyDesignSpec, words, "agent");
  assert.deepEqual(explainer.errors, []);
  assert.equal(explainer.film?.stageProfile, undefined);
});

// Wraps the criteria of one evaluation in a review report, as reviewVideo does.
function report(i: ReviewInputs): ReviewReport {
  const criteria = evaluateCriteria(i);
  const gateFailures = criteria.filter((c) => c.gate && c.status === "fail").map((c) => c.key);
  return {
    schema: "aideos.review/1", format: "long", subject: "bolo", createdAt: "2026-12-13T00:00:00.000Z", video: i.video,
    sources: { film: null, words: null, narrationTextOnly: false }, criteria, gateFailures, softFailures: [], passed: gateFailures.length === 0,
    meanScore: null, recommendations: [], outDir: null,
  };
}

test("kinetic-launch: the printed review names the stage profile that scored the film", () => {
  assert.match(formatReview(report(ROUND_2())), /^ {2}stage profile: default$/m);
  assert.match(formatReview(report({ ...ROUND_2(), stageProfile: "kinetic-launch" })), /^ {2}stage profile: kinetic-launch$/m);
  const flat = inputs(0, 0, 50);
  flat.render.persistence = null;
  assert.equal(stage(flat, "kinetic-launch").status, "skipped");
  assert.match(formatReview(report({ ...flat, stageProfile: "kinetic-launch" })), /^ {2}stage profile: not scored$/m, "a window that scored nothing is never named");
});
