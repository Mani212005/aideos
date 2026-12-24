/**
 * File Description: Makes the master of a user asset: the one clean working copy the renderer draws. A video master is exactly what the native footage loader accepts (H.264 8-bit 4:2:0, rotation baked in, square pixels, even size, long edge at most 1920, first frame at time 0, one video stream, no audio, HDR tone-mapped to BT.709 SDR, every frame kept at its own time); an image master is an 8-bit PNG turned upright. The plan is pure data (so it can be tested without ffmpeg), the build runs one ffmpeg pass, and `verifyVideoMaster` reads the result back and refuses a master that breaks any of the loader's rules.
 * Inputs and outputs: the probed facts of an original (MediaVideoStream) and limits -> a VideoMasterPlan; a plan and the original -> master.mp4 or master.png on disk; a master -> its measured facts or an AssetRefusal naming the broken rule.
 * Used by: backend/assets/store.ts, the master tests and the footage loader journey.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { frameTiming, probeFrameTimes, probeMedia, type MediaVideoStream } from "../media/probe";
import { decodePng, readPngHeader, withoutPngChunk } from "../pictures/png";
import { ffmpegHasFilter, passthroughFrames, runFfmpeg } from "./ffmpeg";
import { jpegOrientation, orientationFilters } from "./exif";
import { hdrToSdrCube, type HdrTransfer } from "./hdrLut";
import { AssetRefusal, type AssetLimits } from "./limits";

/** What the host's ffmpeg can do that a conversion may need. */
export interface HostFilters {
  /** True when ffmpeg has the zscale filter (libzimg), which HDR tone mapping and exact colour conversion use. */
  zscale: boolean;
  /** True when ffmpeg has the lut3d filter, which tone-maps HDR with a computed table when there is no zscale. */
  lut3d?: boolean;
}

/** The host's filters, read from ffmpeg. */
export function hostFilters(): HostFilters {
  return { zscale: ffmpegHasFilter("zscale"), lut3d: ffmpegHasFilter("lut3d") };
}

/** How a master's colours are converted: not at all (already limited-range BT.709 8-bit 4:2:0), by swscale, by zscale, or with tone mapping (HDR). */
export type ColorConversion = "none" | "swscale" | "zscale" | "tonemap";

/** Everything the ffmpeg pass needs to make a video master from an original. */
export interface VideoMasterPlan {
  width: number;
  height: number;
  /** Clockwise degrees baked into the picture. */
  rotation: 0 | 90 | 180 | 270;
  interlaced: boolean;
  hdr: boolean;
  color: ColorConversion;
  /** The ffmpeg video filter chain, in order; `LUT_SLOT` stands for the path of the tone-mapping table. */
  filter: string;
  /** The HDR transfer the tone-mapping table is computed for, when the chain uses one. */
  lut?: HdrTransfer;
}

/** The nearest even number to `value` that is at least 2. */
export function evenRound(value: number): number {
  return Math.max(2, 2 * Math.round(value / 2));
}

/**
 * The size a master of a stream gets, as ffmpeg's own rotation sees the stream: the picture is turned first (a quarter turn swaps
 * the sides and inverts the pixel aspect), then the narrower axis is stretched to make the pixels square (never shrunk, so no
 * detail is lost), then the long edge is capped and both sides are made even.
 */
export function masterSize(video: Pick<MediaVideoStream, "width" | "height" | "sar" | "rotation">, maxEdge: number): { width: number; height: number; turnedWidth: number; turnedHeight: number; squareWidth: number; squareHeight: number } {
  const turned = video.rotation === 90 || video.rotation === 270;
  const turnedWidth = turned ? video.height : video.width;
  const turnedHeight = turned ? video.width : video.height;
  const [num, den] = turned ? [video.sar[1], video.sar[0]] : video.sar;
  const squareWidth = num >= den ? Math.max(1, Math.round((turnedWidth * num) / den)) : turnedWidth;
  const squareHeight = num >= den ? turnedHeight : Math.max(1, Math.round((turnedHeight * den) / num));
  const factor = Math.min(1, maxEdge / Math.max(squareWidth, squareHeight));
  return { width: evenRound(squareWidth * factor), height: evenRound(squareHeight * factor), turnedWidth, turnedHeight, squareWidth, squareHeight };
}

const MATRICES: Record<string, string> = { bt709: "709", bt470bg: "470bg", smpte170m: "170m", smpte240m: "240m", bt2020nc: "2020_ncl", bt2020c: "2020_cl" };
const PRIMARIES: Record<string, string> = { bt709: "709", bt470m: "bt470m", bt470bg: "bt470bg", smpte170m: "170m", smpte240m: "240m", film: "film", bt2020: "2020", smpte431: "smpte431", smpte432: "smpte432" };
const TRANSFERS: Record<string, string> = { bt709: "709", smpte170m: "601", bt470bg: "601", bt470m: "601", smpte240m: "709", linear: "linear", "bt2020-10": "2020_10", "bt2020-12": "2020_12", smpte2084: "smpte2084", "arib-std-b67": "arib-std-b67", "iec61966-2-1": "iec61966-2-1" };
const SWSCALE_MATRICES: Record<string, string> = { "709": "bt709", "470bg": "bt470", "170m": "smpte170m", "240m": "smpte240m", "2020_ncl": "bt2020", "2020_cl": "bt2020" };

/** The transfers (as zscale names them) that share BT.709's curve, so a clip tagged with one needs no brightness conversion. */
const BT709_CURVES = new Set(["709", "601", "2020_10", "2020_12"]);

/** The sRGB transfer. A film's own graphics are sRGB values written as they are, so an sRGB clip keeps its brightness values too and matches them. */
const SRGB = "iec61966-2-1";

/** Labels every frame as limited-range BT.709, which the finished picture is. ffmpeg 7 and later take the tags from the frames, not from the output options, and may convert an unlabelled picture. */
const TAG_BT709 = "setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709";

/** Where the chain names the tone-mapping table, whose file exists only while the master is made. */
const LUT_SLOT = "@HDR_LUT@";

/** The colour description the stream has when its tags are read the way a player reads them: an untagged clip is BT.709 from 720 rows up and BT.601 below. */
export function effectiveColor(video: Pick<MediaVideoStream, "height" | "colorSpace" | "colorPrimaries" | "colorTransfer" | "colorRange" | "pixFmt">): { matrix: string; primaries: string; transfer: string; fullRange: boolean } {
  const hd = video.height >= 720;
  return {
    matrix: MATRICES[video.colorSpace] ?? (hd ? "709" : "170m"),
    primaries: PRIMARIES[video.colorPrimaries] ?? (hd ? "709" : "170m"),
    transfer: TRANSFERS[video.colorTransfer] ?? (hd ? "709" : "601"),
    fullRange: video.colorRange === "pc" || video.pixFmt.startsWith("yuvj"),
  };
}

// The step that converts a clip tagged with other primaries or another transfer curve to BT.709 without zscale, from limited-range BT.709-matrix video; nothing when its tags need none.
function taggedColorSteps(video: MediaVideoStream): string[] {
  const c = effectiveColor(video);
  const primaries = video.colorPrimaries !== "unknown" && c.primaries !== "709";
  const curve = video.colorTransfer !== "unknown" && !BT709_CURVES.has(c.transfer) && c.transfer !== SRGB;
  if (!primaries && !curve) return [];
  if (c.transfer === SRGB) return ["format=yuv444p10le", `colorspace=all=bt709:trc=${SRGB}:ispace=bt709:irange=tv:iprimaries=${video.colorPrimaries}:itrc=${SRGB}:range=tv`];
  return ["format=yuv444p10le", `colorspace=all=bt709:ispace=bt709:irange=tv:iprimaries=${primaries ? video.colorPrimaries : "bt709"}:itrc=${curve ? video.colorTransfer : "bt709"}:range=tv`];
}

// Builds the colour part of a filter chain and says which conversion it is; refuses an HDR clip when the host has no zscale.
function colorStep(video: MediaVideoStream, host: HostFilters): { conversion: ColorConversion; steps: string[]; lut?: HdrTransfer } {
  const c = effectiveColor(video);
  if (video.hdr) {
    if (!host.zscale && host.lut3d) {
      const matrix = SWSCALE_MATRICES[c.matrix] ?? "bt2020";
      return {
        conversion: "tonemap",
        lut: video.colorTransfer === "arib-std-b67" ? "arib-std-b67" : "smpte2084",
        steps: [`scale=in_range=${c.fullRange ? "pc" : "tv"}:out_range=pc:in_color_matrix=${matrix}:flags=accurate_rnd+full_chroma_int`, "format=gbrp16le", `lut3d=file=${LUT_SLOT}:interp=tetrahedral`, "scale=in_range=pc:out_range=tv:out_color_matrix=bt709:flags=accurate_rnd", "format=yuv420p"],
      };
    }
    if (!host.zscale) throw new AssetRefusal("no-zscale", "this clip is HDR and this machine's ffmpeg has no zscale filter to tone-map it to SDR; install an ffmpeg built with libzimg");
    const input = `tin=${c.transfer}:min=${c.matrix}:pin=${c.primaries}:rin=${c.fullRange ? "pc" : "tv"}`;
    return {
      conversion: "tonemap",
      steps: [`zscale=${input}:t=linear:npl=100`, "format=gbrpf32le", "zscale=p=709", "tonemap=tonemap=hable:desat=0", "zscale=t=709:m=709:r=tv:d=error_diffusion", "format=yuv420p"],
    };
  }
  const already = video.pixFmt === "yuv420p" && !c.fullRange && c.matrix === "709" && c.primaries === "709" && c.transfer === "709";
  if (already) return { conversion: "none", steps: [] };
  if (host.zscale) {
    return { conversion: "zscale", steps: [`zscale=tin=${c.transfer}:min=${c.matrix}:pin=${c.primaries}:rin=${c.fullRange ? "pc" : "tv"}:t=${c.transfer === SRGB ? SRGB : "709"}:m=709:p=709:r=tv:d=error_diffusion`, "format=yuv420p"] };
  }
  const matrix = SWSCALE_MATRICES[c.matrix] ?? "bt709";
  return { conversion: "swscale", steps: [`scale=in_range=${c.fullRange ? "pc" : "tv"}:out_range=tv:in_color_matrix=${matrix}:out_color_matrix=bt709`, ...taggedColorSteps(video), "format=yuv420p"] };
}

/**
 * Plans the one ffmpeg pass that makes a video master of a probed stream; refuses a stream the master cannot be made of. ffmpeg's
 * own rotation (on by default) turns the picture before this chain starts and drops the rotation flag from the output, so the chain
 * works on the upright picture.
 */
export function planVideoMaster(video: MediaVideoStream, limits: AssetLimits, host: HostFilters): VideoMasterPlan {
  if (video.rotation === null) throw new AssetRefusal("bad-rotation", "the clip states a display rotation that is not a quarter turn, which a master cannot bake in");
  const interlaced = ["tt", "bb", "tb", "bt"].includes(video.fieldOrder);
  if (interlaced && video.rotation !== 0) {
    throw new AssetRefusal("bad-rotation", "the clip is interlaced and rotated, which cannot be deinterlaced correctly; convert it to progressive video first");
  }
  const size = masterSize(video, limits.maxMasterEdge);
  const steps: string[] = [];
  if (interlaced) steps.push("yadif=mode=0:parity=-1:deint=0");
  if (size.squareWidth !== size.turnedWidth || size.squareHeight !== size.turnedHeight) steps.push(`scale=${size.squareWidth}:${size.squareHeight}:flags=lanczos`);
  if (size.squareWidth !== size.width || size.squareHeight !== size.height) steps.push(`scale=${size.width}:${size.height}:flags=lanczos`);
  // Last of the geometry steps: a scale keeps the display aspect by changing the pixel aspect, so square pixels are set after it.
  steps.push("setsar=1");
  const color = colorStep(video, host);
  steps.push(...color.steps, "format=yuv420p", TAG_BT709, "setpts=PTS-STARTPTS");
  return { width: size.width, height: size.height, rotation: video.rotation, interlaced, hdr: video.hdr, color: color.conversion, filter: steps.join(","), ...(color.lut ? { lut: color.lut } : {}) };
}

/** Makes master.mp4 from an original in one ffmpeg pass (video only, every frame kept at its own time, colour tags written as BT.709 limited range). */
export async function buildVideoMaster(original: string, out: string, video: MediaVideoStream, plan: VideoMasterPlan): Promise<void> {
  if (!plan.lut) return runVideoMaster(original, out, video, plan.filter);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-hdr-"));
  try {
    const table = path.join(folder, "hdr.cube");
    fs.writeFileSync(table, hdrToSdrCube(plan.lut));
    // ffmpeg reads a filter option twice (the graph, then the option), so a special character in the path is escaped for both.
    const escaped = table.replace(/[\\':]/g, "\\$&").replace(/[\\'[\],;]/g, "\\$&");
    await runVideoMaster(original, out, video, plan.filter.replace(LUT_SLOT, () => escaped));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// Runs the one ffmpeg pass of a video master with a finished filter chain.
async function runVideoMaster(original: string, out: string, video: MediaVideoStream, filter: string): Promise<void> {
  await runFfmpeg(
    [
      "-i", original, "-map", `0:${video.index}`, "-an", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
      "-vf", filter, ...passthroughFrames(),
      "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-profile:v", "high", "-pix_fmt", "yuv420p",
      "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
      "-max_muxing_queue_size", "4096", "-movflags", "+faststart", out,
    ],
    "undecodable",
    "ffmpeg could not make the master video",
  );
}

/** The facts read back from a finished video master. */
export interface VideoMasterFacts {
  width: number;
  height: number;
  frames: number;
  fps: number;
  durationSec: number;
}

/**
 * Reads a video master back and checks every rule the native footage loader enforces (one video stream, no sound, 8-bit 4:2:0,
 * even size, square pixels, no rotation, SDR tags, first frame at time 0) and the plan's size; returns its facts, or throws a
 * `master-invalid` refusal that names the broken rule.
 */
export function verifyVideoMaster(file: string, expected: { width: number; height: number }, maxEdge: number): VideoMasterFacts {
  const facts = probeMedia(file);
  const video = facts.video;
  const fail = (rule: string): never => {
    throw new AssetRefusal("master-invalid", `the master video breaks a rule of the renderer: ${rule}`);
  };
  if (!video) return fail("it has no video stream");
  if (facts.videoStreamCount !== 1) fail(`it has ${facts.videoStreamCount} video streams, not one`);
  if (facts.audio.length > 0) fail("it carries a sound track");
  if (video.pixFmt !== "yuv420p") fail(`its pixel format is ${video.pixFmt}, not yuv420p`);
  if (video.width % 2 !== 0 || video.height % 2 !== 0) fail(`its size ${video.width} x ${video.height} is odd`);
  if (video.width !== expected.width || video.height !== expected.height) fail(`its size is ${video.width} x ${video.height}, not the planned ${expected.width} x ${expected.height}`);
  if (Math.max(video.width, video.height) > maxEdge) fail(`its long edge is ${Math.max(video.width, video.height)} pixels, over ${maxEdge}`);
  if (video.sar[0] !== video.sar[1]) fail(`its pixel aspect is ${video.sar[0]}:${video.sar[1]}, not square`);
  if (video.rotation !== 0) fail("it still carries a rotation");
  if (video.hdr) fail(`its transfer ${video.colorTransfer} is HDR`);
  for (const [name, value] of [["colour space", video.colorSpace], ["colour primaries", video.colorPrimaries], ["transfer", video.colorTransfer]] as const) {
    if (value !== "bt709") fail(`its ${name} is ${value}, not bt709`);
  }
  if (video.colorRange !== "tv") fail(`its colour range is ${video.colorRange}, not tv`);
  const times = probeFrameTimes(file);
  if (times.pts[0] !== 0) fail("its first frame does not start at time 0");
  const timing = frameTiming(times);
  return { width: video.width, height: video.height, frames: timing.frames, fps: video.fps, durationSec: video.durationSec ?? facts.container.durationSec };
}

// Reads at most `count` bytes from the start of a file (so a huge file is never read whole).
function readHead(file: string, count: number): Uint8Array {
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(count);
    return buffer.subarray(0, fs.readSync(fd, buffer, 0, count, 0));
  } finally {
    fs.closeSync(fd);
  }
}

/** The size an image master gets: its upright size, the long edge capped (never enlarged). */
export function imageMasterSize(width: number, height: number, orientation: number, maxEdge: number): { width: number; height: number } {
  const turned = orientation >= 5 && orientation <= 8;
  const w = turned ? height : width;
  const h = turned ? width : height;
  const factor = Math.min(1, maxEdge / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * factor)), height: Math.max(1, Math.round(h * factor)) };
}

/** Facts of a finished image master. */
export interface ImageMasterFacts {
  width: number;
  height: number;
}

/** Makes master.png from an image original: turned upright by its EXIF orientation, capped at the image edge limit, 8 bits a channel, with alpha only when the original has it; then checks the PNG decodes as the picture layer reads it. */
export async function buildImageMaster(original: string, out: string, hasAlpha: boolean, width: number, height: number, limits: AssetLimits): Promise<ImageMasterFacts> {
  const orientation = jpegOrientation(readHead(original, 256 * 1024));
  const size = imageMasterSize(width, height, orientation, limits.maxImageEdge);
  const steps = [...orientationFilters(orientation)];
  if (size.width !== (orientation >= 5 && orientation <= 8 ? height : width) || size.height !== (orientation >= 5 && orientation <= 8 ? width : height)) {
    steps.push(`scale=${size.width}:${size.height}:flags=lanczos`);
  }
  steps.push(`format=${hasAlpha ? "rgba" : "rgb24"}`);
  await runFfmpeg(["-noautorotate", "-i", original, "-map_metadata", "-1", "-frames:v", "1", "-vf", steps.join(","), "-c:v", "png", "-compression_level", "6", "-f", "image2", "-update", "1", out], "undecodable", "ffmpeg could not decode the image");
  try {
    const written = fs.readFileSync(out);
    // ffmpeg 9 copies the photo's EXIF block into the PNG, so a viewer would turn the already upright picture a second time.
    const bytes = withoutPngChunk(written, "eXIf");
    if (bytes !== written) fs.writeFileSync(out, bytes);
    const header = readPngHeader(bytes);
    decodePng(bytes);
    if (header.width > 16_384 || header.height > 16_384) throw new Error("the picture is larger than 16384 pixels");
    return { width: header.width, height: header.height };
  } catch (error) {
    throw new AssetRefusal("master-invalid", `the master image is not a PNG the picture layer reads: ${error instanceof Error ? error.message : String(error)}`);
  }
}
