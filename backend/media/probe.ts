/**
 * File Description: The one ffprobe probe of a rendered video or image: frame size, frame rate, picture and
 * container durations, audio presence and length, and (on request) the exact decoded frame count; and of a footage clip
 * the native renderer plays: its size, pixel format, colour tags, time base and every frame's presentation time; and of any
 * user file at intake (`probeMedia`): container, every stream, display rotation, pixel aspect, colour tags, HDR transfer, field order and timing;
 * and the playing length of any audio or video file (`probeDuration`), even one whose container states none.
 * Inputs and outputs: media file path (+ countFrames option) -> VideoFacts, or a clip path -> FrameTimes, or a media path -> seconds; throws a clear
 * error when the file, ffprobe, a video stream or a duration is missing.
 * Used by: backend/review/media.ts (aideos review, all-check, study), backend/journeys/harness.ts, backend/geminiReview/facts.ts, backend/nativeRenderer.ts (probeFootage), backend/assets/ (probeMedia: the intake of user assets), editor/vite.config.ts (probeDuration: media upload and voiceover).
 */


import fs from "node:fs";
import { isProcTimeout, spawnSyncBounded } from "../proc";

// Explains why ffprobe could not run (timed out, or missing and needing ffmpeg), keeping the launch error code for callers.
function ffprobeLaunchError(error: NodeJS.ErrnoException, subject: string): Error {
  const message = isProcTimeout({ error })
    ? `ffprobe timed out while probing ${subject}`
    : `could not run ffprobe: ${error.message}. Install ffmpeg to probe ${subject}.`;
  return Object.assign(new Error(message), { code: error.code, cause: error });
}

// Reads the playing length of a media file: the container duration, else the longest stream, else the end of the last packet (a MediaRecorder WebM states neither).
export function probeDuration(file: string): number {
  if (!fs.existsSync(file)) throw new Error(`no media at ${file}`);
  const longest = (entries: string): number => {
    const r = spawnSyncBounded("ffprobe", ["-v", "error", "-show_entries", entries, "-of", "csv=p=0", file], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (r.error) throw ffprobeLaunchError(r.error, "media");
    if (r.status !== 0) throw new Error(`ffprobe could not read ${file}: ${String(r.stderr).trim().slice(0, 300) || "unreadable file"}`);
    let max = 0;
    for (const line of r.stdout.split("\n")) {
      const end = line.split(",").map(Number).filter(Number.isFinite).reduce((sum, value) => sum + value, 0);
      if (end > max) max = end;
    }
    return max;
  };
  const seconds = longest("format=duration") || longest("stream=duration") || longest("packet=pts_time,duration_time");
  if (!(seconds > 0)) throw new Error(`no duration could be read from ${file}`);
  return seconds;
}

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
  if (r.error) throw ffprobeLaunchError(r.error, "videos");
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
    if (r.error) throw ffprobeLaunchError(r.error, "videos");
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

/** The container facts of a media file that decide whether it is a video, a still image or neither. */
export interface MediaContainerFacts {
  /** ffprobe's format name, a comma list ("mov,mp4,m4a,3gp,3g2,mj2", "matroska,webm", "png_pipe", "image2"). */
  formatName: string;
  /** Container duration in seconds (0 when the container states none, as an image does). */
  durationSec: number;
  /** File size in bytes as the container reports it. */
  sizeBytes: number;
  /** Overall bit rate in bits per second, or null. */
  bitRate: number | null;
}

/** The facts of the file's primary video stream (the first stream that is not an attached cover picture). */
export interface MediaVideoStream {
  index: number;
  codec: string;
  /** Coded size, before any rotation or pixel aspect. */
  width: number;
  height: number;
  /** Sample (pixel) aspect ratio as numerator and denominator; 1 : 1 when the stream states none. */
  sar: [number, number];
  /** Clockwise degrees the picture is turned for display: 0, 90, 180 or 270 (what ffmpeg's autorotate applies); null when the stream states a turn that is not a quarter turn. */
  rotation: 0 | 90 | 180 | 270 | null;
  pixFmt: string;
  /** Bits per sample of the first plane (8, 10, 12 ...), from the pixel format name. */
  bitDepth: number;
  /** True when the pixel format carries an alpha plane. */
  hasAlpha: boolean;
  /** ffprobe's colour tags ("unknown" when absent). */
  colorRange: string;
  colorSpace: string;
  colorTransfer: string;
  colorPrimaries: string;
  /** "progressive", "tt", "bb", "tb", "bt" or "unknown". */
  fieldOrder: string;
  /** True when the transfer is PQ or HLG, which a plain SDR renderer would show washed out. */
  hdr: boolean;
  /** Average frame rate in frames per second (0 when the stream states none). */
  fps: number;
  /** Stream start time in seconds (0 when absent). */
  startSec: number;
  /** Stream duration in seconds, or null when the stream does not state one. */
  durationSec: number | null;
  /** Number of frames the container states (null when it does not). */
  frameCountStated: number | null;
}

/** The facts of one audio stream. */
export interface MediaAudioStream {
  index: number;
  codec: string;
  channels: number;
  sampleRate: number;
  startSec: number;
  durationSec: number | null;
}

/** Everything intake needs to know about a file before it makes a master of it. */
export interface MediaFacts {
  container: MediaContainerFacts;
  /** The primary video stream, or null when the file has none (audio only, or undecodable). */
  video: MediaVideoStream | null;
  /** How many video streams there are, attached cover pictures not counted. */
  videoStreamCount: number;
  audio: MediaAudioStream[];
}

/** HDR transfer characteristics ffprobe names: PQ and hybrid log-gamma. */
const HDR_TRANSFERS = new Set(["smpte2084", "arib-std-b67"]);

// Parses an ffprobe "num:den" or "num/den" ratio into [num, den], or [1, 1] when it is missing or not positive.
function ratio(value: unknown): [number, number] {
  const parts = String(value ?? "").split(/[:/]/).map(Number);
  return parts.length === 2 && parts[0] > 0 && parts[1] > 0 ? [parts[0], parts[1]] : [1, 1];
}

// Reads a non-negative seconds value an ffprobe field states as a string, or null when it is absent or "N/A".
function seconds(value: unknown): number | null {
  const n = Number(value);
  return typeof value === "string" && value !== "N/A" && Number.isFinite(n) && n >= 0 ? n : null;
}

// Reads a string tag of a stream, "unknown" when absent.
function tagOf(stream: Record<string, unknown>, key: string): string {
  const value = stream[key];
  return typeof value === "string" && value !== "" ? value : "unknown";
}

// Reads the clockwise display rotation of a video stream from its display matrix side data (or the older `rotate` tag).
function displayRotation(stream: Record<string, unknown>): 0 | 90 | 180 | 270 | null {
  const side = (stream.side_data_list as Array<Record<string, unknown>> | undefined)?.find((d) => typeof d.rotation === "number");
  const tags = stream.tags as Record<string, unknown> | undefined;
  const raw = side ? -(side.rotation as number) : tags && tags.rotate !== undefined ? Number(tags.rotate) : 0;
  if (!Number.isFinite(raw)) return null;
  const theta = ((Math.round(raw * 1000) / 1000) % 360 + 360) % 360;
  return theta === 0 || theta === 90 || theta === 180 || theta === 270 ? theta : null;
}

// Reads the bits per sample and whether an alpha plane exists from a pixel format name such as "yuv420p10le" or "rgba".
function pixelFormatFacts(pixFmt: string): { bitDepth: number; hasAlpha: boolean } {
  const depth = /(\d{2})(?:le|be)$/.exec(pixFmt);
  // A palette image (pal8) may carry transparency in its palette, so it counts as having alpha.
  const hasAlpha = /^(?:ya\d|argb|abgr|rgba|bgra|gbrap|yuva|pal8)/.test(pixFmt);
  return { bitDepth: depth ? Number(depth[1]) : 8, hasAlpha };
}

/**
 * Reads the full ffprobe facts of a user file: the container, the primary video stream (size, pixel aspect, display rotation,
 * pixel format, colour tags, HDR transfer, field order, frame rate and timing) and every audio stream. It never decodes.
 * Throws a clear error when the file or ffprobe is missing or ffprobe cannot read the file.
 */
export function probeMedia(file: string): MediaFacts {
  if (!fs.existsSync(file)) throw new Error(`no file at ${file}`);
  const r = spawnSyncBounded("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw ffprobeLaunchError(r.error, "media");
  if (r.status !== 0) throw new Error(`ffprobe could not read ${file}: ${String(r.stderr).trim().slice(0, 300) || "unreadable file"}`);
  let info: { streams?: Array<Record<string, unknown>>; format?: Record<string, unknown> };
  try {
    info = JSON.parse(r.stdout);
  } catch {
    throw new Error(`ffprobe gave no JSON report for ${file}`);
  }
  const streams = info.streams ?? [];
  const format = info.format ?? {};
  const isCover = (s: Record<string, unknown>) => (s.disposition as Record<string, unknown> | undefined)?.attached_pic === 1;
  const videos = streams.filter((s) => s.codec_type === "video" && !isCover(s));
  const first = videos[0];
  const video: MediaVideoStream | null =
    first && Number(first.width) > 0 && Number(first.height) > 0
      ? (() => {
          const pixFmt = tagOf(first, "pix_fmt");
          const transfer = tagOf(first, "color_transfer");
          return {
            index: Number(first.index),
            codec: tagOf(first, "codec_name"),
            width: Number(first.width),
            height: Number(first.height),
            sar: ratio(first.sample_aspect_ratio),
            rotation: displayRotation(first),
            pixFmt,
            ...pixelFormatFacts(pixFmt),
            colorRange: tagOf(first, "color_range"),
            colorSpace: tagOf(first, "color_space"),
            colorTransfer: transfer,
            colorPrimaries: tagOf(first, "color_primaries"),
            fieldOrder: tagOf(first, "field_order"),
            hdr: HDR_TRANSFERS.has(transfer),
            fps: rate(first.avg_frame_rate as string | undefined) ?? rate(first.r_frame_rate as string | undefined) ?? 0,
            startSec: seconds(first.start_time) ?? 0,
            durationSec: seconds(first.duration),
            frameCountStated: Number(first.nb_frames) > 0 ? Number(first.nb_frames) : null,
          };
        })()
      : null;
  const bitRate = Number(format.bit_rate);
  return {
    container: {
      formatName: String(format.format_name ?? ""),
      durationSec: seconds(format.duration) ?? 0,
      sizeBytes: Number(format.size) || 0,
      bitRate: Number.isFinite(bitRate) && bitRate > 0 ? bitRate : null,
    },
    video,
    videoStreamCount: videos.length,
    audio: streams
      .filter((s) => s.codec_type === "audio")
      .map((s) => ({
        index: Number(s.index),
        codec: tagOf(s, "codec_name"),
        channels: Number(s.channels) || 0,
        sampleRate: Number(s.sample_rate) || 0,
        startSec: seconds(s.start_time) ?? 0,
        durationSec: seconds(s.duration),
      })),
  };
}

/** The frame timing of a clip: how many frames and whether the time between them varies. */
export interface FrameTiming {
  frames: number;
  /** True when the gaps between presentation times are not all the same (a variable frame rate clip). */
  variableFrameRate: boolean;
  /** First frame's presentation time in seconds. */
  firstSec: number;
  /** Last frame's presentation time in seconds. */
  lastSec: number;
}

// Summarises a clip's frame times: the count, the first and last time and whether the gaps vary by more than one time-base tick.
export function frameTiming(times: FrameTimes): FrameTiming {
  const [num, den] = times.timeBase;
  const toSec = (pts: number) => (pts * num) / den;
  const gaps = times.pts.slice(1).map((p, i) => p - times.pts[i]);
  const variable = gaps.length > 0 && Math.max(...gaps) - Math.min(...gaps) > 1;
  return { frames: times.pts.length, variableFrameRate: variable, firstSec: toSec(times.pts[0]), lastSec: toSec(times.pts[times.pts.length - 1]) };
}
