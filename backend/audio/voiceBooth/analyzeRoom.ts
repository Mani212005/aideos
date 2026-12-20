/**
 * File Description: Estimate recording conditions from short RMS windows and EBU R128.
 * Inputs and outputs: Local media file -> room estimate and programme loudness.
 * Used by: Voice Booth mastering and CLI reports.
 */
import path from "node:path";
import { spawnSyncBounded } from "../../proc";

export type Strength = "quiet" | "moderate" | "noisy-room";
export interface RoomAnalysis {
  noiseFloorDb: number;
  snrDb: number;
  integratedLufs: number;
  lraLu: number;
  truePeakDbtp: number;
  strength: Strength;
}

// Bound subprocess output and retain useful decoder errors without dumping the full analysis.
export function runAudio(args: string[]) {
  const result = spawnSyncBounded("ffmpeg", ["-nostdin", "-hide_banner", "-nostats", ...args], {
    encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.slice(-1200).trim() || "FFmpeg failed");
  return result;
}

// Ignore digital edits and compare quiet and voiced percentiles instead of transient extrema.
export function estimateRoom(windows: number[]): Pick<RoomAnalysis, "noiseFloorDb" | "snrDb" | "strength"> {
  const levels = windows.filter(Number.isFinite).sort((a, b) => a - b);
  if (!levels.length) throw new Error("No audible samples to analyze");
  const floor = levels[Math.floor(levels.length * 0.1)];
  const voice = levels[Math.floor(levels.length * 0.9)];
  const snrDb = voice - floor;
  // Continuous speech gives no reliable room sample. Avoid treating speech as noise.
  const strength = snrDb < 6 ? "moderate" : snrDb < 18 || floor > -36 ? "noisy-room"
    : snrDb >= 32 && floor <= -52 ? "quiet" : "moderate";
  return { noiseFloorDb: floor, snrDb, strength };
}

// Measure 100 ms windows alongside a single integrated true-peak scan of the first audio stream.
export function analyzeRoom(input: string): RoomAnalysis {
  const filter = [
    "aresample=48000", "asetnsamples=n=4800:p=0",
    "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level",
    "ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-",
    "ebur128=peak=true:framelog=verbose",
  ].join(",");
  const { stdout, stderr } = runAudio(["-i", path.resolve(input), "-map", "0:a:0", "-af", filter, "-f", "null", "-"]);
  const rms = Array.from(stdout.matchAll(/RMS_level=([-\d.]+)/g), (match) => Number(match[1]));
  const room = estimateRoom(rms);
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  const integratedLufs = Number(summary.match(/\bI:\s*([-\d.]+) LUFS/)?.[1]);
  const lraLu = Number(summary.match(/LRA:\s*([\d.]+) LU/)?.[1]);
  const truePeakDbtp = Number(summary.match(/Peak:\s*([-\d.]+) dBFS/)?.[1]);
  if (![integratedLufs, lraLu, truePeakDbtp].every(Number.isFinite) || integratedLufs <= -70) {
    throw new Error("No measurable EBU R128 programme loudness");
  }
  return { ...room, integratedLufs, lraLu, truePeakDbtp };
}
