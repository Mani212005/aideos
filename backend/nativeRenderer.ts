/**
 * File Description: The renderer behind the RenderJob `Renderer` interface, the only one every render goes through (R4 of the native renderer plan; Remotion is gone). `prepare` emits the film's Render IR for the requested format, stages a self-contained render package (the IR, its SVG artwork and pictures, the vendored fonts and the narration) beside the job's output and asks `aideos-render check` whether the native loader accepts it (a refusal is a `NativeLoadRefusal`, which fails the job before any frame with the reason, as an unsupported film's `NativeUnsupportedError` does); `render` runs `aideos-render video` on it through the shared subprocess runner, which owns cancellation and the disk reserve.
 * Inputs and outputs: a RenderRequest (and whether the chapter rail shows, the `showRail` switch) -> an encoded mp4 at the request's output path, with the encode policy it actually applied reported through `profileSettingsApplied`.
 * Used by: backend/pipeline/run.ts, backend/exportJobs.ts, backend/allCheck/render.ts, scripts/render_active.ts, backend/review/captionMeasurements.ts and backend/sceneKit/measureWords.ts (text measurement), backend/review/music.ts, backend/sceneKit/reviewStills.ts, backend/nativeRenderer.test.ts.
 */

import { environment } from "./env";
import { REPO_ROOT } from "./paths";

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readSavedLogo } from "./channels/brands";
import { endCardHandle } from "./channels/handle";
import { ensureRetimedAudio } from "./audioRetime";
import { getRetimedAudioRelPath } from "../src/dl/audio/retime";
import { loadSceneAssets } from "./scene/loadSceneAssets";
import { resolveRepoAssetPath } from "./videoPackageLoader";
import type { Film } from "../src/dl/schema";
import { emitRenderIr, type EmitResult, type MeasureReport, type MeasureRequest, type NativeFormat } from "./renderIr/emit";
import type { FootageProbe } from "./renderIr/emitFootage";
import type { ImageProbe } from "./renderIr/emitOverlayClips";
import { imageFacts } from "./renderIr/imageFacts";
import { probeFrameTimes, type FrameTimes } from "./media/probe";
import { runRenderCommand, RENDER_RESERVE_BYTES, type RenderProcessDeps } from "./renderProcess";
import { inFilmAccent } from "../src/projectTheme";
import type { Renderer, RenderProfileSetting, RenderRequest } from "./renderJob";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { execFileSyncBounded, spawnSyncBounded } from "./proc";
import { PICTURE_DIR } from "./pictures/cache";
import { sha256Hex } from "./sha256";

const execFileAsync = promisify(execFile);

/** Where `cargo build --release` puts the renderer binary; `AIDEOS_RENDER_BIN` overrides it. */
export function nativeRendererBinary(env: NodeJS.ProcessEnv = environment): string {
  return env.AIDEOS_RENDER_BIN || path.join(REPO_ROOT, "native", "target", "release", "aideos-render");
}

/** Names the first three distinct reasons the native renderer refused a film and counts the rest, so dozens of reasons stay readable. */
export function summarizeRefusals(refusals: string[]): string {
  const unique = [...new Set(refusals)];
  return unique.length <= 3 ? unique.join("; ") : `${unique.slice(0, 3).join("; ")}; and ${unique.length - 3} more`;
}

/** Why the native binary cannot run here, or null when it can. */
export function nativeBinaryProblem(binary = nativeRendererBinary()): string | null {
  try {
    fs.accessSync(binary, fs.constants.X_OK);
    return null;
  } catch {
    return `the native renderer binary is not built (${binary}); build it with: cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render`;
  }
}

/**
 * Raised when the native renderer's own loader refuses a staged film before any frame is drawn (an SVG element or
 * attribute it does not draw, a picture it cannot decode). The render job fails with this reason before anything is
 * written; a film the loader accepted that then fails to render is an error of its own.
 */
export class NativeLoadRefusal extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "NativeLoadRefusal";
  }
}

/** The folder where retimed audio copies are written and resolved from (`.tmp_audio` in the repo). */
const RETIMED_AUDIO_DIR = path.join(REPO_ROOT, path.dirname(getRetimedAudioRelPath("clip.wav", 2)));

/** One plain sentence shown when the native render engine binary is older than this Studio. */
const OLD_ENGINE_MESSAGE =
  "The native render engine is older than this Studio; update or rebuild it with: cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render.";

/** Turns a Render IR version refusal from an older engine binary into one plain sentence, or null for any other error. */
export function olderEngineReason(message: string): string | null {
  return /unsupported Render IR version/i.test(message) ? OLD_ENGINE_MESSAGE : null;
}

/** Asks `aideos-render check` whether the native loader accepts a staged package; null when it does, else its reason. */
export function checkRenderPackage(irPath: string, packageDir: string, binary = nativeRendererBinary()): string | null {
  const result = spawnSyncBounded(binary, ["check", irPath, "--package", packageDir], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error) return `the native renderer could not be started: ${result.error.message}`;
  if (result.status === 0) return null;
  const said = `${result.stderr ?? ""}`.trim().split("\n")[0]?.replace(/^aideos-render:\s*/, "") ?? "";
  // A usage error means a binary older than this checkout, which has no `check`: it cannot vouch for the film.
  if (result.status === 2) return OLD_ENGINE_MESSAGE;
  const older = olderEngineReason(said);
  if (older) return older;
  return said || `aideos-render check exited with code ${result.status}`;
}

/** Measures text with the native renderer's own fonts through `aideos-render measure`. */
export function binaryMeasurer(binary = nativeRendererBinary()) {
  return (request: MeasureRequest): MeasureReport => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-measure-"));
    try {
      const file = path.join(dir, "request.json");
      fs.writeFileSync(file, JSON.stringify(request));
      const out = execFileSyncBounded(binary, ["measure", file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      return JSON.parse(out) as MeasureReport;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** The asynchronous twin of `binaryMeasurer`, for callers (the studio server) that must not block their event loop while the binary measures. */
export function binaryMeasurerAsync(binary = nativeRendererBinary()) {
  return async (request: MeasureRequest): Promise<MeasureReport> => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-measure-"));
    try {
      const file = path.join(dir, "request.json");
      fs.writeFileSync(file, JSON.stringify(request));
      const { stdout } = await execFileAsync(binary, ["measure", file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
      return JSON.parse(stdout) as MeasureReport;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** Resolves a repo-relative path: `videos/<slug>/...` through the package loader, then against the repo root and `public/` (where Studio uploads `media/...`). */
export function resolveRepoPath(repoRelative: string): string {
  if (path.isAbsolute(repoRelative)) return repoRelative;
  if (repoRelative.startsWith("videos/")) return resolveRepoAssetPath(repoRelative);
  const direct = path.join(REPO_ROOT, repoRelative);
  if (fs.existsSync(direct)) return direct;
  const inPublic = path.join(REPO_ROOT, "public", repoRelative);
  if (fs.existsSync(inPublic)) return inPublic;
  return direct;
}

/** Bounded LRU cache of file SHA-256 digests keyed by resolved path and validated by size + mtimeMs, so preview edits do not re-hash unchanged large WAV/video files. */
const FILE_SHA256_CACHE = new Map<string, { size: number; mtimeMs: number; sha256: string }>();
const MAX_FILE_SHA256_CACHE = 256;

/** The SHA-256 of a file as lowercase hex, read in chunks so a long clip is never held in memory whole, cached by path + size + mtime. */
function sha256File(file: string): string {
  const resolved = path.resolve(file);
  const stat = fs.statSync(resolved);
  const hit = FILE_SHA256_CACHE.get(resolved);
  if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) {
    FILE_SHA256_CACHE.delete(resolved);
    FILE_SHA256_CACHE.set(resolved, hit);
    return hit.sha256;
  }
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(resolved, "r");
  try {
    const buf = Buffer.alloc(1 << 20);
    for (let n = fs.readSync(fd, buf); n > 0; n = fs.readSync(fd, buf)) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  const sha256 = hash.digest("hex");
  FILE_SHA256_CACHE.delete(resolved);
  FILE_SHA256_CACHE.set(resolved, { size: stat.size, mtimeMs: stat.mtimeMs, sha256 });
  while (FILE_SHA256_CACHE.size > MAX_FILE_SHA256_CACHE) {
    FILE_SHA256_CACHE.delete(FILE_SHA256_CACHE.keys().next().value as string);
  }
  return sha256;
}

/**
 * The colour conversion Remotion's compositor gives a clip (`native/aideos-render/src/footage.rs` `compositor_color`, which the
 * loader checks the IR against): full range is always BT.601, a tagged BT.709 or BT.601 matrix is used as tagged, and an
 * untagged clip is BT.709 from 720 rows up, BT.601 below.
 */
export function compositorColor(fullRange: boolean, colorSpace: string, height: number): FootageProbe["color"] {
  if (fullRange) return { matrix: "bt601", range: "full" };
  if (colorSpace === "bt709") return { matrix: "bt709", range: "limited" };
  if (colorSpace === "smpte170m" || colorSpace === "bt470bg") return { matrix: "bt601", range: "limited" };
  return { matrix: height >= 720 ? "bt709" : "bt601", range: "limited" };
}

/**
 * Reads what the emitter needs of a footage clip: its pin, size, frame times, colour conversion and whether it has a sound track
 * (the emitter mixes it as the Remotion renderer did). A clip ffprobe cannot read is a `NativeLoadRefusal` (the render
 * fails, naming the clip); every other form the native renderer does not draw (other pixel formats, HDR, rotation) is refused
 * by the loader's own probe at `check`.
 */
export function probeFootage(repoRelative: string): FootageProbe {
  const file = resolveRepoPath(repoRelative);
  let facts: FrameTimes;
  try {
    facts = probeFrameTimes(file);
  } catch (error) {
    throw new NativeLoadRefusal(`the footage ${repoRelative} cannot be read: ${(error as Error).message}`);
  }
  const full = facts.pixFmt === "yuvj420p" || facts.colorRange === "pc";
  return {
    sha256: sha256File(file),
    width: facts.width,
    height: facts.height,
    pts: facts.pts,
    timeBase: facts.timeBase,
    color: compositorColor(full, facts.colorSpace, facts.height),
    sound: facts.sound,
  };
}

/**
 * Reads what the emitter needs of an image overlay's file: its pin and its format and size from the file's header (a PNG or JPEG
 * that Chrome would colour-manage, rotate or animate is reported as not drawn natively). A file that cannot be read is a
 * `NativeLoadRefusal` (the render fails, naming the file).
 */
export function probeImage(repoRelative: string): ImageProbe {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(resolveRepoPath(repoRelative));
  } catch (error) {
    throw new NativeLoadRefusal(`the image ${repoRelative} cannot be read: ${(error as Error).message}`);
  }
  return { sha256: sha256Hex(bytes), facts: imageFacts(bytes) };
}

/**
 * Every value read outside `film.json` (channel profiles, package approval record, delivery defaults)
 * that affects an emitted Render IR. Export (`emitFilmIr`) and Studio preview (`previewEngine.ts`)
 * both read this single object so preview caches stay in lockstep with export without manual refresh.
 */
export interface ExternalEmitInputs {
  endCardHandle: string;
}

/** Reads every external input outside `film.json` that `emitFilmIr` depends on for `film`. */
export function readExternalEmitInputs(film: Pick<Film, "id" | "production">): ExternalEmitInputs {
  return {
    endCardHandle: film.production?.brand?.endCard?.handle ?? endCardHandle(film.id),
  };
}

/** Emits the Render IR of one format of a film, reading its scene artwork and any footage from disk; `showRail` false leaves the chapter rail out, and `includeAudio` false omits audio for picture-only stills. */
export function emitFilmIr(
  film: Film,
  format: NativeFormat,
  binary = nativeRendererBinary(),
  options: { showRail?: boolean; includeAudio?: boolean; external?: ExternalEmitInputs } = {},
): EmitResult {
  if (options.includeAudio !== false) {
    // Build any missing retimed copies (.tmp_audio) before emitting so their real bytes are hashed and pinned.
    ensureRetimedAudio(film, { cacheDir: RETIMED_AUDIO_DIR });
  }
  const sources = film.scene ? loadSceneAssets(film.scene).svgSources : {};
  const svgSources = Object.fromEntries(Object.entries(sources).map(([file, svg]) => [file, inFilmAccent(svg, film)]));
  const external = options.external ?? readExternalEmitInputs(film);
  const brand = film.production?.brand;
  return emitRenderIr({
    film,
    format,
    svgSources,
    measure: binaryMeasurer(binary),
    resolvePath: resolveRepoPath,
    showRail: options.showRail,
    includeAudio: options.includeAudio,
    endCardHandle: external.endCardHandle,
    brandLogo: brand?.colours?.primary && brand.logo && film.production?.cta !== "off" ? readSavedLogo(brand.slug, brand.logo) : undefined,
    probeFootage,
    probeImage,
    hashFile: sha256File,
  });
}

/** Writes an emitted IR and its files into `dir` (hard links for large files where the filesystem allows). */
export function stageRenderPackage(emitted: EmitResult, dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  for (const file of emitted.files) {
    const target = path.join(dir, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if ("text" in file) fs.writeFileSync(target, file.text);
    else if ("bytes" in file) fs.writeFileSync(target, file.bytes);
    // A preview can stay open across draws. The picture maker refuses linked cache files.
    else if (path.dirname(file.from).endsWith(path.sep + path.normalize(PICTURE_DIR))) {
      fs.copyFileSync(file.from, target, fs.constants.COPYFILE_FICLONE);
    } else {
      try {
        fs.linkSync(file.from, target);
      } catch {
        fs.copyFileSync(file.from, target);
      }
    }
  }
  const irPath = path.join(dir, "render.json");
  fs.writeFileSync(irPath, JSON.stringify(emitted.ir));
  return irPath;
}

/** A rough upper bound on a rendered mp4 (CRF 16 at 1080p rarely exceeds 40 Mbit/s), for the disk check. */
export function estimateOutputBytes(frames: number, fps: number): number {
  return Math.ceil((frames / fps) * (40_000_000 / 8)) + 64 * 1024 ** 2;
}

/** Facts the CLI prints in its final JSON report. */
export interface NativeVideoReport {
  encoder: string;
  frames: number;
  elapsedSec: number;
  framesPerSecond: number;
  fallbackReason: string | null;
}

export interface NativeRendererOptions {
  binary?: string;
  /** Raster threads; default lets the binary use the machine's parallelism. */
  threads?: number;
  onLog?: (message: string, progress?: number) => void;
  /** Receives the binary's final report. */
  onReport?: (report: NativeVideoReport) => void;
  /** Supplies the emitted IR and package files instead of emitting them from the film (the farm worker renders a stored package). */
  emit?: (film: Film, format: NativeFormat) => EmitResult;
  /** The chapter rail; default true. False draws the film without it (`aideos render --props='{"showRail":false}'`). */
  showRail?: boolean;
}

/** Creates the native renderer adapter; one instance serves one render job. */
export function createNativeRenderer(options: NativeRendererOptions = {}, deps: RenderProcessDeps = {}): Renderer {
  if (options.emit && options.showRail !== undefined) throw new Error("createNativeRenderer: showRail applies when the renderer emits the IR; a supplied emit must apply it itself");
  const binary = options.binary ?? nativeRendererBinary();
  let stageDir: string | undefined;
  let irPath: string | undefined;
  let frameCount = 0;
  let fps = 30;
  const applied: Partial<Record<RenderProfileSetting, boolean>> = {
    intermediate: true,
    codec: true,
    crf: false,
    pixelFormat: true,
    range: true,
    audioCodec: true,
    audioBitrate: true,
  };
  return {
    name: "native",
    profileSettingsApplied: applied,
    /** Emits and stages the render package inside the job's attempt directory. */
    prepare(request) {
      const problem = nativeBinaryProblem(binary);
      if (problem) throw new Error(problem);
      const emitted = options.emit ? options.emit(request.film, request.format) : emitFilmIr(request.film, request.format, binary, { showRail: options.showRail });
      stageDir = path.join(path.dirname(request.outPath), "native-package");
      irPath = stageRenderPackage(emitted, stageDir);
      // The native loader is the authority on what it draws: it loads the staged film once, and refuses before any frame.
      const refusal = checkRenderPackage(irPath, stageDir, binary);
      if (refusal) throw new NativeLoadRefusal(refusal);
      fps = emitted.ir.film.fps;
      frameCount = request.frames ? request.frames[1] - request.frames[0] + 1 : emitted.ir.film.durationFrames;
    },
    /** Needs room for the encoded file plus the shared reserve; no frame images are written. */
    async checkDiskBudget(request) {
      const dir = path.dirname(request.outPath);
      const stat = (deps.statfs ?? fs.statfsSync)(dir);
      const free = Number(stat.bavail) * Number(stat.bsize);
      const need = estimateOutputBytes(frameCount, fps) + RENDER_RESERVE_BYTES;
      if (free < need) {
        throw new Error(`RENDER_DISK_LOW: the native render of ${frameCount} frames needs about ${Math.ceil(need / 1024 ** 2)} MiB free under ${dir} (including the 3 GiB reserve); ${Math.floor(free / 1024 ** 2)} MiB is free`);
      }
    },
    /** Runs `aideos-render video` and reports progress from its `frames D/T` lines. */
    async render(request: RenderRequest, context) {
      if (!irPath || !stageDir) throw new Error("the native renderer was not prepared");
      const args = [
        "video", irPath,
        "--package", stageDir,
        "--format", request.format,
        "--out", request.outPath,
        "--profile", request.profile,
        ...(request.frames ? ["--frames", `${request.frames[0]}-${request.frames[1]}`] : []),
        ...(options.threads ? ["--threads", String(options.threads)] : []),
      ];
      let stdout = "";
      await runRenderCommand(
        { command: binary, args, cwd: REPO_ROOT },
        request.outPath,
        {
          signal: context.signal,
          forceSignal: context.forceSignal,
          onOutput: context.onOutput,
          onStdout: (text) => {
            stdout += text;
            const match = [...text.matchAll(/frames (\d+)\/(\d+)/g)].pop();
            if (match && Number(match[2]) > 0) {
              options.onLog?.(`${request.format}: ${match[1]}/${match[2]} frames (native)`, Math.min(0.99, Number(match[1]) / Number(match[2])));
            }
          },
        },
        deps,
      );
      const json = stdout.slice(stdout.indexOf("{"));
      try {
        const report = JSON.parse(json) as NativeVideoReport;
        // x264 is the only encoder that takes a CRF; a hardware draft encodes at a fixed QP instead.
        applied.crf = report.encoder === "libx264";
        options.onReport?.(report);
      } catch {
        throw new Error(`aideos-render finished without its JSON report: ${stdout.slice(-400)}`);
      }
    },
    cleanup() {
      if (stageDir) fs.rmSync(stageDir, { recursive: true, force: true });
      stageDir = undefined;
      irPath = undefined;
    },
  };
}
