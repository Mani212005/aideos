/**
 * File Description: Unified Video Package Loader for Aideos.
 * Discovers and dynamically loads self-contained video packages from videos/<slug>/film.json.
 * The videos directory is personal and gitignored (AIDEOS_VIDEOS_DIR moves it anywhere); the
 * committed examples/ directory is a read-only fallback so a fresh clone always has a film.
 * Inputs and outputs: slug identifier and filesystem paths -> loaded video package manifest and asset paths.
 * Used by: backend/pipeline/filmStore.ts, backend/server/studioFilms.ts, backend/server/routes/media.ts, backend/server/routes/export.ts, backend/server/routes/scripts.ts, backend/server/routes/voiceover.ts, backend/server/routes/design.ts, backend/server/routes/projects.ts, backend/pipeline/run.ts.
 */

import { environment } from "./env";
import { callerWorkingDirectory } from "./paths";

import fs from "node:fs";
import path from "node:path";
import { dropLegacyFilmBlocks, type Film } from "../src/dl/schema";

export interface VideoPackage {
  slug: string;
  film: Film;
}

export function getProjectRoot(): string {
  if (environment.AIDEOS_PROJECT_ROOT) {
    return path.resolve(environment.AIDEOS_PROJECT_ROOT);
  }
  let cur = callerWorkingDirectory();
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(cur, "src", "dl")) && fs.existsSync(path.join(cur, "package.json"))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  if (typeof __dirname !== "undefined") {
    const candidate = path.resolve(__dirname, "..");
    if (fs.existsSync(path.join(candidate, "src", "dl"))) {
      return candidate;
    }
  }
  return callerWorkingDirectory();
}

/**
 * Resolves the absolute path to the videos directory: AIDEOS_VIDEOS_DIR (a relative value is
 * resolved against the project root, not the cwd, since the editor server runs from editor/),
 * else <root>/videos. This is the only place new packages are written.
 */
export function getVideosDir(): string {
  if (environment.AIDEOS_VIDEOS_DIR) {
    return path.resolve(getProjectRoot(), environment.AIDEOS_VIDEOS_DIR);
  }
  return path.resolve(getProjectRoot(), "videos");
}

/** Resolves the committed examples directory, a read-only fallback pool of tiny packages. */
export function getExamplesDir(): string {
  return path.resolve(getProjectRoot(), "examples");
}

/** Name of the shared audio library cache directory inside getVideosDir(). */
export const AUDIO_LIBRARY_CACHE_DIR_NAME = ".audio-library";

/** Name of the folder beside the films inside getVideosDir() where deleted film packages are moved. */
const DELETED_FILMS_DIR_NAME = ".deleted";

/** Name of the file inside getVideosDir() that remembers built-in examples hidden by this owner. */
const HIDDEN_EXAMPLES_FILE_NAME = ".hidden-examples.json";

/**
 * Directories inside getVideosDir() reserved for engine assets, caches and deleted films,
 * which must never be listed or treated as video packages.
 */
export const RESERVED_PACKAGE_NAMES = new Set([
  AUDIO_LIBRARY_CACHE_DIR_NAME,
  DELETED_FILMS_DIR_NAME,
]);

// Returns the path to the shared audio library cache next to the personal videos.
export function getAudioLibraryCacheDir(): string {
  return path.join(getVideosDir(), AUDIO_LIBRARY_CACHE_DIR_NAME);
}

/** Returns the path to the folder for deleted films on the same disk beside the personal videos. */
export function getDeletedFilmsDir(): string {
  return path.join(getVideosDir(), DELETED_FILMS_DIR_NAME);
}

/** Returns the path to the file recording which built-in examples this owner removed from their list. */
export function getHiddenExamplesPath(): string {
  return path.join(getVideosDir(), HIDDEN_EXAMPLES_FILE_NAME);
}

/** Reads the slugs of built-in examples the owner has removed from their list. */
export function readHiddenExamples(): Set<string> {
  const file = getHiddenExamplesPath();
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    console.warn(`[videoPackageLoader] Could not read ${file}:`, error);
    return new Set();
  }
  try {
    const parsed = JSON.parse(raw) as { hidden?: unknown };
    const entries = Array.isArray(parsed?.hidden) ? parsed.hidden : [];
    return new Set(entries.filter((entry): entry is string => typeof entry === "string" && /^[a-z0-9-]+$/.test(entry)));
  } catch (error) {
    console.warn(`[videoPackageLoader] Ignoring unreadable hidden examples file ${file}:`, error);
    return new Set();
  }
}

/** True when `slug` is a committed built-in example package with a film.json. */
export function isExamplePackage(slug: string): boolean {
  if (!/^[a-z0-9-]+$/.test(slug) || RESERVED_PACKAGE_NAMES.has(slug)) return false;
  return fs.existsSync(path.join(getExamplesDir(), slug, "film.json"));
}

/** Lists the package folders (with a film.json) directly inside a directory. */
function packagesIn(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && !RESERVED_PACKAGE_NAMES.has(d.name) && fs.existsSync(path.join(dir, d.name, "film.json")))
    .map((d) => d.name);
}

/**
 * Lists every available video package slug: the personal videos directory first, then any
 * committed example that a personal package of the same name does not shadow.
 */
export function listVideoPackages(): string[] {
  const dir = getVideosDir();
  const personal = fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((dirent) => dirent.isDirectory() && !dirent.name.startsWith(".") && !RESERVED_PACKAGE_NAMES.has(dirent.name))
        .map((dirent) => dirent.name)
    : [];
  const hidden = readHiddenExamples();
  const examples = packagesIn(getExamplesDir()).filter((slug) => !personal.includes(slug) && !hidden.has(slug));
  return [...personal, ...examples].sort();
}

/** The package directory a slug resolves to for reading: personal first, then non-hidden examples. */
export function resolvePackageDir(slug: string): string {
  if (RESERVED_PACKAGE_NAMES.has(slug) || slug.startsWith(".")) {
    throw new Error(`"${slug}" is a reserved directory name, not a video package`);
  }
  const personal = path.join(getVideosDir(), slug);
  if (fs.existsSync(path.join(personal, "film.json"))) return personal;
  if (!readHiddenExamples().has(slug)) {
    const example = path.join(getExamplesDir(), slug);
    if (fs.existsSync(path.join(example, "film.json"))) return example;
  }
  return personal;
}

/**
 * Resolves a repo-relative asset path a film names ("videos/<slug>/visuals/x.svg",
 * "examples/<slug>/..."). A "videos/" path follows AIDEOS_VIDEOS_DIR, then the cwd, then the root.
 * The editor dev server runs from editor/, so a cwd-only lookup would miss its assets.
 */
export function resolveRepoAssetPath(rel: string): string {
  if (path.isAbsolute(rel)) return rel;
  const candidates: string[] = [];
  const m = /^videos\/(.*)$/.exec(rel);
  if (m) candidates.push(path.join(getVideosDir(), m[1]));
  candidates.push(path.resolve(callerWorkingDirectory(), rel), path.resolve(getProjectRoot(), rel));
  return candidates.find((c) => fs.existsSync(c)) ?? candidates[candidates.length - 1];
}

export function loadVideoPackage(slug: string): VideoPackage | null {
  const pkgDir = resolvePackageDir(slug);
  const filmJsonPath = path.join(pkgDir, "film.json");

  if (!fs.existsSync(filmJsonPath)) {
    return null;
  }

  try {
    const raw = fs.readFileSync(filmJsonPath, "utf8");
    const film = dropLegacyFilmBlocks(JSON.parse(raw) as Film);
    return { slug, film };
  } catch (err) {
    console.error(`Failed to load video package "${slug}":`, err);
    return null;
  }
}
