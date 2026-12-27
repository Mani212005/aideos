/**
 * File Description: Draws one format of a film and judges it with the same checks as all-check, in a program of its own, because the measuring keeps a program busy for minutes and the Studio must stay awake. It ends, with its renderer, as soon as whoever started it closes its input.
 * Inputs and outputs: a film, a format, a round and a folder as arguments -> lines on stdout with how far it is, then the record; everything it draws lies in that folder.
 * Used by: backend/filmCheck/studioCheck.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { renderVideoForSlug } from "../allCheck/render";
import { measureVideo, realRoundDeps } from "../allCheck/round";
import type { CheckFormat } from "../allCheck/types";
import { parseRenderProgress } from "../exportJobs";
import { hashBytes } from "../filmAcceptance/store";
import { contactSheet } from "../pipeline/render";
import { formatInputs } from "../reelCut/store";
import { MARK, MOMENTS, SHEET, type WorkerLine } from "./lines";

/** The share of the whole that is drawing; the rest is measuring. */
const DRAWN = 60;
const STEPS: Array<[says: RegExp, percent: number]> = [[/measured review/, 62], [/export gate/, 85]];

// Tells one line to whoever started this.
function tell(line: WorkerLine): void {
  process.stdout.write(`${MARK}${JSON.stringify(line)}\n`);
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
  const filmHash = hashBytes(fs.readFileSync(formatInputs(slug, cut).film));
  await renderVideoForSlug(slug, cut, () => {}, {
    outPath: videoPath,
    onJob: (started) => { job = started; },
    onOutput: (text) => {
      const { rendered, total } = parseRenderProgress(text);
      if (rendered !== undefined && total) tell({ percent: Math.floor((rendered / total) * DRAWN) });
    },
  });
  job = undefined;
  tell({ percent: DRAWN });
  const deps = realRoundDeps((message) => {
    const step = STEPS.find(([says]) => says.test(message));
    if (step) tell({ percent: step[1] });
  });
  const record = await measureVideo({ slug, format: cut, round: Number(round), dir, videoPath, filmHash }, deps);
  contactSheet(videoPath, path.join(dir, SHEET), { count: MOMENTS, columns: 6, tileWidth: cut === "long" ? 320 : 180 });
  tell({ record, durationSec: deps.durationOf(videoPath) });
}

main(process.argv.slice(2)).then(() => process.exit(0), (error) => {
  tell({ error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
