/**
 * File Description: Tests for the deterministic primitive and shot-visual selection heuristics
 * and narration quantity extraction.
 * Inputs and outputs: screenplay beat fixtures -> heuristic selection and block-building assertions.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  ANIMATED_PRIMITIVES,
  heuristicPrimitiveSelection,
  heuristicShotVisualSelection,
  type PrimitiveSelectionState,
} from "./shotVisualHeuristic";
import { readQuantity } from "./shotVisualCues";
import { buildBlocksForPrimitive, buildFilmPartsFromScript } from "./scriptIntake";
import { shotSchema } from "../src/dl/schema";

test("PrimitiveHeuristic: maps all 7 primitives deterministically", () => {
  const statState: PrimitiveSelectionState = {
    narration: "Our throughput jumped by 4.5x with 99.9% uptime across all clusters.",
    onscreen: ["4.5x Throughput Gain"],
  };
  assert.equal(heuristicPrimitiveSelection(statState), "StatCounter");

  const codeState: PrimitiveSelectionState = {
    visual: "Terminal prompt executing bash command",
    narration: "Run git checkout -b feature to start your new branch.",
    onscreen: ["`git checkout -b feature`"],
  };
  assert.equal(heuristicPrimitiveSelection(codeState), "CodeBlock");

  const progressState: PrimitiveSelectionState = {
    visual: "Progress indicator filling across the frame",
    narration: "Step 3 of 5 is now complete, validating the intermediate checksums.",
    onscreen: ["Step 3 of 5: Validation"],
  };
  assert.equal(heuristicPrimitiveSelection(progressState), "ProgressBar");

  const dividerState: PrimitiveSelectionState = {
    visual: "A thin hairline rule separating the two major phases",
    narration: "With the intake phase complete, we cross into the synthesis pipeline.",
    onscreen: ["Phase Shift"],
  };
  assert.equal(heuristicPrimitiveSelection(dividerState), "Divider");

  const iconState: PrimitiveSelectionState = {
    visual: "A compact status pill with an icon badge",
    onscreen: ["Status: Verified"],
  };
  assert.equal(heuristicPrimitiveSelection(iconState), "IconLabel");

  const cardState: PrimitiveSelectionState = {
    visual: "A glassmorphic container card grouping configuration flags",
    onscreen: ["Config Overview", "Timeout: 400ms", "Retries: 3"],
  };
  assert.equal(heuristicPrimitiveSelection(cardState), "Card");

  const textState: PrimitiveSelectionState = {
    narration: "The core principle of distributed consensus is fault tolerance.",
    onscreen: ["Distributed Consensus"],
  };
  assert.equal(heuristicPrimitiveSelection(textState), "TextReveal");
});

test("PrimitiveHeuristic: buildBlocksForPrimitive builds valid blocks for all 7 primitives", () => {
  const group = {
    onscreen: ["Headline", "Secondary details", "Run `npm test` now"],
    visual: "Visual prompt text",
    narration: "Spoken text with 50% gain and 5x multiplier.",
  };

  for (const prim of ANIMATED_PRIMITIVES) {
    const blocks = buildBlocksForPrimitive(prim, group, "Fallback Title");
    assert.ok(blocks.length > 0, `Primitive ${prim} must generate at least one block`);
    assert.ok(
      blocks.some((b) => b.c === prim),
      `Blocks for ${prim} must contain a block with c = "${prim}"`,
    );
  }
});

test("PrimitiveHeuristic: buildFilmPartsFromScript uses deterministic heuristic and conforms to schema", () => {
  const script = `## 0:00-0:10 - Hook
[VISUAL]
A numerical counter showing rapid gain.
[NARRATION]
Throughput increased by 10x in tests.
[ON SCREEN]
10x Speedup
`;

  const parts = buildFilmPartsFromScript(script, 10, { usePrimitives: true });
  assert.equal(parts.shots.length, 1);
  const shot = parts.shots[0];

  assert.doesNotThrow(() => shotSchema.parse(shot), "Shot must conform to shotSchema");
  assert.ok(shot.blocks.some((b) => b.c === "StatCounter"));
});

test("PrimitiveHeuristic: buildBlocksForPrimitive never invents a counter, snippet or bar the beat does not carry", () => {
  const bare = { onscreen: ["Just words"], narration: "Nothing quantitative is said here." };
  for (const prim of ["StatCounter", "CodeBlock", "ProgressBar"] as const) {
    const blocks = buildBlocksForPrimitive(prim, bare, "Title");
    assert.ok(blocks.every((b) => b.c === "TextReveal"), `${prim} must fall back to the text card`);
  }
});

test("ShotVisualHeuristic: maps device cues and falls back to Text", () => {
  assert.equal(
    heuristicShotVisualSelection({ narration: "Throughput jumped by four times.", onscreen: ["4x"] }),
    "StatCounter",
  );
  assert.equal(
    heuristicShotVisualSelection({ narration: "Tokens stream in parallel at once.", onscreen: ["Stream"] }),
    "TokenStrip",
  );
  assert.equal(
    heuristicShotVisualSelection({ narration: "Loss curves scale with throughput.", onscreen: ["Curve"] }),
    "Plot",
  );
  assert.equal(
    heuristicShotVisualSelection({ narration: "The attention map grid fills.", onscreen: ["Grid"] }),
    "MatrixGrid",
  );
  assert.equal(
    heuristicShotVisualSelection({ narration: "The core principle is fault tolerance.", onscreen: ["Consensus"] }),
    "Text",
  );
  assert.equal(heuristicShotVisualSelection({ narration: "Plain talk.", onscreen: [] }), "Text");
});

test("ShotVisualHeuristic: picks StatCounter only for a number the design stage can read", () => {
  for (const narration of ["It cuts latency by 40%.", "Recall improved 4x.", "Replies land in 200 ms.", "It needs 8 GB."]) {
    assert.equal(heuristicShotVisualSelection({ narration, onscreen: ["Metric"] }), "StatCounter", narration);
  }
  for (const narration of ["Launched in 1977, it never came back.", "Box 3 is where it ends."]) {
    assert.notEqual(heuristicShotVisualSelection({ narration, onscreen: ["Metric"] }), "StatCounter", narration);
  }
});

test("ShotVisualHeuristic: avoids repeating the last visual when alternatives exist", () => {
  const choice = heuristicShotVisualSelection({
    narration: "Throughput scales and loss curves grow together.",
    onscreen: ["Scaling"],
    activeVisuals: ["Plot"],
  });
  assert.notEqual(choice, "Plot");
});

test("readQuantity: labels and values come from the narration", () => {
  const cases: [string, ReturnType<typeof readQuantity>][] = [
    ["Forty percent of the signal is lost on the way home.", { value: 40, suffix: "%", label: "Signal" }],
    ["It is still talking, on twenty two watts.", { value: 22, suffix: " W", label: "Watts" }],
    ["Generation gets two to three times faster.", { value: 3, suffix: "x", label: "Faster" }],
    ["The model reads 70 billion parameters per token.", { value: 70, suffix: "B", label: "Parameters" }],
    ["Each token moves 1.5 gigabytes of weights.", { value: 1.5, suffix: " GB", label: "Weights" }],
    ["Thirteen years out, it turned around.", { value: 13, label: "Years" }],
    ["Launched in 1977, it never came back.", null],
  ];
  for (const [text, want] of cases) assert.deepEqual(readQuantity(text), want, text);
});
