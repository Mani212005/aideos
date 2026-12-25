/**
 * File Description: Tests for the design compile path's shot-visual selection and device authoring.
 * Verifies schema-valid block authoring for every shot visual, standard blocks for concrete
 * visuals with no footage, footage precedence, narration locking, and honest data grounding.
 * Inputs and outputs: screenplay beats and device callers -> design compilation test assertions.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { blockSchema, shotSchema } from "../../src/dl/schema";
import {
  buildBlocksForShotVisual,
  compileFilmFromScreenplayAsync,
  flattenScreenplay,
} from "./design";
import { parseClaudeScript } from "../scriptIntake";
import { SHOT_VISUALS, type ShotVisual } from "../shotVisualHeuristic";
import type { SegmentAudioInfo } from "../audio";

const SCRIPT = `## 0:00 - 0:20 - The Opening (opening)

[VISUAL] A rat exploring a spatial maze diagram with labelled chambers.
[ON SCREEN] Maze Runner
[NARRATION] This is the first thing the narrator says out loud.

[ON SCREEN] Seventy billion parameters
[NARRATION] To produce a single token the model reads seventy billion parameters out of memory.

## 0:20 - 0:44 - The Middle (middle)

[ON SCREEN] Throughput curve
[NARRATION] Throughput scales linearly with draft length and loss curves flatten.
`;

/** Builds a narration spine matching the screenplay beat count. */
function spine(durations: number[]): { segments: SegmentAudioInfo[]; shotDurations: number[] } {
  const segments: SegmentAudioInfo[] = [];
  let cursor = 0;
  durations.forEach((duration, i) => {
    segments.push({ text: `segment ${i}`, duration, startOffset: cursor, words: [], utterances: [] });
    cursor += duration + (i < durations.length - 1 ? 0.2 : 0);
  });
  const shotDurations = segments.map((seg, i) => {
    const next = segments[i + 1];
    return (next ? next.startOffset : cursor) - seg.startOffset;
  });
  return { segments, shotDurations };
}

test("DesignVisuals: buildBlocksForShotVisual draws a chart only from authored data, never a stand-in", () => {
  const narration = "Throughput scales with seventy billion parameters.";
  for (const visual of SHOT_VISUALS) {
    const blocks = buildBlocksForShotVisual(visual, narration, ["Headline", "Support line"]);
    assert.ok(blocks.length > 0, `${visual} must produce blocks`);
    for (const block of blocks) assert.doesNotThrow(() => blockSchema.parse(block), `${visual} block failed schema`);
    if (visual !== "StatCounter") {
      assert.ok(!blocks.some((b) => b.c === visual), `${visual} must not be drawn without authored data`);
    }
  }
  const authored = blockSchema.parse({ c: "Plot", points: [[0, 0.1], [1, 0.9]], xLabel: "Parameters", yLabel: "Throughput" });
  assert.deepEqual(buildBlocksForShotVisual("Plot", narration, ["Headline"], authored).map((b) => b.c), ["TextReveal", "Plot"]);
});

test("DesignVisuals: async compile produces a schema-valid film locked to the narration spine", async () => {
  const { segments, shotDurations } = spine([6, 8, 7]);
  const result = await compileFilmFromScreenplayAsync(
    SCRIPT,
    segments,
    shotDurations,
    { title: "Probe Visual Film", maxFootageShots: 0 },
  );
  assert.equal(result.film.shots.length, shotDurations.length);
  result.film.shots.forEach((shot, i) => {
    assert.doesNotThrow(() => shotSchema.parse(shot), `shot ${shot.id} failed schema`);
    assert.ok(Math.abs(shot.dur - shotDurations[i]) < 0.001, `shot ${i} drifted`);
  });
  const beats = flattenScreenplay(parseClaudeScript(SCRIPT));
  result.film.shots.forEach((shot, i) => {
    assert.equal(shot.scriptText, beats[i].narration);
  });
  assert.equal(result.shotVisuals.size, 3);
});

test("DesignVisuals: async compile renders a concrete no-footage visual with standard blocks", async () => {
  const { segments, shotDurations } = spine([6, 8, 7]);
  const result = await compileFilmFromScreenplayAsync(
    SCRIPT,
    segments,
    shotDurations,
    { title: "Probe Visual Film", maxFootageShots: 0 },
  );
  const firstShot = result.film.shots[0];
  assert.equal(firstShot.metaphor, undefined, "no half-wired custom SVG metaphor");
  assert.deepEqual(
    firstShot.blocks.map((b) => b.c),
    ["TextReveal"],
    "a rat visual with no footage must still render its on-screen copy",
  );
});

test("DesignVisuals: async compile authors Plot blocks when the narration supports Plot", async () => {
  const prompts: string[] = [];
  const deviceCaller = async (prompt: string) => {
    prompts.push(prompt);
    return JSON.stringify({
      "beat-03": { Plot: { points: [[0, 0.1], [0.5, 0.5], [1, 0.9]], xLabel: "Draft length", yLabel: "Throughput" } },
    });
  };
  const { segments, shotDurations } = spine([6, 8, 7]);
  const result = await compileFilmFromScreenplayAsync(
    SCRIPT,
    segments,
    shotDurations,
    { title: "Probe Visual Film", maxFootageShots: 0, deviceCaller },
  );
  const withPlot = result.film.shots.filter((s) => s.blocks.some((b) => b.c === "Plot"));
  assert.ok(withPlot.length > 0, "heuristic Plot choice must author Plot blocks");
  assert.equal(prompts.length, 1, "chart data is authored in one request per film");
  const plot = withPlot[0].blocks.find((b) => b.c === "Plot") as { xLabel?: string };
  assert.equal(plot.xLabel, "Draft length", "the authored data is what is drawn");
  assert.equal(result.deviceReports.get("beat-03")?.state, "authored");
});

test("DesignVisuals: async compile keeps visual directions off screen copy", async () => {
  const { segments, shotDurations } = spine([6, 8, 7]);
  const result = await compileFilmFromScreenplayAsync(
    SCRIPT,
    segments,
    shotDurations,
    { title: "Probe Visual Film", maxFootageShots: 0 },
  );
  const rendered = result.film.shots.flatMap((s) =>
    s.blocks.flatMap((b) => ("text" in b && typeof b.text === "string" ? [b.text] : [])),
  );
  for (const text of rendered) {
    assert.ok(!text.toLowerCase().includes("rat exploring"), `direction leaked: ${text}`);
  }
});

test("DesignVisuals: async compile refuses a mismatched narration spine", async () => {
  const { segments, shotDurations } = spine([6, 8]);
  await assert.rejects(
    () => compileFilmFromScreenplayAsync(SCRIPT, segments, shotDurations, { title: "Probe" }),
    /narration beat/,
  );
});

function footageScript(middleBeat: string): string {
  return `## 0:00 - The Rat
[VISUAL] A grey cartoon rat sniffing a wedge of cheese
[NARRATION] Think of a language model like a curious rat.

## 0:05 - Middle
${middleBeat}

## 0:10 - Tokens
[VISUAL] The sentence splits into token chips, one per token
[NARRATION] It reads text as a strip of tokens.
`;
}

test("DesignVisuals: async compile keeps footage beats around a StatCounter or Text beat schema-valid", async () => {
  const { segments, shotDurations } = spine([4, 4, 4]);
  const cases = [
    {
      name: "no-copy",
      middle: `[VISUAL] A big counter climbs to 70 billion\n[NARRATION] This one has seventy billion parameters.`,
      checkMiddle: (kinds: string[]) => assert.deepEqual(kinds, [], "no-copy beat stays empty"),
    },
    {
      name: "StatCounter",
      middle: `[VISUAL] A big counter climbs to 70 billion\n[ON SCREEN] 70B parameters\n[NARRATION] This one has seventy billion parameters.`,
      checkMiddle: (kinds: string[]) => assert.ok(kinds.includes("StatCounter"), `expected StatCounter on beat 2, got ${kinds.join(", ")}`),
    },
    {
      name: "Text",
      middle: `[VISUAL] A clean framing diagram\n[ON SCREEN] Clear framing\n[NARRATION] A calm explanation keeps the whole picture readable.`,
      checkMiddle: (kinds: string[]) => assert.deepEqual(kinds, ["TextReveal"], `expected TextReveal on beat 2, got ${kinds.join(", ")}`),
    },
  ];
  for (const c of cases) {
    const result = await compileFilmFromScreenplayAsync(
      footageScript(c.middle),
      segments,
      shotDurations,
      { title: "Footage Probe", maxFootageShots: 2 },
    );
    for (const shot of result.film.shots) {
      assert.doesNotThrow(() => shotSchema.parse(shot), `${c.name}: shot ${shot.id} failed schema`);
    }
    const firsts = result.film.shots.map((s) => s.blocks[0]?.c);
    assert.equal(firsts[0], "AnalogyInset", `${c.name}: beat 1 must be footage`);
    c.checkMiddle(result.film.shots[1].blocks.map((b) => b.c));
    assert.equal(firsts[2], "AnalogyInset", `${c.name}: beat 3 must be footage`);
  }
});

test("DesignVisuals: a device the narration does not carry falls back to the on-screen copy", () => {
  const cases: Array<[ShotVisual, string]> = [
    ["StatCounter", "It launched in 1977 and never came back."],
    ["TokenStrip", "The core principle is fault tolerance."],
    ["Plot", "The core principle is fault tolerance."],
    ["MatrixGrid", "The core principle is fault tolerance."],
    ["Distribution", "The core principle is fault tolerance."],
    ["LayerStack", "The core principle is fault tolerance."],
    ["ScaleBar", "The core principle is fault tolerance."],
  ];
  for (const [visual, narration] of cases) {
    assert.deepEqual(
      buildBlocksForShotVisual(visual, narration, ["Latency"]).map((b) => b.c),
      ["TextReveal"],
      `${visual} must not invent data for "${narration}"`,
    );
  }
});

test("DesignVisuals: a StatCounter shows exactly the narrated number, never another", async () => {
  const script = `## 0:00 - Speed (speed)

[ON SCREEN] Latency
[NARRATION] The new cache cuts latency by 40% on every request we measured.

[ON SCREEN] Launch
[NARRATION] It launched in 1977 and it has never once come back home.
`;
  const { segments, shotDurations } = spine([6, 6]);
  const result = await compileFilmFromScreenplayAsync(script, segments, shotDurations, { title: "Latency", maxFootageShots: 0 });
  const counter = result.film.shots[0].blocks.find((b) => b.c === "StatCounter") as { to: number; suffix?: string; label: string } | undefined;
  assert.ok(counter, "a readable percentage becomes a counter");
  assert.equal(counter.to, 40);
  assert.equal(counter.suffix, "%");
  assert.equal(counter.label, "Cuts latency");
  const kinds = result.film.shots[1].blocks.map((b) => b.c);
  assert.ok(!kinds.includes("StatCounter"), `a bare year is not a statistic, got ${kinds.join(", ")}`);
});

test("DesignVisuals: a beat with no on-screen copy never carries a lone device", async () => {
  const script = `## 0:00 - Depth (depth)

[ON SCREEN] Deep networks
[NARRATION] This is where the story of depth begins for us.

[NARRATION] Every one of those layers refines what the previous stack of layers produced.
`;
  const { segments, shotDurations } = spine([6, 8]);
  const result = await compileFilmFromScreenplayAsync(script, segments, shotDurations, { title: "Depth", maxFootageShots: 0 });
  const bare = result.film.shots[1];
  assert.ok(!bare.blocks.some((b) => b.c === "LayerStack"), "a device needs a headline to sit under");
  assert.notEqual(bare.stage, "anchor");
  assert.deepEqual(buildBlocksForShotVisual("LayerStack", "Every one of those layers.", []), []);
});

test("DesignVisuals: shot visuals are only recorded for beats that could take a device", async () => {
  const script = `## 0:00 - Mixed (mixed)

[VISUAL] B-roll: a drop of water falling in near darkness.
[ON SCREEN] Water
[NARRATION] A single drop of water falls through the dark.

[ON SCREEN] Short beat
[NARRATION] Brief.

[NARRATION] No on-screen copy sits over this longer beat of narration at all.

[ON SCREEN] Eligible
[NARRATION] This beat has copy and a duration a device could hold.
`;
  const { segments, shotDurations } = spine([5, 2, 6, 6]);
  const result = await compileFilmFromScreenplayAsync(script, segments, shotDurations, { title: "Mixed", maxFootageShots: 1 });
  assert.equal(result.film.shots[0].needsFootage, true, "precondition: beat 1 is footage");
  assert.deepEqual([...result.shotVisuals.keys()], ["beat-04"]);
});
