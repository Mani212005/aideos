/**
 * File Description: The one ffprobe probe of a rendered video or image: frame size, frame rate, picture and
 * container durations, audio presence and length, and (on request) the exact decoded frame count; and of a footage clip
 * the native renderer plays: its size, pixel format, colour tags, time base and every frame's presentation time.
 * Inputs and outputs: media file path (+ countFrames option) -> VideoFacts, or a clip path -> FrameTimes; throws a clear
 * error when the file, ffprobe or a video stream is missing.
 * Used by: backend/review/media.ts (aideos review, all-check, study), backend/journeys/harness.ts, backend/geminiReview/facts.ts, backend/nativeRenderer.ts (probeFootage).
 */


import fs from "node:fs";
import { spawnSyncBounded } from "../proc";

/** Facts about a rendered file. */
export interface VideoFacts {
  path: string;
  /** Duration of the picture stream in seconds (the container duration when the stream does not state one). */
  durationSec: number;
  /** Delivered container duration, which can include an encoded audio tail beyond the picture. */
  containerDurationSec?: number;
  width: number;
  height: number;
  /** Average frame rate, rounded to two decimals; 30 when the stream does not state one (a still image). */
  fps: number;
  hasAudio: boolean;
  /** Duration of the audio stream in seconds, null when there is none. */
  audioDurationSec: number | null;
  /** Exact number of decoded video frames; present only when the probe was asked to count them. */
  frames?: number;
}

/** Options for {@link probeVideo}. */
export interface ProbeOptions {
  /** Decode the whole stream to count its frames exactly. Slow on long films, so only tests that assert a frame count ask for it. */
  countFrames?: boolean;
}

interface ProbeStream {
  codec_type: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  nb_read_frames?: string;
}

// Turns an ffprobe "num/den" rate into frames per second, or undefined when it states none.
function rate(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const [num, den] = value.split("/").map(Number);
  if (!Number.isFinite(num) || !(num > 0)) return undefined;
  if (den === undefined) return num;
  return den > 0 ? num / den : undefined;
}

// Reads width, height, fps, durations, audio presence and (optionally) the frame count of a media file.
export function probeVideo(file: string, options: ProbeOptions = {}): VideoFacts {
  if (!fs.existsSync(file)) throw new Error(`no video at ${file}`);
  const entries = `stream=codec_type,width,height,avg_frame_rate,r_frame_rate,duration${options.countFrames ? ",nb_read_frames" : ""}:format=duration`;
  const args = ["-v", "error", ...(options.countFrames ? ["-count_frames"] : []), "-show_entries", entries, "-of", "json", file];
  const r = spawnSyncBounded("ffprobe", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`could not run ffprobe: ${r.error.message}. Install ffmpeg to probe videos.`);
  if (r.status !== 0) throw new Error(`ffprobe could not read ${file}: ${String(r.stderr).trim().slice(0, 300)}`);
  const info = JSON.parse(r.stdout) as { streams?: ProbeStream[]; format?: { duration?: string } };
  const video = info.streams?.find((s) => s.codec_type === "video");
  if (!video?.width || !video.height) throw new Error(`${file} has no video stream`);
  const audio = info.streams?.find((s) => s.codec_type === "audio");
  const fps = rate(video.avg_frame_rate) ?? rate(video.r_frame_rate);
  return {
    path: file,
    durationSec: Number(video.duration ?? info.format?.duration ?? 0),
    containerDurationSec: Number(info.format?.duration ?? video.duration ?? 0),
    width: video.width,
    height: video.height,
    fps: fps ? Math.round(fps * 100) / 100 : 30,
    hasAudio: Boolean(audio),
    audioDurationSec: audio?.duration ? Number(audio.duration) : audio ? Number(info.format?.duration ?? 0) : null,
    ...(options.countFrames ? { frames: Number(video.nb_read_frames ?? 0) } : {}),
  };
}

/** The facts of a footage clip's first video stream that decide which frame and which colours a renderer shows. */
export interface FrameTimes {
  width: number;
  height: number;
  /** The stream's pixel format, colour range and matrix tags as ffprobe names them ("unknown" when absent). */
  pixFmt: string;
  colorRange: string;
  colorSpace: string;
  /** The stream's time base as [numerator, denominator]. */
  timeBase: [number, number];
  /** Every frame's presentation timestamp in the time base, sorted (presentation order). */
  pts: number[];
  /** Whether the file also holds a sound track (any audio stream). */
  sound: boolean;
}

// Reads a footage clip's first video stream: size, pixel format and colour tags, time base and every frame's presentation time (from the packets, without decoding), and whether the file has a sound track.
export function probeFrameTimes(file: string): FrameTimes {
  if (!fs.existsSync(file)) throw new Error(`no video at ${file}`);
  const run = (args: string[], streams = "v:0") => {
    const r = spawnSyncBounded("ffprobe", ["-v", "error", "-select_streams", streams, ...args, "-of", "json", file], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (r.error) throw new Error(`could not run ffprobe: ${r.error.message}. Install ffmpeg to probe videos.`);
    if (r.status !== 0) throw new Error(`ffprobe could not read ${file}: ${String(r.stderr).trim().slice(0, 300)}`);
    return JSON.parse(r.stdout) as { streams?: Array<Record<string, unknown>>; packets?: Array<{ pts?: number }> };
  };
  const stream = run(["-show_entries", "stream=width,height,pix_fmt,color_range,color_space,time_base"]).streams?.[0];
  if (!stream || !stream.width || !stream.height) throw new Error(`${file} has no video stream`);
  const timeBase = String(stream.time_base ?? "").split("/").map(Number);
  if (timeBase.length !== 2 || !(timeBase[0] > 0) || !(timeBase[1] > 0)) throw new Error(`${file} has no time base`);
  const packets = run(["-show_entries", "packet=pts"]).packets ?? [];
  if (packets.length === 0 || packets.some((p) => typeof p.pts !== "number")) throw new Error(`${file} has frames with no presentation time`);
  const tag = (key: string) => (typeof stream[key] === "string" ? (stream[key] as string) : "unknown");
  return {
    width: Number(stream.width),
    height: Number(stream.height),
    pixFmt: tag("pix_fmt"),
    colorRange: tag("color_range"),
    colorSpace: tag("color_space"),
    timeBase: [timeBase[0], timeBase[1]],
    pts: packets.map((p) => p.pts as number).sort((a, b) => a - b),
    sound: (run(["-show_entries", "stream=index"], "a").streams ?? []).length > 0,
  };
}
