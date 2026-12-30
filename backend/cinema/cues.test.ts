/**
 * File Description: Unit tests for aideos.cinema/1 schema validation, cue-bound timeline resolution, half-open cut invariants, and BPM pause quantization.
 * Inputs and outputs: Fixture manifests and synthetic narration PCM -> assertions on frame boundaries, retiming shifts, and sample-domain alignment.
 * Used by: bun run test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../paths";
import type { TimedWord } from "../pcm";
import { newUnresolvedShotEndCues, resolveCinemaTimeline, resolveFrameContext, shiftWordTimings, shotAtFrame } from "./cues";
import { quantizeNarrationPauses } from "./rhythm";
import { loadCinemaManifest, loadTimedWords } from "./runner";
import { cinemaManifestSchema, parseCinemaManifest } from "./schema";
import { schemaText } from "../schemaText";
import { saveCinemaManifestAtomic } from "../beatTiming/cinema";

const FIXTURE_DIR = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap");

// Loads the committed cartridge-swap fixture manifest and word timings.
function loadCartridgeFixture() {
  return {
    manifest: loadCinemaManifest(path.join(FIXTURE_DIR, "manifest.json")),
    words: loadTimedWords(path.join(FIXTURE_DIR, "words.json")),
  };
}

test("resolves half-open shot intervals cleanly with zero gaps or cross-cut bleed", () => {
  const { manifest, words } = loadCartridgeFixture();
  const tl = resolveCinemaTimeline(manifest, words);

  assert.equal(tl.shots.length, 5);
  assert.equal(tl.edits.length, 4);
  assert.equal(tl.shots[0].startFrame, 0);
  assert.equal(tl.shots[tl.shots.length - 1].endFrame, tl.frameCount);

  for (let i = 1; i < tl.shots.length; i++) {
    const prev = tl.shots[i - 1];
    const curr = tl.shots[i];
    assert.equal(prev.endFrame, curr.startFrame, `cut ${i} must tile half-open intervals`);
    assert.equal(shotAtFrame(tl, curr.startFrame - 1).id, prev.id, "frame N-1 belongs solely to outgoing shot");
    assert.equal(shotAtFrame(tl, curr.startFrame).id, curr.id, "frame N belongs solely to incoming shot");

    const prevCtx = resolveFrameContext(tl, curr.startFrame - 1);
    const currCtx = resolveFrameContext(tl, curr.startFrame);
    assert.equal(prevCtx.shot.id, prev.id);
    assert.equal(currCtx.shot.id, curr.id);
    assert.equal(currCtx.shotLocalFrame, 0);
    assert.equal(currCtx.shotLocalSec, 0);
  }
});

test("shifting the word 'swap' by +0.50 s moves cut, contacts, caption, and latch SFX by exactly +15 frames", () => {
  const { manifest, words } = loadCartridgeFixture();
  const base = resolveCinemaTimeline(manifest, words);
  const shiftedWords = shiftWordTimings(words, "swap", 0.5);
  const shifted = resolveCinemaTimeline(manifest, shiftedWords);

  const baseSwapShot = base.shots.find((s) => s.id === "cartridge-swap")!;
  const shiftedSwapShot = shifted.shots.find((s) => s.id === "cartridge-swap")!;
  assert.equal(shiftedSwapShot.startFrame - baseSwapShot.startFrame, 15);

  const baseSeat = base.contacts.find((c) => c.id === "swap-seat")!;
  const shiftedSeat = shifted.contacts.find((c) => c.id === "swap-seat")!;
  assert.equal(shiftedSeat.frame - baseSeat.frame, 15);

  const baseLatch = base.audioCues.find((a) => a.id === "sfx-swap-latch")!;
  const shiftedLatch = shifted.audioCues.find((a) => a.id === "sfx-swap-latch")!;
  assert.equal(shiftedLatch.frame - baseLatch.frame, 15);
  assert.ok(Math.abs(shiftedLatch.timeSec - baseLatch.timeSec - 0.5) < 1e-6);

  const baseCap = base.captions.find((c) => c.id === "c5")!;
  const shiftedCap = shifted.captions.find((c) => c.id === "c5")!;
  assert.equal(shiftedCap.startFrame - baseCap.startFrame, 15);
});

test("BPM rhythm quantizer snaps inter-clause pauses onto the eighth-note grid without stretching speech", () => {
  const sampleRate = 48000;
  const words: TimedWord[] = [
    { word: "first", punctuated_word: "First", start: 0.1, end: 0.45 },
    { word: "clause", punctuated_word: "clause.", start: 0.48, end: 0.92 },
    { word: "second", punctuated_word: "Second", start: 1.5, end: 1.85 },
    { word: "line", punctuated_word: "line.", start: 1.88, end: 2.24 },
  ];
  const pcm = new Float32Array(Math.round(3.0 * sampleRate));
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / sampleRate);
  }

  const res = quantizeNarrationPauses(pcm, sampleRate, words, { bpm: 128, subdivision: 2, fps: 30 });
  assert.equal(res.clauses.length, 2);
  assert.equal(res.words.length, 4);

  // Speech duration inside each clause must remain identical (zero time-stretching).
  const c0SrcSpan = words[1].end - words[0].start;
  const c0OutSpan = res.words[1].end - res.words[0].start;
  assert.ok(Math.abs(c0OutSpan - c0SrcSpan) < 0.001, "clause 0 duration must not stretch");

  const c1SrcSpan = words[3].end - words[2].start;
  const c1OutSpan = res.words[3].end - res.words[2].start;
  assert.ok(Math.abs(c1OutSpan - c1SrcSpan) < 0.001, "clause 1 duration must not stretch");

  // Second clause start must land cleanly on the 128 BPM eighth-note grid.
  const gridStep = 60 / 128 / 2;
  const gridIndex = Math.round(res.clauses[1].placedStartSec / gridStep);
  assert.ok(Math.abs(res.clauses[1].placedStartSec - gridIndex * gridStep) < 0.001);
});

test("rejects duplicate shot IDs and unknown word cues cleanly", () => {
  const { manifest, words } = loadCartridgeFixture();
  assert.throws(
    () =>
      parseCinemaManifest({
        ...manifest,
        shots: [manifest.shots[0], { ...manifest.shots[0] }],
      }),
    /Duplicate shot id/,
  );

  const badManifest = parseCinemaManifest({
    ...manifest,
    audioCues: [
      {
        id: "missing-word-cue",
        cue: { kind: "word", word: "nonexistenttoken", occurrence: 1, anchor: "start", offsetSec: 0 },
        kind: "foley",
        role: "click",
        gain: 1,
        pan: 0,
      },
    ],
  });
  assert.throws(() => resolveCinemaTimeline(badManifest, words), /not found in word timings/);
});

test("legacy unread Cinema fields (autoCutSwish, cameraIntent, subject) are stripped on parse and absent from active schema while claims stays checked", () => {
  const { manifest, words } = loadCartridgeFixture();
  const briefSchema = schemaText(cinemaManifestSchema);
  for (const field of ["autoCutSwish", "cameraIntent", "subject"]) {
    assert.doesNotMatch(briefSchema, new RegExp(`\\b${field}\\b`), `${field} must not be advertised in active Cinema schema`);
  }
  assert.match(briefSchema, /\bclaims\b/, "claims remains in active schema for long/reel fact verification");

  const legacyRaw = {
    ...manifest,
    shots: manifest.shots.map((shot) => ({ ...shot, cameraIntent: "macro", subject: "legacy-prop" })),
    score: { ...manifest.score, autoCutSwish: false },
  };
  const parsed = parseCinemaManifest(legacyRaw);
  assert.equal("autoCutSwish" in parsed.score, false);
  for (const shot of parsed.shots) {
    assert.equal("cameraIntent" in shot, false);
    assert.equal("subject" in shot, false);
  }
  assert.deepEqual(parsed.claims, manifest.claims);
  assert.deepEqual(resolveCinemaTimeline(parsed, words), resolveCinemaTimeline(manifest, words));
});

test("already-saved unresolved shot endCue keeps today's timing with a plain notice, while new writes refuse it", () => {
  const broken = parseCinemaManifest({
    schema: "aideos.cinema/1",
    id: "probe",
    title: "Probe",
    scene: "cartridge-swap",
    shots: [
      { id: "a", ground: "ink", startCue: { kind: "time", sec: 0 }, endCue: { kind: "shotEnd", shotId: "missing" } },
      { id: "b", ground: "cream", startCue: { kind: "time", sec: 2 }, endCue: { kind: "time", sec: 4 } },
    ],
  });

  // Already-saved film: keeps today's [0, 60), [60, 120) timing with a plain notice naming shot and cue.
  const notices: string[] = [];
  const tl = resolveCinemaTimeline(broken, [], { onNotice: (n) => notices.push(n) });
  assert.deepEqual(
    tl.shots.map((s) => [s.startFrame, s.endFrame]),
    [[0, 60], [60, 120]],
  );
  assert.equal(notices.length, 1);
  assert.match(notices[0], /Shot "a".*shotEnd "missing"/);

  // Strict check and new writes refuse it naming both the shot and the cue.
  assert.throws(
    () => resolveCinemaTimeline(broken, [], { strictEndCues: true }),
    /Could not resolve endCue \(shotEnd "missing"\) for shot "a"/,
  );
  assert.deepEqual(newUnresolvedShotEndCues(broken, null), [
    'Could not resolve endCue (shotEnd "missing") for shot "a" (missing or circular shot reference).',
  ]);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-cinema-endcue-"));
  const manifestPath = path.join(tmpDir, "manifest.json");
  try {
    // Writing a brand new manifest with an unresolved endCue is refused.
    assert.throws(
      () => saveCinemaManifestAtomic(manifestPath, broken),
      /Could not resolve endCue \(shotEnd "missing"\) for shot "a"/,
    );

    // An already-saved manifest on disk carrying that unresolved endCue remains savable when editing another shot.
    fs.writeFileSync(manifestPath, JSON.stringify(broken, null, 2));
    const editedOtherShot = parseCinemaManifest({ ...broken, title: "Updated Probe" });
    assert.doesNotThrow(() => saveCinemaManifestAtomic(manifestPath, editedOtherShot));

    // Introducing a second new unresolved endCue on another shot is still refused.
    const addedBadEnd = parseCinemaManifest({
      ...broken,
      shots: [
        broken.shots[0],
        { ...broken.shots[1], endCue: { kind: "shotEnd", shotId: "ghost" } },
      ],
    });
    assert.throws(
      () => saveCinemaManifestAtomic(manifestPath, addedBadEnd),
      /Could not resolve endCue \(shotEnd "ghost"\) for shot "b"/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
