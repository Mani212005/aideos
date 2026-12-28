/**
 * File Description: Measures the width of display words in Geist, with the font's own kerning, by
 * asking `aideos-render measure` (the native renderer's own Geist, no browser; headless Chrome stays as the
 * fallback on a machine without the built binary), and merges them into the shared wordWidths.json table. Per-glyph advances
 * are close but drift by a few pixels per word once kerning pairs ("kn", "ow", "Th") apply, and words
 * are laid out one element at a time, so the error would show as uneven gaps. The table is a cache
 * keyed by exact word and weight (em per word, weights 500 and 800): words already in it are kept,
 * so each film only measures what it adds.
 * Usage from a film: await measureWords(displayWords(narrationLines)); then re-run its build.
 * Inputs and outputs: word strings -> measured widths (em per word) merged into wordWidths.json.
 * Used by: backend/sceneKit/typeMetrics.ts.
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawnSyncBounded } from "../proc";
import { headlessChromeArgs } from "../scene/chromeBinary";
import { findChromeBinary } from "../scene/chromeBinary";
import { binaryMeasurer, nativeBinaryProblem, resolveRepoPath } from "../nativeRenderer";
import { NATIVE_FONT_FILES } from "../renderIr/emit";

/** Output file, read by typeMetrics at layout time. */
export const WORD_WIDTHS_PATH = path.resolve(__dirname, "wordWidths.json");

/** Every distinct display word of some narration lines, in the case it may be set in (as written and upper-cased). */
export function displayWords(lines: string[], extra: string[] = []): string[] {
  const set = new Set<string>(extra);
  for (const line of lines) {
    for (const raw of line.split(/\s+/)) {
      const bare = raw.replace(/\{\d+\}$/, "").replace(/[.,:;?!*]/g, "");
      if (!bare) continue;
      set.add(bare);
      set.add(bare.toUpperCase());
    }
  }
  return [...set].sort();
}

/** Reads the current table, or an empty one when the file is missing. */
function readTable(file: string): Record<"500" | "800", Record<string, number>> {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { "500": {}, "800": {} };
    throw err;
  }
  const parsed = JSON.parse(raw);
  return { "500": parsed["500"] ?? {}, "800": parsed["800"] ?? {} };
}

/** The words a table does not have yet at both weights. */
export function unmeasuredWords(words: string[], table = readTable(WORD_WIDTHS_PATH)): string[] {
  return words.filter((w) => table["500"][w] === undefined || table["800"][w] === undefined);
}

/** The two weights the table holds, and the size words are measured at (1000 px, so a whole pixel is 0.001 em). */
const TABLE_WEIGHTS = ["500", "800"] as const;
const TABLE_MEASURE_SIZE = 1000;

/** Measures words at both table weights with `aideos-render measure` on the vendored Geist; em per word, rounded to 0.001. */
function measureNatively(missing: string[]): Record<"500" | "800", Record<string, number>> {
  const fonts = TABLE_WEIGHTS.map((weight) => ({ id: `geist-${weight}`, path: resolveRepoPath(NATIVE_FONT_FILES.sans), family: "Geist", weight: Number(weight) }));
  const runs = TABLE_WEIGHTS.flatMap((weight) => missing.map((text) => ({ text, font: `geist-${weight}`, size: TABLE_MEASURE_SIZE, letterSpacing: 0 })));
  const report = binaryMeasurer()({ fonts, runs, metrics: [] });
  if (report.widths.length !== runs.length) throw new Error(`the native measurer answered ${report.widths.length} widths for ${runs.length} words`);
  const out: Record<"500" | "800", Record<string, number>> = { "500": {}, "800": {} };
  TABLE_WEIGHTS.forEach((weight, w) => missing.forEach((word, i) => {
    const width = report.widths[w * missing.length + i];
    if (!Number.isFinite(width) || width < 0) throw new Error(`the native measurer returned ${width} for ${JSON.stringify(word)}`);
    out[weight][word] = Math.round(width) / TABLE_MEASURE_SIZE;
  }));
  return out;
}

/** Measures words at both table weights in headless Chrome on the Google Fonts Geist (the fallback without the native binary). */
function measureInChrome(missing: string[]): Record<"500" | "800", Record<string, number>> {
  const chrome = findChromeBinary();
  if (!chrome) throw new Error("Chrome is required to measure words.");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kit-measure-"));
  const page = path.join(dir, "m.html");
  fs.writeFileSync(
    page,
    `<!doctype html><html><head><meta charset="utf-8"><link href="https://fonts.googleapis.com/css2?family=Geist:wght@500;800&display=block" rel="stylesheet"></head><body><pre id="out">pending</pre><canvas id="c"></canvas><script>
const words = ${JSON.stringify(missing)};
(async () => {
  await document.fonts.load("800 100px Geist"); await document.fonts.load("500 100px Geist");
  const ctx = document.getElementById("c").getContext("2d");
  const out = { "500": {}, "800": {} };
  for (const w of ["500", "800"]) { ctx.font = w + " 1000px Geist"; for (const word of words) out[w][word] = Math.round(ctx.measureText(word).width) / 1000; }
  document.getElementById("out").textContent = "RESULT" + JSON.stringify(out) + "END";
})();
</script></body></html>`,
  );
  const run = spawnSyncBounded(chrome, headlessChromeArgs(["--disable-gpu", "--virtual-time-budget=15000", "--dump-dom", `file://${page}`]), { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  fs.rmSync(dir, { recursive: true, force: true });
  const match = (run.stdout || "").match(/RESULT(\{.*?\})END/s);
  if (!match) {
    const stderrMsg = run.stderr ? run.stderr.slice(0, 400) : "";
    const errorMsg = run.error ? ` Spawn error: ${run.error.message}` : "";
    throw new Error(`Chrome returned no measurements: ${stderrMsg}${errorMsg}`);
  }
  return JSON.parse(match[1]) as Record<"500" | "800", Record<string, number>>;
}

/** Measures the words the table lacks and merges them in; returns how many were added. */
export function measureWords(words: string[], file: string = WORD_WIDTHS_PATH): number {
  const table = readTable(file);
  const missing = unmeasuredWords(words, table);
  if (missing.length === 0) return 0;
  const measured = nativeBinaryProblem() === null ? measureNatively(missing) : measureInChrome(missing);
  const merged = { "500": { ...table["500"], ...measured["500"] }, "800": { ...table["800"], ...measured["800"] } };
  for (const w of ["500", "800"] as const) merged[w] = Object.fromEntries(Object.entries(merged[w]).sort(([a], [b]) => (a < b ? -1 : 1)));
  fs.writeFileSync(file, `${JSON.stringify(merged, null, 1)}\n`);
  console.log(`[scene-kit] measured ${missing.length} new words x 2 weights -> ${file}`);
  return missing.length;
}
