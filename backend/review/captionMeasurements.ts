/**
 * File Description: Measures caption words in Geist 700, the render's caption face, for exact review phrase boundaries. The words are measured by `aideos-render measure` on the vendored native Geist (the metrics the native renderer draws captions with); no browser starts. A machine without the built native binary keeps the previous route as a fallback: one bounded headless Chrome batch with the Remotion layout utility on the Geist files vendored in ./fonts (never fetched); only that fallback loads a Remotion package, at run time.
 * Inputs and outputs: words and font size -> measured widths, from one native measure call (or one bounded Chrome batch on the fallback).
 * Used by: prepareCaptionReview for films with owner caption placement.
 */

import { environment } from "../env";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { z } from "zod";
import { findChromeBinary } from "../scene/renderStill";
import { binaryMeasurer, binaryMeasurerAsync, nativeBinaryProblem, resolveRepoPath } from "../nativeRenderer";
import { NATIVE_FONT_FILES, type MeasureReport, type MeasureRequest } from "../renderIr/emit";
const requirePackage = createRequire(
  path.resolve(__dirname, "../../package.json"),
);
const FONT_DIR = path.resolve(__dirname, "fonts");
const widthsSchema = z.record(z.string(), z.number().finite().nonnegative());
// The part of the Geist font metadata the Chrome fallback reads: the 700 weight's subset files and their unicode ranges.
const geistInfoSchema = z.object({
  unicodeRanges: z.record(z.string(), z.string()),
  fonts: z.object({ normal: z.object({ "700": z.record(z.string(), z.string()) }) }),
});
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

// Reads the Geist metadata from the Remotion font package, loaded only when the Chrome fallback runs, so no other caller
// of this module touches Remotion.
function geistFontInfo(): z.infer<typeof geistInfoSchema> {
  const geist = requirePackage("@remotion/google-fonts/Geist") as { getInfo?: unknown };
  if (typeof geist.getInfo !== "function") throw new Error("@remotion/google-fonts/Geist has no getInfo(): the caption measuring fallback cannot find the Geist font files");
  return geistInfoSchema.parse(geist.getInfo());
}

// Builds the Geist 700 @font-face rules from the vendored files so measuring never waits on the font CDN.
function geistFontFaceCss(): string {
  const info = geistFontInfo();
  return Object.entries(info.fonts.normal["700"])
    .map(([subset, url]) => {
      const file = path.join(
        FONT_DIR,
        `${subset}-${path.basename(new URL(url).pathname)}`,
      );
      if (!fs.existsSync(file))
        throw new Error(
          `Vendored Geist font missing for subset "${subset}": expected ${file} (upstream ${url}). See backend/review/fonts/README.md.`,
        );
      const data = fs.readFileSync(file).toString("base64");
      return `@font-face{font-family:Geist;font-style:normal;font-weight:700;src:url(data:font/woff2;base64,${data}) format("woff2");unicode-range:${info.unicodeRanges[subset]}}`;
    })
    .join("");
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
  const utility = fs.readFileSync(
    path.join(
      path.dirname(requirePackage.resolve("@remotion/layout-utils")),
      "layouts/measure-text.js",
    ),
    "utf8",
  );
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "aideos-caption-measure-"),
  );
  const file = path.join(directory, "measure.html");
  const payload = JSON.stringify(missing).replace(/</g, "\\u003c");
  const html = `<!doctype html><meta charset="utf-8"><style>${css}</style><pre id="out">pending</pre><script>const exports={};${utility}\n(async()=>{const words=${payload}; await document.fonts.load('700 ${fontSize}px Geist',words.join(' ')); await document.fonts.ready; const result=Object.create(null); for(const text of words)result[text]=exports.measureText({text,fontFamily:'Geist',fontSize:${fontSize},fontWeight:700,validateFontIsLoaded:true}).width;document.getElementById('out').textContent='RESULT'+btoa(unescape(encodeURIComponent(JSON.stringify(result))))+'END';})().catch(e=>document.getElementById('out').textContent=String(e));</script>`;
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

// Executes Chrome synchronously for blocking review and design-check callers.
function runChromeSync(chrome: string, file: string) {
  return spawnSync(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      ...(environment.CI === "true"
        ? ["--no-sandbox", "--disable-dev-shm-usage"]
        : []),
      "--virtual-time-budget=15000",
      "--dump-dom",
      `file://${file}`,
    ],
    { encoding: "utf8", timeout: 25000, maxBuffer: 16 * 1024 * 1024, env: captionChromeEnvironment() },
  );
}

// Executes Chrome asynchronously for editor requests that must not block.
function runChromeAsync(chrome: string, file: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(chrome, [
      "--headless=new",
      "--disable-gpu",
      ...(environment.CI === "true"
        ? ["--no-sandbox", "--disable-dev-shm-usage"]
        : []),
      "--virtual-time-budget=15000",
      "--dump-dom",
      `file://${file}`,
    ], { env: captionChromeEnvironment() });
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

// Measures words with the render's font weight and layout utility for exact phrase planning.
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
