/**
 * File Description: Exhaustive unit and invariant test suite for the Agent Director compilation engine.
 * Validates that long scripts (67+ beats across >12 sections) compile into a film that passes the cinematic invariants
 * of src/dl/schema.ts (the compiler returns parseFilm) and keeps the rules the schema does not check: one cut per chapter,
 * audio sync, and chapters and nodes filled to their caps.
 * Inputs and outputs: screenplay samples and film compiler -> invariant test assertions.
 * Used by: npm test.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { compileFilmFromScreenplayAsync } from "./design";
import type { SegmentAudioInfo } from "../audio";

test("Agent Director: compiles 67-beat script across 16 sections without invariant violations", async () => {
  // Generate a realistic 67-beat script spanning 16 sections (13*4 + 3*5 = 67)
  const numSections = 16;
  const beatsPerSection = [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5, 5];
  const sectionTitles = [
    "Introduction to Distributed State",
    "Consensus Fundamentals",
    "Paxos vs Raft Comparison",
    "Leader Election Mechanism",
    "Log Replication Cycle",
    "Commit Index Progression",
    "Network Partition Scenarios",
    "Split Brain Prevention",
    "Joint Consensus Reconfiguration",
    "Snapshotting Large State",
    "Log Compaction Strategies",
    "Client Request Handling",
    "Read-Index Optimization",
    "Lease Read Guarantees",
    "Failure Recovery Protocol",
    "Conclusion and Best Practices",
  ];

  const scriptParts: string[] = [];
  let beatCount = 0;

  for (let s = 0; s < numSections; s++) {
    const sTitle = sectionTitles[s];
    const sId = `section-${s + 1}`;
    scriptParts.push(`## [${sId}] ${sTitle}`);
    const bCount = beatsPerSection[s];

    for (let b = 0; b < bCount; b++) {
      beatCount++;
      const isParallel = b % 2 === 0;
      const isScaling = b % 3 === 0;
      const isMatrix = b % 5 === 0;

      const visual =
        b === 0
          ? `[VISUAL: b-roll of glowing server racks]`
          : isParallel
            ? `[VISUAL: batch of parallel tokens entering cluster]`
            : `[VISUAL: network node graph]`;

      const onscreen = `[ON SCREEN: Key Insight ${beatCount}: Distributed Coordination]`;
      const narration = isParallel
        ? `[NARRATION: In step ${beatCount}, all five replicas execute the transaction in parallel across the cluster with seventy percent throughput.]`
        : isScaling
          ? `[NARRATION: Throughput scales linearly as we add sixty nodes to the processing cluster.]`
          : isMatrix
            ? `[NARRATION: The state transition matrix maps incoming logs to memory positions.]`
            : `[NARRATION: Next, the leader heartbeat confirms active quorum membership across the nodes.]`;

      scriptParts.push(visual);
      scriptParts.push(onscreen);
      scriptParts.push(narration);
      scriptParts.push("");
    }
  }

  const scriptText = scriptParts.join("\n");

  // Mock narration audio info and durations
  const shotDurations: number[] = [];
  const narration: SegmentAudioInfo[] = [];

  for (let i = 0; i < 67; i++) {
    const dur = 3.5 + (i % 4) * 1.5; // durations between 3.5s and 8.0s
    shotDurations.push(dur);
    narration.push({
      text: `Narration beat ${i + 1}`,
      duration: dur,
      startOffset: shotDurations.slice(0, i).reduce((a, b) => a + b, 0),
      words: [],
      utterances: [],
    });
  }

  assert.equal(shotDurations.length, 67, "Precondition: exactly 67 shots");

  const result = await compileFilmFromScreenplayAsync(scriptText, narration, shotDurations, {
    title: "Distributed Consensus Deep Dive",
    slug: "distributed-consensus",
    fps: 30,
  });

  const { film } = result;

  // The compiler returns parseFilm(...), so the schema's own rules (chapter, node and edge limits, the first cut, device
  // rotation, the device hold and the 90 s spine and beat limits) already hold here; these are the rules it does not check.

  // 1. Invariant: Chapter cuts alignment
  const cutShots = film.shots.filter((s) => s.move === "cut");
  assert.equal(
    cutShots.length,
    film.chapters.length,
    `Number of cut shots (${cutShots.length}) must equal number of chapters (${film.chapters.length})`,
  );

  // 2. Invariant: Audio Sync. DIRECTOR_GUIDE.md's directing discipline asserts this in prose
  // ("Every shot duration locks to the measured narration audio timing, +-50ms") but nothing in
  // this suite checked it: every other invariant here is about the film's own shape, not about
  // it staying locked to the narration spine that was actually measured and handed in.
  film.shots.forEach((shot, idx) => {
    assert.ok(
      Math.abs(shot.dur - shotDurations[idx]) <= 0.05,
      `Shot ${idx} (${shot.id}): dur ${shot.dur}s drifted from the measured narration ` +
        `duration ${shotDurations[idx]}s by more than the 50ms audio-sync budget`,
    );
  });
});

test("Agent Director: handles boundary case of 1 section (satisfying min 2 nodes schema invariant)", async () => {
  const scriptText = `
## [intro] Single Concept Video
[VISUAL: overview diagram]
[ON SCREEN: Single Focus]
[NARRATION: Everything revolves around this one fundamental insight.]
[ON SCREEN: Deep Dive]
[NARRATION: We explore the mechanics in full detail.]
`;
  const durations = [5.5, 6.0];
  const narration: SegmentAudioInfo[] = durations.map((dur, i) => ({
    text: `Narration beat ${i + 1}`,
    duration: dur,
    words: [],
    utterances: [],
    startOffset: durations.slice(0, i).reduce((a, b) => a + b, 0),
  }));

  const { film } = await compileFilmFromScreenplayAsync(scriptText, narration, durations, {
    title: "Single Focus Film",
    slug: "single-focus",
  });

  assert.equal(film.chapters.length, 1);
});

test("Agent Director: handles boundary case of 32 sections (capping nodes to 24 and chapters to 12)", async () => {
  const lines: string[] = [];
  const durations: number[] = [];
  const narration: SegmentAudioInfo[] = [];

  for (let s = 1; s <= 32; s++) {
    lines.push(`## [sec-${s}] Section Title ${s}`);
    lines.push(`[ON SCREEN: Section Point ${s}]`);
    lines.push(`[NARRATION: Narration for section number ${s} in this long sequence.]`);
    const dur = 4.0;
    durations.push(dur);
    narration.push({
      text: `Narration for section ${s}`,
      duration: dur,
      words: [],
      utterances: [],
      startOffset: (s - 1) * 4.0,
    });
  }

  const { film } = await compileFilmFromScreenplayAsync(lines.join("\n"), narration, durations, {
    title: "Large Scale Multi-Section Film",
    slug: "large-scale",
  });

  // The schema bounds these from above; the capping itself must fill both to the cap, not collapse below it.
  assert.equal(film.chapters.length, 12);
  assert.equal(film.canvas.nodes.length, 24);
});
