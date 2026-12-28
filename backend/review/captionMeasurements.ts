/**
 * File Description: Measures caption words in Geist 700, the render's caption face, for exact review phrase boundaries. The words are measured by `aideos-render measure` on the vendored native Geist (the metrics the native renderer draws captions with); no browser starts. A machine without the built native binary keeps the previous route as a fallback: one bounded headless Chrome batch that measures each word's laid-out box on the Geist files vendored in ./fonts (never fetched).
 * Inputs and outputs: words and font size -> measured widths, from one native measure call (or one bounded Chrome batch on the fallback).
 * Used by: prepareCaptionReview for films with owner caption placement.
 */

import { environment } from "../env";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { z } from "zod";
import { headlessChromeArgs } from "../scene/chromeBinary";
import { findChromeBinary } from "../scene/chromeBinary";
import { binaryMeasurer, binaryMeasurerAsync, nativeBinaryProblem, resolveRepoPath } from "../nativeRenderer";
import { NATIVE_FONT_FILES, type MeasureReport, type MeasureRequest } from "../renderIr/emit";
import type { Film } from "../../src/dl/schema";
import { buildTimeline, shotAt } from "../../src/dl/camera";
import { buildCaptionPhrases, type CaptionPhrase, type CaptionWord } from "../../src/dl/captionPhrases";
import { resolveCaptionPlacement } from "../../src/dl/captionPlacement";
import { subtitleFontSize } from "../../src/dl/fullScreenHeroLayout";
const FONT_DIR = path.resolve(__dirname, "fonts");
const widthsSchema = z.record(z.string(), z.number().finite().nonnegative());
/** The vendored Geist 700 files of the Chrome fallback (one per Google Fonts subset) and the unicode range each serves. */
const GEIST_700_SUBSETS: ReadonlyArray<{ file: string; unicodeRange: string }> = [
  { file: "cyrillic-ext-gyByhwUxId8gMEwRGFWfOw.woff2", unicodeRange: "U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F" },
  { file: "cyrillic-gyByhwUxId8gMEwYGFWfOw.woff2", unicodeRange: "U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116" },
  { file: "vietnamese-gyByhwUxId8gMEwTGFWfOw.woff2", unicodeRange: "U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB" },
  { file: "latin-ext-gyByhwUxId8gMEwSGFWfOw.woff2", unicodeRange: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF" },
  { file: "latin-gyByhwUxId8gMEwcGFU.woff2", unicodeRange: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" },
];
const cache = new Map<number, Record<string, number>>();

type MeasurementPlan =
  | { kind: "cached"; widths: Record<string, number> }
  | { kind: "native"; fontSize: number; known: Record<string, number>; missing: string[] }
  | {
      kind: "pending";
      fontSize: number;
      known: Record<string, number>;
      missing: string[];
      chrome: string;
      directory: string;
      file: string;
    };

// Builds the Geist 700 @font-face rules from the vendored files so measuring never waits on the font CDN.
function geistFontFaceCss(): string {
  return GEIST_700_SUBSETS.map(({ file, unicodeRange }) => {
    const full = path.join(FONT_DIR, file);
    if (!fs.existsSync(full)) throw new Error(`Vendored Geist font missing: expected ${full}. See backend/review/fonts/README.md.`);
    const data = fs.readFileSync(full).toString("base64");
    return `@font-face{font-family:Geist;font-style:normal;font-weight:700;src:url(data:font/woff2;base64,${data}) format("woff2");unicode-range:${unicodeRange}}`;
  }).join("");
}

// Creates the common page for the pinned Geist measurement utility.
function prepareMeasurement(words: string[], fontSize: number): MeasurementPlan {
  const known = cache.get(fontSize) ?? {};
  const missing = [...new Set(words)].filter(
    (word) => !Object.prototype.hasOwnProperty.call(known, word),
  );
  if (!missing.length) return { kind: "cached", widths: known };
  // The native measurer is the route; the Chrome page below serves only machines without the built binary.
  if (nativeBinaryProblem() === null) return { kind: "native", fontSize, known, missing };
  const chrome = findChromeBinary();
  if (!chrome)
    throw new Error(
      "Chrome is required to measure owner-placed caption phrases for review.",
    );
  const css = geistFontFaceCss();
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "aideos-caption-measure-"),
  );
  const file = path.join(directory, "measure.html");
  const payload = JSON.stringify(missing).replace(/</g, "\\u003c");
  // Each word is laid out alone in an off-screen inline-block span (no wrapping) and its box width read, once Geist 700 has loaded.
  const font = `700 ${fontSize}px Geist`;
  const html = `<!doctype html><meta charset="utf-8"><style>${css}</style><pre id="out">pending</pre><script>(async()=>{const words=${payload}; await document.fonts.load('${font}',words.join(' ')); await document.fonts.ready; if(!document.fonts.check('${font}',words.join(' ')))throw new Error('Geist 700 did not load'); const span=document.createElement('span'); span.style.cssText='position:absolute;top:-10000px;display:inline-block;white-space:pre;font-family:Geist;font-weight:700;font-size:${fontSize}px'; document.body.appendChild(span); const result=Object.create(null); for(const text of words){span.textContent=text; result[text]=span.getBoundingClientRect().width;} span.remove(); document.getElementById('out').textContent='RESULT'+btoa(unescape(encodeURIComponent(JSON.stringify(result))))+'END';})().catch(e=>document.getElementById('out').textContent=String(e));</script>`;
  try {
    fs.writeFileSync(file, html);
    return { kind: "pending", fontSize, known, missing, chrome, directory, file };
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

// Builds the `aideos-render measure` request for single-line Geist 700 runs of the words at the caption size.
function nativeMeasureRequest(plan: Extract<MeasurementPlan, { kind: "native" }>): MeasureRequest {
  return {
    fonts: [{ id: "caption", path: resolveRepoPath(NATIVE_FONT_FILES.sans), family: "Geist", weight: 700 }],
    runs: plan.missing.map((text) => ({ text, font: "caption", size: plan.fontSize, letterSpacing: 0 })),
    metrics: [],
  };
}

// Chrome lays a run out in 1/64 px layout units and rounds its width up to the next unit; the review must agree with it on
// which words fit a row. Measured against the Chrome route on 3081 words at two sizes: every width is the native width
// rounded up to 1/64 px, and 180000 phrase layouts across card widths break at identical indices with it.
function chromeLayoutWidth(width: number): number {
  return Math.ceil(width * 64) / 64;
}

// Validates a native measure answer against the words asked, then merges and caches it.
function collectNativeMeasurements(
  report: MeasureReport,
  plan: Extract<MeasurementPlan, { kind: "native" }>,
): Record<string, number> {
  if (!Array.isArray(report.widths) || report.widths.length !== plan.missing.length)
    throw new Error(`Could not measure caption words: the native measurer answered ${report.widths?.length ?? 0} widths for ${plan.missing.length} words`);
  const measured = widthsSchema.parse(Object.fromEntries(plan.missing.map((word, i) => [word, chromeLayoutWidth(report.widths[i])])));
  const merged = { ...plan.known, ...measured };
  cache.set(plan.fontSize, merged);
  return merged;
}

// Parses, validates and caches a completed measurement page for either runner.
function collectMeasurements(
  output: string,
  plan: Extract<MeasurementPlan, { kind: "pending" }>,
  diagnostic?: string,
): Record<string, number> {
  const result = output.match(/RESULT([A-Za-z0-9+/=]+)END/);
  if (!result)
    throw new Error(
      `Could not measure caption words: ${diagnostic ?? "font load failed"}`,
    );
  const measured = widthsSchema.parse(
    JSON.parse(Buffer.from(result[1], "base64").toString("utf8")),
  );
  for (const word of plan.missing)
    if (!Object.prototype.hasOwnProperty.call(measured, word))
      throw new Error(`Missing caption word measurement: ${word}`);
  const merged = { ...plan.known, ...measured };
  cache.set(plan.fontSize, merged);
  return merged;
}

// Keeps Linux DOM measurement independent of desktop buses whose authentication can block Chrome startup.
function captionChromeEnvironment(): NodeJS.ProcessEnv {
  return process.platform === "linux"
    ? {
        ...environment,
        // An invalid address fails immediately instead of discovering or authenticating with a desktop service.
        DBUS_SESSION_BUS_ADDRESS: "disabled:",
        DBUS_SYSTEM_BUS_ADDRESS: "disabled:",
      }
    : environment;
}

// The headless Chrome arguments that lay out a caption measurement page and print its DOM.
function captionChromeArgs(file: string): string[] {
  return headlessChromeArgs([
    "--disable-gpu",
    ...(environment.CI === "true" ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
    "--virtual-time-budget=15000",
    "--dump-dom",
    `file://${file}`,
  ]);
}

// Executes Chrome synchronously for blocking review and design-check callers.
function runChromeSync(chrome: string, file: string) {
  return spawnSync(
    chrome,
    captionChromeArgs(file),
    { encoding: "utf8", timeout: 25000, maxBuffer: 16 * 1024 * 1024, env: captionChromeEnvironment() },
  );
}

// Executes Chrome asynchronously for editor requests that must not block.
function runChromeAsync(chrome: string, file: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(chrome, captionChromeArgs(file), { env: captionChromeEnvironment() });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => child.kill("SIGKILL"), 25000);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0)
        reject(new Error(stderr.slice(-300) || `Chrome exited with ${code}`));
      else resolve(stdout);
    });
  });
}

// Measures words with the render's font and weight for exact phrase planning.
export function measureCaptionWords(
  words: string[],
  fontSize: number,
): Record<string, number> {
  const plan = prepareMeasurement(words, fontSize);
  if (plan.kind === "cached") return plan.widths;
  if (plan.kind === "native") return collectNativeMeasurements(binaryMeasurer()(nativeMeasureRequest(plan)), plan);
  try {
    const run = runChromeSync(plan.chrome, plan.file);
    return collectMeasurements(
      run.stdout ?? "",
      plan,
      run.error?.message ?? run.stderr?.slice(-300),
    );
  } finally {
    fs.rmSync(plan.directory, { recursive: true, force: true });
  }
}

// Measures uncached words without blocking the editor's request loop.
export async function measureCaptionWordsAsync(
  words: string[],
  fontSize: number,
): Promise<Record<string, number>> {
  const plan = prepareMeasurement(words, fontSize);
  if (plan.kind === "cached") return plan.widths;
  if (plan.kind === "native") return collectNativeMeasurements(await binaryMeasurerAsync()(nativeMeasureRequest(plan)), plan);
  try {
    const output = await runChromeAsync(plan.chrome, plan.file);
    return collectMeasurements(output, plan);
  } finally {
    fs.rmSync(plan.directory, { recursive: true, force: true });
  }
}

/** A fixed width or a changed font can move a phrase boundary across a shot cut. */
export function needsCaptionWidths(film: Film, format: "long" | "reel", timeline: ReturnType<typeof buildTimeline>): boolean {
  return timeline.some(({ shot }) => {
    const placement = resolveCaptionPlacement(film, format, shot.id);
    return placement.w !== undefined || (placement.source !== "default" && (film.captionSize ?? "usual") !== "usual");
  });
}

/**
 * The caption phrases a film's placed cards give: sizes the captions, measures the words when needed,
 * and places each phrase by the shot that starts it. Throws what the measuring throws; `timeline` and `words` may come from another
 * film than the one that holds the placement.
 */
export function measuredCaptionPhrases(options: {
  film: Film;
  timeline: ReturnType<typeof buildTimeline>;
  words: CaptionWord[];
  fps: number;
  format: "long" | "reel";
  width: number;
  height: number;
  measureWords?: typeof measureCaptionWords;
}): CaptionPhrase[] {
  const { film, timeline, words, fps, format, width, height, measureWords = measureCaptionWords } = options;
  const widths = needsCaptionWidths(film, format, timeline) ? measureWords(words.map((word) => word.text), subtitleFontSize(width, height, film.captionSize)) : {};
  return buildCaptionPhrases({
    words,
    fps,
    width,
    format,
    size: film.captionSize,
    placementAt: (frame) => resolveCaptionPlacement(film, format, shotAt(timeline, frame)?.shot.id),
    measure: (text) => widths[text],
  });
}
