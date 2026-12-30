/**
 * File Description: Unit tests for the EditProgram semantic validator (Phase 2).
 * Tests closed Zod schema enforcement, parameter ranges, entity reference verification,
 * and dry-run simulation against LayeredFilm invariants.
 * Inputs and outputs: sample edit programs -> validation error assertions.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { validateEditProgram } from "./validator";
import { buildEditContext } from "../editContext/buildEditContext";
import { createLinkedFixture } from "../testSupport/linkedFilmFixture";

test("validator: accepts a valid edit program and returns parsed operations", () => {
  const film = createLinkedFixture();
  const context = buildEditContext(film, [], [], [], { fps: 30, durationSec: 10 });

  const ops = [
    {
      op: "add_text_overlay",
      text: "Introduction",
      startSec: 0,
      endSec: 3,
      size: "headline",
      position: "bottom",
    },
    {
      op: "set_accent",
      hex: "#FF6B00",
    },
  ];

  const result = validateEditProgram(ops, context);
  assert.equal(result.valid, true);
  assert.equal(result.errors.length, 0);
  assert.equal(result.program?.length, 2);
});

test("validator: rejects inverted time ranges (startSec >= endSec)", () => {
  const film = createLinkedFixture();
  const context = buildEditContext(film, [], [], [], { fps: 30, durationSec: 10 });

  const ops = [
    {
      op: "add_text_overlay",
      text: "Bad Timing",
      startSec: 5,
      endSec: 2,
    },
  ];

  const result = validateEditProgram(ops, context);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("must be strictly less than endSec")));
});

test("validator: rejects negative start timestamps", () => {
  const film = createLinkedFixture();
  const context = buildEditContext(film, [], [], [], { fps: 30, durationSec: 10 });

  const ops = [
    {
      op: "trim_range",
      fromSec: -2,
      toSec: 3,
    },
  ];

  const result = validateEditProgram(ops, context);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("cannot be negative") || e.includes("Schema violation")));
});

test("validator: rejects referenced clipId that does not exist in context", () => {
  const film = createLinkedFixture();
  const context = buildEditContext(film, [], [], [], { fps: 30, durationSec: 10 });

  const ops = [
    {
      op: "move_clip",
      clipId: "clip-nonexistent-999",
      toSec: 2.5,
    },
  ];

  const result = validateEditProgram(ops, context);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("does not exist in timeline context")));
});

test("validator: rejects invalid accent hex formats", () => {
  const film = createLinkedFixture();
  const context = buildEditContext(film, [], [], [], { fps: 30, durationSec: 10 });

  const ops = [
    {
      op: "set_accent",
      hex: "blue",
    },
  ];

  const result = validateEditProgram(ops, context);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("hex code") || e.includes("Schema violation")));
});

test("validator: rejects invalid add_lower_third timing or empty title", () => {
  const film = createLinkedFixture();
  const context = buildEditContext(film, [], [], [], { fps: 30, durationSec: 10 });

  const invertedTiming = validateEditProgram(
    [{ op: "add_lower_third", title: "Speaker", startSec: 4, endSec: 2 }],
    context,
  );
  assert.equal(invertedTiming.valid, false);
  assert.ok(invertedTiming.errors.some((e) => e.includes("must be strictly less than endSec")));

  const emptyTitle = validateEditProgram(
    [{ op: "add_lower_third", title: "   ", startSec: 1, endSec: 4 }],
    context,
  );
  assert.equal(emptyTitle.valid, false);
  assert.ok(emptyTitle.errors.some((e) => e.includes("title content cannot be empty")));
});

test("validator: accepts valid add_lower_third and set_theme operations", () => {
  const film = createLinkedFixture();
  const context = buildEditContext(film, [], [], [], { fps: 30, durationSec: 10 });

  const result = validateEditProgram(
    [
      { op: "add_lower_third", title: "Jane Smith", subtitle: "Lead Architect", startSec: 1, endSec: 4 },
      { op: "set_theme", partialTheme: { mode: "dark" } },
    ],
    context,
  );
  assert.equal(result.valid, true);
  assert.equal(result.errors.length, 0);
  assert.equal(result.program?.length, 2);
});

test("validator: rejects empty edit program", () => {
  const film = createLinkedFixture();
  const context = buildEditContext(film, [], [], [], { fps: 30, durationSec: 10 });

  const result = validateEditProgram([], context);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("empty")));
});

test("validator: refuses set_theme on drawn, Cinema, and footage films with what to change instead", () => {
  const film = createLinkedFixture();
  const cases = [
    { source: "drawn" as const, expected: /own drawings.*design\/design\.json|visuals\/\*\.svg/i },
    { source: "cinema" as const, expected: /manifest.*cinema\/manifest\.json/i },
    { source: "footage" as const, expected: /footage clips/i },
  ];
  for (const { source, expected } of cases) {
    const context = buildEditContext(film, [], [], [], { fps: 30, durationSec: 10, backgroundSource: source });
    const result = validateEditProgram([{ op: "set_theme", partialTheme: { background: "paper-white" } }], context);
    assert.equal(result.valid, false, `expected set_theme to be refused on ${source} film`);
    assert.ok(result.errors.some((e) => expected.test(e)), `unexpected error for ${source}: ${result.errors.join("; ")}`);
  }
});
