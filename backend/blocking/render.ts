/**
 * File Description: Renders a blocking scene to a PNG sequence with three.js in headless Chrome (software WebGL), keeps each shot's first frame as its start/reference frame, and writes them with a manifest under the film's folder in a directory named by the scene's content hash, replacing an earlier render of the same scene in one rename. Nothing here calls a network service; the connected agent feeds the reference frames to its own image tool.
 * Inputs and outputs: a raw scene JSON value and a film id -> videos/<film>/blocking/<name>-<hash12>/ holding scene.json, manifest.json, references/<shot>.png and frames/<shot>/<nnnn>.png, and a result naming them.
 * Used by: backend/blocking/commands.ts (`aideos blocking render`), backend/mcp/blockingTools.ts (aideos_blocking_render), backend/blocking/blocking.test.ts.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO_ROOT } from "../paths";
import { packageDir } from "../pipeline/filmStore";
import { evaluatePage, SOFTWARE_GL_FLAGS } from "../characters/browser";
import { findChromeBinary } from "../scene/chromeBinary";
import { planFrames, type FramePlanEntry } from "./camera";
import { outputHash, sceneHash, sha256Hex } from "./hash";
import { formatBlockingIssues, parseBlockingScene, type BlockingIssue, type BlockingScene } from "./schema";
import type { PageImage, PageRequest } from "./pageTypes";

/** The manifest schema id. */
export const BLOCKING_MANIFEST_ID = "aideos.blocking.manifest/1";

/** Most poses drawn in one Chrome launch, so one page stays small whatever the scene length. */
const POSES_PER_LAUNCH = 40;

/** A scene that failed validation; `issues` names every problem. */
export class BlockingSceneError extends Error {
  readonly issues: BlockingIssue[];

  // Keeps the issue list beside the readable message.
  constructor(issues: BlockingIssue[]) {
    super(`the blocking scene is invalid:\n${formatBlockingIssues(issues)}`);
    this.name = "BlockingSceneError";
    this.issues = issues;
  }
}

export interface BlockingRenderOptions {
  /** The film package the render is written under. */
  film: string;
}

/** One shot in a finished render, with files named relative to the film package. */
export interface BlockingShotRecord {
  id: string;
  durationSec: number;
  /** The start frame (t 0), a copy of sequence frame 1. */
  reference: { file: string; sha256: string; camera: { position: number[]; lookAt: number[]; fov: number } };
  frames: { dir: string; count: number; sequenceSha256: string };
}

/** The manifest written beside the pictures. */
export interface BlockingManifest {
  schema: typeof BLOCKING_MANIFEST_ID;
  name: string;
  sceneHash: string;
  outputHash: string;
  renderer: { engine: string; three: string };
  size: { width: number; height: number };
  fps: number;
  /** The colour code of the mannequins, so a prompt can say which figure is which. */
  cast: Array<{ id: string; label?: string; color: string }>;
  shots: BlockingShotRecord[];
}

export interface BlockingRenderResult {
  film: string;
  /** Absolute path of the render folder. */
  dir: string;
  /** The folder relative to the film package. */
  relativeDir: string;
  sceneHash: string;
  outputHash: string;
  manifestFile: string;
  sceneFile: string;
  /** One start/reference frame per shot, absolute paths. */
  references: Array<{ shotId: string; file: string; sha256: string }>;
  /** Frames of the PNG sequence across all shots. */
  sequenceFrameCount: number;
  manifest: BlockingManifest;
}

/** Reads the installed three.js version for the manifest. */
function threeVersion(): string {
  try {
    return String((JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "node_modules", "three", "package.json"), "utf8")) as { version?: string }).version ?? "unknown");
  } catch {
    return "unknown";
  }
}

/** Decodes a PNG data URL, or throws naming the pose that came back wrong. */
function decodePng(image: PageImage, scene: BlockingScene): Buffer {
  const prefix = "data:image/png;base64,";
  if (typeof image.dataUrl !== "string" || !image.dataUrl.startsWith(prefix)) throw new Error(`BLOCKING_RENDER_FAILED: pose ${image.key} did not come back as a PNG`);
  const bytes = Buffer.from(image.dataUrl.slice(prefix.length), "base64");
  const signature = bytes.subarray(0, 8).toString("hex");
  const width = bytes.length >= 24 ? bytes.readUInt32BE(16) : 0;
  const height = bytes.length >= 24 ? bytes.readUInt32BE(20) : 0;
  if (signature !== "89504e470d0a1a0a" || width !== scene.size.width || height !== scene.size.height) {
    throw new Error(`BLOCKING_RENDER_FAILED: pose ${image.key} is not a ${scene.size.width}x${scene.size.height} PNG`);
  }
  return bytes;
}

/** Draws every planned pose in headless Chrome, a few per launch, and returns the PNG bytes by pose key. */
async function drawPoses(scene: BlockingScene, plan: FramePlanEntry[], work: string): Promise<Map<string, Buffer>> {
  // esbuild is a development dependency, so it loads only when a render needs it (the MCP server imports this module at start).
  const { build } = await import("esbuild");
  await build({ entryPoints: [path.join(__dirname, "page.ts")], outfile: path.join(work, "page.js"), bundle: true, format: "iife", platform: "browser", logLevel: "silent" });
  const drawn = new Map<string, Buffer>();
  for (let start = 0; start < plan.length; start += POSES_PER_LAUNCH) {
    const batch = plan.slice(start, start + POSES_PER_LAUNCH);
    const request: PageRequest = {
      scene,
      shots: batch.map((entry) => ({ key: poseKey(entry), position: entry.pose.position, lookAt: entry.pose.lookAt, fov: entry.pose.fov })),
    };
    const html = path.join(work, `batch-${start}.html`);
    fs.writeFileSync(html, `<!doctype html><html lang="en"><meta charset="utf-8"><title>${scene.name} blocking</title><body><script>window.__blockingRequest=${JSON.stringify(request).replace(/</g, "\\u003c")};</script><script src="page.js"></script></body></html>`);
    const { value, errors } = await evaluatePage<PageImage[]>(html, "window.__blocking", { flags: SOFTWARE_GL_FLAGS });
    if (errors.length) throw new Error(`BLOCKING_RENDER_FAILED: the render page reported errors:\n${errors.join("\n")}`);
    if (!Array.isArray(value) || value.length !== batch.length) throw new Error(`BLOCKING_RENDER_FAILED: drew ${Array.isArray(value) ? value.length : 0} of ${batch.length} poses`);
    for (const image of value) drawn.set(image.key, decodePng(image, scene));
  }
  return drawn;
}

/** The key a pose is drawn and stored under. */
function poseKey(entry: FramePlanEntry): string {
  return `${entry.shotId}/${String(entry.number).padStart(4, "0")}`;
}

/** True when a rename failed because the destination folder already holds files. */
function isOccupied(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOTEMPTY" || code === "EEXIST";
}

/** Moves a finished staging folder to its content-hash name: an earlier render there is moved aside and replaced, and a render of the same scene that lands first in between is kept, since the name fixes the content. */
function publish(staging: string, finalDir: string): void {
  try {
    fs.renameSync(staging, finalDir);
    return;
  } catch (err) {
    if (!isOccupied(err)) throw err;
  }
  const retired = `${staging}-retired`;
  try {
    try {
      fs.renameSync(finalDir, retired);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    try {
      fs.renameSync(staging, finalDir);
    } catch (err) {
      if (!isOccupied(err)) throw err;
    }
  } finally {
    fs.rmSync(retired, { recursive: true, force: true });
  }
}

/** Renders a scene for a film and returns where everything was written. Throws BlockingSceneError for an invalid scene. */
export async function renderBlockingScene(raw: unknown, options: BlockingRenderOptions): Promise<BlockingRenderResult> {
  const parsed = parseBlockingScene(raw);
  if (!parsed.ok) throw new BlockingSceneError(parsed.issues);
  const scene = parsed.scene;
  const pkg = packageDir(options.film);
  if (!fs.existsSync(path.join(pkg, "film.json"))) throw new Error(`there is no film "${options.film}" to hold the blocking render (no film.json in its package)`);
  if (!findChromeBinary()) throw new Error("BLOCKING_RENDERER_UNAVAILABLE: no Chrome or Chromium found; install Chrome or set AIDEOS_CHROME_PATH");

  const hash = sceneHash(scene);
  const plan = planFrames(scene);
  const root = path.join(pkg, "blocking");
  const relativeDir = path.posix.join("blocking", `${scene.name}-${hash.slice(0, 12)}`);
  const finalDir = path.join(pkg, relativeDir);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-blocking-"));
  const staging = path.join(root, `.tmp-${process.pid}-${Date.now().toString(36)}`);
  try {
    const drawn = await drawPoses(scene, plan, work);
    fs.mkdirSync(staging, { recursive: true });
    const files: Array<{ file: string; sha256: string }> = [];
    const shots: BlockingShotRecord[] = [];
    for (const shot of scene.shots) {
      const frameEntries = plan.filter((entry) => entry.shotId === shot.id);
      const reference = frameEntries[0];
      const referenceFile = path.posix.join("references", `${shot.id}.png`);
      const referenceBytes = drawn.get(poseKey(reference))!;
      fs.mkdirSync(path.join(staging, "references"), { recursive: true });
      fs.writeFileSync(path.join(staging, referenceFile), referenceBytes);
      const referenceSha = sha256Hex(referenceBytes);
      files.push({ file: referenceFile, sha256: referenceSha });

      const frameShas: string[] = [];
      for (const entry of frameEntries) {
        const frameFile = path.posix.join("frames", shot.id, `${String(entry.number).padStart(4, "0")}.png`);
        const bytes = drawn.get(poseKey(entry))!;
        fs.mkdirSync(path.join(staging, "frames", shot.id), { recursive: true });
        fs.writeFileSync(path.join(staging, frameFile), bytes);
        const sha = sha256Hex(bytes);
        files.push({ file: frameFile, sha256: sha });
        frameShas.push(sha);
      }
      shots.push({
        id: shot.id,
        durationSec: shot.durationSec,
        reference: { file: path.posix.join(relativeDir, referenceFile), sha256: referenceSha, camera: { position: reference.pose.position, lookAt: reference.pose.lookAt, fov: reference.pose.fov } },
        frames: { dir: path.posix.join(relativeDir, "frames", shot.id), count: frameEntries.length, sequenceSha256: sha256Hex(frameShas.join("\n")) },
      });
    }

    const total = outputHash(hash, files);
    const manifest: BlockingManifest = {
      schema: BLOCKING_MANIFEST_ID,
      name: scene.name,
      sceneHash: hash,
      outputHash: total,
      renderer: { engine: "three.js, software WebGL (swiftshader) in headless Chrome", three: threeVersion() },
      size: scene.size,
      fps: scene.fps,
      cast: scene.mannequins.map((m) => ({ id: m.id, ...(m.label ? { label: m.label } : {}), color: m.color })),
      shots,
    };
    fs.writeFileSync(path.join(staging, "scene.json"), `${JSON.stringify(scene, null, 2)}\n`);
    fs.writeFileSync(path.join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    publish(staging, finalDir);

    return {
      film: options.film,
      dir: finalDir,
      relativeDir,
      sceneHash: hash,
      outputHash: total,
      manifestFile: path.join(finalDir, "manifest.json"),
      sceneFile: path.join(finalDir, "scene.json"),
      references: shots.map((s) => ({ shotId: s.id, file: path.join(pkg, s.reference.file), sha256: s.reference.sha256 })),
      sequenceFrameCount: shots.reduce((sum, s) => sum + s.frames.count, 0),
      manifest,
    };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
