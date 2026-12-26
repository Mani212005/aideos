/**
 * File Description: On-screen text measurement for `aideos review`.
 * Runs tesseract on full-resolution sample frames (piped as PGM, no temp files) and turns its word
 * boxes into the facts the rubric needs: are captions in the declared card or default bottom band, how many words
 * are too small or too faint to read, does text overlap other text or leave the safe margin, and
 * which numbers are on screen. Sizes are normalised to a 1080 short side so a reel and a wide cut
 * are held to the same standard. Captions are read by a second pass over the caption region alone,
 * redrawn as text against its local background, because whole-frame OCR does not segment a dark
 * caption card on a light ground. The geometry (`analyzeSample`) is pure and unit tested.
 * Inputs and outputs: full-resolution sample frames -> OCR text blocks, bounding boxes, and caption band facts.
 * Used by: backend/review/renderFacts.ts, backend/study/captions.ts, backend/designCheck/pictures.ts.
 */

import { environment } from "../env";

import type { CaptionRect } from "../../src/dl/fullScreenHeroLayout";
import { spawn } from "node:child_process";
import { THRESHOLDS } from "./thresholds";
import { normalizeWord, parseCaptionNumericValue, spokenNumericValues } from "./speech";

/** One word tesseract found, in pixels of the sampled frame. */
export interface OcrWord {
  text: string;
  conf: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** One candidate line read inside the checked caption region, including 1-2 word rows. */
export interface CaptionCandidateRow {
  text: string;
  words: number;
}

/** What one sampled frame shows. */
export interface SampleAnalysis {
  t: number;
  words: number;
  /** The declared card, or default bottom-quarter band, contains caption text. */
  hasCaption: boolean;
  /** Lines of caption-sized text in the band. */
  captionLines: number;
  /** The caption words read in the band, in reading order. */
  captionText: string;
  /** All confident caption-sized rows in the checked region (including 1-2 word rows for scheduled matching). */
  captionCandidateRows?: CaptionCandidateRow[];
  /** Actual pixel rectangle checked for captions at this sample, when resolved. */
  captionRectUsed?: CaptionRect | null;
  /** Scheduled caption phrase expected at this sample time, when supplied by film or sidecar evidence. */
  scheduledCaptionText?: string | null;
  smallWords: number;
  lowContrastWords: number;
  /** Pairs of words whose boxes overlap each other. */
  overlaps: number;
  /** Words closer to the frame edge than the safe margin. */
  offSafe: number;
  /** Numeric tokens on screen. */
  numbers: string[];
  /** Smallest word box height, px at 1080 short side. */
  minHeight: number | null;
}

// Parses tesseract's TSV output into word boxes, dropping empty text and non-word rows.
export function parseTsv(tsv: string): OcrWord[] {
  const lines = tsv.split("\n");
  const header = lines[0]?.split("\t") ?? [];
  const col = (name: string) => header.indexOf(name);
  const [iText, iConf, iLeft, iTop, iW, iH] = ["text", "conf", "left", "top", "width", "height"].map(col);
  if ([iText, iConf, iLeft, iTop, iW, iH].some((i) => i < 0)) return [];
  const words: OcrWord[] = [];
  for (const line of lines.slice(1)) {
    const f = line.split("\t");
    const text = (f[iText] ?? "").trim();
    const conf = Number(f[iConf]);
    if (!text || !Number.isFinite(conf) || conf < 0) continue;
    words.push({ text, conf, left: Number(f[iLeft]), top: Number(f[iTop]), width: Number(f[iW]), height: Number(f[iH]) });
  }
  return words;
}

/**
 * Side of the square window, as a share of the frame's short side, whose median is each pixel's
 * local background in the caption pass (49 px at 1080). It must stay wider than a caption glyph is
 * tall (about 40 px at 1080), so text never becomes its own background.
 */
const CAPTION_BACKGROUND_WINDOW = 0.045;
/** Gray levels of difference from the local background that draw a caption pixel fully black. */
const CAPTION_TEXT_GAIN_LEVELS = 96;

// Wraps gray pixels as a binary PGM exactly as given.
function pgm(pixels: Uint8Array, width: number, height: number): Buffer {
  return Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength)]);
}

// Wraps a gray frame as a binary PGM, normalizing dark-background polarity for tesseract.
export function toPgm(gray: Uint8Array, width: number, height: number): Buffer {
  const pixels = new Uint8Array(gray);
  let darkPixels = 0;
  for (const pixel of pixels) if (pixel < 128) darkPixels++;
  if (darkPixels > pixels.length / 2) {
    for (let i = 0; i < pixels.length; i++) pixels[i] = 255 - pixels[i];
  }
  return pgm(pixels, width, height);
}

// Median of each pixel's (2 radiusX + 1) x (2 radiusY + 1) window, clipped at the image edge (Huang's sliding histogram).
export function windowMedian(gray: Uint8Array, width: number, height: number, radiusX: number, radiusY: number): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || gray.length < width * height) {
    throw new Error(`windowMedian: ${width}x${height} does not fit ${gray.length} pixels`);
  }
  if (!Number.isInteger(radiusX) || !Number.isInteger(radiusY) || radiusX < 0 || radiusY < 0) {
    throw new Error(`windowMedian: radii ${radiusX}, ${radiusY} must be non-negative integers`);
  }
  const out = new Uint8Array(width * height);
  const hist = new Int32Array(256);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radiusY), y1 = Math.min(height, y + radiusY + 1);
    hist.fill(0);
    let count = 0;
    // The median is m, and lt counts the window pixels below m.
    let m = 128, lt = 0;
    // Adds (+1) or removes (-1) one column of the window, keeping lt consistent with m.
    const column = (x: number, sign: 1 | -1) => {
      for (let yy = y0; yy < y1; yy++) {
        const v = gray[yy * width + x];
        hist[v] += sign;
        if (v < m) lt += sign;
      }
      count += sign * (y1 - y0);
    };
    for (let x = 0; x < Math.min(width, radiusX + 1); x++) column(x, 1);
    for (let x = 0; x < width; x++) {
      if (x > 0) {
        if (x + radiusX < width) column(x + radiusX, 1);
        if (x - radiusX - 1 >= 0) column(x - radiusX - 1, -1);
      }
      // Moves m to the smallest value with more than half the window at or below it.
      while (lt * 2 > count) { m--; lt -= hist[m]; }
      while ((lt + hist[m]) * 2 <= count) { lt += hist[m]; m++; }
      out[y * width + x] = m;
    }
  }
  return out;
}

/**
 * Redraws gray pixels as dark text on white by their distance from the local background, so light
 * text on a dark card and dark text on a light ground both come out black on white and every panel's
 * own tone comes out white. Tesseract's single global threshold then sees each panel's text whatever
 * the ground's tone. The background is the median of a window centred on the pixel or of one of the
 * four equal windows with the pixel at a corner, whichever is closest: near a card's rounded corner
 * the centred window holds mostly ground, but the window pointing into the card holds only card, so
 * the corner stays white instead of drawing a bracket beside the first and last words.
 */
export function textContrastImage(gray: Uint8Array, width: number, height: number, window: number, gainLevels = CAPTION_TEXT_GAIN_LEVELS): Uint8Array {
  if (!(window >= 3)) throw new Error(`textContrastImage: window ${window} must be at least 3 px`);
  if (!(gainLevels > 0)) throw new Error(`textContrastImage: gain ${gainLevels} must be positive`);
  const radius = Math.floor(window / 2);
  const median = windowMedian(gray, width, height, radius, radius);
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const up = Math.max(0, y - radius) * width, down = Math.min(height - 1, y + radius) * width, row = y * width;
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - radius), right = Math.min(width - 1, x + radius);
      const v = gray[row + x];
      const distance = Math.min(
        Math.abs(v - median[row + x]),
        Math.abs(v - median[up + left]),
        Math.abs(v - median[up + right]),
        Math.abs(v - median[down + left]),
        Math.abs(v - median[down + right]),
      );
      out[row + x] = 255 - Math.min(255, Math.round((distance * 255) / gainLevels));
    }
  }
  return out;
}

// Runs one OCR mode against a gray image, retaining the caller's original word geometry.
function readOcr(gray: Uint8Array, width: number, height: number, mode: "sparse" | "number" | "word"): Promise<OcrWord[]> {
  return readOcrPgm(toPgm(gray, width, height), mode);
}

// Runs one tesseract mode over an encoded PGM and parses its word boxes.
function readOcrPgm(input: Buffer, mode: "sparse" | "number" | "word" | "block" | "line"): Promise<OcrWord[]> {
  return new Promise((resolve, reject) => {
    const psm = mode === "sparse" ? "11" : mode === "block" ? "6" : mode === "line" ? "7" : "8";
    const args = ["stdin", "stdout", "--psm", psm];
    if (mode === "number") args.push("-c", "tessedit_char_whitelist=0123456789,.%");
    args.push("tsv");
    const child = spawn("tesseract", args, { stdio: ["pipe", "pipe", "pipe"], env: { ...environment, OMP_THREAD_LIMIT: "1" } });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => reject(new Error(`could not run tesseract: ${e.message}. Install it (brew install tesseract) to measure captions and readability.`)));
    child.on("close", (code) => (code === 0 ? resolve(parseTsv(out)) : reject(new Error(`tesseract failed: ${err.trim().slice(0, 300)}`))));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}

/**
 * The frame region captions are checked in: the declared card, else the format default (the bottom
 * quarter of a wide frame, the platform safe zone of a reel), clamped to the frame. Null when the
 * film turned captions off.
 */
export function captionRegion(width: number, height: number, captionRect?: CaptionRect | null): CaptionRect | null {
  if (captionRect === null) return null;
  let x0: number, y0: number, x1: number, y1: number;
  if (captionRect) {
    [x0, y0, x1, y1] = [captionRect.x, captionRect.y, captionRect.x + captionRect.w, captionRect.y + captionRect.h];
  } else if (width < height) {
    const z = THRESHOLDS.captions.reelSafeZone;
    [x0, y0, x1, y1] = [z.left * width, z.top * height, z.right * width, z.bottom * height];
  } else {
    [x0, y0, x1, y1] = [0, THRESHOLDS.captions.bandTopRatio * height, width, height];
  }
  const left = Math.max(0, Math.floor(x0)), top = Math.max(0, Math.floor(y0));
  const right = Math.min(width, Math.ceil(x1)), bottom = Math.min(height, Math.ceil(y1));
  return right > left && bottom > top ? { x: left, y: top, w: right - left, h: bottom - top } : null;
}

// Reads the caption region alone, redrawn as text against its local background, returning word boxes in frame pixels.
export async function ocrCaptionRegion(gray: Uint8Array, width: number, height: number, region: CaptionRect): Promise<OcrWord[]> {
  const { x, y, w, h } = region;
  if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > width || y + h > height) throw new Error(`caption region ${w}x${h}+${x}+${y} is outside the ${width}x${height} frame`);
  const crop = new Uint8Array(w * h);
  for (let row = 0; row < h; row++) crop.set(gray.subarray((y + row) * width + x, (y + row) * width + x + w), row * w);
  const window = Math.max(3, Math.round(CAPTION_BACKGROUND_WINDOW * Math.min(width, height)));
  const encoded = pgm(textContrastImage(crop, w, h, window), w, h);
  let words = await readOcrPgm(encoded, "sparse");
  // Isolated 1-2 word caption pills (such as "65,536" or "0.39%") can miss sparse layout segmentation; retry with block/line PSM.
  const hasUsable = (list: OcrWord[]) => list.some((word) => word.conf >= THRESHOLDS.readability.confidenceMin && /[A-Za-z0-9]/.test(word.text));
  if (!hasUsable(words)) {
    const blockWords = await readOcrPgm(encoded, "block");
    if (hasUsable(blockWords)) {
      words = blockWords;
    } else {
      const lineWords = await readOcrPgm(encoded, "line");
      if (hasUsable(lineWords)) words = lineWords;
    }
  }
  return words.map((word) => ({ ...word, left: word.left + x, top: word.top + y }));
}

// Rechecks a numeric word in isolation because sparse-text OCR confuses monospace 3/5/9 glyphs.
async function readNumber(gray: Uint8Array, width: number, height: number, word: OcrWord): Promise<OcrWord> {
  const token = word.text;
  const currency = /^[$£€]\d[\d,.]*%?$/.test(token);
  if (word.conf < THRESHOLDS.readability.confidenceMin || word.height < THRESHOLDS.readability.wordHeightMin * Math.min(width, height) / 1080 || !(currency || /^\d[\d,.]*%?$/.test(token))) return word;
  const pad = Math.max(12, Math.ceil(word.height * 0.12));
  const left = Math.max(0, word.left - pad), top = Math.max(0, word.top - pad);
  const right = Math.min(width, word.left + word.width + pad), bottom = Math.min(height, word.top + word.height + pad);
  const cropWidth = right - left, cropHeight = bottom - top;
  if (cropWidth <= 0 || cropHeight <= 0) return word;
  const crop = new Uint8Array(cropWidth * cropHeight);
  for (let row = 0; row < cropHeight; row++) crop.set(gray.subarray((top + row) * width + left, (top + row) * width + right), row * cropWidth);
  const reads = await readOcr(crop, cropWidth, cropHeight, currency ? "word" : "number");
  // Currency-like icon detections need an unconstrained read, rather than forcing their pixels into digits.
  if (currency) return reads.length === 1
    ? { ...word, text: reads[0].text, conf: Math.min(word.conf, reads[0].conf) }
    : { ...word, conf: 0 };
  const corrected = reads[0]?.text.replace(/^[^\d]+|[^\d%]+$/g, "").replace(/[,.]+$/, "");
  return reads.length === 1 && reads[0].conf >= THRESHOLDS.readability.confidenceMin && corrected && /^\d[\d,.]*%?$/.test(corrected)
    ? { ...word, text: corrected, conf: Math.min(word.conf, reads[0].conf) }
    : word;
}

// Reads sparse text, then verifies numeric words from their pixels without consulting the narration.
export async function ocrFrame(gray: Uint8Array, width: number, height: number): Promise<OcrWord[]> {
  const words = await readOcr(gray, width, height, "sparse");
  const verified: OcrWord[] = [];
  for (const word of words) verified.push(await readNumber(gray, width, height, word));
  return verified;
}

// Relative luminance of an 8-bit gray level, using a plain gamma curve.
function luminance(v: number): number {
  return Math.pow(v / 255, 2.2);
}

// WCAG-style contrast of a word box against its own surroundings, from its 2nd and 98th percentile luminance.
export function boxContrast(gray: Uint8Array, width: number, height: number, w: OcrWord): number {
  const x0 = Math.max(0, w.left);
  const y0 = Math.max(0, w.top);
  const x1 = Math.min(width, w.left + w.width);
  const y1 = Math.min(height, w.top + w.height);
  const bins = new Uint32Array(256);
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      bins[gray[y * width + x]]++;
      n++;
    }
  }
  if (n === 0) return 21;
  const at = (p: number) => {
    let seen = 0;
    for (let v = 0; v < 256; v++) {
      seen += bins[v];
      if (seen >= p * n) return v;
    }
    return 255;
  };
  const lo = luminance(at(0.02));
  const hi = luminance(at(0.98));
  return (hi + 0.05) / (lo + 0.05);
}

// True when two word boxes overlap by more than `ratio` of the smaller box's area.
function overlapping(a: OcrWord, b: OcrWord, ratio: number): boolean {
  const ix = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const iy = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  if (ix <= 0 || iy <= 0) return false;
  return (ix * iy) / Math.min(a.width * a.height, b.width * b.height) > ratio;
}

// Keeps the words OCR read confidently enough to count, with at least one letter or digit.
function confidentWords(words: OcrWord[]): OcrWord[] {
  return words.filter((w) => w.conf >= THRESHOLDS.readability.confidenceMin && w.text.length > 1 && /[A-Za-z0-9]/.test(w.text));
}

// Keeps confident caption-region words, including single-character letters or digits (such as "A" in "Matrix A" or "1%" -> "1") when verifying scheduled captions.
function confidentCaptionWords(words: OcrWord[], allowSingleChar: boolean): OcrWord[] {
  return words.filter(
    (w) =>
      w.conf >= THRESHOLDS.readability.confidenceMin &&
      /[A-Za-z0-9]/.test(w.text) &&
      (allowSingleChar || w.text.length > 1),
  );
}

// Checks whether a short (1-2 word) OCR row inside a resolved caption region genuinely matches the scheduled caption text or timed narration.
export function matchesScheduledCaption(ocrText: string, scheduledText: string): boolean {
  const scheduledRaw = scheduledText.trim();
  const ocrRaw = ocrText.trim();
  if (!scheduledRaw || !ocrRaw) return false;
  const scheduledTokens = new Set(scheduledRaw.split(/\s+/).map(normalizeWord).filter(Boolean));
  const scheduledNums = new Set(spokenNumericValues(scheduledRaw));
  for (const part of scheduledRaw.split(/\s+/)) {
    const parsed = parseCaptionNumericValue(part);
    if (parsed !== null) scheduledNums.add(parsed);
  }
  const ocrParts = ocrRaw.split(/\s+/).map((raw) => ({ raw, norm: normalizeWord(raw) })).filter((p) => p.norm.length > 0);
  if (ocrParts.length === 0) return false;
  let matched = 0;
  for (const part of ocrParts) {
    if (scheduledTokens.has(part.norm)) {
      matched++;
      continue;
    }
    const num = parseCaptionNumericValue(part.raw);
    if (num !== null && scheduledNums.has(num)) {
      matched++;
    }
  }
  // Require strict majority (>= 60%): 1/1 for a 1-word caption, 2/2 for a 2-word caption so unrelated scene labels cannot impersonate captions.
  return matched > 0 && matched / ocrParts.length >= 0.6;
}

/**
 * Measures one sampled frame: caption card, small and faint words, overlaps, edge crowding, numbers.
 * `captionWords` are the words of the caption-region pass (`ocrCaptionRegion`); when given, captions
 * are judged from them, otherwise from the whole-frame words. That pass redraws faint text as black,
 * so its words must also meet the readability contrast floor in the frame's own pixels, when given.
 * When `scheduledCaptionText` is provided, 1-2 word caption rows qualify only if their recognized
 * text matches the scheduled phrase inside the resolved caption rectangle.
 */
export function analyzeSample(
  words: OcrWord[],
  gray: Uint8Array | null,
  width: number,
  height: number,
  t: number,
  captionRect?: CaptionRect | null,
  captionWords?: OcrWord[],
  scheduledCaptionText?: string | null,
): SampleAnalysis {
  const unit = Math.min(width, height) / 1080;
  const T = THRESHOLDS;
  const confident = confidentWords(words);

  const isReel = width < height;
  const reelZone = T.captions.reelSafeZone;
  const allowSingleCharCaption = Boolean(captionRect || scheduledCaptionText);
  const bandSource = captionWords ? confidentCaptionWords(captionWords, allowSingleCharCaption) : (allowSingleCharCaption ? confidentCaptionWords(words, true) : confident);
  const band = captionRect === null
    ? []
    : bandSource.filter((w) => {
        if (w.height / unit < T.captions.wordHeightMin) return false;
        if (captionWords && gray && boxContrast(gray, width, height, w) < T.readability.contrastMin) return false;
        if (captionRect) {
          return (
            w.left >= captionRect.x &&
            w.left + w.width <= captionRect.x + captionRect.w &&
            w.top >= captionRect.y &&
            w.top + w.height <= captionRect.y + captionRect.h
          );
        }
        if (isReel) {
          return (
            w.left >= reelZone.left * width &&
            w.left + w.width <= reelZone.right * width &&
            w.top >= reelZone.top * height &&
            w.top + w.height <= reelZone.bottom * height
          );
        }
        return w.top > height * T.captions.bandTopRatio;
      });
  const lines = new Map<number, OcrWord[]>();
  for (const w of band) {
    const key = Math.round(w.top / (20 * unit));
    lines.set(key, [...(lines.get(key) ?? []), w]);
  }
  // Rows whose keys are adjacent are one line split by rounding; merge them before counting lines.
  const keys = [...lines.keys()].sort((a, b) => a - b);
  const merged: OcrWord[][] = [];
  keys.forEach((k, i) => {
    if (i > 0 && k - keys[i - 1] <= 1 && merged.length) merged[merged.length - 1].push(...lines.get(k)!);
    else merged.push([...lines.get(k)!]);
  });
  const sortedRows = merged
    .map((row) => [...row].sort((a, b) => a.left - b.left))
    .sort((a, b) => a[0].top - b[0].top);
  const captionCandidateRows: CaptionCandidateRow[] = sortedRows.map((row) => ({
    text: row.map((w) => w.text).join(" "),
    words: row.length,
  }));
  const captionRows = sortedRows.filter((row) => {
    if (row.length >= 3) return true;
    if (scheduledCaptionText) {
      return matchesScheduledCaption(row.map((w) => w.text).join(" "), scheduledCaptionText);
    }
    return false;
  });
  const captionText = captionRows
    .map((row) => row.map((w) => w.text).join(" "))
    .join(" ");
  const resolvedRect = captionRect === null ? null : captionRegion(width, height, captionRect);

  let small = 0;
  let faint = 0;
  let offSafe = 0;
  const margin = T.overlap.safeMarginPx * unit;
  for (const w of confident) {
    if (w.height / unit < T.readability.wordHeightMin) small++;
    if (gray && boxContrast(gray, width, height, w) < T.readability.contrastMin) faint++;
    if (w.left < margin || w.top < margin || w.left + w.width > width - margin || w.top + w.height > height - margin) offSafe++;
  }
  // OCR boxes for short or low-confidence tokens are often wrong (a two-character number boxed as wide as a word),
  // so only well-read, word-length tokens with a plausible box shape are tested for overlap.
  const solid = confident.filter((w) => w.conf >= T.overlap.confidenceMin && w.text.length >= 3 && w.width <= T.overlap.maxCharAspect * w.height * w.text.length);
  let overlaps = 0;
  for (let i = 0; i < solid.length; i++) {
    for (let j = i + 1; j < solid.length; j++) if (overlapping(solid[i], solid[j], T.overlap.overlapRatio)) overlaps++;
  }
  // Tiny footer numerals are chapter/time chrome; their text still contributes to readability checks.
  const content = confident.filter((w) => !(w.top > height * 0.9 && w.height / unit < T.readability.wordHeightMin));
  // Preserve leading letters so an icon read as M4 cannot become a claimed number.
  const numbers = content.map((w) => w.text.replace(/^[^\p{L}\d]+|[^\d%]+$/gu, "")).filter((s) => /^\d[\d,.]*%?$/.test(s));
  return {
    t,
    words: confident.length,
    hasCaption: captionRows.length > 0,
    captionLines: captionRows.length,
    captionText,
    ...(captionCandidateRows.length > 0 ? { captionCandidateRows } : {}),
    captionRectUsed: resolvedRect,
    ...(scheduledCaptionText ? { scheduledCaptionText } : {}),
    smallWords: small,
    lowContrastWords: faint,
    overlaps,
    offSafe,
    numbers: numbers,
    minHeight: confident.length ? Math.min(...confident.map((w) => w.height / unit)) : null,
  };
}
