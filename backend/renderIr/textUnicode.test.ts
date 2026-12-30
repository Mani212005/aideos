/**
 * File Description: Regression tests for PR 1 ("text with any normal letters"): real TTF cmap font coverage (no hardcoded ASCII list), save-time refusal of characters missing from all shipped fonts while old films still open, hyphen and slash line breaking in measuring and drawing (Body, Math, Distribution, labels), and every fault-list block accepting "Café", "x/y", "well-known", "Müller", "₹500", "पान" through filmStore, nativeSupport and emitRenderIr.
 * Inputs and outputs: temporary copy of the code-cards fixture and shipped fonts -> asserted save refusals, old-film opens, break pieces, and emitted Render IRs.
 * Used by: bun test backend/renderIr/textUnicode.test.ts.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Block } from "../../src/dl/schema";
import { readFilm, readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { emitFilmIr } from "../nativeRenderer";
import { nativeSupport } from "./emitSupport";
import { filmNeedsFallbackFont, firstUnsupportedChar, shippedFontCodePoints } from "./fontCoverage";
import { breakPieces } from "./lineBreaks";
import { serifFlow, type FlowCtx } from "./emitSerifFlow";
import { layoutFor, BACKGROUND_THEMES, tokensFor } from "../../src/dl/tokens";

const SAMPLES = ["Café", "x/y", "well-known", "Müller", "₹500", "पान"] as const;

function copyCodeCards(): { dir: string; restore: () => void } {
  const prev = process.env.AIDEOS_VIDEOS_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-text-unicode-"));
  fs.cpSync("backend/testSupport/fixtures/packages/code-cards", path.join(dir, "code-cards"), { recursive: true });
  process.env.AIDEOS_VIDEOS_DIR = dir;
  return {
    dir,
    restore: () => {
      if (prev === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
      else process.env.AIDEOS_VIDEOS_DIR = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("shipped font cmap coverage asks the real TTF files and covers Latin-1, Rupee and Devanagari", () => {
  assert.ok(shippedFontCodePoints("sans").has("é".codePointAt(0)!));
  assert.ok(shippedFontCodePoints("mono").has("ü".codePointAt(0)!));
  assert.ok(shippedFontCodePoints("serif").has("é".codePointAt(0)!));
  assert.ok(shippedFontCodePoints("devanagari").has("₹".codePointAt(0)!));
  assert.ok(shippedFontCodePoints("devanagari").has("प".codePointAt(0)!));
  for (const sample of SAMPLES) {
    assert.equal(firstUnsupportedChar(sample, "sans"), undefined, `sans should cover ${sample}`);
    assert.equal(firstUnsupportedChar(sample, "mono"), undefined, `mono should cover ${sample}`);
    assert.equal(firstUnsupportedChar(sample, "mono", { uppercase: true }), undefined, `mono uppercase should cover ${sample}`);
    assert.equal(firstUnsupportedChar(sample, "serif"), undefined, `serif should cover ${sample}`);
  }
  assert.equal(firstUnsupportedChar("Hi 😀", "sans"), "😀");
  assert.equal(firstUnsupportedChar("汉字", "mono"), "汉");
  // Lowercase ÿ exists in Latin-1, but its uppercase Ÿ (U+0178) is not in JetBrainsMono-latin.ttf.
  assert.equal(firstUnsupportedChar("ÿ", "mono", { uppercase: true }), "Ÿ");
});

test("breakPieces and serifFlow wrap hyphens and slashes cleanly while keeping 1/2, ₹500 and Devanagari words intact", () => {
  assert.deepEqual(breakPieces("x/y").map((p) => p.text), ["x/", "y"]);
  assert.deepEqual(breakPieces("well-known").map((p) => p.text), ["well-", "known"]);
  assert.deepEqual(breakPieces("1/2").map((p) => p.text), ["1/2"]);
  assert.deepEqual(breakPieces("Café Müller ₹500 पान").map((p) => p.text), ["Café", "Müller", "₹500", "पान"]);

  const tokens = tokensFor(BACKGROUND_THEMES["paper-white"]);
  const ctx: FlowCtx = {
    format: "long",
    layout: layoutFor(1920, 1080),
    tokens,
    accent: "#6366F1",
    fps: 30,
    width_: ({ text }) => text.length * 10,
    metrics: () => ({ baseline: 20, height: 24, ascent: 18, descent: 6 }),
  };
  const single = serifFlow(ctx, "well-known x/y", new Array(14).fill(false), 24, 200);
  assert.equal(single.lines.length, 1);
  const wrapped = serifFlow(ctx, "well-known x/y", new Array(14).fill(false), 24, 60);
  assert.equal(wrapped.lines.length, 3);
  assert.equal(wrapped.words[wrapped.lines[0].from].pieces[0].text, "well-");
  assert.equal(wrapped.words[wrapped.lines[1].from].pieces[0].text, "known");
  assert.equal(wrapped.words[wrapped.lines[2].from].pieces[0].text, "x/");
});

test("every fault-list text block accepts Café, x/y, well-known, Müller, ₹500 and पान through filmStore, nativeSupport and emitRenderIr", () => {
  const { restore } = copyCodeCards();
  try {
    const orig = readStoredFilm("code-cards")!;
    assert.equal(filmNeedsFallbackFont(orig.film), false, "existing Latin-only fixture needs no fallback font");
    const kickerIdx = orig.film.shots.findIndex((s) => s.blocks.some((b) => b.c === "Kicker"));
    const factories: Array<[string, (s: string) => Block]> = [
      ["Kicker", (s) => ({ c: "Kicker", text: s })],
      ["IconLabel", (s) => ({ c: "IconLabel", text: s })],
      ["ProgressBar", (s) => ({ c: "ProgressBar", value: 0.5, label: s })],
      ["CodeBlock", (s) => ({ c: "CodeBlock", code: s, language: "ts", caption: s })],
      ["Card", (s) => ({ c: "Card", title: s, body: s, tag: s, state: "idle" })],
      ["Body", (s) => ({ c: "Body", text: s })],
      ["Math", (s) => ({ c: "Math", text: s })],
      ["Distribution", (s) => ({ c: "Distribution", prompt: s, items: [{ label: s, p: 0.5 }, { label: "a", p: 0.5 }], note: s })],
      ["MatrixGrid", (s) => ({ c: "MatrixGrid", values: [[0, 1], [0, 1]], rowLabel: s, sweep: "row" })],
      ["VectorSpace", (s) => ({ c: "VectorSpace", points: [{ x: 0, y: 0, label: s }, { x: 0, y: 1 }, { x: 1, y: 1 }], xLabel: s })],
    ];
    for (const [name, make] of factories) {
      for (const sample of SAMPLES) {
        const cur = readStoredFilm("code-cards")!;
        const next = structuredClone(orig.film);
        next.shots[kickerIdx].blocks = [make(sample)];
        writeFilm("code-cards", next, { baseRev: cur.rev, owner: true });
        const reloaded = readFilm("code-cards")!;
        assert.deepEqual(nativeSupport(reloaded, "long"), [], `${name} with ${sample}`);
      }
    }
    // Emit one film that exercises the fallback font and verify the fallback asset is bundled.
    const cur = readStoredFilm("code-cards")!;
    const devFilm = structuredClone(orig.film);
    devFilm.shots[kickerIdx].blocks = [
      { c: "Kicker", text: "Café ₹500 पान" },
      { c: "Math", text: "x/y + well-known = ₹500" },
    ];
    writeFilm("code-cards", devFilm, { baseRev: cur.rev, owner: true });
    const emitted = emitFilmIr(readFilm("code-cards")!, "long");
    assert.ok(emitted.ir.assets.some((a) => a.kind === "font" && a.family === "Noto Sans Devanagari"));
  } finally {
    restore();
  }
});

test("uncovered letters are refused when saving a film, while an old saved film with one still opens", () => {
  const { dir, restore } = copyCodeCards();
  try {
    const orig = readStoredFilm("code-cards")!;
    const kickerIdx = orig.film.shots.findIndex((s) => s.blocks.some((b) => b.c === "Kicker"));
    const unsupported = structuredClone(orig.film);
    unsupported.shots[kickerIdx].blocks = [{ c: "Kicker", text: "Hello 😀" }];

    assert.throws(
      () => writeFilm("code-cards", unsupported, { baseRev: orig.rev, owner: true }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return msg.includes("😀") && msg.includes("Kicker");
      },
    );

    // An old film already on disk with that character still opens cleanly.
    fs.writeFileSync(path.join(dir, "code-cards", "film.json"), JSON.stringify(unsupported, null, 2));
    const opened = readFilm("code-cards")!;
    assert.deepEqual(opened.shots[kickerIdx].blocks, [{ c: "Kicker", text: "Hello 😀" }]);
    const reasons = nativeSupport(opened, "long");
    assert.ok(reasons.some((r) => r.includes("😀") && r.includes("Kicker")), reasons.join("\n"));
  } finally {
    restore();
  }
});
