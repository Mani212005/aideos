/**
 * File Description: What each release gate reads, as hashes, plus fail-fast preflight validation of a prepared acceptance film package.
 * Inputs and outputs: a package directory, a gate environment -> { film, config } for the ledger's key, and preflight film metadata or plain-English missing-file errors.
 * Used by: scripts/release.ts, scripts/release_resume.test.ts and scripts/release_channel.test.ts.
 */

import { END_CARD_HANDLE_ENV } from "../backend/channels/handle";
import { environment } from "../backend/env";
import { AI_FORBIDDEN_ENV } from "../backend/noAiGuard";
import { packageFilmFilePath, reelFilmFilePath } from "../backend/pipeline/filmStore";

import fs from "node:fs";
import path from "node:path";
import { endCardEnabledFor, reelIsLongFilm } from "../src/dl/delivery";
import { parseFilm, type Film } from "../src/dl/schema";
import { canonicalJson, hashFile, hashTree, sha256, type Evidence, type GateEntry } from "./releaseGates";
import { ENGINE_BINARIES } from "./releaseEngine";

/** Names the measured review writes (and its evidence frames); excluded when hashing the package the review reads. */
export const REVIEW_OUTPUTS: readonly string[] = ["review", "review.reel", "review.json", "review.reel.json"];
/** Names left out of the source package: renders, earlier review outputs, all-check scratch frames and macOS Finder metadata. */
export const SOURCE_EXCLUDED: readonly string[] = ["renders", ...REVIEW_OUTPUTS, "all-check", ".DS_Store"];

/** Everything outside the film bytes that decides a gate's result. */
export interface GateEnvironment {
  platform: string;
  arch: string;
  node: string;
  /** Verified GitHub Actions run id of the full green `all-green` CI run on `main` for the release commit. */
  githubCiRunId: number;
  /** SHA-256 of the native aideos-render binary tested by the gates, or null when absent. */
  renderBinary: string | null;
  /** SHA-256 of the native aideos-encode binary tested by the gates, or null when absent. */
  encodeBinary: string | null;
  /** Hash of the committed video model policy and delivery settings file. */
  aideosConfig: string;
  /** End-card handle carried into the isolated acceptance run (empty when none). */
  endCardHandle: string;
  /** The measured-review thresholds. */
  thresholds: unknown;
}

/** Isolates an acceptance run away from host delivery, channels, secrets and settings while carrying only the film's end-card handle. */
export function isolateAcceptanceEnv(
  env: NodeJS.ProcessEnv,
  options: { root: string; videos: string; evidence: string; endCardHandle: string },
): void {
  env[AI_FORBIDDEN_ENV] = "1";
  env.AIDEOS_PROJECT_ROOT = options.root;
  env.AIDEOS_VIDEOS_DIR = options.videos;
  env.AIDEOS_CI_ARTIFACTS = path.join(options.evidence, "ci");
  env.AIDEOS_DELIVERY_DIR = path.join(options.evidence, "delivery");
  env.AIDEOS_CHANNELS_DIR = path.join(options.evidence, "channels");
  env.AIDEOS_SECRETS_DIR = path.join(options.evidence, "secrets");
  env.AIDEOS_SETTINGS_DIR = path.join(options.evidence, "settings");
  env[END_CARD_HANDLE_ENV] = options.endCardHandle;
}

/** Reads the real thresholds, native binaries and config file the gates run against. */
export async function loadGateEnvironment(
  githubCiRunId: number,
  env: NodeJS.ProcessEnv = environment,
  endCardHandle = "",
): Promise<GateEnvironment> {
  const { THRESHOLDS } = await import("../backend/review/thresholds");
  const config = await import("../backend/aideosConfig");
  const { nativeRendererBinary } = await import("../backend/nativeRenderer");
  const renderPath = nativeRendererBinary(env);
  const encodePath = path.join(path.dirname(renderPath), ENGINE_BINARIES[1]);
  const maybeHash = (file: string): string | null => (fs.existsSync(file) && fs.statSync(file).isFile() ? hashFile(file) : null);
  return {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    githubCiRunId,
    renderBinary: maybeHash(renderPath),
    encodeBinary: maybeHash(encodePath),
    aideosConfig: sha256(fs.readFileSync(config.configPath(env))),
    endCardHandle,
    thresholds: THRESHOLDS,
  };
}

/** The GitHub CI gate reads no film bytes; its key binds the candidate commit (in GateInputs) and the verified GitHub run id. */
export function ciInputs(env: GateEnvironment): { film: string; config: unknown } {
  return {
    film: "none",
    config: { gate: "ci", source: "github", runId: env.githubCiRunId },
  };
}

/** Production draws the copied source package (minus renders and review output) with the verified native engine. */
export function productionInputs(sourcePackage: string, env: GateEnvironment): { film: string; config: unknown } {
  return {
    film: hashTree(sourcePackage, (name) => SOURCE_EXCLUDED.includes(name)),
    config: {
      gate: "production",
      formats: ["long", "reel"],
      platform: env.platform,
      aideosConfig: env.aideosConfig,
      endCardHandle: env.endCardHandle,
      renderBinary: env.renderBinary,
      encodeBinary: env.encodeBinary,
    },
  };
}

/** The measured review reads the produced package (film data, renders, narration), never its own earlier output. */
export function reviewInputs(producedPackage: string, env: GateEnvironment): { film: string; config: unknown } {
  return {
    film: hashTree(producedPackage, (name) => REVIEW_OUTPUTS.includes(name)),
    config: {
      gate: "review",
      thresholds: sha256(canonicalJson(env.thresholds)),
      aideosConfig: env.aideosConfig,
      endCardHandle: env.endCardHandle,
      renderBinary: env.renderBinary,
      encodeBinary: env.encodeBinary,
    },
  };
}

/** One rendered output of the production gate, as production.json records it. */
export interface ProducedOutput { format: "long" | "reel"; path: string; durationSec: number }

/** Re-reads an earlier production pass (its evidence files are already verified) and returns the package and outputs it produced; throws when the record is not a clean completed run. */
export function adoptProduction(entry: GateEntry): { pkg: string; outputs: ProducedOutput[] } {
  const byKind = (kind: Evidence["kind"]) => entry.evidence.filter((item) => item.kind === kind);
  const dirs = byKind("dir");
  const record = byKind("file").find((item) => path.basename(item.path) === "production.json");
  if (dirs.length !== 1 || !record) throw new Error("The earlier production record lacks its package or production.json.");
  const result = JSON.parse(fs.readFileSync(record.path, "utf8")) as { status?: string; outputs?: ProducedOutput[]; warnings?: string[] };
  const recorded = new Set(byKind("file").map((item) => item.path));
  const outputs = result.outputs ?? [];
  if (result.status !== "completed" || result.warnings?.length || outputs.length !== 2) throw new Error("The earlier production record is not a clean completed run.");
  for (const output of outputs) if (!recorded.has(path.resolve(output.path))) throw new Error(`Output is not in the recorded evidence: ${output.path}`);
  return { pkg: dirs[0].path, outputs };
}

/** Checked facts extracted from a prepared acceptance film package during preflight. */
export interface PreflightFilm {
  longFilm: Film;
  reelFilm: Film | false;
  maxFrames: number;
  fps: number;
  libraryItems: Set<string>;
}

/** Rejects symlinks or special files anywhere inside a directory tree. */
function findTreeProblems(dir: string, problems: string[]): void {
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink()) {
    problems.push(`symlink is not self-contained: ${dir}`);
    return;
  }
  if (!stat.isDirectory() && !stat.isFile()) {
    problems.push(`unsupported file type: ${dir}`);
    return;
  }
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(dir)) {
      if (SOURCE_EXCLUDED.includes(name)) continue;
      findTreeProblems(path.join(dir, name), problems);
    }
  }
}

/** Checks a film's total frame count (shots + generous end-card headroom) for disk preflight. */
function estimatedFilmFrames(film: Film): number {
  const shotFrames = Math.ceil(film.shots.reduce((sum, shot) => sum + shot.dur, 0) * film.fps);
  return Math.max(shotFrames, film.scene?.durationFrames ?? 0) + film.fps * 6;
}

/** Validates in the first seconds that an acceptance package has voice files, words, captions, narration.json, music, both shapes and endcard (when enabled), listing every missing item at once. */
export function preflightAcceptancePackage(source: string): PreflightFilm {
  const resolved = path.resolve(source);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Acceptance package folder not found: ${resolved}`);
  }
  const problems: string[] = [];
  findTreeProblems(resolved, problems);

  const requiredFiles: Array<[string, string]> = [
    ["script.md", "script (script.md)"],
    ["voiceover.wav", "voice file (voiceover.wav)"],
    ["voiceover_words.json", "word timings (voiceover_words.json)"],
    ["captions.vtt", "captions (captions.vtt)"],
    ["narration.json", "narration record (narration.json)"],
  ];
  for (const [rel, label] of requiredFiles) {
    if (!fs.existsSync(path.join(resolved, rel))) problems.push(`missing ${label}`);
  }

  let longFilm: Film | null = null;
  const longPath = packageFilmFilePath(resolved);
  if (!fs.existsSync(longPath)) {
    problems.push("missing long shape (film.json)");
  } else {
    try {
      longFilm = parseFilm(JSON.parse(fs.readFileSync(longPath, "utf8")));
      if (!(longFilm.soundtrack?.sections.length || longFilm.music)) {
        problems.push("long shape (film.json) has no music or soundtrack");
      }
    } catch (error) {
      problems.push(`long shape (film.json) is invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  let reelFilm: Film | false = false;
  const reelPath = reelFilmFilePath(resolved);
  if (fs.existsSync(reelPath)) {
    try {
      const parsed = parseFilm(JSON.parse(fs.readFileSync(reelPath, "utf8")));
      reelFilm = parsed;
      if (!(parsed.soundtrack?.sections.length || parsed.music)) {
        problems.push("short shape (reel/film.json) has no music or soundtrack");
      }
      if (!fs.existsSync(path.join(resolved, "reel", "status.json"))) {
        problems.push("short shape is missing reel/status.json (run `aideos reel build` first)");
      }
      if (parsed.voiceover?.src?.includes("/reel/voiceover.wav")) {
        for (const [rel, label] of [
          ["reel/voiceover.wav", "short voice file (reel/voiceover.wav)"],
          ["reel/voiceover_words.json", "short word timings (reel/voiceover_words.json)"],
          ["reel/captions.vtt", "short captions (reel/captions.vtt)"],
        ] as const) {
          if (!fs.existsSync(path.join(resolved, rel))) problems.push(`missing ${label}`);
        }
      }
    } catch (error) {
      problems.push(`short shape (reel/film.json) is invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else if (longFilm && !reelIsLongFilm(longFilm)) {
    problems.push("missing short shape (reel/film.json); long cut does not fit the vertical short budget on its own");
  }

  if (longFilm && endCardEnabledFor(longFilm)) {
    const missingEndCard = ["endcard/voiceover.wav", "endcard/line.json"].filter((rel) => !fs.existsSync(path.join(resolved, rel)));
    if (missingEndCard.length > 0) {
      problems.push(`missing endcard files (${missingEndCard.join(", ")}); prepare the endcard or disable CTA in production settings`);
    }
  }

  if (problems.length > 0 || !longFilm) {
    throw new Error(`Acceptance package ${resolved} is not ready:\n- ${problems.join("\n- ")}`);
  }

  const rawText = [longPath, ...(reelFilm ? [reelPath] : [])]
    .map((file) => fs.readFileSync(file, "utf8"))
    .join("\n");
  const libraryItems = new Set([...rawText.matchAll(/"item"\s*:\s*"([^"]+)"/g)].map((match) => match[1]));
  const maxFrames = Math.max(estimatedFilmFrames(longFilm), reelFilm ? estimatedFilmFrames(reelFilm) : 0);
  return { longFilm, reelFilm, maxFrames, fps: longFilm.fps, libraryItems };
}
