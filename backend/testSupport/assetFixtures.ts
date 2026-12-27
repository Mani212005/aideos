/**
 * File Description: Generates the synthetic media the asset intake tests need with ffmpeg's lavfi sources (no third-party footage, no personal video, no voice data): clips with a rotation flag, HDR tags, hard scene cuts between known shots, a variable frame rate, a sound track, an odd size, a non-square pixel aspect, a late start, full range or SD colour, and still images with transparency or an EXIF orientation. A quadrant picture (red, green, blue and white corners) makes a turned master checkable by its corner colours.
 * Inputs and outputs: a directory and a spec -> one media file on disk (its path); a picture file -> the colour class of each quadrant; a promise and an error class -> the refusal it must end in; a folder and CLI arguments -> the CLI run's status and output.
 * Used by: backend/assets/assets.test.ts, backend/assets/cli.test.ts, backend/assets/rights.test.ts, backend/clips/clips.test.ts, backend/assets/tagging.test.ts, backend/journeys/user_asset_masters.journey.ts.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { passthroughFrames } from "../assets/ffmpeg";
import { REPO_ROOT } from "../paths";
import { spawnSyncBounded } from "../proc";

/** What a fixture clip looks like. Every field has a default (a 2 second 24 fps 160 x 90 BT.709 clip with no sound). */
export interface ClipSpec {
  size?: [number, number];
  seconds?: number;
  rate?: number;
  /** Draw the red, green, blue, white quadrant picture instead of the test pattern. */
  quadrants?: boolean;
  pixFmt?: string;
  /** "libx264" (default) or "ffv1" (which allows odd sizes and 4:4:4). */
  codec?: "libx264" | "ffv1";
  /** The container file extension (default mp4). */
  ext?: string;
  /** Colour tags as ffmpeg's flags name them. */
  tags?: { colorspace?: string; primaries?: string; trc?: string };
  /** A sample aspect ratio such as "4/3". */
  sar?: string;
  sound?: boolean;
  /** Keep frames at irregular times (a variable frame rate clip). */
  vfr?: boolean;
  /** Start the picture this many seconds into the timeline. */
  startSec?: number;
  /** Interlace the picture (top field first). */
  interlaced?: boolean;
}

// Runs ffmpeg and throws with its stderr when it fails.
function ffmpeg(args: string[]): void {
  const result = spawnSyncBounded("ffmpeg", ["-v", "error", "-nostdin", "-y", ...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`ffmpeg ${args.join(" ")} failed: ${String(result.stderr).slice(-400)}`);
}

/** The lavfi source of a fixture picture: the quadrant picture or a moving test pattern. */
function source(spec: Required<Pick<ClipSpec, "size" | "seconds" | "rate" | "quadrants">>): string {
  // The generators need even sizes; an odd clip is made one pixel larger and cropped (see makeClip).
  const [w, h] = [spec.size[0] + (spec.size[0] % 2), spec.size[1] + (spec.size[1] % 2)];
  if (!spec.quadrants) return `testsrc2=size=${w}x${h}:rate=${spec.rate}:duration=${spec.seconds}`;
  const box = (x: string, y: string, color: string) => `drawbox=x=${x}:y=${y}:w=iw/2:h=ih/2:color=${color}:t=fill`;
  return `color=c=black:s=${w}x${h}:r=${spec.rate}:d=${spec.seconds},${box("0", "0", "red")},${box("iw/2", "0", "green")},${box("0", "ih/2", "blue")},${box("iw/2", "ih/2", "white")}`;
}

/** Writes one fixture clip into `dir` as `name` (the extension comes from the spec) and returns its path. */
export function makeClip(dir: string, name: string, spec: ClipSpec = {}): string {
  const size = spec.size ?? [160, 90];
  const seconds = spec.seconds ?? 2;
  const rate = spec.rate ?? 24;
  // Only Matroska records the field order of an interlaced H.264 clip, so an interlaced fixture is an mkv.
  const out = path.join(dir, `${name}.${spec.ext ?? (spec.interlaced ? "mkv" : "mp4")}`);
  const filters: string[] = [];
  if (size[0] % 2 || size[1] % 2) filters.push("format=yuv444p", `crop=${size[0]}:${size[1]}:0:0`);
  if (spec.vfr) filters.push("select='lt(mod(n,5),3)'");
  if (spec.startSec) filters.push(`setpts=PTS+${spec.startSec}/TB`);
  if (spec.sar) filters.push(`setsar=${spec.sar}`);
  if (spec.interlaced) filters.push("interlace=scan=tff,setfield=tff");
  const tags = spec.tags ?? {};
  // ffmpeg 7 and later take the colour tags from the frames, not from the output options below.
  const frameTags = [["colorspace", tags.colorspace], ["color_primaries", tags.primaries], ["color_trc", tags.trc]].filter(([, value]) => value);
  if (frameTags.length) filters.push(`format=${spec.pixFmt ?? "yuv420p"}`, `setparams=${frameTags.map((pair) => pair.join("=")).join(":")}`);
  const codec = spec.codec ?? "libx264";
  const args = ["-f", "lavfi", "-i", source({ size, seconds, rate, quadrants: spec.quadrants ?? false })];
  if (spec.sound) args.push("-f", "lavfi", "-i", `sine=frequency=440:sample_rate=44100:duration=${seconds}`);
  if (filters.length) args.push("-vf", filters.join(","));
  args.push("-c:v", codec, "-pix_fmt", spec.pixFmt ?? "yuv420p");
  if (codec === "libx264") args.push("-preset", "ultrafast", "-crf", "18");
  if (spec.interlaced && codec === "libx264") args.push("-flags", "+ilme+ildct");
  if (tags.colorspace) args.push("-colorspace", tags.colorspace);
  if (tags.primaries) args.push("-color_primaries", tags.primaries);
  if (tags.trc) args.push("-color_trc", tags.trc);
  if (spec.vfr || spec.startSec) args.push(...passthroughFrames());
  if (spec.sound) args.push("-c:a", spec.ext === "mkv" ? "pcm_s16le" : "aac", "-shortest");
  args.push(out);
  ffmpeg(args);
  return out;
}

/** Writes a clip with a picture and only a sound track (no video stream) in an mp4 container. */
export function makeAudioOnlyMp4(dir: string, name: string): string {
  const out = path.join(dir, `${name}.mp4`);
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=330:sample_rate=44100:duration=1", "-c:a", "aac", out]);
  return out;
}

/**
 * Turns a finished MP4 or MOV into one that carries a display rotation, by writing the rotation matrix into the track header
 * (ffmpeg 4.4 cannot write one itself). `clockwise` is the number of degrees the picture is turned for display: 90, 180 or 270.
 */
export function setDisplayRotation(file: string, clockwise: 90 | 180 | 270): string {
  const bytes = Buffer.from(fs.readFileSync(file));
  const at = bytes.indexOf("tkhd");
  if (at < 0) throw new Error(`${file} has no track header`);
  // After the 4 name bytes, tkhd (version 0) holds: version and flags, created, modified, track id, reserved, duration, 8 reserved bytes, layer, group, volume, reserved, then the 3 x 3 matrix.
  const matrixAt = at + 4 + 4 + 4 + 4 + 4 + 4 + 4 + 8 + 2 + 2 + 2 + 2;
  const one = 0x10000;
  const matrices: Record<number, number[]> = {
    90: [0, one, 0, -one, 0, 0, 0, 0, 0x40000000],
    180: [-one, 0, 0, 0, -one, 0, 0, 0, 0x40000000],
    270: [0, -one, 0, one, 0, 0, 0, 0, 0x40000000],
  };
  matrices[clockwise].forEach((value, i) => bytes.writeInt32BE(value, matrixAt + i * 4));
  const out = file.replace(/(\.[a-z0-9]+)$/, `-r${clockwise}$1`);
  fs.writeFileSync(out, bytes);
  return out;
}

/** Writes a PNG with a transparent quadrant (RGBA, 64 x 48) and returns its path. */
export function makeTransparentPng(dir: string, name: string): string {
  const out = path.join(dir, `${name}.png`);
  ffmpeg(["-f", "lavfi", "-i", "color=c=red@0.5:s=64x48,format=rgba", "-frames:v", "1", "-update", "1", out]);
  return out;
}

/**
 * Writes a JPEG of the quadrant picture whose EXIF block says it must be shown with `orientation` (1 to 8), the way a phone
 * stores an upright photo it took held sideways: the pixels are as stored, the tag asks for the turn.
 */
export function makeJpegWithOrientation(dir: string, name: string, orientation: number): string {
  const plain = path.join(dir, `${name}-plain.jpg`);
  ffmpeg(["-f", "lavfi", "-i", source({ size: [96, 64], seconds: 1, rate: 1, quadrants: true }), "-frames:v", "1", "-pix_fmt", "yuvj420p", "-update", "1", plain]);
  const jpeg = fs.readFileSync(plain);
  // A little-endian TIFF block with one entry: tag 0x0112 (orientation), type SHORT, count 1, the value.
  const tiff = Buffer.alloc(8 + 2 + 12 + 4);
  tiff.write("II", 0, "latin1");
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);
  const exif = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const segment = Buffer.alloc(4);
  segment.writeUInt16BE(0xffe1, 0);
  segment.writeUInt16BE(exif.length + 2, 2);
  const out = path.join(dir, `${name}.jpg`);
  fs.writeFileSync(out, Buffer.concat([jpeg.subarray(0, 2), segment, exif, jpeg.subarray(2)]));
  fs.rmSync(plain);
  return out;
}

/** The colour class ("red", "green", "blue" or "white") of each quadrant of a picture or a video's first frame, in the order top left, top right, bottom left, bottom right; each is read well inside its quadrant, away from the edges where chroma bleeds. */
export function quadrantColors(file: string): string[] {
  const result = spawnSyncBounded("ffmpeg", ["-v", "error", "-nostdin", "-i", file, "-frames:v", "1", "-vf", "scale=8:8:flags=neighbor,format=rgb24", "-f", "rawvideo", "-"], { maxBuffer: 1024 * 1024 });
  if (result.status !== 0 || result.stdout.length < 8 * 8 * 3) throw new Error(`could not read a frame of ${file}`);
  const pixels = result.stdout;
  const names: string[] = [];
  for (const [x, y] of [[2, 2], [5, 2], [2, 5], [5, 5]]) {
    const at = (y * 8 + x) * 3;
    const [r, g, b] = [pixels[at], pixels[at + 1], pixels[at + 2]];
    names.push(r > 170 && g > 170 && b > 170 ? "white" : r > g && r > b ? "red" : g > r && g > b ? "green" : "blue");
  }
  return names;
}

/** The quadrant colours of the red, green, blue, white picture after it is turned clockwise by `degrees`. */
export function expectedQuadrants(degrees: 0 | 90 | 180 | 270): string[] {
  const [tl, tr, bl, br] = ["red", "green", "blue", "white"];
  switch (degrees) {
    case 90: return [bl, tl, br, tr];
    case 180: return [br, bl, tr, tl];
    case 270: return [tr, br, tl, bl];
    default: return [tl, tr, bl, br];
  }
}

/** One source form intake must normalise: how to make it, whether to turn it, and the size its master must have. */
export interface IntakeForm {
  name: string;
  spec: ClipSpec;
  rotate?: 90 | 180 | 270;
  expected: [number, number];
}

/** The source forms of the intake contract (rotation, HDR, variable frame rate, sound, odd size, non-square pixels, late start, range and colour, size). */
export const INTAKE_FORMS: IntakeForm[] = [
  { name: "a plain clip", spec: { size: [160, 90] }, expected: [160, 90] },
  { name: "a clip turned 90 degrees", spec: { size: [160, 90], quadrants: true }, rotate: 90, expected: [90, 160] },
  { name: "a clip turned 180 degrees", spec: { size: [160, 90], quadrants: true }, rotate: 180, expected: [160, 90] },
  { name: "a clip turned 270 degrees", spec: { size: [160, 90], quadrants: true }, rotate: 270, expected: [90, 160] },
  { name: "an HDR (PQ, BT.2020, 10-bit) clip", spec: { size: [160, 90], pixFmt: "yuv420p10le", tags: { colorspace: "bt2020nc", primaries: "bt2020", trc: "smpte2084" } }, expected: [160, 90] },
  { name: "an HLG clip", spec: { size: [160, 90], pixFmt: "yuv420p10le", tags: { colorspace: "bt2020nc", primaries: "bt2020", trc: "arib-std-b67" } }, expected: [160, 90] },
  { name: "a variable frame rate clip", spec: { size: [160, 90], rate: 25, seconds: 3, vfr: true }, expected: [160, 90] },
  { name: "a clip with a sound track", spec: { size: [160, 90], sound: true }, expected: [160, 90] },
  { name: "a clip with an odd size (161 x 91, 4:4:4)", spec: { size: [161, 91], codec: "ffv1", pixFmt: "yuv444p", ext: "mkv" }, expected: [162, 92] },
  { name: "a clip with non-square pixels (120 x 90 at 4:3)", spec: { size: [120, 90], sar: "4/3" }, expected: [160, 90] },
  { name: "a clip whose first frame is 1.5 s into the timeline", spec: { size: [160, 90], startSec: 1.5 }, expected: [160, 90] },
  { name: "a full range (yuvj420p) clip", spec: { size: [160, 90], pixFmt: "yuvj420p" }, expected: [160, 90] },
  { name: "an untagged SD clip", spec: { size: [160, 120] }, expected: [160, 120] },
  { name: "a 4:2:2 clip", spec: { size: [160, 90], pixFmt: "yuv422p" }, expected: [160, 90] },
  { name: "a clip larger than 1920 on its long edge (2560 x 1440)", spec: { size: [2560, 1440], seconds: 0.2, rate: 25 }, expected: [1920, 1080] },
  { name: "an interlaced clip", spec: { size: [160, 92], interlaced: true }, expected: [160, 92] },
];

/** Writes the fixture clip of an intake form into `dir` (turned by its display rotation when it has one) and returns its path. */
export function makeIntakeForm(dir: string, form: IntakeForm): string {
  const sub = path.join(dir, `form-${form.name.replace(/\W+/g, "-")}`);
  fs.mkdirSync(sub, { recursive: true });
  const clip = makeClip(sub, "clip", form.spec);
  return form.rotate ? setDisplayRotation(clip, form.rotate) : clip;
}

/** One shot of a cut fixture: a flat colour, the moving test pattern, or a slow pan across the test pattern (camera motion, not a cut). */
export interface ShotSpec {
  kind: "color" | "pattern" | "pan";
  seconds: number;
  /** The colour of a "color" shot, as ffmpeg names it. */
  color?: string;
}

/**
 * Writes a clip made of hard cuts between the given shots (each `size` and `rate`), optionally with a sound track over the whole
 * clip, and returns its path. The cuts fall exactly at the running sum of the shot lengths.
 */
export function makeShotsClip(dir: string, name: string, shots: readonly ShotSpec[], options: { size?: [number, number]; rate?: number; sound?: boolean } = {}): string {
  const [w, h] = options.size ?? [320, 180];
  const rate = options.rate ?? 24;
  const out = path.join(dir, `${name}.mp4`);
  const args: string[] = [];
  shots.forEach((shot) => {
    const d = shot.seconds;
    if (shot.kind === "color") args.push("-f", "lavfi", "-i", `color=c=${shot.color ?? "red"}:s=${w}x${h}:r=${rate}:d=${d}`);
    else if (shot.kind === "pattern") args.push("-f", "lavfi", "-i", `testsrc2=s=${w}x${h}:r=${rate}:d=${d}`);
    else args.push("-f", "lavfi", "-i", `testsrc2=s=${w * 2}x${h}:r=${rate}:d=${d}`);
  });
  const total = shots.reduce((sum, shot) => sum + shot.seconds, 0);
  if (options.sound) args.push("-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${total}`);
  const prepared = shots.map((shot, i) => (shot.kind === "pan" ? `[${i}]crop=${w}:${h}:'(iw-${w})*t/${shot.seconds}':0,setsar=1[v${i}]` : `[${i}]setsar=1[v${i}]`));
  const graph = `${prepared.join(";")};${shots.map((_, i) => `[v${i}]`).join("")}concat=n=${shots.length}:v=1:a=0,format=yuv420p[v]`;
  args.push("-filter_complex", graph, "-map", "[v]");
  if (options.sound) args.push("-map", `${shots.length}:a`, "-c:a", "aac", "-shortest");
  args.push("-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p", out);
  ffmpeg(args);
  return out;
}

/** Awaits a call that must be refused with the given error class and returns the refusal; fails when the call succeeds or throws something else. */
export async function refusedWith<E extends Error>(refusalClass: new (...args: never[]) => E, promise: Promise<unknown>): Promise<E> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof refusalClass, `expected a ${refusalClass.name}, got ${error instanceof Error ? error.stack : String(error)}`);
    return error;
  }
  throw new assert.AssertionError({ message: "expected the call to be refused" });
}

/** Runs the backend CLI from the work folder (so relative file arguments resolve against the caller) with its videos folder inside it; returns its exit code and output. */
export function runCli(work: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSyncBounded("npx", ["tsx", path.join(REPO_ROOT, "backend/cli.ts"), ...args], {
    cwd: work,
    encoding: "utf8",
    env: { ...process.env, AIDEOS_VIDEOS_DIR: path.join(work, "videos"), AIDEOS_CALLER_CWD: work },
    timeout: 5 * 60_000,
  });
  return { status: result.status, stdout: String(result.stdout), stderr: String(result.stderr) };
}
