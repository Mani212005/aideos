/**
 * File Description: The whole check of a film for the Studio's agents: the film is drawn and judged by the same checks as all-check, in a program of its own. One at a time in the whole Studio, an export of the owner always goes first, and nothing it draws is ever an export: it lies in the film's own check folder, where only the stills of the newest check stay.
 * Inputs and outputs: a film, a format, a round and a signal to stop -> how far it is, then the faults and a sheet of stills, or a sentence why it did not happen.
 * Used by: backend/team/studioTeam.ts, backend/team/teamRunner.ts.
 */

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { trackAgentStop } from "../agentRun/processGroup";
import { evaluateRecord } from "../allCheck/round";
import { allCheckDir, type CheckFormat } from "../allCheck/types";
import { exportRuns, whenExportStarts } from "../exportJobs";
import { readDrawings } from "../filmWatch/filmCopy";
import { REPO_ROOT } from "../paths";
import { formatInputs } from "../reelCut/store";
import { MARK, MOMENTS, SHEET, type WorkerLine } from "./lines";

/** How long the program may take to end by itself before it is ended. */
const END_MS = 3000;

/** The picture with the stills, and the second of each of them. */
export interface Sheet {
  file: string;
  seconds: number[];
}

/** How a check ended: judged, or not carried out. */
export type CheckOutcome = { faults: string[]; sheet: Sheet } | { refused: string };

/** One check to carry out. */
export interface CheckOrder {
  film: string;
  format: CheckFormat;
  round: number;
  signal: AbortSignal;
  onPercent: (percent: number) => void;
}

const EXPORT_FIRST = "The owner is exporting a video now, and that goes first. Call this again later.";
let running = false;

/** The mark of a film as it is now, with its drawings: another mark means that a check did not see this film. */
export function filmMark(film: string, format: CheckFormat): string {
  const hash = crypto.createHash("sha256").update(fs.readFileSync(formatInputs(film, format).film));
  for (const [name, drawing] of [...readDrawings(film)].sort(([a], [b]) => a.localeCompare(b))) hash.update(`\n${name}\n`).update(drawing);
  return hash.digest("hex").slice(0, 16);
}

/** Draws a film and judges it. */
export async function checkFilm({ film, format, round, signal, onPercent }: CheckOrder): Promise<CheckOutcome> {
  if (exportRuns()) return { refused: EXPORT_FIRST };
  if (running) return { refused: "Another film is being checked now, and only one can be drawn at a time. Call this again later." };
  running = true;
  const dir = path.join(allCheckDir(film), "studio", format);
  const exporting = new AbortController();
  const untrack = whenExportStarts(() => exporting.abort());
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const last = await runWorker([film, format, String(round), dir], AbortSignal.any([signal, exporting.signal]), onPercent);
    if (exporting.signal.aborted) return { refused: EXPORT_FIRST };
    if (last && "record" in last) {
      // What the stills show is the agent's part and comes later.
      const { failing } = evaluateRecord({ ...last.record, frameCheck: { ...last.record.frameCheck, status: "clean", issues: [] } });
      return { faults: failing, sheet: { file: path.join(dir, SHEET), seconds: momentsOf(last.durationSec) } };
    }
    return { refused: whyNot(last && "error" in last ? last.error : "the checking program ended without a word") };
  } finally {
    untrack();
    // A drawn film takes hundreds of megabytes, and once it is judged only its stills are looked at.
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (name !== SHEET) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    running = false;
  }
}

// The seconds the sheet shows.
function momentsOf(durationSec: number): number[] {
  return Array.from({ length: MOMENTS }, (_, i) => Number((((i + 0.5) / MOMENTS) * durationSec).toFixed(1)));
}

// Says in the owner's words why a film could not be checked.
function whyNot(error: string): string {
  const [, need, free] = /RENDER_DISK_LOW:.*about (\d+) MiB.*; (\d+) MiB is free/.exec(error) ?? [];
  if (need) return `The film was not drawn: this Mac has ${(Number(free) / 1024).toFixed(1)} GB of free space, and the drawing with a safe rest needs ${(Number(need) / 1024).toFixed(1)} GB. Tell the owner.`;
  return `The film could not be checked: ${error}`;
}

// Runs the program that checks, and returns its last word. When it is stopped, or the Studio ends in any way, its input closes and it ends itself with its renderer.
function runWorker(args: string[], signal: AbortSignal, onPercent: (percent: number) => void): Promise<WorkerLine | undefined> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", path.join(REPO_ROOT, "backend/filmCheck/worker.ts"), ...args], { cwd: REPO_ROOT, stdio: ["pipe", "pipe", "ignore"], detached: process.platform !== "win32" });
    let last: WorkerLine | undefined, text = "", timer: ReturnType<typeof setTimeout> | undefined;
    // Ends the program and everything it started.
    const kill = (): void => {
      try {
        if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // It is over already.
      }
    };
    const stop = (): void => {
      child.stdin.destroy();
      timer ??= setTimeout(kill, END_MS);
    };
    const untrack = trackAgentStop(stop);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    child.stdin.on("error", () => {});
    child.stdout.setEncoding("utf8").on("data", (piece: string) => {
      const lines = (text += piece).split("\n");
      text = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith(MARK)) continue;
        last = JSON.parse(line.slice(MARK.length)) as WorkerLine;
        if ("percent" in last) onPercent(last.percent);
      }
    });
    const settled = (): void => {
      clearTimeout(timer);
      untrack();
      signal.removeEventListener("abort", stop);
    };
    child.on("error", (error) => {
      settled();
      reject(error);
    });
    child.on("close", () => {
      settled();
      resolve(last);
    });
  });
}
