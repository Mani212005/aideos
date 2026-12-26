/**
 * File Description: The verification side of rendering. Inspects what a render produced: container and
 * stream facts from ffprobe, audio level and silence statistics, and a contact sheet of frames
 * spread across the whole duration so the output can actually be looked at rather than assumed.
 * Inputs and outputs: a rendered MP4 video and its format -> technical facts, an audio report and a contact sheet.
 * Used by: backend/pipeline/run.ts (verify stage), backend/renderJob.ts (probe).
 */

import type { ProductionControls } from "../../src/dl/productionControls";
import fs from "fs";
import { assertCinemaFinished } from "../exportGate";
import { renderCinemaFilm } from "../cinema/runner";
import type { CinemaPlan } from "./cinema";
import path from "path";
import type { ProductionFormat, RenderedOutput } from "./types";
import { execFileSyncBounded, spawnSyncBounded } from "../proc";

/** The frame size of each deliverable format, which the verify stage holds every rendered file to. */
export const FORMAT_SIZES: Record<ProductionFormat, { width: number; height: number }> = {
  long: { width: 1920, height: 1080 },
  reel: { width: 1080, height: 1920 },
};

/** Reads the real container and stream facts of a rendered file. */
export function describeVideo(format: ProductionFormat, filePath: string): RenderedOutput {
  const raw = execFileSyncBounded("ffprobe", [
    "-v", "error",
    "-select_streams", "v:0",
    "-show_entries", "stream=width,height,r_frame_rate,codec_name,pix_fmt,color_range",
    "-show_entries", "format=duration,size",
    "-of", "json",
    filePath,
  ]).toString();

  const probe = JSON.parse(raw) as {
    streams?: Array<{
      width?: number;
      height?: number;
      r_frame_rate?: string;
      codec_name?: string;
      pix_fmt?: string;
      color_range?: string;
    }>;
    format?: { duration?: string; size?: string };
  };
  const stream = probe.streams?.[0] ?? {};
  const [num, den] = (stream.r_frame_rate ?? "30/1").split("/").map(Number);

  return {
    format,
    path: filePath,
    width: stream.width ?? 0,
    height: stream.height ?? 0,
    fps: den ? num / den : num,
    durationSec: Number(probe.format?.duration ?? 0),
    sizeBytes: Number(probe.format?.size ?? 0),
    videoStream: {
      codec: stream.codec_name ?? "unknown",
      pixelFormat: stream.pix_fmt ?? "unknown",
      colorRange: stream.color_range ?? "unknown",
    },
  };
}

/** Measured audio characteristics of a rendered file. */
export interface AudioReport {
  peakDb: number;
  rmsDb: number;
  channels: number;
  sampleRate: number;
  /** Stretches of near-silence longer than a second, as [startSec, durationSec] pairs. */
  silences: Array<{ startSec: number; durationSec: number }>;
  /** Null when this FFmpeg build reports peaks without a clipped sample count. */
  clippedSamples: number | null;
}

/**
 * Runs ffmpeg's astats and silencedetect over a file and parses the numbers that matter.
 *
 * The report goes to stderr, not stdout, and `-f null` writes nothing to stdout at all. Reading
 * the wrong stream gives an empty report, which parses as a peak of zero and makes every render
 * look like it is clipping.
 */
export function analyseAudio(filePath: string): AudioReport {
  const probe = spawnSyncBounded(
    "ffmpeg",
    [
      "-hide_banner", "-nostats",
      "-i", filePath,
      "-af", "silencedetect=noise=-50dB:d=1.0,astats=metadata=1:reset=0",
      "-f", "null", "-",
    ],
    { encoding: "utf8", maxBuffer: 1024 * 1024 * 64 },
  );
  const output = `${probe.stderr ?? ""}${probe.stdout ?? ""}`;
  if (probe.error) throw probe.error;
  if (probe.status !== 0) throw new Error(`ffmpeg failed to analyse ${filePath}: ${output.trim().slice(-500)}`);
  if (!output.includes("Peak level dB")) {
    throw new Error(`ffmpeg produced no audio statistics for ${filePath}`);
  }

  /** Every value astats reported for a field, one per channel plus the overall summary. */
  const values = (label: string): number[] =>
    [...output.matchAll(new RegExp(`${label}:\\s*(-?[\\d.]+|-?inf)`, "g"))].map((m) =>
      m[1].includes("inf") ? -Infinity : Number(m[1]),
    );

  /** The worst channel, which is the one that decides whether the mix clips. */
  const worst = (label: string): number => {
    const all = values(label);
    return all.length > 0 ? Math.max(...all) : -Infinity;
  };

  const silences: AudioReport["silences"] = [];
  const starts = [...output.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...output.matchAll(/silence_end:\s*(-?[\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/g)];
  ends.forEach((m, i) => {
    silences.push({ startSec: starts[i] ?? Number(m[1]), durationSec: Number(m[2]) });
  });

  // Queried one field at a time: a multi-field csv comes back in the container's own field
  // order rather than the order asked for, which silently swaps channels and sample rate.
  const streamField = (field: string): number => {
    const value = execFileSyncBounded("ffprobe", [
      "-v", "error",
      "-select_streams", "a:0",
      "-show_entries", `stream=${field}`,
      "-of", "csv=p=0",
      filePath,
    ]).toString().trim();
    return Number(value) || 0;
  };

  const clipped = worst("Number of clipped samples");
  return {
    peakDb: worst("Peak level dB"),
    rmsDb: worst("RMS level dB"),
    channels: streamField("channels"),
    sampleRate: streamField("sample_rate"),
    silences,
    clippedSamples: Number.isFinite(clipped) ? clipped : null,
  };
}

/**
 * Writes a contact sheet of frames spread evenly across a video.
 *
 * Sampling the whole duration rather than the opening seconds is the point: the defects that make
 * a film look amateur - a dropped B-roll clip, text clipping the frame edge, a caption colliding
 * with the rail - happen somewhere in the middle, where nobody looks.
 */
export function contactSheet(
  filePath: string,
  outPath: string,
  options?: { count?: number; columns?: number; tileWidth?: number },
): { framePaths: string[]; sheetPath: string } {
  const count = options?.count ?? 12;
  const columns = options?.columns ?? 4;
  const tileWidth = options?.tileWidth ?? 480;
  const rows = Math.ceil(count / columns);

  const info = execFileSyncBounded("ffprobe", [
    "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", filePath,
  ]).toString().trim();
  const duration = Number(info);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error(`cannot read duration of ${filePath}`);

  const dir = path.dirname(outPath);
  fs.mkdirSync(dir, { recursive: true });

  const framePaths: string[] = [];
  for (let i = 0; i < count; i++) {
    // Offset half a step inward at both ends so the sheet never samples a fade-in or the
    // final black frame and mistakes either for a defect.
    const t = ((i + 0.5) / count) * duration;
    const framePath = path.join(dir, `${path.basename(outPath, path.extname(outPath))}-${String(i).padStart(2, "0")}.jpg`);
    execFileSyncBounded("ffmpeg", [
      "-v", "error", "-y",
      "-ss", t.toFixed(3),
      "-i", filePath,
      "-frames:v", "1",
      // ffmpeg 7 and later refuse to write limited-range YUV (what yuv420p H.264 decodes to) as
      // JPEG unless told the non-standard range is acceptable; the sheet is a viewing aid only.
      "-strict", "unofficial",
      "-q:v", "2",
      framePath,
    ]);
    framePaths.push(framePath);
  }

  execFileSyncBounded("ffmpeg", [
    "-v", "error", "-y",
    "-i", path.join(dir, `${path.basename(outPath, path.extname(outPath))}-%02d.jpg`),
    "-filter_complex", `scale=${tileWidth}:-1,tile=${columns}x${rows}:margin=8:padding=8:color=0x1A1A1F`,
    "-frames:v", "1",
    "-strict", "unofficial",
    "-q:v", "2",
    outPath,
  ]);

  return { framePaths, sheetPath: outPath };
}

// Renders one isolated Cinema bundle, preserving unchanged outputs across reel-only edits.
export async function renderCinemaOutput(plan: CinemaPlan, outDir: string, previous?: RenderedOutput, noReplace = false): Promise<RenderedOutput> {
  const { format, inputHash } = plan;
  const dir = path.join(outDir, "cinema", format);
  const mp4Name = format + ".mp4";
  const target = path.join(dir, mp4Name);
  if (previous?.cinema?.inputHash === inputHash && previous.path === target &&
      [target, previous.cinema.evidence, previous.cinema.words, ...["contact-sheet.jpg", "hud-sheet.jpg",
        "stems/narration.wav", "stems/music.wav", "stems/fx.wav", "stems/master.wav"].map((name) => path.join(dir, name))].every((file) => fs.existsSync(file))) {
    return previous;
  }
  if (noReplace && fs.existsSync(target)) throw new Error(`Cinema output already exists: ${target}`);
  const result = await renderCinemaFilm({ ...plan, outDir: dir, mp4Name, evidenceName: "cinema-evidence.json" });
  if (!result.hudCheck.passed) throw new Error(`${format} Cinema HUD collision: inspect ${result.hudSheetPath}`);
  return {
    ...describeVideo(format, result.mp4Path),
    cinema: { inputHash, title: plan.title, evidence: result.evidencePath, words: path.join(dir, "rendered-words.json"),
      report: path.join(dir, format === "reel" ? "review.reel.json" : "review.json") },
  };
}

// Runs the CLI's deterministic reviewer and then the export gate on the exact master and its retimed narration. Returns the reviewer gates it could not measure.
export async function verifyCinemaOutput(output: RenderedOutput, options?: { channel?: string; controls?: ProductionControls }): Promise<string[]> {
  if (!output.cinema) throw new Error("Missing Cinema output metadata");
  const { reviewVideo, uncheckedGates } = await import("../review/review.js");
  const report = await reviewVideo({
    target: output.path, format: output.format, direction: "cinema", words: output.cinema.words,
    evidence: output.cinema.evidence, outDir: path.dirname(output.path),
    ...(options?.channel ? { channel: options.channel } : {}),
  });
  if (!report.passed || report.sources.cinemaEvidenceStatus !== "verified") {
    throw new Error(`Cinema review failed (${report.gateFailures.join(", ")}): ${output.cinema.report}`);
  }
  await assertCinemaFinished({
    mp4: output.path, title: output.cinema.title, format: output.format,
    evidence: output.cinema.evidence, words: output.cinema.words, controls: options?.controls,
  });
  return uncheckedGates(report);
}
