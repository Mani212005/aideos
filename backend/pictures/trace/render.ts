/**
 * File Description: Draw a film-local scene with Metal, then store the finished picture in the illustrated stage cache.
 * Inputs and outputs: Film id, scene name and camera settings to a PNG and the matching design declaration.
 * Used by: pictures trace and aideos_trace_picture.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import lockfile from "proper-lockfile";
import { REPO_ROOT } from "../../paths";
import { packageDir, packageFilmFilePath } from "../../pipeline/filmStore";
import { sha256Hex } from "../../sha256";
import { pictureFiles, pictureFingerprint, PICTURE_DIR, readCachedPicture, storePicture } from "../cache";
import { readPngHeader } from "../png";
import { finish } from "./finish";
import { MAX_SCENE_BYTES, parseCamera, sceneFunctions, type Camera } from "./scene";

const library = path.join(REPO_ROOT, "backend/pictures/trace");
const sourceOf = (name: string) => fs.readFileSync(path.join(library, name), "utf8");
export const beaconExample = () => ({
  source: sourceOf("beacon.metal"),
  camera: { eye: [3.5, 2.45, 8], target: [1.1, 1.72, 0], lens: 2.5, aperture: 0.085,
    unit: 0.25, far: 70, lights: 4, params: [0, 1], exposure: 1.3, glow: 0.14, samples: 56 },
});

// A slow driver must not block the Studio's event loop. Only the checked-in Objective-C++ goes to clang.
function run(file: string, args: string[], timeout: number, source?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout, killSignal: "SIGKILL", maxBuffer: 34 * 1024 * 1024, encoding: "buffer" },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const why = error.killed ? "Drawing took too long. Try a draft, fewer samples or a simpler scene."
          : !source ? "Install the Xcode Command Line Tools to draw Cinematic 3D."
          : stderr.toString().trim().slice(0, 1800) || "Metal stopped while drawing. Simplify the scene.";
        reject(new Error(why));
      });
    // The host can exit before reading stdin if the Mac has no Metal device.
    child.stdin?.on("error", error => { if ((error as NodeJS.ErrnoException).code !== "EPIPE") reject(error); });
    child.stdin?.end(source);
  });
}

const cacheFolder = () => path.join(os.homedir(), ".aideos", "cache", "metal");

async function compiledHost() {
  const host = path.join(cacheFolder(), sha256Hex(process.arch + sourceOf("host.mm")));
  if (!checkFile(host)) {
    const temp = host + "." + randomUUID();
    try {
      await run("/usr/bin/clang++", ["-std=c++17", "-fobjc-arc", "-framework", "Foundation", "-framework", "Metal",
        path.join(library, "host.mm"), "-o", temp], 30_000);
      fs.renameSync(temp, host);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  return host;
}

function readAtlas(folder: string, name: string) {
  if (!/^[a-z0-9-]{1,64}$/.test(name)) throw new Error("Give an atlas name without a path or extension.");
  const file = path.join(folder, name + ".png");
  if (!checkFile(file)) throw new Error(`No atlas at visuals/${name}.png.`);
  if (fs.statSync(file).size > 8 * 1024 * 1024) throw new Error("Atlas too large. Use a PNG of at most 8 MiB.");
  const bytes = fs.readFileSync(file);
  const { width, height } = readPngHeader(bytes);
  if (width > 4096 || height > 4096 || width * height > 4194304)
    throw new Error("Atlas too large. Use at most 4096 per side and 4194304 pixels.");
  return bytes;
}

export async function drawMetal(functions: string, camera: Camera, atlas?: Buffer, platform = process.platform) {
  if (platform !== "darwin") throw new Error("Cinematic 3D needs a Mac with Metal. No picture was drawn.");
  const host = await compiledHost();
  const sharp = (await import("sharp")).default;
  const image = atlas ? await sharp(atlas, { limitInputPixels: 4194304 }).toColourspace("srgb").ensureAlpha()
    .raw().toBuffer({ resolveWithObject: true }) : { data: Buffer.alloc(4), info: { width: 1, height: 1 } };
  const source = [sourceOf("common.metal"), functions, sourceOf("transport.metal")].join("\n");
  const args = [camera.samples, ...camera.uniforms, image.info.width, image.info.height].map(String);
  const bytes = await run(host, args, 180_000, Buffer.concat([image.data, Buffer.from(source)]));
  return await finish(bytes, camera);
}

// Reject links at every film-owned component, including files the cache may inspect or replace.
function checkFile(file: string, maxBytes = Infinity) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Only regular, unlinked files inside this film are allowed.");
  if (stat.size > maxBytes) throw new Error("Scene too large. Use at most 64 KiB of Metal source.");
  return true;
}

function checkFolder(folder: string) {
  if (!fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory())
    throw new Error("Use a real folder inside this film, without links.");
}

export function scenePath(filmId: string, name: string) {
  if (!/^[a-z0-9-]{1,64}$/.test(name)) throw new Error("Give a scene name with lowercase letters, digits and dashes only.");
  const pkg = packageDir(filmId);
  checkFolder(pkg);
  if (!checkFile(packageFilmFilePath(pkg))) throw new Error("Create the film before drawing its pictures.");
  const folder = path.join(pkg, "visuals");
  if (!fs.lstatSync(folder, { throwIfNoEntry: false })) fs.mkdirSync(folder);
  checkFolder(folder);
  const file = path.join(folder, name + ".metal");
  checkFile(file, MAX_SCENE_BYTES);
  return file;
}

function checkCache(pkg: string, fingerprint: string) {
  const dir = path.join(pkg, PICTURE_DIR);
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) return;
  checkFolder(dir);
  for (const name of fs.readdirSync(dir)) if (name.startsWith(fingerprint + ".")) checkFile(path.join(dir, name));
}

export async function tracePicture(input: {
  filmId: string; scene: string; camera: unknown; atlas?: string; source?: string; draft?: boolean;
}) {
  const { filmId, scene, draft = false } = input;
  const camera = parseCamera(input.camera, draft);
  const pkg = packageDir(filmId);
  const file = scenePath(filmId, scene);
  if (input.source === undefined && !fs.existsSync(file)) throw new Error(`Write visuals/${scene}.metal first or supply its source.`);
  const source = input.source ?? fs.readFileSync(file, "utf8");
  const functions = sceneFunctions(source);
  const atlas = input.atlas === undefined ? undefined : readAtlas(path.dirname(file), input.atlas);
  if (!atlas && functions.includes("samplePicture(")) throw new Error("This scene uses picture(uv). Supply an atlas PNG.");
  const version = sha256Hex(["common.metal", "transport.metal", "host.mm", "finish.ts", "scene.ts"].map(sourceOf).join("\n"));
  const givenPrompt = JSON.stringify({ scene, sourceHash: sha256Hex(source), camera, draft, version,
    atlas: input.atlas, atlasHash: atlas && sha256Hex(atlas) });
  const request = {
    style: "Cinematic 3D with physical materials and depth of field", tool: "aideos-metal",
    prompt: `Path-traced view of ${scene} (${sha256Hex(givenPrompt).slice(0, 24)})`,
    aspect: camera.aspect, cutout: camera.alpha ? "generator-alpha" : "none",
  };
  const fingerprint = pictureFingerprint(request);
  const { png } = pictureFiles(fingerprint);
  // A heartbeat distinguishes a long render from a dead process. proper-lockfile removes the
  // lock on normal exit and catchable signals. After a hard kill the next waiter reclaims it.
  fs.mkdirSync(cacheFolder(), { recursive: true, mode: 0o700 });
  const unlock = await lockfile.lock(cacheFolder(), {
    stale: 10_000, update: 2_000, retries: { retries: 210, minTimeout: 1000, maxTimeout: 1000 },
  }).catch(() => {
    throw new Error("The Metal picture maker is busy or cannot start. Try again after the current picture finishes.");
  });
  try {
    scenePath(filmId, scene);
    checkCache(pkg, fingerprint);
    const start = Date.now();
    let record = readCachedPicture(pkg, request)?.record;
    if (!record) {
      const pixels = await drawMetal(functions, camera, atlas);
      scenePath(filmId, scene);
      checkCache(pkg, fingerprint);
      record = storePicture(pkg, request, pixels, {
        seconds: (Date.now() - start) / 1000, model: draft ? "metal-draft" : "metal-full", givenPrompt,
      });
    }
    if (input.source !== undefined) {
      const temp = file + "." + randomUUID();
      try {
        fs.writeFileSync(temp, source, { flag: "wx" });
        fs.renameSync(temp, file);
      } finally {
        fs.rmSync(temp, { force: true });
      }
    }
    const { style, tool, ...item } = request;
    return { file: png, width: record.width, height: record.height, draft,
      pictures: { style, tool, items: [{ id: scene, ...item, sha256: record.sha256 }] } };
  } finally {
    await unlock();
  }
}
