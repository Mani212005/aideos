/**
 * File Description: Resolves registered programs and trusted, package-local Cinema scene modules.
 * Inputs and outputs: Manifest location and scene ID -> validated scene program and source identity.
 * Used by: backend/cinema/runner.ts and backend/pipeline/cinema.ts.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FrameContext, ResolvedCinemaTimeline } from "./cues";
import type { AtlasBuildSpec } from "./craft/atlas";
import type { AtlasMeta, CinemaStageBuilder } from "./craft/math3d";
import { cartridgeSwapScene } from "./scenes/cartridgeSwap";

export interface CinemaSceneProgram {
  id: string;
  buildAtlasSpec: (timeline: ResolvedCinemaTimeline) => AtlasBuildSpec;
  renderFrame: (ctx: FrameContext, stage: CinemaStageBuilder, atlas: AtlasMeta) => void;
}

const registered = new Map([[cartridgeSwapScene.id, cartridgeSwapScene]]);

// Registers a process-wide program explicitly, never as a side effect of loading a package.
export function registerCinemaScene(program: CinemaSceneProgram): void {
  registered.set(program.id, program);
}

// Looks up a built-in or explicitly registered program by its exact ID.
export function getCinemaScene(id: string): CinemaSceneProgram {
  const scene = registered.get(id);
  if (!scene) throw new Error(`Unknown Cinema scene "${id}". Supply scene.ts or scene.mjs beside the manifest. Registered scenes: ${[...registered.keys()].join(", ")}`);
  return scene;
}

// Selects only fixed sibling filenames, without interpreting the manifest's scene ID as a path.
function sceneFile(manifestPath: string): string | undefined {
  const dir = path.dirname(path.resolve(manifestPath));
  const files = ["scene.ts", "scene.mjs"].map((name) => path.join(dir, name)).filter((file) => {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error(`Cinema scene must be a regular file: ${file}`);
    return Boolean(stat);
  });
  if (files.length > 1) throw new Error(`Choose only one of scene.ts and scene.mjs in ${dir}`);
  return files[0];
}

// Compile the same source bytes we fingerprint, independent of the host's TypeScript loader.
export async function loadCinemaScene(manifestPath: string, id: string): Promise<{ program: CinemaSceneProgram; hash: string }> {
  const file = sceneFile(manifestPath);
  if (!file) return { program: getCinemaScene(id), hash: "registered" };
  const dir = path.dirname(file);
  const parent = path.dirname(dir);
  if (fs.lstatSync(dir).isSymbolicLink() || (path.basename(parent) === "reel" && fs.lstatSync(parent).isSymbolicLink())) {
    throw new Error(`Cinema scene directory cannot be a symlink: ${file}`);
  }
  const source = fs.readFileSync(file, "utf8");
  const { build } = await import("esbuild");
  const result = await build({
    stdin: { contents: source, sourcefile: path.basename(file), loader: file.endsWith(".ts") ? "ts" : "js" },
    bundle: true, write: false, format: "esm", platform: "neutral", target: "es2022", logLevel: "silent",
    plugins: [{
      name: "cinema-craft",
      // Keep runtime imports confined to the portable math helpers.
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, (args) => {
          if (args.path === "@aideos/cinema/math3d") return { path: path.join(__dirname, "craft/math3d.ts") };
          return { errors: [{ text: `Unsupported Cinema scene import: ${args.path}` }] };
        });
      },
    }],
  });
  const code = result.outputFiles[0].contents;
  const hash = createHash("sha256").update(code).digest("hex");
  // A content-addressed module URL lets a resumed render see edits without a stale CJS cache.
  const scope = createHash("sha256").update(file).digest("hex");
  const scoped = Buffer.concat([Buffer.from(`// package ${scope}\n`), code]);
  const url = `data:text/javascript;base64,${scoped.toString("base64")}`;
  const loaded = await import(url) as { default?: Partial<CinemaSceneProgram> };
  const program = loaded.default;
  if (!program || program.id !== id || typeof program.buildAtlasSpec !== "function" || typeof program.renderFrame !== "function") {
    throw new Error(`${file} must default-export a CinemaSceneProgram with id "${id}", buildAtlasSpec and renderFrame`);
  }
  return { program: program as CinemaSceneProgram, hash };
}
