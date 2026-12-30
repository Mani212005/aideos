/**
 * File Description: Draws one format of a film and judges it with the same checks as all-check, in a program of its own, because the measuring keeps a program busy for minutes and the Studio must stay awake. It ends, with its renderer, as soon as whoever started it closes its input.
 * Inputs and outputs: a film, a format, a round and a folder as arguments -> lines on stdout with structured progress milestones, then the record; everything it draws lies in that folder.
 * Used by: backend/filmCheck/studioCheck.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { renderVideoForSlug } from "../allCheck/render";
import { measureVideo, realRoundDeps } from "../allCheck/round";
import type { CheckFormat } from "../allCheck/types";
import { parseRenderProgress } from "../exportJobs";
import { contactSheet } from "../pipeline/render";
import { formatInputs } from "../reelCut/store";
import { sha256FileStreamed, sha256Hex } from "../sha256";
import { DEFAULT_FPS } from "../../src/dl/defaults";
import { MARK, MOMENTS, SHEET, type WorkerLine } from "./lines";
import type { WorkerProgress } from "./testSwimTypes";

/** The share of the whole that is drawing; the rest is measuring. */
const DRAWN = 60;

// Tells one line to whoever started this.
function tell(line: WorkerLine): void {
  process.stdout.write(`${MARK}${JSON.stringify(line)}\n`);
}

function tellProgress(progress: WorkerProgress): void {
  tell({ progress });
  tell({ percent: progress.percent });
}

// Parses progress messages from measureRender / runExportGate into real structured milestones.
function parseMeasureMessage(message: string): WorkerProgress | null {
  if (/analysing layout/i.test(message)) {
    return { percent: 63, step: "layout", momentSec: null, detail: "Checking background and cuts" };
  }
  const ocr = /ocr\s+(\d+)\/(\d+)\s+@(\d+(?:\.\d+)?)s/i.exec(message);
  if (ocr) {
    const done = Number(ocr[1]);
    const total = Math.max(1, Number(ocr[2]));
    const momentSec = Number(ocr[3]);
    const percent = Math.min(84, 65 + Math.round((done / total) * 19));
    return { percent, step: "captions", momentSec, done, total, detail: `${done} of ${total} frames read` };
  }
  if (/measured review/i.test(message)) {
    return { percent: 62, step: "layout", momentSec: null, detail: "Measuring picture and audio" };
  }
  if (/export gate/i.test(message)) {
    return { percent: 86, step: "gate", momentSec: null, detail: "Checking pace, opening, and sound mix" };
  }
  return null;
}

// Carries out the check.
async function main([slug, format, round, dir]: string[]): Promise<void> {
  const videoPath = path.join(dir, `${format}.mp4`), cut = format as CheckFormat;
  let job: { forceCancel: () => void } | undefined;
  process.stdin.resume().on("close", () => {
    job?.forceCancel();
    process.exit(1);
  });
  // The film as it was when the drawing began: a later one was not judged.
  const filmPath = formatInputs(slug, cut).film;
  const filmRaw = fs.readFileSync(filmPath);
  const filmHash = sha256Hex(filmRaw);
  let fps = DEFAULT_FPS;
  try {
    const parsed = JSON.parse(filmRaw.toString("utf8")) as { fps?: number };
    if (typeof parsed.fps === "number" && parsed.fps > 0) fps = parsed.fps;
  } catch {
    // Fall back to default fps if unreadable.
  }

  tellProgress({ percent: 1, step: "render", momentSec: 0, detail: "Preparing preview copy" });
  await renderVideoForSlug(slug, cut, () => {}, {
    outPath: videoPath,
    onJob: (started) => { job = started; },
    onOutput: (text) => {
      const { rendered, total } = parseRenderProgress(text);
      if (rendered !== undefined && total) {
        const percent = Math.max(1, Math.min(DRAWN, Math.floor((rendered / total) * DRAWN)));
        const momentSec = Number((rendered / fps).toFixed(1));
        tellProgress({
          percent,
          step: "render",
          momentSec,
          done: rendered,
          total,
          detail: `${rendered.toLocaleString()} of ${total.toLocaleString()} frames`,
        });
      }
    },
  });
  job = undefined;
  tellProgress({ percent: DRAWN, step: "render", momentSec: null, detail: "Preview copy ready" });

  const deps = realRoundDeps((message) => {
    const parsed = parseMeasureMessage(message);
    if (parsed) tellProgress(parsed);
  });
  const record = await measureVideo({ slug, format: cut, round: Number(round), dir, videoPath, filmHash }, deps);

  tellProgress({ percent: 94, step: "stills", momentSec: null, detail: "Extracting 24 stills" });
  contactSheet(videoPath, path.join(dir, SHEET), { count: MOMENTS, columns: 6, tileWidth: cut === "long" ? 320 : 180 });
  const durationSec = deps.durationOf(videoPath);
  const mp4Hash = await sha256FileStreamed(videoPath);
  tellProgress({ percent: 98, step: "stills", momentSec: null, detail: "24 stills ready" });
  tell({ record, durationSec, mp4Hash });
}

main(process.argv.slice(2)).then(() => process.exit(0), (error) => {
  tell({ error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
