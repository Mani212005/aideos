/**
 * File Description: Test suite for the Jev client's deterministic primitive heuristic and model resolution.
 * Verifies heuristic primitive selection, primitive block building, model resolution, and screenplay
 * integration with zero live API calls.
 * Inputs and outputs: mock Jev responses and screenplay beats -> Jev client test assertions.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  ANIMATED_PRIMITIVES,
  DEFAULT_JEV_MODEL,
  OPENROUTER_JEV_MODEL,
  OPENROUTER_DECISIONS_ENDPOINT,
  TYPESAFE_ENDPOINT,
  getJevModel,
  heuristicPrimitiveSelection,
  type JevDecisionState,
} from "./jev";
import {
  buildBlocksForPrimitive,
  buildFilmPartsFromScript,
} from "./scriptIntake";
import { shotSchema } from "../src/dl/schema";

test("Jev: deterministic heuristic fallback maps all 7 primitives accurately without network", () => {
  // 1. StatCounter: quantities, percentages, metrics, benchmarks
  const statState: JevDecisionState = {
    narration: "Our throughput jumped by 4.5x with 99.9% uptime across all clusters.",
    onscreen: ["4.5x Throughput Gain"],
  };
  assert.equal(heuristicPrimitiveSelection(statState), "StatCounter");

  // 2. CodeBlock: terminal commands, functions, syntax
  const codeState: JevDecisionState = {
    visual: "Terminal prompt executing bash command",
    narration: "Run git checkout -b feature to start your new branch.",
    onscreen: ["`git checkout -b feature`"],
  };
  assert.equal(heuristicPrimitiveSelection(codeState), "CodeBlock");

  // 3. ProgressBar: steps, phases, progress, completion
  const progressState: JevDecisionState = {
    visual: "Progress indicator filling across the frame",
    narration: "Step 3 of 5 is now complete, validating the intermediate checksums.",
    onscreen: ["Step 3 of 5: Validation"],
  };
  assert.equal(heuristicPrimitiveSelection(progressState), "ProgressBar");

  // 4. Divider: separation rule, boundaries, transition line
  const dividerState: JevDecisionState = {
    visual: "A thin hairline rule separating the two major phases",
    narration: "With the intake phase complete, we cross into the synthesis pipeline.",
    onscreen: ["Phase Shift"],
  };
  assert.equal(heuristicPrimitiveSelection(dividerState), "Divider");

  // 5. IconLabel: status badge, metadata pill, tag
  const iconState: JevDecisionState = {
    visual: "A compact status pill with an icon badge",
    onscreen: ["Status: Verified"],
  };
  assert.equal(heuristicPrimitiveSelection(iconState), "IconLabel");

  // 6. Card: structured container with multiple lines
  const cardState: JevDecisionState = {
    visual: "A glassmorphic container card grouping configuration flags",
    onscreen: ["Config Overview", "Timeout: 400ms", "Retries: 3"],
  };
  assert.equal(heuristicPrimitiveSelection(cardState), "Card");

  // 7. TextReveal: standard typography, spoken thesis, titles
  const textState: JevDecisionState = {
    narration: "The core principle of distributed consensus is fault tolerance.",
    onscreen: ["Distributed Consensus"],
  };
  assert.equal(heuristicPrimitiveSelection(textState), "TextReveal");
});

test("Jev: buildBlocksForPrimitive builds valid blocks for all 7 primitives", () => {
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

test("Jev: synchronous buildFilmPartsFromScript uses deterministic heuristic and conforms to schema", () => {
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

test("Jev: getJevModel resolves jev-latest for the direct TypeSafe endpoint", () => {
  assert.equal(DEFAULT_JEV_MODEL, "jev-latest");
  assert.equal(getJevModel(TYPESAFE_ENDPOINT), "jev-latest");
});

test("Jev: getJevModel resolves typesafe/jev-1.13 only for the OpenRouter endpoint", () => {
  assert.equal(OPENROUTER_JEV_MODEL, "typesafe/jev-1.13");
  assert.equal(getJevModel(OPENROUTER_DECISIONS_ENDPOINT), "typesafe/jev-1.13");
});

test("Jev: getJevModel honors an explicit JEV_MODEL / TYPESAFE_MODEL env override on either endpoint", () => {
  const originalJevModel = process.env.JEV_MODEL;
  process.env.JEV_MODEL = "jev-custom";
  try {
    assert.equal(getJevModel(TYPESAFE_ENDPOINT), "jev-custom");
    assert.equal(getJevModel(OPENROUTER_DECISIONS_ENDPOINT), "jev-custom");
  } finally {
    if (originalJevModel === undefined) delete process.env.JEV_MODEL;
    else process.env.JEV_MODEL = originalJevModel;
  }
});

test("Jev: buildBlocksForPrimitive never invents a counter, snippet or bar the beat does not carry", () => {
  const bare = { onscreen: ["Just words"], narration: "Nothing quantitative is said here." };
  for (const prim of ["StatCounter", "CodeBlock", "ProgressBar"] as const) {
    const blocks = buildBlocksForPrimitive(prim, bare, "Title");
    assert.ok(blocks.every((b) => b.c === "TextReveal"), `${prim} must fall back to the text card`);
  }
});
