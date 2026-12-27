/**
 * File Description: Tests for `aideos review`.
 * Pure units (pixel analysis, OCR geometry, ffmpeg output parsers, narration facts, film-data facts,
 * criterion verdicts) run on hand-built data; the end-to-end tests render small synthetic videos with
 * ffmpeg (a stable stage, a stage cleared at every beat, a captioned one) and review them for real,
 * including the CLI exit code and the evidence frames. They skip when ffmpeg or tesseract is missing.
 * Inputs and outputs: synthetic video samples and hand-crafted review data -> test assertions.
 * Used by: npm test.
 */

import { ffmpegHasFilter } from "../assets/ffmpeg";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getVideosDir, resolvePackageDir } from "../videoPackageLoader";
import { expectFile, formatForReview } from "../testSupport/expectFile";
import { parseFilm, type Film } from "../../src/dl/schema";
import { hashFile } from "../assets/store";
import { renderFilmHash } from "../renderFilmHash";
import { evaluateCriteria, type ReviewInputs } from "./criteria";
import { parseEbur128, parseSilences } from "./media";
import { analyzeSample, captionRegion, ocrFrame, parseTsv, textContrastImage, toPgm, windowMedian, type OcrWord } from "./ocr";
import { correlation, createStageMeter, frameFeatures, hardCuts, layoutPersistence, percentile, stageClears, staticRuns, type FrameRegion } from "./pixels";
import { findSlugVideo, reviewVideo } from "./review";
import { loadFilmFacts, readFilmFacts, type FilmFacts } from "./source";
import type { LookPlan } from "../lookPlan/schema";
import { captionMatch, chanceNearWordStarts, cutsThroughWords, loadNarration, pauses, shareNearWordStarts, spokenNumbers, wordsPerMinute, type Narration } from "./speech";
import type { RenderFacts } from "./renderFacts";
import type { VideoFacts } from "./types";

const hasBin = (bin: string) => spawnSync(bin, ["-version"], { stdio: "ignore" }).status === 0 || spawnSync(bin, ["--version"], { stdio: "ignore" }).status === 0;
const HAVE_FFMPEG = hasBin("ffmpeg");
const HAVE_TESSERACT = hasBin("tesseract");
const FONT = ["/System/Library/Fonts/Supplemental/Arial.ttf", "/Library/Fonts/Arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"].find((f) => fs.existsSync(f));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-review-"));

// ---- pixels ----------------------------------------------------------------------------------------

test("pixels: percentile interpolates and frameFeatures measures ink against the median", () => {
  assert.equal(percentile([1, 2, 3, 4, 5], 50), 3);
  assert.equal(percentile([0, 10], 25), 2.5);
  const w = 48;
  const h = 27;
  const blank = new Uint8Array(w * h).fill(20);
  const inked = blank.slice();
  for (let y = 0; y < 9; y++) for (let x = 0; x < 16; x++) inked[y * w + x] = 240;
  const a = frameFeatures(blank, null, w, h, 28);
  const b = frameFeatures(inked, blank, w, h, 28);
  assert.equal(a.coverage, 0);
  assert.equal(a.diff, 0);
  assert.ok(Math.abs(b.coverage - (16 * 9) / (w * h)) < 1e-9);
  assert.ok(b.diff > 0);
  assert.equal(b.grid[0], 1, "the top-left cell is fully inked");
});

test("pixels: correlation is 1 for equal layouts, null for a constant one", () => {
  const a = Float32Array.from([0, 1, 0, 1]);
  assert.ok(Math.abs((correlation(a, a) ?? 0) - 1) < 1e-9);
  assert.equal(correlation(a, Float32Array.from([1, 1, 1, 1])), null);
});

test("pixels: a layout that holds correlates high, one that is replaced every beat correlates low", () => {
  const cell = (on: number[]) => {
    const g = new Float32Array(48 * 27);
    on.forEach((i) => (g[i] = 1));
    return g;
  };
  const same = Array.from({ length: 80 }, () => cell([1, 2, 3, 50, 51, 400]));
  const layouts = [cell([1, 2, 3, 50, 51, 400]), cell([700, 701, 702, 900, 1000, 1200]), cell([300, 301, 560, 561, 1100, 1250])];
  const flip = Array.from({ length: 80 }, (_, i) => layouts[Math.floor(i / 10) % 3]);
  assert.ok((layoutPersistence(same, 10)?.median ?? 0) > 0.99);
  assert.ok((layoutPersistence(flip, 10)?.median ?? 1) < 0.3);
});

test("pixels: stage clears, hard cuts and static runs are found at the right times", () => {
  // 10 fps: coverage 0.2 for 6 s, collapse to 0.02 at 6 s, back at 8 s.
  const cov = Array.from({ length: 140 }, (_, i) => (i >= 60 && i < 80 ? 0.02 : 0.2));
  const clears = stageClears(cov, 10);
  assert.equal(clears.length, 1);
  assert.ok(clears[0] >= 5 && clears[0] <= 6.1, `clear near 6 s, got ${clears[0]}`);
  assert.equal(stageClears(Array.from({ length: 140 }, () => 0.2), 10).length, 0);
  assert.deepEqual(hardCuts([0, 1, 30, 2], 10, 12), [0.2]);
  const runs = staticRuns([0, ...Array(50).fill(0), 5, 5], 10, 0.05, 3);
  assert.equal(runs.length, 1);
  assert.ok(runs[0].end - runs[0].start > 4.5);
  assert.equal(staticRuns([0, ...Array(20).fill(0), 5], 10, 0.05, 3).length, 0, "a two second hold is allowed");
});

// Paints a w x h gray frame of `ground` with filled boxes given as fractions of the frame.
function paint(w: number, h: number, ground: number, boxes: Array<FrameRegion & { level: number }>): Uint8Array {
  const frame = new Uint8Array(w * h).fill(ground);
  for (const b of boxes)
    for (let y = Math.round(b.top * h); y < Math.round(b.bottom * h); y++)
      for (let x = Math.round(b.left * w); x < Math.round(b.right * w); x++) frame[y * w + x] = b.level;
  return frame;
}

// Feeds `seconds` of 10 fps frames from `frameAt` through a stage meter whose caption card can sit in the bottom band.
function meterOver(frameAt: (t: number) => Uint8Array, seconds: number, w = 96, h = 54) {
  const band: FrameRegion = { left: 0, top: 0.75, right: 1, bottom: 1 };
  const meter = createStageMeter({ width: w, height: h, fps: 10, inkLevels: 28, lightGroundMin: 128, lightInkFloor: 0.001, captionRegionAt: () => band });
  const whole: number[] = [];
  for (let i = 0; i < seconds * 10; i++) {
    const frame = frameAt(i / 10);
    whole.push(frameFeatures(frame, null, w, h, 28).coverage);
    meter.push(frame);
  }
  return { meter, wholeClears: stageClears(whole, 10) };
}

// A sparse stage of thin strokes, and a dark caption card that narrows for 0.4 s at every phrase change (every 3 s).
const strokes = (level: number) => [
  { left: 0.2, top: 0.3, right: 0.6, bottom: 0.34, level },
  { left: 0.4, top: 0.5, right: 0.8, bottom: 0.54, level },
];
const captionCard = (t: number, level: number) => (t % 3 < 2.6 ? { left: 0.1, top: 0.8, right: 0.9, bottom: 0.92, level } : { left: 0.45, top: 0.8, right: 0.55, bottom: 0.92, level });

// Captain's round-2 fault list of 2026-12-25: "pops counted as cuts". A film with no cut at all was failed for 191 hard cuts.
test("a camera move or a pop is not a hard cut, and a cut between two calmer shots is", () => {
  const move = [1, 6, 14, 19, 22, 20, 15, 7, 1], cut = [1, 2, 30, 3, 1];
  assert.deepEqual(hardCuts(move, 10, 12), []);
  assert.deepEqual(hardCuts([...move, ...cut], 10, 12), [1.1]);
});

test("pixels: on a light ground a caption swap is not a stage clear, because the caption card is left out of the stage ink", () => {
  const { meter, wholeClears } = meterOver((t) => paint(96, 54, 238, [...strokes(90), captionCard(t, 30)]), 24);
  assert.ok(wholeClears.length >= 3, `whole-frame ink reads every caption swap as a clear (the Phase 1B failure), got ${wholeClears.length}`);
  const stage = meter.finish(null);
  assert.equal(stage.groundLevel, 238);
  assert.equal(stage.captionCardExcluded, true);
  assert.deepEqual(stage.stageClearTimes, []);
  assert.ok((stage.persistence?.median ?? 0) > 0.99, "the strokes hold, so the layout holds");
});

test("pixels: on a light ground a stage that really clears is still caught while the caption card stays up", () => {
  const { meter } = meterOver((t) => paint(96, 54, 238, [...(t >= 6 && t < 8 ? [] : strokes(90)), captionCard(0, 30)]), 24);
  const stage = meter.finish(null);
  assert.equal(stage.captionCardExcluded, true);
  assert.equal(stage.stageClearTimes.length, 1, `one clear, got ${JSON.stringify(stage.stageClearTimes)}`);
  assert.ok(stage.stageClearTimes[0] >= 5 && stage.stageClearTimes[0] <= 6.1, `clear near 6 s, got ${stage.stageClearTimes[0]}`);
});

// Hairline strokes: two 1 px rules of 16 px each, under 1% of the stage ink area of a 96 x 54 frame.
const hairlines = (level: number) => [
  { left: 0.2, top: 16 / 54, right: 0.36, bottom: 17 / 54, level },
  { left: 0.4, top: 30 / 54, right: 0.56, bottom: 31 / 54, level },
];

test("pixels: a stable sparse light stage under 1% coverage has no clears", () => {
  const { meter } = meterOver((t) => paint(96, 54, 238, [...hairlines(90), captionCard(t, 30)]), 24);
  const stage = meter.finish(null);
  assert.equal(stage.captionCardExcluded, true);
  assert.deepEqual(stage.stageClearTimes, []);
});

test("pixels: the same sparse light stage wiped registers a clear, though its ink is under the dark 1% floor", () => {
  const frameAt = (t: number) => paint(96, 54, 238, [...(t >= 6 && t < 8 ? [] : hairlines(90)), captionCard(0, 30)]);
  const { meter, wholeClears } = meterOver(frameAt, 24);
  assert.deepEqual(wholeClears, [], "the dark floor cannot see a stage this sparse");
  const stage = meter.finish(null);
  assert.equal(stage.stageClearTimes.length, 1, `one clear, got ${JSON.stringify(stage.stageClearTimes)}`);
  assert.ok(stage.stageClearTimes[0] >= 5 && stage.stageClearTimes[0] <= 6.1, `clear near 6 s, got ${stage.stageClearTimes[0]}`);
});

test("pixels: a blank paper ground with fine texture is never a stage, so it never clears", () => {
  const textured = (t: number) => {
    const frame = paint(96, 54, 238, []);
    for (let i = 0; i < frame.length; i += 3) frame[i] += (i + Math.floor(t * 10)) % 2 ? 6 : -6;
    return frame;
  };
  const { meter } = meterOver(textured, 24);
  const stage = meter.finish(null);
  assert.deepEqual(stage.stageClearTimes, []);
});

test("pixels: on a dark ground the stage meter keeps the calibrated whole-frame measure over every frame, end card included", () => {
  const endCard = { left: 0.3, top: 0.2, right: 0.9, bottom: 0.7, level: 22 };
  for (const stageBoxes of [strokes, hairlines]) {
    const frameAt = (t: number) => paint(96, 54, 20, [...(t >= 6 && t < 8 ? [] : stageBoxes(230)), captionCard(t, 24), ...(t >= 20 ? [endCard] : [])]);
    const { meter, wholeClears } = meterOver(frameAt, 26);
    const stage = meter.finish(20);
    assert.equal(stage.groundLevel, 20);
    assert.equal(stage.captionCardExcluded, false);
    assert.equal(stage.storyOnly, false);
    assert.equal(stage.measuredSec, 26);
    assert.deepEqual(stage.stageClearTimes, wholeClears);
    const grids = Array.from({ length: 260 }, (_, i) => frameFeatures(frameAt(i / 10), null, 96, 54, 28).grid);
    assert.deepEqual(stage.persistence, layoutPersistence(grids, 10));
  }
  const withCard = meterOver((t) => paint(96, 54, 20, [...strokes(230), ...(t >= 12 ? [{ left: 0.3, top: 0.2, right: 0.9, bottom: 0.7, level: 22 }] : [])]), 18);
  assert.ok(withCard.meter.finish(12).stageClearTimes.length > 0, "a dark film's end card clear is kept");
});

test("pixels: on a light ground the stage is measured over the story, so the end card covering it is not a stage clear", () => {
  const endCard = { left: 0.3, top: 0.2, right: 0.9, bottom: 0.7, level: 250 };
  const { meter } = meterOver((t) => paint(96, 54, 238, [...strokes(90), ...(t >= 12 ? [endCard] : [])]), 18);
  const whole = meter.finish(null);
  assert.ok(whole.stageClearTimes.length > 0, "with no story end given, the end card reads as a clear");
  const story = meter.finish(12);
  assert.deepEqual(story.stageClearTimes, []);
  assert.equal(story.measuredSec, 12);
  assert.equal(story.storyOnly, true);
});

// ---- ocr -------------------------------------------------------------------------------------------

const word = (text: string, left: number, top: number, width: number, height: number, conf = 95): OcrWord => ({ text, conf, left, top, width, height });

test("ocr: monospace counter pixels retain their actual digits", { skip: !HAVE_FFMPEG || !HAVE_TESSERACT }, async () => {
  for (const [fixture, expected] of [["2500", "2,500"], ["30000", "30,000"]]) {
    const image = path.resolve(__dirname, `../../test_fixtures/ocr/monospace-${fixture}.png`);
    const decoded = spawnSync("ffmpeg", ["-v", "error", "-i", image, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { maxBuffer: 3 * 1024 * 1024 });
    assert.equal(decoded.status, 0, decoded.stderr?.toString());
    const words = await ocrFrame(decoded.stdout, 1080, 1920);
    assert.deepEqual(words.map((word) => word.text), [expected]);
    assert.ok(words[0].height >= 90, "numeric recheck retains the full-frame word box");
  }
});

// Confirms dark-background OCR pixels are inverted without changing the source frame.
test("ocr: PGM normalizes a dark majority without mutating the frame", () => {
  for (const gray of [new Uint8Array([16, 32, 64, 255]), Buffer.from([16, 32, 64, 255])]) {
    const pgm = toPgm(gray, 2, 2);
    assert.deepEqual(pgm, Buffer.concat([Buffer.from("P5\n2 2\n255\n"), Buffer.from([239, 223, 191, 0])]));
    assert.deepEqual([...gray], [16, 32, 64, 255]);
  }
});

test("ocr: currency-like icon detections require an unconstrained confirmation", async () => {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-currency-ocr-"));
  const savedPath = process.env.PATH;
  process.env.PATH = `${binDir}${path.delimiter}${savedPath}`;
  try {
    for (const sample of [
      { initial: "£98,", confirmed: "£03,", confidence: 58, numbers: [] },
      { initial: "$98", confirmed: "$98", confidence: 95, numbers: ["98"] },
    ]) {
      const header = "level\ttext\tconf\tleft\ttop\twidth\theight\n";
      const initial = `${header}5\t${sample.initial}\t63\t500\t700\t80\t72\n`;
      const confirmed = `${header}5\t${sample.confirmed}\t${sample.confidence}\t0\t0\t80\t72\n`;
      const program = `#!${process.execPath}\nconst args = process.argv.slice(2);\nif (args.includes("-c")) process.exit(75);\nprocess.stdin.resume();\nprocess.stdin.on("end", () => process.stdout.write(args[args.indexOf("--psm") + 1] === "11" ? ${JSON.stringify(initial)} : ${JSON.stringify(confirmed)}));\n`;
      fs.writeFileSync(path.join(binDir, "tesseract"), program, { mode: 0o755 });
      const gray = new Uint8Array(1080 * 1920);
      const words = await ocrFrame(gray, 1080, 1920);
      assert.deepEqual(analyzeSample(words, null, 1080, 1920, 0).numbers, sample.numbers);
    }
  } finally {
    process.env.PATH = savedPath;
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test("ocr: parseTsv keeps word rows and drops empty text and layout rows", () => {
  const tsv = ["level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext", "5\t1\t1\t1\t1\t1\t10\t20\t30\t40\t96.5\tHello", "4\t1\t1\t1\t1\t0\t0\t0\t5\t5\t-1\t", "5\t1\t1\t1\t1\t2\t50\t20\t30\t40\t91\tworld"].join("\n");
  const words = parseTsv(tsv);
  assert.deepEqual(words.map((w) => w.text), ["Hello", "world"]);
  assert.equal(words[0].left, 10);
  assert.deepEqual(parseTsv("garbage"), []);
});

test("ocr: three caption-sized words in the bottom quarter are a caption; small body text is not", () => {
  const caption = [word("the", 300, 900, 120, 44), word("trick", 440, 900, 160, 44), word("is", 620, 900, 60, 44), word("layers", 700, 900, 200, 44)];
  const s = analyzeSample(caption, null, 1920, 1080, 4);
  assert.equal(s.hasCaption, true);
  assert.equal(s.captionLines, 1);
  assert.equal(s.captionText, "the trick is layers");
  const small = [word("tiny", 300, 900, 60, 14), word("label", 380, 900, 60, 14), word("text", 460, 900, 60, 14)];
  const t = analyzeSample(small, null, 1920, 1080, 4);
  assert.equal(t.hasCaption, false);
  assert.equal(t.smallWords, 3);
  const high = [word("not", 300, 300, 120, 44), word("a", 440, 300, 60, 44), word("caption", 520, 300, 200, 44)];
  assert.equal(analyzeSample(high, null, 1920, 1080, 4).hasCaption, false, "caption-sized text up the frame is not a caption band");
});

test("ocr: sizes are normalised to a 1080 short side, so a reel is held to the same standard", () => {
  // 20 px tall on a 540-wide reel is 40 px at 1080, which is large; on a 1080 frame it is small only below 18 px.
  const s = analyzeSample([word("readable", 100, 100, 300, 20)], null, 540, 960, 0);
  assert.equal(s.smallWords, 0);
  assert.ok((s.minHeight ?? 0) > 39);
});

test("ocr: overlapping words, edge crowding and numbers are reported; OCR artefacts are not overlap", () => {
  const overlapping = [word("alpha", 200, 200, 150, 40), word("beta", 250, 205, 150, 40)];
  assert.equal(analyzeSample(overlapping, null, 1920, 1080, 0).overlaps, 1);
  const artefact = [word("10", 100, 100, 177, 42), word("/", 170, 100, 8, 19), word("sixtyfour", 120, 110, 200, 30)];
  assert.equal(analyzeSample(artefact, null, 1920, 1080, 0).overlaps, 0, "a two-character token boxed as wide as a word is not trusted");
  const edge = analyzeSample([word("crowded", 4, 500, 120, 30)], null, 1920, 1080, 0);
  assert.equal(edge.offSafe, 1);
  const nums = analyzeSample([word("768", 100, 100, 70, 30), word("(95.5%)", 300, 100, 120, 30), word("words", 500, 100, 100, 30)], null, 1920, 1080, 0);
  assert.deepEqual(nums.numbers, ["768", "95.5%"]);
});

test("ocr: letter-prefixed tokens are not numeric claims and formatted numbers remain intact", () => {
  assert.deepEqual(analyzeSample([word("M4", 100, 100, 51, 32)], null, 1920, 1080, 111).numbers, []);
  assert.deepEqual(analyzeSample([word("4", 100, 100, 20, 32)], null, 1920, 1080, 111).numbers, [], "a single-character OCR token remains excluded by the existing confidence filter");
  const formatted = analyzeSample([word("2,500", 100, 100, 80, 32), word("50%", 200, 100, 50, 32)], null, 1920, 1080, 111);
  assert.deepEqual(formatted.numbers, ["2,500", "50%"]);
});

test("ocr: tiny footer chrome is not a numerical claim, while content numbers remain checked", () => {
  const words = [word("61:", 130, 1760, 21, 9), word("64", 400, 1760, 60, 34), word("95", 500, 700, 24, 16)];
  const sample = analyzeSample(words, null, 1080, 1920, 7);
  assert.deepEqual(sample.numbers, ["64", "95"]);
  assert.equal(sample.smallWords, 2, "small footer text still affects the readability measurement");
});

test("ocr: low contrast text is counted from the pixels under its box", () => {
  const w = 200;
  const h = 100;
  const gray = new Uint8Array(w * h).fill(100);
  for (let y = 40; y < 60; y++) for (let x = 20; x < 60; x++) gray[y * w + x] = 108; // barely lighter than the background
  const faint = analyzeSample([word("faint", 20, 40, 40, 20)], gray, w, h, 0);
  assert.equal(faint.lowContrastWords, 1);
  for (let y = 40; y < 60; y++) for (let x = 20; x < 60; x++) gray[y * w + x] = x % 2 ? 250 : 5;
  assert.equal(analyzeSample([word("bold", 20, 40, 40, 20)], gray, w, h, 0).lowContrastWords, 0);
});

// Light-style decision (2026-11-28, Phase 1B): captions are read from the caption region on any ground tone.
test("ocr: the caption region is the declared card, else the format default band, and none when captions are off", () => {
  assert.deepEqual(captionRegion(1920, 1080), { x: 0, y: 810, w: 1920, h: 270 }, "wide: the bottom quarter");
  assert.deepEqual(captionRegion(1080, 1920), { x: 64, y: 768, w: 844, h: 384 }, "reel: the platform safe zone");
  assert.deepEqual(captionRegion(1920, 1080, { x: 400.4, y: 840.6, w: 1000, h: 100 }), { x: 400, y: 840, w: 1001, h: 101 });
  assert.deepEqual(captionRegion(1920, 1080, { x: 1800, y: 1000, w: 400, h: 200 }), { x: 1800, y: 1000, w: 120, h: 80 }, "a card past the frame edge is clamped");
  assert.equal(captionRegion(1920, 1080, { x: 2000, y: 0, w: 10, h: 10 }), null, "a card wholly outside the frame has no region");
  assert.equal(captionRegion(1920, 1080, null), null, "captions turned off");
});

test("ocr: windowMedian matches a brute-force median, clipped at the image edge", () => {
  const w = 23, h = 17;
  let seed = 7;
  const gray = Uint8Array.from({ length: w * h }, () => ((seed = (seed * 1103515245 + 12345) % 2147483648) >> 8) & 255);
  for (const [rx, ry] of [[3, 2], [5, 0], [0, 4]]) {
    const fast = windowMedian(gray, w, h, rx, ry);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const values: number[] = [];
        for (let yy = Math.max(0, y - ry); yy <= Math.min(h - 1, y + ry); yy++) for (let xx = Math.max(0, x - rx); xx <= Math.min(w - 1, x + rx); xx++) values.push(gray[yy * w + xx]);
        values.sort((a, b) => a - b);
        // The smallest value with more than half the window at or below it.
        assert.equal(fast[y * w + x], values[Math.floor(values.length / 2)], `median at ${x},${y} for radii ${rx},${ry}`);
      }
    }
  }
  assert.throws(() => windowMedian(gray, w, h + 1, 1, 1), /does not fit/);
});

test("ocr: the caption contrast image draws text on a dark card and on a light ground black on white", () => {
  const w = 240, h = 100;
  const gray = new Uint8Array(w * h).fill(235); // light paper
  for (let y = 10; y < 90; y++) for (let x = 60; x < 220; x++) gray[y * w + x] = 30; // dark caption card
  for (let y = 35; y < 65; y++) for (let x = 100; x < 106; x++) gray[y * w + x] = 250; // light stroke on the card
  for (let y = 35; y < 65; y++) for (let x = 10; x < 16; x++) gray[y * w + x] = 40; // dark stroke on the paper
  const out = textContrastImage(gray, w, h, 25);
  const at = (x: number, y: number) => out[y * w + x];
  assert.ok(at(102, 50) < 40, `light text on the card is black, got ${at(102, 50)}`);
  assert.ok(at(12, 50) < 40, `dark text on the paper is black, got ${at(12, 50)}`);
  assert.ok(at(150, 50) > 220 && at(40, 50) > 220, "the card and the paper are both white");
  assert.ok(at(61, 11) > 220 && at(218, 88) > 220, `the card's corners stay white, got ${at(61, 11)} and ${at(218, 88)}`);
});

test("ocr: caption-pass words decide the caption, and faint caption words do not count", () => {
  const w = 1920, h = 1080;
  const gray = new Uint8Array(w * h).fill(235);
  for (let y = 840; y < 940; y++) for (let x = 400; x < 1500; x++) gray[y * w + x] = 30;
  const stroke = (left: number, tone: number) => { for (let y = 870; y < 914; y++) for (let x = left; x < left + 8; x++) gray[y * w + x] = tone; };
  [450, 650, 850].forEach((left) => stroke(left, 250));
  [1050, 1250, 1350].forEach((left) => stroke(left, 40)); // 10 levels off the card: OCR could read it, a viewer cannot
  const legible = [word("light", 440, 870, 120, 44), word("backdrop", 640, 870, 160, 44), word("feels", 840, 870, 120, 44)];
  const faint = [word("can", 1040, 870, 120, 44), word("barely", 1240, 870, 90, 44), word("read", 1340, 870, 120, 44)];
  assert.equal(analyzeSample([], gray, w, h, 1, undefined, legible).captionText, "light backdrop feels");
  assert.equal(analyzeSample(legible, gray, w, h, 1, undefined, []).hasCaption, false, "with a caption pass, whole-frame words no longer decide the caption");
  assert.equal(analyzeSample([], gray, w, h, 1, undefined, faint).hasCaption, false, "faint caption words are not a caption");
  assert.equal(analyzeSample([], gray, w, h, 1, null, legible).hasCaption, false, "captions turned off");
});

// ---- media parsers ---------------------------------------------------------------------------------

test("media: ebur128 summary and silencedetect lines are parsed", () => {
  const log = ["[Parsed_ebur128_0] Summary:", "", "  Integrated loudness:", "    I:         -16.3 LUFS", "    Threshold: -26.3 LUFS", "  True peak:", "    Peak:       -3.7 dBFS"].join("\n");
  assert.deepEqual(parseEbur128(log), { integratedLufs: -16.3, truePeakDb: -3.7 });
  assert.equal(parseEbur128("nothing here"), null);
  const sil = parseSilences("silence_start: 1.5\nsilence_end: 2.7 | silence_duration: 1.2\nsilence_start: 9.0", 10);
  assert.deepEqual(sil, [{ start: 1.5, end: 2.7 }, { start: 9, end: 10 }]);
});

// ---- speech ----------------------------------------------------------------------------------------

const WORDS = [
  { word: "Hop", start: 0.0, end: 0.3 },
  { word: "down", start: 0.35, end: 0.7 },
  { word: "the", start: 0.75, end: 0.9 },
  { word: "layers", start: 0.95, end: 1.5 },
  { word: "Then", start: 3.0, end: 3.3 },
  { word: "stop", start: 3.35, end: 3.8 },
];

test("speech: loadNarration reads word lists, voiceover shapes, scene scripts and plain text", () => {
  const write = (name: string, body: string) => {
    const f = path.join(TMP, name);
    fs.writeFileSync(f, body);
    return f;
  };
  const timed = loadNarration(write("w1.json", JSON.stringify({ words: WORDS })));
  assert.equal(timed.timed, true);
  assert.equal(timed.words.length, 6);
  const vo = loadNarration(write("w2.json", JSON.stringify({ words: [{ word: "a", punctuated_word: "A,", start: 0, end: 1 }] })));
  assert.equal(vo.words[0].word, "A,");
  const bare = loadNarration(write("w3.json", JSON.stringify([{ word: "x", startSec: 1, endSec: 2 }])));
  assert.equal(bare.words[0].start, 1);
  const script = loadNarration(write("s.json", JSON.stringify({ scenes: [{ id: "a", text: "Meet {HNSW|H N S W} today." }] })));
  assert.equal(script.timed, false);
  assert.match(script.text, /HNSW H N S W today/);
  assert.equal(loadNarration(write("n.txt", "plain words")).text, "plain words");
  assert.throws(() => loadNarration(write("bad.json", JSON.stringify({ nope: 1 }))), /expected a word list/);
  assert.throws(() => loadNarration(write("bad2.json", JSON.stringify({ words: [{ word: "x" }] }))), /needs word, start and end/);
});

test("speech: pace, pauses and cuts through words", () => {
  assert.ok(Math.abs((wordsPerMinute(WORDS) ?? 0) - (6 / 3.8) * 60) < 1e-9);
  assert.deepEqual(pauses(WORDS, 0.7), [{ start: 1.5, end: 3.0 }]);
  assert.deepEqual(cutsThroughWords(WORDS, [1.2, 2.0, 3.55], 0.12).map((c) => c.word), ["layers", "stop"]);
  assert.equal(cutsThroughWords(WORDS, [0.72], 0.12).length, 0, "a cut at a word edge is clean");
});

test("speech: cues on word starts beat chance, cues on arbitrary times do not", () => {
  const dense = Array.from({ length: 60 }, (_, i) => ({ word: `w${i}`, start: i * 0.4, end: i * 0.4 + 0.3 }));
  const chance = chanceNearWordStarts(dense, 0.04);
  assert.ok(chance > 0.1 && chance < 0.3, `chance ${chance}`);
  assert.equal(shareNearWordStarts(dense, dense.slice(0, 20).map((w) => w.start + 0.01), 0.04), 1);
  assert.ok(shareNearWordStarts(dense, dense.slice(0, 20).map((w) => w.start + 0.2), 0.04) < 0.2);
});

test("speech: spokenNumbers reads digits and number words", () => {
  const n = spokenNumbers("A hundred million vectors, seven hundred sixty eight dimensions, seventy-seven billion operations, 1,000 checks, two to three times");
  for (const v of [1e8, 768, 77e9, 1000, 2, 3]) assert.ok(n.includes(v), `missing ${v} in ${n}`);
  assert.deepEqual(spokenNumbers("no numbers here"), []);
});

test("speech: spoken year phrases retain their year values", () => {
  assert.deepEqual(
    spokenNumbers("seventeen seventy-six, nineteen eighty four, twenty twenty-four, twenty fourteen"),
    [1776, 1984, 2024, 2014],
  );
  assert.deepEqual(
    spokenNumbers("twenty one items, twenty two parts, twenty five percent, twenty nine total"),
    [21, 22, 25, 29],
  );
  assert.deepEqual(spokenNumbers("seventeen hundred million"), [1_700_000_000]);
});

test("speech: caption words are matched against what is said near that moment", () => {
  const narration: Narration = { words: WORDS, text: "", timed: true };
  assert.equal(captionMatch("hop down the layers", narration, 1, 4), 1);
  assert.equal(captionMatch("completely different words", narration, 1, 4), 0);
  assert.equal(captionMatch("then stop", narration, 1, 0.5), 0, "words outside the time window do not count");
  assert.equal(captionMatch("a", narration, 1), null);
});

// ---- film data -------------------------------------------------------------------------------------

// A small node-graph film whose shots look at the given nodes with the given stage and move.
function nodeFilm(shots: Array<{ look: string; stage?: "anchor" | "frame" | "none"; move?: "pan" | "hold" | "cut"; zoom?: number }>): Film {
  return parseFilm({
    id: "t-film",
    title: "T",
    fps: 30,
    chapters: ["One"],
    canvas: {
      nodes: [
        { id: "a", label: "A", x: 0, y: 0 },
        { id: "b", label: "B", x: 1600, y: 0 },
        { id: "c", label: "C", x: 3200, y: 800 },
      ],
      edges: [{ from: "a", to: "b" }],
    },
    shots: shots.map((s, i) => ({ id: `s${i}`, dur: 6, look: s.look, stage: s.stage ?? "anchor", move: i === 0 ? "cut" : (s.move ?? "pan"), zoom: s.zoom ?? 1, blocks: [{ c: "TextReveal", text: "A line" }] })),
  });
}

test("source: a node-graph film that pans between nodes has camera moves, a held one has none", () => {
  const moving = readFilmFacts(nodeFilm([{ look: "a" }, { look: "b" }, { look: "c" }, { look: "a" }]));
  assert.equal(moving.camera.kind, "node-graph");
  assert.ok(moving.camera.moves.length >= 2, `moves ${moving.camera.moves.length}`);
  assert.ok(moving.camera.maxSpeed > 0);
  const held = readFilmFacts(nodeFilm([{ look: "a" }, { look: "b", move: "hold" }, { look: "c", move: "cut" }]));
  assert.equal(held.camera.moves.length, 0);
  assert.equal(held.kind, "node-graph");
});

test("source: node-graph stage persistence follows which shots keep the canvas up", () => {
  const kept = readFilmFacts(nodeFilm([{ look: "a" }, { look: "b" }, { look: "c" }]));
  assert.ok(kept.boundaries.every((b) => b.kept === b.outgoing && b.outgoing > 0));
  const cleared = readFilmFacts(nodeFilm([{ look: "a" }, { look: "b", stage: "none" }, { look: "c" }]));
  assert.equal(cleared.boundaries[0].kept, 0, "a spine shot closes the canvas");
  assert.equal(cleared.boundaries[1].outgoing, 0);
});

test("source: node overlap on the canvas is reported", () => {
  const film = nodeFilm([{ look: "a" }, { look: "b" }]);
  film.canvas.nodes[1].x = 100;
  assert.deepEqual(readFilmFacts(film).nodeOverlaps, ["a / b"]);
});

// A scene film with two shots whose elements carry (or do not carry) across the boundary at 6 s.
function sceneFilm(carry: boolean): Film {
  const clip = (clipId: string, target: string, property: string, from: number, to: number, startFrame: number, durationFrames: number) => ({ clipId, targets: [target], property, from, to, startFrame, durationFrames });
  const clips = [
    clip("a-in", "a", "opacity", 0, 1, 0, 10),
    clip("b-in", "b", "opacity", 0, 1, 0, 10),
    carry ? clip("a-move", "a", "translateX", 0, 100, 150, 40) : clip("a-out", "a", "opacity", 1, 0, 170, 10),
    carry ? clip("b-keep", "b", "scale", 1, 1.4, 160, 30) : clip("b-out", "b", "opacity", 1, 0, 170, 10),
  ];
  return parseFilm({
    id: "t-scene",
    title: "T",
    fps: 30,
    chapters: ["One"],
    canvas: { nodes: [{ id: "a", label: "A", x: 0, y: 0 }, { id: "b", label: "B", x: 400, y: 0 }], edges: [{ from: "a", to: "b" }] },
    scene: {
      schemaVersion: "1.0.0", sceneId: "s", fps: 30, durationFrames: 360, audioSource: "x.wav", audioDurationMs: 12000, sceneSize: { w: 1920, h: 1920 },
      background: { assetId: "bg", svgSource: "videos/x/visuals/bg.svg", position: { x: 0, y: 0 }, scale: 1, rotation: 0, opacity: 1, animation: { timelineId: "t", clips } },
      props: [],
    },
    shots: [{ id: "s0", dur: 6, look: "a", move: "cut", blocks: [{ c: "TextReveal", text: "One" }] }, { id: "s1", dur: 6, look: "b", blocks: [{ c: "TextReveal", text: "Two" }] }],
  });
}

test("source: scene elements that stay and transform across a boundary count as carry-over", () => {
  const kept = readFilmFacts(sceneFilm(true));
  assert.equal(kept.kind, "scene");
  assert.equal(kept.boundaries[0].outgoing, 2);
  assert.equal(kept.boundaries[0].kept, 2);
  assert.equal(kept.boundaries[0].transformed, 2);
  assert.equal(kept.camera.available, false, "the scene engine has no camera track yet");
  const cleared = readFilmFacts(sceneFilm(false));
  assert.equal(cleared.boundaries[0].kept, 0);
  assert.ok(kept.clipStarts.includes(5), "a clip starting at frame 150 is a cue at 5 s");
});

test("source: scene camera detects constant-zoom pans from its keyframes", () => {
  const film = sceneFilm(true);
  const canonicalScene = {
    ...film.scene,
    camera: {
      keyframes: [
        { frame: 0, center: { x: 960, y: 960 }, zoom: 1 },
        { frame: 30, center: { x: 1100, y: 960 }, zoom: 1 },
      ],
    },
  };
  const facts = readFilmFacts({ ...film, scene: canonicalScene as unknown as Film["scene"] });
  assert.equal(facts.camera.available, true);
  assert.equal(facts.camera.moves.length, 1);
  assert.equal(facts.camera.moves[0].zoomRatio, 1);
  assert.ok(facts.camera.moves[0].shiftWidth >= 0.04);
  assert.deepEqual(facts.cameraKeyframes, [0, 1]);
});

test("source: entering scene targets hold initial opacity and SVG assets stay visible", () => {
  const clip = (clipId: string, target: string, property: string, from: number, to: number, startFrame: number, durationFrames: number) => ({ clipId, targets: [target], property, from, to, startFrame, durationFrames });
  const film = parseFilm({
    id: "t-scene-entering",
    title: "T",
    fps: 30,
    chapters: ["One"],
    canvas: { nodes: [{ id: "a", label: "A", x: 0, y: 0 }, { id: "b", label: "B", x: 400, y: 0 }], edges: [{ from: "a", to: "b" }] },
    scene: {
      schemaVersion: "1.0.0", sceneId: "s", fps: 30, durationFrames: 360, audioSource: "x.wav", audioDurationMs: 12000, sceneSize: { w: 1920, h: 1920 },
      background: {
        assetId: "bg", svgSource: "videos/x/visuals/bg.svg", position: { x: 0, y: 0 }, scale: 1, rotation: 0, opacity: 1,
        animation: {
          timelineId: "t",
          clips: [
            clip("a-in", "a", "opacity", 0, 1, 0, 10),
            clip("b-in", "b", "opacity", 0, 1, 180, 10),
          ],
        },
      },
      props: [],
      actors: [],
    },
    shots: [
      { id: "s0", dur: 6, look: "a", move: "cut", blocks: [{ c: "TextReveal", text: "One" }] },
      { id: "s1", dur: 6, look: "b", blocks: [{ c: "TextReveal", text: "Two" }] },
    ],
  });
  const facts = readFilmFacts(film);
  const shot0 = facts.planShots![0];
  const shot1 = facts.planShots![1];
  assert.equal(shot0.visibleAtStart.includes("b"), false);
  assert.equal(shot0.visibleAtEnd.includes("b"), false);
  assert.equal(shot1.visibleAtEnd.includes("b"), true);
});

test("source: the designed fixture package loads its plan and per-shot scene facts", () => {
  const packageDir = path.join(process.cwd(), "test_fixtures/packages/speculative-decoding-designed");
  const loaded = loadFilmFacts(path.join(packageDir, "film.json"));
  assert.equal(loaded.facts.lookPlan?.schema, "aideos.look/1");
  assert.equal(loaded.facts.planShots?.length, loaded.film.shots.length);
  assert.ok(loaded.facts.cameraKeyframes && loaded.facts.cameraKeyframes.length > 0);
});

// ---- criteria --------------------------------------------------------------------------------------

const VIDEO: VideoFacts = { path: "x.mp4", durationSec: 60, width: 1920, height: 1080, fps: 30, hasAudio: true, audioDurationSec: 60 };
const RENDER: RenderFacts = { persistence: { median: 0.85, p10: 0.6, min: 0.3, weakest: [], samples: 100 }, stageClearTimes: [], hardCutTimes: [], staticRuns: [], blankRuns: [], meanCoverage: 0.04, samples: [], ocrRan: true };

// Builds review inputs with the given overrides on top of a healthy default.
function inputs(over: Partial<ReviewInputs> = {}, samples: RenderFacts["samples"] = []): ReviewInputs {
  return { video: VIDEO, render: { ...RENDER, samples }, film: null, narration: null, loudness: { integratedLufs: -16, truePeakDb: -3 }, silences: [], ...over };
}

const sample = (t: number, over: Partial<RenderFacts["samples"][number]> = {}) => ({ t, words: 10, hasCaption: true, captionLines: 1, captionText: "hop down the layers", smallWords: 1, lowContrastWords: 0, overlaps: 0, offSafe: 0, numbers: [], minHeight: 30, ...over });
const byKey = (rs: ReturnType<typeof evaluateCriteria>, key: string) => rs.find((c) => c.key === key)!;

test("criteria: a healthy video passes every gate it can be measured on and skips what it cannot", () => {
  const samples = Array.from({ length: 30 }, (_, i) => sample(i * 2 + 1));
  const rs = evaluateCriteria(inputs({}, samples));
  for (const key of ["persistent-stage", "captions", "readability", "overlap", "audio-sync"]) assert.equal(byKey(rs, key).status, "pass", key);
  assert.equal(byKey(rs, "camera").status, "skipped", "camera is never read from pixels");
  assert.equal(byKey(rs, "grounding").status, "skipped", "no narration, nothing to ground against");
  assert.ok(rs.every((c) => c.status !== "skipped" || c.score === null));
});

test("criteria: a video with no captions, a blank stretch and small text fails the gates with evidence", () => {
  const samples = Array.from({ length: 30 }, (_, i) => sample(i * 2 + 1, { hasCaption: false, captionLines: 0, smallWords: 8 }));
  const render: RenderFacts = { ...RENDER, blankRuns: [{ start: 10, end: 12 }], samples };
  const rs = evaluateCriteria(inputs({ render }));
  assert.equal(byKey(rs, "captions").status, "fail");
  assert.equal(byKey(rs, "captions").metrics.coverage, 0);
  assert.equal(byKey(rs, "persistent-stage").status, "fail");
  assert.equal(byKey(rs, "readability").status, "fail");
  assert.ok(byKey(rs, "persistent-stage").evidence.some((e) => Math.abs(e.t - 11) < 0.01), "the middle of the blank stretch is evidence");
  assert.ok(byKey(rs, "captions").evidence.length > 0);
  assert.ok(byKey(rs, "captions").fix);
});

// Owner decision of 2026-12-25: how much of the stage stays from beat to beat is the author's choice.
test("criteria: a film that changes its whole picture often passes; a blank picture fails, unless the plan sets a free tempo", () => {
  const stage = (render: Partial<RenderFacts>, over: Partial<ReviewInputs> = {}) => byKey(evaluateCriteria(inputs({ render: { ...RENDER, ...render }, ...over })), "persistent-stage");
  const changing = stage({ persistence: { ...RENDER.persistence!, median: 0.2 }, stageClearTimes: [10, 20, 30, 40] });
  assert.equal(changing.status, "pass");
  assert.equal(changing.metrics.stageClearEvents, 4, "still measured");
  assert.equal(stage({ blankRuns: [{ start: 5, end: 5.4 }] }).status, "pass", "a blink between two pictures");
  const blank = { blankRuns: [{ start: 5, end: 7 }] };
  assert.equal(stage(blank).status, "fail");
  assert.equal(stage(blank, { production: { tempo: "free" } }).status, "pass");
  assert.equal(stage({ blankRuns: undefined }).status, "skipped", "frames nobody read are not a pass");
});

test("criteria: a free tempo is measured and not judged, but stray cuts still fail it", () => {
  const slow: Partial<ReviewInputs> = { render: { ...RENDER, staticRuns: [{ start: 10, end: 16 }] }, silences: [{ start: 20, end: 24 }] };
  const pacing = (over: Partial<ReviewInputs>) => byKey(evaluateCriteria(inputs(over)), "pacing");
  assert.equal(pacing(slow).status, "fail");
  assert.equal(pacing({ ...slow, production: { tempo: "free" } }).status, "pass");
  assert.equal(pacing({ render: { ...RENDER, hardCutTimes: [5, 10, 15, 20] }, production: { tempo: "free" } }).status, "fail");
});

test("criteria: a cut where a beat starts is planned and never counts against the film", () => {
  const film = { ...readFilmFacts(nodeFilm([{ look: "a" }, { look: "b" }])), durationSec: 60, shotBoundaries: [5, 10, 15, 20] };
  const pacing = byKey(evaluateCriteria(inputs({ film, render: { ...RENDER, hardCutTimes: [5, 10, 15, 20] } })), "pacing");
  assert.equal(pacing.metrics.unplannedCuts, 0);
  assert.doesNotMatch(pacing.summary, /hard cuts/);
});

test("criteria: captions are only required over narrated time", () => {
  const narration: Narration = { words: [{ word: "hop", start: 0, end: 1 }, { word: "down", start: 1, end: 2 }, { word: "the", start: 2, end: 3 }, { word: "layers", start: 3, end: 5 }], text: "hop down the layers", timed: true };
  const samples = [sample(1), sample(3), sample(40, { hasCaption: false, captionLines: 0 }), sample(50, { hasCaption: false, captionLines: 0 })];
  assert.equal(byKey(evaluateCriteria(inputs({ narration }, samples)), "captions").status, "pass", "unnarrated moments need no caption");
  const asked = evaluateCriteria(inputs({}, samples));
  assert.equal(byKey(asked, "captions").status, "fail", "without timings every non-silent moment is narrated");
});

test("criteria: caption text that is not the narration fails, a third caption line fails", () => {
  const narration: Narration = { words: [{ word: "something", start: 0, end: 59 }], text: "something", timed: true };
  const samples = Array.from({ length: 10 }, (_, i) => sample(i * 2 + 1));
  assert.equal(byKey(evaluateCriteria(inputs({ narration }, samples)), "captions").status, "fail");
  const tall = Array.from({ length: 10 }, (_, i) => sample(i * 2 + 1, { captionLines: 3 }));
  assert.equal(byKey(evaluateCriteria(inputs({}, tall)), "captions").status, "fail");
});

// Owner decision of 2026-12-25: how often the camera moves is the author's choice, so only a move too fast to follow fails.
test("criteria: camera comes from film data; a still camera passes and a move too fast to follow fails", () => {
  const sceneFacts = readFilmFacts(sceneFilm(true));
  assert.equal(byKey(evaluateCriteria(inputs({ film: sceneFacts })), "camera").status, "pass");
  const moving = readFilmFacts(nodeFilm([{ look: "a" }, { look: "a", zoom: 1.1 }, { look: "a", zoom: 1.2 }]));
  const ok = byKey(evaluateCriteria(inputs({ film: moving, video: { ...VIDEO, durationSec: 24, audioDurationSec: 24 } })), "camera");
  assert.equal(ok.status, "pass");
  const tooFast = { ...moving, camera: { ...moving.camera, maxSpeed: 0.9 } };
  assert.equal(byKey(evaluateCriteria(inputs({ film: tooFast, video: { ...VIDEO, durationSec: 24, audioDurationSec: 24 } })), "camera").status, "fail");
});

test("criteria: look plan adherence passes matching scene data and fails measured mismatches without gating", () => {
  const lookPlan: LookPlan = {
    schema: "aideos.look/1",
    decidedBy: { agent: "test", model: "test", at: "now" },
    film: {
      mode: "scene", stage: "one stage", cast: [{ id: "object", what: "object", enters: "shot-1", changes: [] }],
      camera: [
        { at: "shot-1", pose: "wide establishing view", why: "establish" },
        { at: "shot-2", pose: "wide payoff view", why: "payoff" },
      ],
      palette: { bg: "#000000", accent: "#ffffff" }, captions: { position: "bottom", kineticColumn: false }, headlines: "none",
    },
    shots: [
      { id: "shot-1", treatment: "scene", carries: ["object"], cue: "moves", criterion: "mechanism", why: "object moves" },
      { id: "shot-2", treatment: "scene", carries: ["object"], cue: "turns", criterion: "mechanism", why: "object turns" },
    ],
  };
  const filmFacts: FilmFacts = {
    filmId: "plan-fixture", kind: "scene", durationSec: 10, fps: 30, shotBoundaries: [5], shotDurations: [5, 5],
    camera: { available: true, kind: "scene-track", moves: [], driftOnly: 0, maxSpeed: 0 },
    boundaries: [], clipStarts: [], nodeOverlaps: [], voiceoverSec: 10, lookPlan,
    cameraKeyframes: [1, 6],
    planShots: [
      { id: "shot-1", startSec: 0, endSec: 5, stage: "none", visibleAtStart: ["object"], visibleAtEnd: ["object"], motions: [{ castId: "object", startSec: 1 }] },
      { id: "shot-2", startSec: 5, endSec: 10, stage: "none", visibleAtStart: ["object"], visibleAtEnd: ["object"], motions: [{ castId: "object", startSec: 6 }] },
    ],
  };
  const narration: Narration = { words: [
    { word: "moves", start: 1, end: 1.3 }, { word: "object", start: 2, end: 2.3 },
    { word: "turns", start: 6, end: 6.3 }, { word: "again", start: 7, end: 7.3 },
  ], text: "moves object turns again", timed: true };
  const result = byKey(evaluateCriteria(inputs({ film: filmFacts, narration })), "plan-adherence");
  assert.equal(result.status, "pass");
  assert.equal(result.gate, false);
  assert.equal(result.metrics.visibleCarriedObjects, 1);
  assert.equal(result.metrics.cameraPoses, 2);

  const failedFacts: FilmFacts = {
    ...filmFacts,
    cameraKeyframes: [],
    planShots: filmFacts.planShots!.map((shot, index) => ({
      ...shot,
      stage: index === 0 ? "anchor" : shot.stage,
      visibleAtStart: index === 1 ? [] : shot.visibleAtStart,
      visibleAtEnd: shot.visibleAtEnd,
      motions: [],
    })),
  };
  const failed = byKey(evaluateCriteria(inputs({ film: failedFacts, narration })), "plan-adherence");
  assert.equal(failed.status, "fail");
  assert.equal(failed.gate, false);
  assert.match(failed.summary, /within 0.4s of its cue/);
  assert.match(failed.summary, /clears the scene/);
  assert.match(failed.summary, /not visible on both sides/);
  assert.match(failed.summary, /no ordered camera keyframe/);

  const repeatedCueNarration: Narration = {
    words: [
      { word: "data", start: 1, end: 1.3 }, { word: "moves", start: 2, end: 2.3 },
      { word: "turns", start: 6, end: 6.3 }, { word: "data", start: 8, end: 8.3 },
    ],
    text: "data moves turns data",
    timed: true,
  };
  const repeatedPlan: LookPlan = {
    ...lookPlan,
    shots: [
      { id: "shot-1", treatment: "scene", carries: ["object"], cue: "data", criterion: "mechanism", why: "stage" },
      { id: "shot-2", treatment: "scene", carries: ["object"], cue: "data", criterion: "mechanism", why: "stage" },
    ],
  };
  const repeatedFacts: FilmFacts = {
    ...filmFacts,
    lookPlan: repeatedPlan,
    planShots: [
      { id: "shot-1", startSec: 0, endSec: 5, stage: "none", visibleAtStart: ["object"], visibleAtEnd: ["object"], motions: [{ castId: "object", startSec: 1 }] },
      { id: "shot-2", startSec: 5, endSec: 10, stage: "none", visibleAtStart: ["object"], visibleAtEnd: ["object"], motions: [{ castId: "object", startSec: 8 }] },
    ],
  };
  const repeatedResult = byKey(evaluateCriteria(inputs({ film: repeatedFacts, narration: repeatedCueNarration })), "plan-adherence");
  assert.equal(repeatedResult.status, "pass");
  assert.equal(repeatedResult.metrics.sceneMotionShots, 2);
});

test("criteria: audio sync catches a length mismatch and a shot boundary through a word", () => {
  const drifted = byKey(evaluateCriteria(inputs({ video: { ...VIDEO, audioDurationSec: 61 } })), "audio-sync");
  assert.equal(drifted.status, "fail");
  const narration: Narration = { words: WORDS, text: "", timed: true };
  const film = { ...readFilmFacts(nodeFilm([{ look: "a" }, { look: "b" }])), shotBoundaries: [1.2], durationSec: 60 };
  const cut = byKey(evaluateCriteria(inputs({ film, narration })), "audio-sync");
  assert.equal(cut.status, "fail");
  assert.match(cut.summary, /cut through a spoken word/);
  assert.equal(byKey(evaluateCriteria(inputs({ video: { ...VIDEO, hasAudio: false, audioDurationSec: null } })), "audio-sync").status, "skipped");
});

test("source: each output carries its own end card span and the spoken line's words", () => {
  const spoken = { ...nodeFilm([{ look: "a" }, { look: "b" }]), endCardVoice: { src: "videos/t-film/endcard/voiceover.wav", text: "like and subscribe.", durationSec: 1.5, fingerprint: "f", words: [{ word: "like", start: 0, end: 0.4 }, { word: "and", start: 0.45, end: 0.6 }, { word: "subscribe.", start: 0.65, end: 1.5 }] } };
  const long = readFilmFacts(spoken).endCard!;
  assert.equal(long.startSec, 12);
  assert.equal(long.endSec, 18);
  assert.deepEqual(long.words.map((w) => w.word), ["like", "and", "subscribe."]);
  assert.equal(long.words[0].start, 12.3);
  const reel = readFilmFacts(spoken, { width: 1080, height: 1920 }).endCard!;
  assert.equal(reel.endSec - reel.startSec, 3);
});

test("criteria: the end card is part of the delivered length and its line is captioned narration", () => {
  const story = { ...readFilmFacts(nodeFilm([{ look: "a" }, { look: "b" }])), durationSec: 54, shotBoundaries: [] };
  const card = { startSec: 54, endSec: 60, words: [{ word: "like", start: 55, end: 55.4 }, { word: "and", start: 55.45, end: 55.6 }, { word: "subscribe.", start: 55.65, end: 56.4 }] };
  assert.equal(byKey(evaluateCriteria(inputs({ film: { ...story, endCard: card } })), "audio-sync").status, "pass", "54 s story + 6 s card = the 60 s video");
  const without = byKey(evaluateCriteria(inputs({ film: { ...story, endCard: null } })), "audio-sync");
  assert.equal(without.status, "fail");
  assert.match(without.summary, /add up to 54 s but the rendered video is 60 s/);

  const narration: Narration = { words: [{ word: "hop", start: 0, end: 1 }, { word: "down", start: 1, end: 2 }, { word: "the", start: 2, end: 3 }, { word: "layers", start: 3, end: 5 }], text: "hop down the layers", timed: true };
  const uncaptioned = [sample(1), sample(3), sample(55.5, { hasCaption: false, captionLines: 0 }), sample(56, { hasCaption: false, captionLines: 0 })];
  assert.equal(byKey(evaluateCriteria(inputs({ narration, film: { ...story, endCard: card } }, uncaptioned)), "captions").status, "fail", "the spoken card line needs its caption");
  const captioned = [sample(1), sample(3), sample(55.5, { captionText: "like and subscribe." }), sample(56, { captionText: "like and subscribe." })];
  const ok = byKey(evaluateCriteria(inputs({ narration, film: { ...story, endCard: card } }, captioned)), "captions");
  assert.equal(ok.status, "pass");
  assert.equal(ok.metrics.captionWordMatch, 1);
  assert.equal(byKey(evaluateCriteria(inputs({ narration, film: { ...story, endCard: { ...card, words: [] } } }, uncaptioned)), "captions").status, "pass", "a silent card needs no caption");
});

test("criteria: untimed silence on a delayed end-card line is excluded while story dead air still fails", () => {
  const story = { ...readFilmFacts(nodeFilm([{ look: "a" }, { look: "b" }])), durationSec: 54, shotBoundaries: [] };
  const card = { startSec: 54, endSec: 60, words: [] };
  const review = (silences: ReviewInputs["silences"]) => byKey(evaluateCriteria(inputs({ film: { ...story, endCard: card }, silences })), "pacing");
  const delayedLine = review([{ start: 54, end: 58.5 }]);
  assert.equal(delayedLine.metrics.deadAirStretches, 0);
  assert.equal(delayedLine.status, "pass");
  const genuineStoryGap = review([{ start: 20, end: 24.5 }, { start: 54, end: 58.5 }]);
  assert.equal(genuineStoryGap.metrics.deadAirStretches, 1);
  assert.equal(genuineStoryGap.status, "fail");
});

test("criteria: pacing fails cuts away from any beat, loudness fails a hot mix, grounding fails unspoken numbers", () => {
  const cuts = byKey(evaluateCriteria(inputs({ render: { ...RENDER, hardCutTimes: [5, 10, 15, 20] } })), "pacing");
  assert.equal(cuts.status, "fail");
  assert.equal(byKey(evaluateCriteria(inputs({ loudness: { integratedLufs: -9, truePeakDb: 0 } })), "loudness").status, "fail");
  const narration: Narration = { words: [], text: "a hundred million vectors in seven hundred sixty eight dimensions", timed: false };
  const samples = [sample(1, { numbers: ["768", "100,000,000", "64", "01"] })];
  const g = byKey(evaluateCriteria(inputs({ narration }, samples)), "grounding");
  assert.equal(g.status, "fail");
  assert.equal(g.metrics.ungrounded, 1, "only 64 is never said; 01 is a chapter number");
});

test("criteria: cue timing needs word timings and a lift over chance", () => {
  const film = readFilmFacts(sceneFilm(true));
  assert.equal(byKey(evaluateCriteria(inputs({ film })), "cue-timing").status, "skipped");
  const words = Array.from({ length: 40 }, (_, i) => ({ word: `w${i}`, start: i * 0.3, end: i * 0.3 + 0.2 }));
  const aimed = { ...film, clipStarts: words.slice(0, 20).map((w) => w.start) };
  const loose = { ...film, clipStarts: words.slice(0, 20).map((w) => w.start + 0.15) };
  const narration: Narration = { words, text: "", timed: true };
  const aimedResult = byKey(evaluateCriteria(inputs({ film: aimed, narration })), "cue-timing");
  assert.equal(aimedResult.status, "pass");
  assert.equal(aimedResult.metrics.clipStarts, 20);
  assert.match(aimedResult.summary, /of 20 SVG clip starts sit within/);
  assert.equal(byKey(evaluateCriteria(inputs({ film: loose, narration })), "cue-timing").status, "fail");
});

// ---- end to end ------------------------------------------------------------------------------------

// Renders a synthetic 1920x1080 video with ffmpeg: a persistent stage ("stable"), one replaced every 3 s ("cleared") or one that goes blank from 9 to 12 s ("blank").
function synth(name: string, kind: "stable" | "cleared" | "blank", extra: string[] = []): string {
  const out = path.join(TMP, `${name}.mp4`);
  const boxes = (x: number, enable: string) => [0, 1, 2, 3].map((k) => `drawbox=x=${x + k * 260}:y=${180 + (k % 2) * 300}:w=200:h=200:color=white@1:t=fill:enable='${enable}'`).join(",");
  const stage =
    kind !== "cleared"
      ? `${boxes(300, kind === "blank" ? "not(between(t,9,12))" : "1")}[base];color=c=white:s=120x120:r=10:d=24[box];[base][box]overlay=x='300+20*t':y=800${kind === "blank" ? ":enable='not(between(t,9,12))'" : ""}`
      : `${boxes(100, "lt(mod(t,6),3)")},${boxes(900, "between(mod(t,6),3.4,6)")}`;
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x0a0a0b:s=1920x1080:r=10:d=24", "-f", "lavfi", "-i", "sine=frequency=220:duration=24", "-vf", stage, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", ...extra, out]);
  assert.equal(r.status, 0, r.stderr?.toString());
  return out;
}

test("review: a steady stage and one replaced every beat both pass, a stage that goes blank fails with evidence frames", { skip: !HAVE_FFMPEG }, async () => {
  const stable = await reviewVideo({ target: synth("stable", "stable"), outDir: path.join(TMP, "out-stable"), skipOcr: true });
  const cleared = await reviewVideo({ target: synth("cleared", "cleared"), outDir: path.join(TMP, "out-cleared"), skipOcr: true });
  const blank = await reviewVideo({ target: synth("blank", "blank"), outDir: path.join(TMP, "out-blank"), skipOcr: true });
  const st = byKey(stable.criteria, "persistent-stage");
  const cl = byKey(cleared.criteria, "persistent-stage");
  assert.equal(st.status, "pass", st.summary);
  assert.equal(cl.status, "pass", cl.summary);
  assert.equal(byKey(blank.criteria, "persistent-stage").status, "fail");
  assert.ok((st.metrics.layoutCorrelationMedian as number) > (cl.metrics.layoutCorrelationMedian as number));
  assert.ok((cl.metrics.stageClearEvents as number) >= 3);
  assert.equal(stable.passed, true);
  assert.deepEqual(cleared.gateFailures, []);
  assert.deepEqual(blank.gateFailures, ["persistent-stage"]);
  assert.equal(byKey(stable.criteria, "captions").status, "skipped", "OCR was skipped, so captions are unmeasured, not passed");
  // The report and an evidence frame for each failing criterion's first moment were written.
  const written = JSON.parse(fs.readFileSync(path.join(TMP, "out-blank", "review.json"), "utf8"));
  assert.equal(written.schema, "aideos.review/1");
  assert.equal(written.passed, false);
  const frame = written.criteria.find((c: { key: string }) => c.key === "persistent-stage").evidence[0].frame as string;
  assert.ok(frame && fs.existsSync(path.join(TMP, "out-blank", frame)), `evidence frame ${frame}`);
  assert.ok(written.recommendations[0].startsWith("[gate] No blank or broken frames"));
  assert.ok(byKey(stable.criteria, "loudness").metrics.integratedLufs !== undefined);
  type Measured = { key: string; score: number | null; summary: string; metrics: Record<string, unknown>; threshold: Record<string, unknown>; evidence: unknown[] };
  const measuredKeys = ["persistent-stage", "pacing", "audio-sync", "loudness"];
  const measured = (key: string) => written.criteria.find((c: Measured) => c.key === key) as Measured;
  const inRange = (value: unknown, min: number, max: number, label: string) => assert.ok(typeof value === "number" && Number.isFinite(value) && value >= min && value <= max, `${label} ${String(value)} is outside ${min}..${max}`);
  // Encoder-sensitive measurements (libx264 and aac output differs by ffmpeg build) are checked as plausible ranges and left out of the captured report.
  for (const field of ["durationSec", "containerDurationSec", "audioDurationSec"]) inRange(written.video[field], 23.5, 24.5, `video.${field}`);
  inRange(written.meanScore, 0, 4, "meanScore");
  for (const key of measuredKeys) inRange(measured(key).score, 0, 4, `${key} score`);
  const stage = measured("persistent-stage");
  const stageMetrics = stage.metrics;
  inRange(stageMetrics.layoutCorrelationMedian, -1, 1, "layoutCorrelationMedian");
  inRange(stageMetrics.layoutCorrelationP10, -1, 1, "layoutCorrelationP10");
  inRange(stageMetrics.stageClearEvents, 0, 24, "stageClearEvents");
  inRange(stageMetrics.stageClearsPer30s, 0, 30, "stageClearsPer30s");
  assert.ok(stage.evidence.length > 0, "the captured persistent-stage fail carries evidence");
  const pacing = measured("pacing");
  const pacingMetrics = pacing.metrics;
  const pacingLimits = pacing.threshold as { staticRunMaxSec: number; hardCutsPerMinMax: number };
  inRange(pacingMetrics.longestStaticSec, 0, 24, "longestStaticSec");
  inRange(pacingMetrics.hardCuts, 0, 240, "hardCuts");
  inRange(pacingMetrics.hardCutsPerMin, 0, 600, "hardCutsPerMin");
  assert.ok((pacingMetrics.longestStaticSec as number) > pacingLimits.staticRunMaxSec || (pacingMetrics.hardCutsPerMin as number) > pacingLimits.hardCutsPerMinMax, "the captured pacing fail needs a hold or a cut rate over its threshold");
  assert.ok(pacing.evidence.length > 0, "the captured pacing fail carries evidence");
  const syncLimits = measured("audio-sync").threshold as { lengthToleranceSec: number };
  inRange(measured("audio-sync").metrics.audioVideoLengthDiffSec, 0, syncLimits.lengthToleranceSec / 2, "audioVideoLengthDiffSec");
  const loudness = measured("loudness");
  const loudnessLimits = loudness.threshold as { lufsMin: number };
  inRange(loudness.metrics.integratedLufs, -40, loudnessLimits.lufsMin - 1e-9, "integratedLufs (the captured loudness fail needs it under the window)");
  inRange(loudness.metrics.truePeakDb, -30, 0, "truePeakDb");
  const placeholder = (value: unknown) => (typeof value === "number" ? "<measured>" : value);
  const deterministicMetrics = new Set(["deadAirStretches", "shotBoundariesChecked", "blankFrameRuns"]);
  const captured = {
    ...written,
    subject: "synthetic-blank.mp4",
    createdAt: "<captured timestamp>",
    video: { ...written.video, path: "synthetic-blank.mp4", durationSec: "<measured>", containerDurationSec: "<measured>", audioDurationSec: "<measured>" },
    criteria: written.criteria.map((c: Measured) =>
      measuredKeys.includes(c.key)
        ? { ...c, score: placeholder(c.score), summary: "<measured summary>", metrics: Object.fromEntries(Object.entries(c.metrics).map(([k, v]) => [k, deterministicMetrics.has(k) ? v : placeholder(v)])), evidence: c.evidence.length ? ["<measured evidence>"] : [] }
        : c,
    ),
    meanScore: "<measured>",
    outDir: "<review output directory>",
  };
  expectFile(formatForReview(captured), "review/review-report.json");
});

test("review: a film that wants no voice, music or captions is not blamed for lacking them, one that wants a voice is", { skip: !HAVE_FFMPEG }, async () => {
  const mp4 = path.join(TMP, "silent.mp4"), film = path.join(TMP, "silent.film.json");
  const drawn = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=640x360:r=10:d=24", "-c:v", "libx264", "-pix_fmt", "yuv420p", mp4]);
  assert.equal(drawn.status, 0, drawn.stderr?.toString());
  // A film.json as somebody writes it by hand: settings with a default are left out, as they are in films older than the default.
  const written = (production: object, title = "Silent") => ({
    id: "silent-film", title, fps: 30, chapters: ["One"], production,
    canvas: { nodes: [{ id: "a", label: "A", x: 0, y: 0 }, { id: "b", label: "B", x: 1600, y: 0 }], edges: [{ from: "a", to: "b" }] },
    shots: [0, 1, 2, 3].map((i) => ({ id: `s${i}`, dur: 6, look: "a", move: i === 0 ? "cut" : "pan", blocks: [{ c: "TextReveal", text: "A line" }] })),
  }) as unknown as Film;
  // The renderer records the film as it reads it from the file.
  const gates = async (made: Film, now = made) => {
    fs.writeFileSync(film, JSON.stringify(now));
    fs.writeFileSync(`${mp4}.render.json`, JSON.stringify({ renderer: "native", output: { format: "long" }, filmHash: renderFilmHash(made), outputHash: await hashFile(mp4) }));
    const { gateFailures, criteria } = await reviewVideo({ target: mp4, film, noWrite: true, skipOcr: true });
    return { failed: gateFailures.filter((key) => key === "captions" || key === "audio-sync"), sync: byKey(criteria, "audio-sync").summary };
  };
  const off = { voice: "off", music: "off", sfx: "off", cta: "off", captions: "off", timeSource: { kind: "shots", seconds: [6, 6, 6, 6] } };
  assert.notEqual(renderFilmHash(written(off)), renderFilmHash(parseFilm(written(off))), "the film as written lacks some defaults");
  assert.deepEqual((await gates(written(off))).failed, []);
  assert.deepEqual((await gates(parseFilm(written(off)))).failed, [], "a film saved by the Studio");

  const wanted = await gates(written({ voice: "on", captions: "on", cta: "off" }));
  assert.deepEqual(wanted.failed, ["audio-sync"]);
  assert.match(wanted.sync, /expects sound but the video has no audio track/);
  assert.deepEqual((await gates(written(off), written(off, "Changed since"))).failed, ["captions", "audio-sync"], "a video of another film proves nothing");
});

// Renders a synthetic 1920x1080 paper-ground video: thin gray stage strokes that hold ("stable") or a stage replaced
// every 3 s ("cleared"), under a dark caption card in the bottom band that narrows for 0.4 s at every phrase change.
function synthLight(name: string, kind: "stable" | "cleared"): string {
  const out = path.join(TMP, `${name}.mp4`);
  const ink = "color=0x5a5a5a:t=fill";
  const boxes = (x: number, enable: string) => [0, 1, 2, 3].map((k) => `drawbox=x=${x + k * 260}:y=${180 + (k % 2) * 300}:w=200:h=200:${ink}:enable='${enable}'`).join(",");
  const stage =
    kind === "stable"
      ? `drawbox=x=300:y=300:w=700:h=24:${ink},drawbox=x=500:y=520:w=600:h=24:${ink}[base];color=c=0x5a5a5a:s=60x60:r=10:d=24[box];[base][box]overlay=x='300+20*t':y=650`
      : `${boxes(100, "lt(mod(t,6),3)")},${boxes(900, "between(mod(t,6),3.4,6)")}`;
  const card = "y=860:h=110:color=0x0a0f1d:t=fill";
  const captions = `drawbox=x=200:w=1520:${card}:enable='lt(mod(t,3),2.6)',drawbox=x=880:w=160:${card}:enable='gte(mod(t,3),2.6)'`;
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0xeeeae0:s=1920x1080:r=10:d=24", "-vf", `${stage},${captions}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", out]);
  assert.equal(r.status, 0, r.stderr?.toString());
  return out;
}

test("review: on a light paper ground caption swaps are not stage clears, a stage replaced every beat is measured as such", { skip: !HAVE_FFMPEG }, async () => {
  const stable = byKey((await reviewVideo({ target: synthLight("light-stable", "stable"), noWrite: true, skipOcr: true })).criteria, "persistent-stage");
  const cleared = byKey((await reviewVideo({ target: synthLight("light-cleared", "cleared"), noWrite: true, skipOcr: true })).criteria, "persistent-stage");
  assert.equal(stable.metrics.captionCardExcluded, true, "the paper ground is light, so the caption card is left out of the stage ink");
  assert.equal(stable.status, "pass", stable.summary);
  assert.equal(stable.metrics.stageClearEvents, 0);
  assert.equal(cleared.metrics.captionCardExcluded, true);
  assert.ok((cleared.metrics.stageClearEvents as number) >= 3, `the replaced stage clears, got ${String(cleared.metrics.stageClearEvents)}`);
});

test("review: the CLI exits 0 when the gates pass, 1 when one fails, 2 when it cannot run", { skip: !HAVE_FFMPEG }, () => {
  const run = (args: string[]) => spawnSync("npx", ["tsx", path.join(__dirname, "../cli.ts"), "review", ...args], { encoding: "utf8", cwd: path.join(__dirname, "../..") });
  const ok = run([synth("cli-stable", "stable"), "--no-ocr", "--out", path.join(TMP, "cli-ok"), "--json"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).passed, true);
  const bad = run([synth("cli-blank", "blank"), "--no-ocr", "--out", path.join(TMP, "cli-bad")]);
  assert.equal(bad.status, 1, bad.stderr);
  assert.match(bad.stdout, /FAIL .*cli-blank\.mp4/);
  const missing = run([path.join(TMP, "nope.mp4")]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /no video/);
});

test("review: a slug that has no film or no rendered video explains what is missing", async () => {
  await assert.rejects(() => reviewVideo({ target: "definitely-not-a-film", noWrite: true }), /neither an mp4 nor a film/);
});

test("review: findSlugVideo checks package renders/ first and falls back to out/", () => {
  const testSlug = `review-slug-test-${Date.now()}`;
  const pkgDir = path.join(getVideosDir(), testSlug);
  const rendersDir = path.join(pkgDir, "renders");
  const repoOut = path.join(__dirname, "../../out");
  const fallbackOut = path.join(repoOut, `${testSlug}-long.mp4`);
  const packageRender = path.join(rendersDir, "long.mp4");

  fs.mkdirSync(pkgDir, { recursive: true });
  fs.mkdirSync(repoOut, { recursive: true });

  try {
    assert.equal(findSlugVideo(testSlug), null);

    fs.writeFileSync(fallbackOut, "dummy video");
    assert.equal(findSlugVideo(testSlug), fallbackOut);

    fs.mkdirSync(rendersDir, { recursive: true });
    fs.writeFileSync(packageRender, "dummy package video");
    assert.equal(findSlugVideo(testSlug), packageRender);
  } finally {
    if (fs.existsSync(fallbackOut)) fs.rmSync(fallbackOut, { force: true });
    if (fs.existsSync(pkgDir)) fs.rmSync(pkgDir, { recursive: true, force: true });
  }
});

const skipCaptionFixture = !HAVE_FFMPEG ? "FFmpeg is missing"
  : !ffmpegHasFilter("drawtext") ? "This FFmpeg lacks drawtext, required to draw the test captions"
  : !HAVE_TESSERACT ? "Tesseract is missing"
  : !FONT ? "No test font installed" : false;
if (process.env.CI === "true" && skipCaptionFixture) throw new Error(skipCaptionFixture);

test("review: burned-in captions at the bottom are read by OCR end to end", { skip: skipCaptionFixture }, async () => {
  const out = path.join(TMP, "captioned.mp4");
  const text = "the quick brown fox jumps over";
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x0a0a0b:s=1920x1080:r=10:d=12", "-vf", `drawtext=fontfile=${FONT}:text='${text}':fontsize=54:fontcolor=white:x=(w-text_w)/2:y=900`, "-c:v", "libx264", "-pix_fmt", "yuv420p", out]);
  assert.equal(r.status, 0, r.stderr?.toString());
  const captioned = await reviewVideo({ target: out, noWrite: true, words: (() => { const f = path.join(TMP, "cap.txt"); fs.writeFileSync(f, text); return f; })() });
  const caps = byKey(captioned.criteria, "captions");
  assert.equal(caps.status, "pass", caps.summary);
  assert.equal(caps.metrics.coverage, 1);
  assert.equal(caps.metrics.captionWordMatch, 1);
  const bare = path.join(TMP, "bare.mp4");
  spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x0a0a0b:s=1920x1080:r=10:d=12", "-c:v", "libx264", "-pix_fmt", "yuv420p", bare]);
  assert.equal(byKey((await reviewVideo({ target: bare, noWrite: true })).criteria, "captions").status, "skipped", "a silent video with no narration has nothing to caption");
});

// Light-style decision (2026-11-28, Phase 1B): a dark caption card on a light paper ground is read, and the gate still fails a missing or faint caption.
test("review: a dark caption card on a light ground passes end to end; a missing or faint caption still fails", { skip: skipCaptionFixture }, async () => {
  const text = "the quick brown fox jumps over";
  const words = path.join(TMP, "light-cap.txt");
  fs.writeFileSync(words, text);
  // Renders 12 s of light paper with an optional dark card and caption text of the given colour.
  const render = (name: string, textColor: string | null) => {
    const out = path.join(TMP, `${name}.mp4`);
    const card = "drawbox=x=420:y=840:w=1080:h=100:color=0x23262e:t=fill";
    const caption = `drawtext=fontfile=${FONT}:text='${text}':fontsize=46:fontcolor=${textColor}:x=(w-text_w)/2:y=868`;
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0xf1ece0:s=1920x1080:r=10:d=12", "-vf", textColor ? `${card},${caption}` : "null", "-c:v", "libx264", "-pix_fmt", "yuv420p", out]);
    assert.equal(r.status, 0, r.stderr?.toString());
    return out;
  };
  const captioned = byKey((await reviewVideo({ target: render("light-captioned", "white"), noWrite: true, words })).criteria, "captions");
  assert.equal(captioned.status, "pass", captioned.summary);
  assert.equal(captioned.metrics.coverage, 1);
  assert.equal(captioned.metrics.captionWordMatch, 1);
  const bare = byKey((await reviewVideo({ target: render("light-bare", null), noWrite: true, words })).criteria, "captions");
  assert.equal(bare.status, "fail", "light paper with no caption is not captioned");
  assert.equal(bare.metrics.coverage, 0);
  const faint = byKey((await reviewVideo({ target: render("light-faint", "0x2f323a"), noWrite: true, words })).criteria, "captions");
  assert.equal(faint.status, "fail", "caption text barely off its card is not a legible caption");
  assert.equal(faint.metrics.coverage, 0);
});

// Reproduces the end-card pacing false positive through the public video review interface.
test("review: a synthetic held end card is excluded from story freezes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-m2-review-"));
  try {
    const video = path.join(dir, "tail.mp4");
    const encoded = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=10:d=12", "-vf", "tpad=stop_mode=clone:stop_duration=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", video]);
    assert.equal(encoded.status, 0, encoded.stderr?.toString());
    const film = nodeFilm([{ look: "a" }, { look: "b" }]);
    const file = path.join(dir, "film.json");
    fs.writeFileSync(file, JSON.stringify(film));
    const result = await reviewVideo({ target: video, film: file, skipOcr: true, noWrite: true });
    const pacing = byKey(result.criteria, "pacing");
    assert.equal(pacing.status, "pass", pacing.summary);
    assert.equal(pacing.metrics.longestStaticSec, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The facts of a committed scene film without characters, drawn on the Three stage with one authored camera track.
function stageCameraMoves(keyframes: Array<[frame: number, x: number]>, viewport: { width: number; height: number }) {
  const film = parseFilm(JSON.parse(fs.readFileSync(path.join(resolvePackageDir("inset-stage"), "film.json"), "utf8")));
  const scene = { ...film.scene!, renderer: "three", camera: { keyframes: keyframes.map(([frame, x]) => ({ frame, center: { x, y: 960 }, zoom: 1 })) } } as typeof film.scene;
  return readFilmFacts({ ...film, scene }, viewport).camera.moves;
}

test("the stage camera is measured in each output; the same pan is a move in the reel but drift in the long cut", () => {
  const pan: Array<[number, number]> = [[0, 960], [30, 960], [90, 1020]];
  assert.equal(stageCameraMoves(pan, { width: 1920, height: 1080 }).length, 0);
  const reel = stageCameraMoves(pan, { width: 1080, height: 1920 });
  assert.equal(reel.length, 1);
  assert.match(reel[0].note, /1080x1920/);
});

test("a there-and-back stage pan remains one projected camera move in the reel", () => {
  const reel = stageCameraMoves([[0, 960], [45, 1080], [90, 960]], { width: 1080, height: 1920 });
  assert.equal(reel.length, 1);
  assert.ok(reel[0].shiftWidth >= 0.04, `projected excursion was ${reel[0].shiftWidth}`);
});

test("SVG scene facts do not depend on the reviewed output, apart from stage visibility and the end card", () => {
  const film = parseFilm(JSON.parse(fs.readFileSync(path.join(resolvePackageDir("inset-stage"), "film.json"), "utf8")));
  const { endCard: longCard, stageSpans: longSpans, ...long } = readFilmFacts(film, { width: 1920, height: 1080 });
  const { endCard: reelCard, stageSpans: reelSpans, ...reel } = readFilmFacts(film, { width: 1080, height: 1920 });
  assert.deepEqual(long, reel);
  assert.ok(longSpans?.length && reelSpans?.length);
  const story = (spans: NonNullable<typeof longSpans>) => spans.filter((span) => span.segment === "story");
  assert.deepEqual(story(longSpans), story(reelSpans));
  assert.notEqual(longSpans[longSpans.length - 1].to, reelSpans[reelSpans.length - 1].to, "each format carries its own end-card duration");
  assert.deepEqual([longCard, reelCard].map((card) => (card ? card.endSec - card.startSec : 0)), [6, 3]);
});
