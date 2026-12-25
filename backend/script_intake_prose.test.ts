/**
 * File Description: Unit and regression tests for untagged prose parsing, heuristic structuring,
 * and zero-shot error handling in backend/scriptIntake.ts.
 * Inputs and outputs: raw untagged prose samples -> screenplay structuring test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  parseClaudeScript,
  hasScreenplayTags,
  buildFilmPartsFromScript,
  extractSpokenBlocks,
} from "./scriptIntake";
import { shotSchema, nodeSchema } from "../src/dl/schema";

const TAGGED_SCREENPLAY = `# Speculative Decoding

## 0:00-0:15 - THE PROBLEM

[VISUAL]
A small draft model generating tokens at lightning speed next to a massive target model.

[ON SCREEN]
Speculative Decoding: 3x Faster Inference

[NARRATION]
Autoregressive LLM inference is strictly memory bandwidth bound. Every single token requires loading billions of weights.

## 0:15-0:35 - THE SOLUTION

[VISUAL]
Draft model generates five tokens, target model verifies them in parallel in a single forward pass.

[ON SCREEN]
Draft, Verify, Accept

[NARRATION]
Speculative decoding uses a lightweight draft model to speculate candidate tokens, then verifies them all at once.
`;

const UNTAGGED_PROSE_MULTI = `Autoregressive large language models are memory bandwidth bound. Every single generated token requires reading billions of parameters from high bandwidth memory into the compute cores.

Speculative decoding solves this by running a small, fast draft model ahead of the large target model. The draft model speculates several candidate tokens quickly.

Then, the target model verifies all candidate tokens simultaneously in a single forward pass. If three tokens match, we get three tokens of progress in the time of one.`;

const UNTAGGED_PROSE_SINGLE = `KV Cache eviction reduces GPU memory footprint by discarding unimportant attention keys and values while preserving critical context.`;

test("hasScreenplayTags: accurately detects tagged screenplay vs untagged prose", () => {
  assert.equal(hasScreenplayTags(TAGGED_SCREENPLAY), true);
  assert.equal(hasScreenplayTags("## Scene 1\n\n[NARRATION]\nHello world.\n"), true);
  assert.equal(hasScreenplayTags("## Scene 1\n\nVO: Hello world.\n"), true);
  assert.equal(hasScreenplayTags("## Scene 1\n\nVISUAL: Showing a screen.\n"), true);

  assert.equal(hasScreenplayTags(UNTAGGED_PROSE_MULTI), false);
  assert.equal(hasScreenplayTags(UNTAGGED_PROSE_SINGLE), false);
  assert.equal(hasScreenplayTags(""), false);
  assert.equal(hasScreenplayTags("   \n\n  "), false);
});

test("parseClaudeScript: tagged screenplays parse into exact segments and beats", () => {
  const segments = parseClaudeScript(TAGGED_SCREENPLAY);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].title, "THE PROBLEM");
  assert.equal(segments[0].timeStart, "0:00");
  assert.equal(segments[0].timeEnd, "0:15");
  assert.deepEqual(
    segments[0].beats.map((b) => b.type),
    ["visual", "onscreen", "narration"],
  );
  assert.equal(segments[1].title, "THE SOLUTION");
});

test("extractSpokenBlocks: handles untagged prose and extracts spoken blocks correctly", () => {
  const blocks = extractSpokenBlocks(UNTAGGED_PROSE_MULTI);
  assert.equal(blocks.length, 3);
  assert.ok(blocks[0].includes("Autoregressive"));
  assert.ok(blocks[1].includes("Speculative decoding"));
  assert.ok(blocks[2].includes("Then, the target model"));
});

test("buildFilmPartsFromScript: compiles valid shots, nodes, and edges from untagged prose", () => {
  const result = buildFilmPartsFromScript(UNTAGGED_PROSE_MULTI, 30);
  assert.equal(result.shots.length, 3);
  assert.equal(result.nodes.length, 3);
  assert.equal(result.edges.length, 2);
  assert.ok(result.wordCount > 0);
  assert.ok(result.durationSec > 0);
  assert.ok(result.spokenText.includes("Speculative decoding"));

  result.shots.forEach((shot) => {
    assert.doesNotThrow(() => shotSchema.parse(shot), `Shot ${shot.id} should validate against shotSchema`);
    assert.ok(shot.dur > 0, "Shot duration must be positive");
    assert.ok(shot.blocks.length > 0, "Shot must contain generated primitive blocks");
  });

  result.nodes.forEach((node) => {
    assert.doesNotThrow(() => nodeSchema.parse(node), `Node ${node.id} should validate against nodeSchema`);
  });

  assert.equal(result.edges[0].from, result.nodes[0].id);
  assert.equal(result.edges[0].to, result.nodes[1].id);
  assert.equal(result.edges[1].from, result.nodes[1].id);
  assert.equal(result.edges[1].to, result.nodes[2].id);
});

test("buildFilmPartsFromScript: returns zero shots for empty string without throwing", () => {
  const result = buildFilmPartsFromScript("", 0);
  assert.equal(result.shots.length, 0);
  assert.equal(result.nodes.length, 0);
  assert.equal(result.edges.length, 0);
  assert.equal(result.wordCount, 0);
  assert.equal(result.durationSec, 0);
  assert.equal(result.spokenText, "");
});
