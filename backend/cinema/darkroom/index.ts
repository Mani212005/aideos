/**
 * File Description: Composable FFmpeg Darkroom post-processing pass applying unified grade, grain, and vignette across mixed-lens MP4 shots.
 * Inputs and outputs: Input MP4 path + DarkroomPresetId -> finished H.264 MP4 preserving audio stream + DarkroomPassResult metadata; a lens's raw MP4 and its request -> the path of the finished MP4.
 * Used by: backend/cinema/lenses/live-stage/runner.ts, painters-desk/runner.ts, expressive-2d/runner.ts, and lenses.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSyncBounded } from "../../proc";
import { buildDarkroomFiltergraph, type DarkroomFilterOptions, type DarkroomPresetId } from "./presets";

/** Options for applying a Darkroom finishing pass to a rendered MP4 clip. */
export interface DarkroomPassOptions extends DarkroomFilterOptions {
  inputMp4: string;
  outputMp4: string;
  preset: DarkroomPresetId;
  crf?: number;
}

/** Result returned after Darkroom FFmpeg finishing completes. */
export interface DarkroomPassResult {
  preset: DarkroomPresetId;
  inputMp4: string;
  outputMp4: string;
  filtergraph: string;
}

// Applies a named Darkroom finishing pass via FFmpeg, preserving any existing audio stream without re-encoding audio.
export async function applyDarkroomPass(opts: DarkroomPassOptions): Promise<DarkroomPassResult> {
  if (!fs.existsSync(opts.inputMp4)) {
    throw new Error(`Darkroom input MP4 not found: ${opts.inputMp4}`);
  }
  const filtergraph = buildDarkroomFiltergraph(opts.preset, opts);
  const resolvedOut = path.resolve(opts.outputMp4);
  const resolvedIn = path.resolve(opts.inputMp4);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });

  // Support in-place finishing cleanly via a temporary sibling file.
  const sameFile = resolvedIn === resolvedOut;
  const targetPath = sameFile ? `${resolvedOut}.darkroom.tmp.mp4` : resolvedOut;
  const crf = opts.crf ?? 18;

  const res = spawnSyncBounded("ffmpeg", [
    "-y",
    "-loglevel", "error",
    "-i", resolvedIn,
    "-vf", filtergraph,
    "-c:v", "libx264",
    "-preset", "fast",
    "-crf", String(crf),
    "-pix_fmt", "yuv420p",
    "-c:a", "copy",
    "-movflags", "+faststart",
    targetPath,
  ], { timeout: 120_000, encoding: "utf8" });

  if (res.status !== 0) {
    if (sameFile && fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
    throw new Error(`Darkroom FFmpeg pass (${opts.preset}) failed: ${String(res.stderr ?? "").trim()}`);
  }

  if (sameFile) {
    fs.renameSync(targetPath, resolvedOut);
  }

  return {
    preset: opts.preset,
    inputMp4: resolvedIn,
    outputMp4: resolvedOut,
    filtergraph,
  };
}

/** What a lens render request says about its output file; the raw name is a stand-in while a preset still has to grade it. */
export interface LensOutputRequest {
  outDir: string;
  mp4Name?: string;
  darkroomPreset?: DarkroomPresetId;
}

/** The file name a lens writes before finishing: a `-raw` name when a preset will grade it into the final name. */
export function rawLensMp4Name(request: LensOutputRequest, defaultName: string): string {
  return request.darkroomPreset ? defaultName.replace(/\.mp4$/, "-raw.mp4") : (request.mp4Name ?? defaultName);
}

/** Finishes a lens's raw MP4: graded into the requested name when a preset is set, else the raw file as it is. */
export async function finishLensMp4(request: LensOutputRequest, rawMp4: string, defaultName: string): Promise<string> {
  if (!request.darkroomPreset) return rawMp4;
  const graded = await applyDarkroomPass({
    inputMp4: rawMp4,
    outputMp4: path.join(request.outDir, request.mp4Name ?? defaultName),
    preset: request.darkroomPreset,
  });
  return graded.outputMp4;
}
