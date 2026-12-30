/**
 * File Description: Regression tests for PR 1 ("text with any normal letters"): real TTF cmap font coverage (no hardcoded ASCII list), non-locking save-time refusal of newly introduced unsupported letters while old films remain editable and openable, unified drawn-text checking across blocks/chapters/graph/captions (transcript words never block save, named at export), exact Chrome ASCII line-break equivalence over every fixture text plus 5,000 generated ASCII strings with slash breaks only for oversized pieces, Distribution label wrapping/refusal without left overflow, and NFD-to-NFC normalization across all fonts.
 * Inputs and outputs: temporary copy of fixtures and shipped fonts -> asserted save/export refusals, line-break equivalence, and emitted Render IRs.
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
import { breakOpportunities, breakPieces, expandOversizedSlashPieces } from "./lineBreaks";
import { serifFlow, type FlowCtx } from "./emitSerifFlow";
import { distributionLabelRefusal, distributionLayout, distributionNode } from "./emitDistribution";
import { layoutFor, BACKGROUND_THEMES, tokensFor } from "../../src/dl/tokens";

const SAMPLES = ["Café", "x/y", "well-known", "Müller", "₹500", "पान"] as const;

function copyFixture(slug: string): { dir: string; restore: () => void } {
  const prev = process.env.AIDEOS_VIDEOS_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-text-unicode-"));
  fs.cpSync(path.join("backend/testSupport/fixtures/packages", slug), path.join(dir, slug), { recursive: true });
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

/** Exact original Chrome-measured ASCII break table before Unicode support (reference oracle for zero regression). */
function legacyAsciiBreakOpportunities(text: string): boolean[] {
  const OPENERS = "([{<";
  const BREAK_BEFORE_OPENER = ".,;:!\")]}&%#+=>*~|\\";
  const NO_BREAK_AFTER_QUESTION = ".,;:!?')\"]}/";
  const NO_BREAK_AFTER_HYPHEN = ".,;:!?)]}/$";
  const alnum = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9");
  const breaks = (x: string | undefined, a: string, b: string) => {
    if (alnum(a)) return false;
    if (a === "?") return !NO_BREAK_AFTER_QUESTION.includes(b);
    if (a === "-") return b >= "0" && b <= "9" ? x !== undefined && alnum(x) : !NO_BREAK_AFTER_HYPHEN.includes(b);
    return OPENERS.includes(b) && BREAK_BEFORE_OPENER.includes(a);
  };
  const out: boolean[] = [];
  for (let i = 0; i + 1 < text.length; i++) {
    const a = text[i];
    const b = text[i + 1];
    out.push(b === " " ? false : a === " " ? true : breaks(text[i - 1], a, b));
  }
  return out;
}

function mockFlowCtx(): FlowCtx {
  return {
    format: "long",
    layout: layoutFor(1920, 1080),
    tokens: tokensFor(BACKGROUND_THEMES["paper-white"]),
    accent: "#6366F1",
    fps: 30,
    width_: ({ text }) => text.length * 10,
    metrics: () => ({ baseline: 20, height: 24, ascent: 18, descent: 6 }),
  };
}

test("shipped font cmap coverage asks the real TTF files and covers Latin-1, Rupee, Devanagari and NFD decomposed letters", () => {
  assert.ok(shippedFontCodePoints("sans").has("é".codePointAt(0)!));
  assert.ok(shippedFontCodePoints("mono").has("ü".codePointAt(0)!));
  assert.ok(shippedFontCodePoints("serif").has("é".codePointAt(0)!));
  assert.ok(shippedFontCodePoints("devanagari").has("₹".codePointAt(0)!));
  assert.ok(shippedFontCodePoints("devanagari").has("प".codePointAt(0)!));
  for (const sample of [...SAMPLES, "Café".normalize("NFD"), "Müller".normalize("NFD"), "façade".normalize("NFD")]) {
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

test("ASCII line breaks match the Chrome-measured table with zero differences across every fixture text and 5,000 generated strings", () => {
  // 1. Collect every ASCII string inside all fixture film.json files.
  const fixtureDir = "backend/testSupport/fixtures/packages";
  let fixtureStrings = 0;
  const collectStrings = (value: unknown, out: string[]) => {
    if (typeof value === "string") out.push(value);
    else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
    else if (value && typeof value === "object") for (const v of Object.values(value)) collectStrings(v, out);
  };
  for (const entry of fs.readdirSync(fixtureDir)) {
    const file = path.join(fixtureDir, entry, "film.json");
    if (!fs.existsSync(file)) continue;
    const strings: string[] = [];
    collectStrings(JSON.parse(fs.readFileSync(file, "utf8")), strings);
    for (const raw of strings) {
      const normalized = raw.replace(/[ \t\r\n]+/g, " ").trim();
      if (!normalized || !/^[\x20-\x7e]+$/.test(normalized)) continue;
      fixtureStrings++;
      assert.deepEqual(
        breakOpportunities(normalized),
        legacyAsciiBreakOpportunities(normalized),
        `fixture break mismatch on ${JSON.stringify(normalized)}`,
      );
    }
  }
  assert.ok(fixtureStrings > 100, `expected >100 fixture strings, checked ${fixtureStrings}`);

  // 2. Compare on 5,000 deterministic seeded ASCII strings including slashes, hyphens, openers and digits.
  const alphabet = "abcXYZ019 -/?.,;:!()[]{}\"'+=$&%#";
  let state = 0x5eed1234;
  const nextRand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  for (let n = 0; n < 5000; n++) {
    const len = 2 + (nextRand() % 32);
    let s = "";
    for (let i = 0; i < len; i++) s += alphabet[nextRand() % alphabet.length];
    const normalized = s.replace(/ +/g, " ").trim();
    if (!normalized) continue;
    assert.deepEqual(
      breakOpportunities(normalized),
      legacyAsciiBreakOpportunities(normalized),
      `generated ASCII mismatch #${n}: ${JSON.stringify(normalized)}`,
    );
  }

  // 3. Slash stays intact when the piece fits, and breaks after "/" ONLY when the piece alone exceeds the line.
  assert.deepEqual(breakPieces("and/or").map((p) => p.text), ["and/or"]);
  assert.deepEqual(breakPieces("well-known").map((p) => p.text), ["well-", "known"]);
  assert.deepEqual(breakPieces("Café Müller ₹500 पान").map((p) => p.text), ["Café", "Müller", "₹500", "पान"]);
  const width = (t: string) => t.length * 10;
  assert.deepEqual(expandOversizedSlashPieces(breakPieces("use and/or now"), width, 100).map((p) => p.text), ["use", "and/or", "now"]);
  assert.deepEqual(expandOversizedSlashPieces(breakPieces("alpha/beta"), width, 60).map((p) => p.text), ["alpha/", "beta"]);
  assert.deepEqual(expandOversizedSlashPieces(breakPieces("1/2"), width, 10).map((p) => p.text), ["1/2"]);

  const ctx = mockFlowCtx();
  const single = serifFlow(ctx, "well-known x/y", new Array(14).fill(false), 24, 200);
  assert.equal(single.lines.length, 1);
  const wrappedHyphen = serifFlow(ctx, "well-known x/y", new Array(14).fill(false), 24, 60);
  assert.equal(wrappedHyphen.lines.length, 3);
  assert.equal(wrappedHyphen.words[wrappedHyphen.lines[0].from].pieces[0].text, "well-");
  assert.equal(wrappedHyphen.words[wrappedHyphen.lines[1].from].pieces[0].text, "known");
  assert.equal(wrappedHyphen.words[wrappedHyphen.lines[2].from].pieces[0].text, "x/y");
  const wrappedSlash = serifFlow(ctx, "alpha/beta", new Array(10).fill(false), 24, 65);
  assert.equal(wrappedSlash.lines.length, 2);
  assert.equal(wrappedSlash.words[wrappedSlash.lines[0].from].pieces[0].text, "alpha/");
  assert.equal(wrappedSlash.words[wrappedSlash.lines[1].from].pieces[0].text, "beta");
});

test("every fault-list text block accepts Café, x/y, well-known, Müller, ₹500, पान and NFD letters through filmStore, nativeSupport and emitRenderIr", () => {
  const { restore } = copyFixture("code-cards");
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
    // Emit NFC vs NFD ("Café" and "Müller" decomposed) and confirm identical emitted IR text.
    const emitBlocks = (blocks: Block[]) => {
      const cur = readStoredFilm("code-cards")!;
      const next = structuredClone(orig.film);
      next.shots[kickerIdx].blocks = blocks;
      writeFilm("code-cards", next, { baseRev: cur.rev, owner: true });
      return emitFilmIr(readFilm("code-cards")!, "long");
    };
    const nfc = emitBlocks([
      { c: "Kicker", text: "Café Müller ₹500 पान" },
      { c: "Math", text: "Café + Müller + x/y" },
      { c: "Body", text: "Café Müller well-known alpha/beta" },
    ]);
    const nfd = emitBlocks([
      { c: "Kicker", text: "Café Müller ₹500 पान".normalize("NFD") },
      { c: "Math", text: "Café + Müller + x/y".normalize("NFD") },
      { c: "Body", text: "Café Müller well-known alpha/beta".normalize("NFD") },
    ]);
    assert.ok(nfc.ir.assets.some((a) => a.kind === "font" && a.family === "Noto Sans Devanagari"));
    assert.deepEqual(nfd.ir, nfc.ir, "NFD input must emit the exact same NFC Render IR as NFC input");
  } finally {
    restore();
  }
});

test("save refuses newly introduced uncovered letters without locking an old film, and checks chapters, graph labels and transcript captions", () => {
  const { dir, restore } = copyFixture("code-cards");
  try {
    const orig = readStoredFilm("code-cards")!;
    const kickerIdx = orig.film.shots.findIndex((s) => s.blocks.some((b) => b.c === "Kicker"));
    const otherIdx = kickerIdx === 0 ? 1 : 0;

    // 1. Introducing a new emoji in Kicker is refused on save, naming character and block.
    const badKicker = structuredClone(orig.film);
    badKicker.shots[kickerIdx].blocks = [{ c: "Kicker", text: "Hello 😀" }];
    assert.throws(
      () => writeFilm("code-cards", badKicker, { baseRev: orig.rev, owner: true }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return msg.includes("😀") && msg.includes("Kicker");
      },
    );

    // 2. An old saved film on disk with an emoji still opens, AND editing another shot STILL saves (never locked!), while export names the emoji.
    fs.writeFileSync(path.join(dir, "code-cards", "film.json"), JSON.stringify(badKicker, null, 2));
    const opened = readStoredFilm("code-cards")!;
    assert.deepEqual(opened.film.shots[kickerIdx].blocks, [{ c: "Kicker", text: "Hello 😀" }]);
    const editedOther = structuredClone(opened.film);
    editedOther.shots[otherIdx].blocks = [{ c: "Kicker", text: "Fixed Café" }];
    writeFilm("code-cards", editedOther, { baseRev: opened.rev, owner: true });
    const afterEdit = readFilm("code-cards")!;
    assert.deepEqual(afterEdit.shots[otherIdx].blocks, [{ c: "Kicker", text: "Fixed Café" }]);
    const oldReasons = nativeSupport(afterEdit, "long");
    assert.ok(oldReasons.some((r) => r.includes("😀") && r.includes("Kicker")), oldReasons.join("\n"));

    // 3. Introducing a new emoji in a chapter title is refused on save AND named at export.
    const badChapter = structuredClone(orig.film);
    badChapter.chapters = ["Intro 😀", ...badChapter.chapters.slice(1)];
    const cur = readStoredFilm("code-cards")!;
    assert.throws(
      () => writeFilm("code-cards", badChapter, { baseRev: cur.rev, owner: true }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return msg.includes("😀") && msg.includes("chapter 1");
      },
    );
    assert.ok(nativeSupport(badChapter, "long").some((r) => r.includes("😀") && r.includes("chapter 1")));

    // 4. An emoji in a node-graph film's node or edge label is refused on save AND named at export.
    const graphFilm = structuredClone(orig.film);
    delete graphFilm.scene;
    graphFilm.canvas.nodes[0].label = "API 😀";
    assert.throws(
      () => writeFilm("code-cards", graphFilm, { baseRev: cur.rev, owner: true }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return msg.includes("😀") && msg.includes("node");
      },
    );
    assert.ok(nativeSupport(graphFilm, "long").some((r) => r.includes("😀") && r.includes("node")));

    // 5. Spoken transcript words (captions) with an emoji must NOT block saving, and ARE named at export.
    const transcriptFilm = structuredClone(orig.film);
    transcriptFilm.captions = "1\n00:00:00,500 --> 00:00:01,000\nwow😀\n";
    const savedTranscript = writeFilm("code-cards", transcriptFilm, { baseRev: cur.rev, owner: true });
    assert.ok(
      nativeSupport(savedTranscript, "long").some((r) => r.includes("😀") && r.includes("caption")),
      nativeSupport(savedTranscript, "long").join("\n"),
    );
  } finally {
    restore();
  }
});

test("Distribution wraps long labels without running left of the box and refuses unbreakable labels wider than the column", () => {
  const ctx = mockFlowCtx();
  // Column width 240 -> maxLabelCol = floor(240 * 0.45) = 108 px.
  // "well-known" = 10 chars = 100 px -> fits 1 line inside 108 px, never runs left of box.x.
  // "super-long-name" = 15 chars = 150 px -> wraps at "-" into "super-long-" (110 > 108) -> "super-" (60), "long-" (50), "name" (40) -> all <= 108!
  const wrappingBlock: Extract<Block, { c: "Distribution" }> = {
    c: "Distribution",
    items: [
      { label: "super-long-name", p: 0.6 },
      { label: "Café", p: 0.4 },
    ],
  };
  assert.equal(distributionLabelRefusal(ctx, wrappingBlock, 240), undefined);
  const layout = distributionLayout(ctx, wrappingBlock, 240);
  assert.ok(layout.itemLines[0].length >= 2, "expected wrapped label lines");
  const node = distributionNode(ctx, "dist", wrappingBlock, { start: 0, index: 0, duration: 60, span: { from: 0, to: 60 } }, { x: 100, w: 240 }, 50);
  assert.equal(node.kind, "group");
  for (const child of node.children) {
    if (child.kind === "text" && child.id.includes("-label")) {
      assert.ok((child.placement.long?.x ?? 0) >= 100, `label ${child.text} ran left of box.x: ${child.placement.long?.x}`);
    }
  }

  // An unbreakable 16-char token (160 px > 108 px maxLabelCol) is refused with a plain sentence.
  const unbreakableBlock: Extract<Block, { c: "Distribution" }> = {
    c: "Distribution",
    items: [
      { label: "unbreakabletoken", p: 0.6 },
      { label: "a", p: 0.4 },
    ],
  };
  const refusal = distributionLabelRefusal(ctx, unbreakableBlock, 240);
  assert.ok(refusal && refusal.includes("unbreakabletoken") && refusal.includes("108 px"), refusal ?? "expected label refusal");
});
