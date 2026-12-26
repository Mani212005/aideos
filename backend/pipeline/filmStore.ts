/**
 * File Description: Reads and writes video packages for the backend and the studio server. A film lives in two places -
 * videos/<slug>/film.json (authoritative, what the editor's Player and the package loader read)
 * and src/dl/films/<slug>.ts (the generated shadow made for Remotion's CLI bundle; no renderer reads it since Remotion's
 * removal, and src/dl/activeFilm.ts still names the active film through it). AGENTS.md
 * requires the two never be written independently, so every film write goes through writeFilm here.
 * Every write names the revision it started from. When the film on disk has moved on, the write is refused and the film
 * on disk stays; changeFilm then makes the same change again on the newer film, unless both touched the same place.
 * A film.json that exists but does not parse is an error (CorruptFilmError), never a silent read of the older shadow.
 * Inputs and outputs: slug, Film manifest and the revision it was based on -> writes film.json and src/dl/films shadow, or StaleFilmError; slug -> Film and its revision.
 * Used by: every writer of a film: backend/pipeline/run.ts, backend/designSpec/, backend/endCard/voice.ts, backend/mcp/server.ts, backend/allCheck/best.ts, backend/cli.ts, editor/vite.config.ts.
 *
 * Neither location is committed: videos/ (or AIDEOS_VIDEOS_DIR) holds the owner's personal videos
 * and src/dl/films/ plus src/dl/activeFilm.ts are generated, so a fresh clone starts with only
 * examples/. `ensureGenerated` rebuilds every generated file from whatever packages are on disk.
 */

import { carryCaptionPlacement } from "../../src/dl/captionPlacement";
import { prepareSoundtrack } from "../soundtrack";
import fs from "fs";
import path from "path";
import { isDeepStrictEqual } from "util";
import lockfile from "proper-lockfile";
import type { Film } from "../../src/dl/schema";
import { dropLegacyFilmBlocks, keepEffectRules, parseFilm } from "../../src/dl/schema";
import { withFootage } from "../../src/dl/footageWiring";
import { decideSave, filmRevision, revisionOfFilm } from "../filmRevision";
import { traceBus } from "../agentBridge/traceBus";
import { filmEditState, noteFilmWrite } from "../filmAcceptance/store";
import { filmDifferences } from "../filmAcceptance/machine";
import { getVideosDir, resolvePackageDir } from "../videoPackageLoader";
import { ROOT, FILMS_DIR, FILM_ID, filmFromModule, filmModule, ensureGenerated, setActiveFilm } from "./generatedFiles";

export { ROOT, FILMS_DIR, FILM_ID, ensureGenerated, setActiveFilm };

/** Where new packages are written: AIDEOS_VIDEOS_DIR, else <root>/videos (gitignored), as it was when this module loaded; `packageDir` follows the live value. */
export const VIDEOS_DIR = getVideosDir();

/** Turns arbitrary text into a film id: lowercase letters, digits and dashes only. */
export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "film"
  );
}

/** Absolute path of a package directory for a slug, where it is written (read live, so a process that moves AIDEOS_VIDEOS_DIR between runs writes where the studio and the design stage read). */
export function packageDir(slug: string): string {
  if (!FILM_ID.test(slug)) throw new Error(`invalid film id "${slug}": lowercase letters, digits and dashes only`);
  return path.join(getVideosDir(), slug);
}

/** A package's film.json exists but is not valid JSON. Readers refuse it rather than serve the older generated shadow. */
export class CorruptFilmError extends Error {
  readonly slug: string;
  readonly file: string;

  // Names the package and the file so the message tells the owner exactly what to repair.
  constructor(slug: string, file: string, cause: unknown) {
    super(`film.json for "${slug}" is not valid JSON (${file}): ${cause instanceof Error ? cause.message : String(cause)}. Fix or restore the file; Aideos will not fall back to the older generated shadow.`);
    this.name = "CorruptFilmError";
    this.slug = slug;
    this.file = file;
  }
}

/** A film as read from disk, with the revision of the bytes it came from (what a studio save must name). */
export interface StoredFilm {
  film: Film;
  rev: string;
  source: "package" | "shadow";
  /** The film.json as it is on disk, byte for byte; a shadow has none. */
  text?: string;
}

/** True when a package has a film, readable or not. */
export function hasFilm(slug: string): boolean {
  return fs.existsSync(path.join(resolvePackageDir(slug), "film.json"));
}

/**
 * Loads a film and its revision: the authoritative film.json when the package has one, else the generated shadow module.
 * Returns null when neither exists, and throws CorruptFilmError when film.json exists but does not parse.
 */
export function readStoredFilm(slug: string): StoredFilm | null {
  if (!FILM_ID.test(slug)) throw new Error(`invalid film id "${slug}": lowercase letters, digits and dashes only`);
  const pkgFilmPath = path.join(resolvePackageDir(slug), "film.json");
  let raw: string | null = null;
  try {
    raw = fs.readFileSync(pkgFilmPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (raw !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new CorruptFilmError(slug, pkgFilmPath, error);
    }
    return { film: dropLegacyFilmBlocks(parsed as Film), rev: filmRevision(raw), source: "package", text: raw };
  }
  const shadowPath = path.join(FILMS_DIR, `${slug}.ts`);
  let shadow: string;
  try {
    shadow = fs.readFileSync(shadowPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const film = filmFromModule(shadow);
  return { film, rev: revisionOfFilm(film), source: "shadow" };
}

/** Loads a film (see readStoredFilm): null when the package has none, CorruptFilmError when its film.json is broken. */
export function readFilm(slug: string): Film | null {
  return readStoredFilm(slug)?.film ?? null;
}

/** A write was based on a film that is no longer the one on disk. Nothing was written: the film on disk stays as it is. */
export class StaleFilmError extends Error {
  readonly code = "stale_revision";
  /** What both sides changed, when the writer knows it. */
  readonly both: string[];

  // Says in plain words what happened, that nothing was lost, and what to do.
  constructor(name: string, both: string[] = []) {
    super(
      (both.length > 0
        ? `"${name}" was changed by someone else while this edit was being made, and both changed the same thing: ${both.join(", ")}.`
        : `"${name}" was changed by someone else while this edit was being made.`) +
      " Nothing was written, so the other change is safe. Read the film again, and make this edit again if it is still wanted.",
    );
    this.name = "StaleFilmError";
    this.both = both;
  }
}

/** How a film write is attributed and guarded. */
export interface WriteFilmOptions {
  /** Revision of the film this write started from (StoredFilm.rev), or null when the package had no film. A film that has changed since is never overwritten. */
  baseRev: string | null;
  /** The owner's own save: caption placement locks are the owner's to change. */
  owner: boolean;
  /** An agent edit that may move a caption placement. */
  agentEdit?: boolean;
  /** Refuse to change a film.json the owner hand-edited since the last build. */
  protectHandEdits?: boolean;
  /** Runs on the validated film before either file is written (for side data such as the studio soundtrack); a throw refuses the write. */
  beforeWrite?: (validated: Film) => void;
}

/** How long a write waits for another process that is replacing the same film.json at this moment. */
const FILM_LOCK_WAIT_MS = 15_000;

// Runs one check and replace of a film.json while no other process can do the same.
function withFilmLock<T>(dir: string, body: () => T): T {
  const deadline = Date.now() + FILM_LOCK_WAIT_MS;
  let release: () => void;
  for (;;) {
    try {
      release = lockfile.lockSync(dir, { realpath: false, lockfilePath: path.join(dir, ".film.lock"), stale: 10_000, onCompromised: () => {} });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ELOCKED" || Date.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return body();
  } finally {
    release();
  }
}

/** Revision of a film.json as it is on disk now, or null when there is none. */
export function filmFileRevision(file: string): string | null {
  try {
    return filmRevision(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Replaces one film.json: refuses a write based on an older film, and swaps the whole file in by rename, so a reader or a
 * crash never meets half a film. This is the only place that writes one; writeFilm is the way in for a package's film.
 */
export function replaceFilmFile(
  file: string,
  contents: string,
  baseRev: string | null,
  { name = file, currentRev = () => filmFileRevision(file), beforeWrite }: { name?: string; currentRev?: () => string | null; beforeWrite?: () => void } = {},
): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  withFilmLock(dir, () => {
    if (decideSave(baseRev, currentRev()) === "stale") throw new StaleFilmError(name);
    beforeWrite?.();
    const temp = path.join(dir, `.film.${process.pid}.${Date.now().toString(36)}.tmp`);
    try {
      fs.writeFileSync(temp, contents, "utf8");
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  });
}

/** Puts a package's film.json back to an earlier copy, byte for byte, unless the film has changed since `baseRev`. */
export function restoreFilmFile(slug: string, contents: string, baseRev: string | null): void {
  replaceFilmFile(path.join(resolvePackageDir(slug), "film.json"), contents, baseRev, { name: slug });
}

/**
 * Persists a film to both authoritative locations at once.
 *
 * Writing only one of them is how the two drift, and a drifted pair renders a different film
 * than the editor previews. The film is validated before either write, so a malformed film
 * never lands on disk half-applied. A film that has changed since `baseRev` stays: StaleFilmError.
 */
export function writeFilm(slug: string, film: Film, options: WriteFilmOptions): Film {
  const current = readStoredFilm(slug);
  if (decideSave(options.baseRev, current?.rev ?? null) === "stale") throw new StaleFilmError(slug);
  const validated = parseFilm(keepEffectRules(prepareSoundtrack(parseFilm(carryCaptionPlacement(current?.film ?? null, film, options))), current?.film));
  if (options.protectHandEdits && isHandEdited(slug)) {
    if (!current || filmDifferences(parseFilm(keepEffectRules(current.film, current.film)), validated).length > 0) {
      throw new Error(`refusing to overwrite hand-edited film.json for ${slug}; move the fix into design/design.json or restore design/base-film.json before rebuilding`);
    }
  }
  const dir = packageDir(slug);
  const contents = JSON.stringify(validated, null, 2);
  replaceFilmFile(path.join(dir, "film.json"), contents, options.baseRev, {
    name: slug,
    currentRev: () => readStoredFilm(slug)?.rev ?? null,
    beforeWrite: () => options.beforeWrite?.(validated),
  });
  noteFilmWrite(dir, contents);
  announceFilm(slug, validated);
  return validated;
}

// Brings what follows film.json up to a film that was just written: its generated shadow and every open Studio.
function announceFilm(slug: string, film: Film): void {
  fs.mkdirSync(FILMS_DIR, { recursive: true });
  fs.writeFileSync(path.join(FILMS_DIR, `${slug}.ts`), filmModule(film), "utf8");
  traceBus.notifyFilmUpdated(slug, film);
}

/**
 * Takes a change back: the package's film.json becomes the earlier one again, byte for byte, unless the film has changed
 * since `baseRev`. A film that was edited by hand before the change is still known as that afterwards.
 */
export function undoFilm(slug: string, earlier: { text: string; handEdited: boolean }, baseRev: string): void {
  const film = parseFilm(dropLegacyFilmBlocks(JSON.parse(earlier.text) as Film));
  restoreFilmFile(slug, earlier.text, baseRev);
  if (!earlier.handEdited) noteFilmWrite(packageDir(slug), earlier.text);
  announceFilm(slug, film);
}

/** True when somebody edited the package's film.json by hand since a tool last wrote it. */
export function isHandEdited(slug: string): boolean {
  return filmEditState(resolvePackageDir(slug)) === "hand-edited";
}

/** Parts of a film a planned edit does not depend on; everything else is the timeline it was planned on. */
const OUTSIDE_THE_TIMELINE = new Set(["title", "accent", "theme", "endCard", "endCardVoice"]);

/** Names the parts in which two versions of a film differ: top-level fields, and shots by id. With `planned`, every part of the timeline is one part. */
export function changedParts(before: Film, after: Film, planned = false): string[] {
  // Compares what the file would hold: a key that is absent and one that is undefined are the same.
  const [a, b] = [before, after].map((film) => JSON.parse(JSON.stringify(film)) as Record<string, unknown> & { shots: Array<{ id: string }> });
  const parts = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => key !== "shots" && !isDeepStrictEqual(a[key], b[key]));
  const ids = (film: typeof a) => film.shots.map((shot) => shot.id);
  const shot = (film: typeof a, id: string) => film.shots.find((one) => one.id === id);
  if (!isDeepStrictEqual(ids(a), ids(b))) parts.push("the order of the shots");
  parts.push(...[...new Set([...ids(a), ...ids(b)])].filter((id) => !isDeepStrictEqual(shot(a, id), shot(b, id))).map((id) => `shot ${id}`));
  return planned ? [...new Set(parts.map((part) => (OUTSIDE_THE_TIMELINE.has(part) ? part : "the timeline")))] : parts;
}

/** How a change is made to a film that others may write too. */
export interface ChangeFilmOptions extends Omit<WriteFilmOptions, "baseRev"> {
  /** The film the change was planned on, when that was read before this call; the film on disk now when left out. */
  from?: StoredFilm;
  /** The change names times or clips it was planned on, so any other change to the timeline is a clash. */
  planned?: boolean;
  /** What the writer makes of a film it does not edit, when that is not the film itself; only a difference from this counts as the writer's change. */
  unedited?: (film: Film) => Film;
  /** Told which parts someone else changed, when the change is made again on top of them. */
  onOthersKept?: (parts: string[]) => void;
}

/** How often a change is made again on a newer film before the clash is reported. */
const CHANGE_ATTEMPTS = 3;

/**
 * Changes a film that others may write at the same time. The change is a function of the film, so when someone else saved
 * meanwhile it is made again on their film. It is refused with StaleFilmError when both touched the same part: the film on
 * disk always stays. A change that returns the film it was given writes nothing.
 */
export async function changeFilm(slug: string, change: (film: Film) => Film | Promise<Film>, options: ChangeFilmOptions): Promise<Film> {
  const { planned, unedited = (film) => film, onOthersKept, from: plannedOn, ...write } = options;
  let from = plannedOn ?? readStoredFilm(slug);
  if (!from) throw new Error(`no film found for "${slug}"`);
  const others = new Set<string>();
  for (let attempt = 1; ; attempt++) {
    const next = await change(from.film);
    if (next === from.film) return next;
    const mine = changedParts(unedited(from.film), next, planned);
    try {
      const both = mine.filter((part) => others.has(part));
      if (both.length > 0) throw new StaleFilmError(slug, both);
      const written = writeFilm(slug, next, { ...write, baseRev: from.rev });
      if (others.size > 0) onOthersKept?.([...others]);
      return written;
    } catch (error) {
      const now = error instanceof StaleFilmError && error.both.length === 0 ? readStoredFilm(slug) : null;
      if (!now) throw error;
      for (const part of changedParts(from.film, now.film, planned)) others.add(part);
      const both = mine.filter((part) => others.has(part));
      if (both.length > 0 || attempt === CHANGE_ATTEMPTS) throw new StaleFilmError(slug, both);
      from = now;
    }
  }
}

/** Reads the slug src/dl/activeFilm.ts currently points at, so a run can restore it. */
export function readActiveFilmSource(): string {
  ensureGenerated();
  return fs.readFileSync(path.join(ROOT, "src/dl/activeFilm.ts"), "utf8");
}

/** Restores a previously captured activeFilm.ts body verbatim. */
export function restoreActiveFilmSource(contents: string): void {
  fs.writeFileSync(path.join(ROOT, "src/dl/activeFilm.ts"), contents, "utf8");
}

/**
 * Wires a finished B-roll clip into a shot as a full-screen AnalogyInset and persists the film.
 *
 * The clip path is relative to public/, because that is what Remotion's staticFile() resolves
 * against in both the CLI render and the editor's Player. An existing inset on the shot is
 * updated in place rather than duplicated, so re-running the stage is idempotent (src/dl/footageWiring.ts).
 */
export function wireFootageIntoFilm(
  slug: string,
  shotId: string,
  staticPath: string,
  caption: string,
): Film {
  const stored = readStoredFilm(slug);
  if (!stored) throw new Error(`no film found for "${slug}"`);
  return writeFilm(slug, withFootage(stored.film, shotId, staticPath, caption), { owner: false, baseRev: stored.rev });
}
