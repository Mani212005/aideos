/**
 * File Description: Reads video packages from film.json and writes them for the backend and Studio.
 * Every write names the revision it started from. When the film on disk has moved on, the write is refused and the film
 * on disk stays; changeFilm then makes the same change again on the newer film, unless both touched the same place.
 * Beside a designed film lies design/unedited-film.json: the film as AIDeos would have it if nobody had edited it. A
 * rebuild and a pipeline rerun make the film anew and go through remakeFilm, which puts the edits back in by comparing with it.
 * A film.json that exists but does not parse is an error (CorruptFilmError).
 * Inputs and outputs: slug, Film manifest and the revision it was based on -> writes film.json, or StaleFilmError; slug -> Film and its revision.
 * Used by: every writer of a film: backend/pipeline/run.ts, backend/designSpec/, backend/endCard/voice.ts, backend/mcp/server.ts, backend/allCheck/best.ts, backend/cli.ts, backend/server/studioFilms.ts, backend/server/routes/export.ts, backend/server/studioVoice.ts, backend/server/routes/scripts.ts, backend/server/routes/voiceover.ts, backend/server/routes/design.ts, backend/server/routes/projects.ts.
 *
 * Personal packages live in videos/ (or AIDEOS_VIDEOS_DIR), with examples/ as a read-only fallback.
 */

import { withVoiceAgain } from "../../src/dl/productionControls";
import { environment } from "../env";
import { carryCaptionPlacement } from "../../src/dl/captionPlacement";
import { prepareSoundtrack } from "../soundtrack";
import fs from "fs";
import path from "path";
import { isDeepStrictEqual } from "util";
import lockfile from "proper-lockfile";
import type { Film } from "../../src/dl/schema";
import { dropLegacyFilmBlocks, keepEffectRules, parseFilm } from "../../src/dl/schema";
import { withFootage } from "../../src/dl/footageWiring";
import { decideSave, filmRevision } from "../filmRevision";
import { traceBus } from "../agentBridge/traceBus";
import { filmEditState, noteFilmWrite } from "../filmAcceptance/store";
import { filmDifferences } from "../filmAcceptance/machine";
import { withoutBeatTiming } from "../beatTiming/record";
import { followVoiceVersion } from "../voiceVersions";
import { asDesigned, EditClashError, guessUnedited, keepEdits, replacedByDesign, uneditedAfterOwnWork, uneditedAfterScript, withoutGenerated, withUncutArtwork, type KeptEdits, type WrittenDesign } from "../filmEdits";
import { getVideosDir, listVideoPackages, resolvePackageDir } from "../videoPackageLoader";
import { SAFE_ID as FILM_ID } from "../studioRequest";
import { sleepSync } from "../proc";
import { writeFileAtomic, writeJsonAtomic } from "../fsAtomic";
import { newFilmWriteProblems } from "./filmWriteRules";
import { slugify as slugifyText } from "../scriptIntake";

export { REPO_ROOT as ROOT } from "../paths";
export { FILM_ID };

/** Where new packages are written: AIDEOS_VIDEOS_DIR, else <root>/videos (gitignored), as it was when this module loaded; `packageDir` follows the live value. */
export const VIDEOS_DIR = getVideosDir();

/** Turns arbitrary text into a film id: lowercase letters, digits and dashes only. */
export function slugify(text: string): string {
  return slugifyText(text).slice(0, 48) || "film";
}

/** Absolute path of a package directory for a slug, where it is written (read live, so a process that moves AIDEOS_VIDEOS_DIR between runs writes where the studio and the design stage read). */
export function packageDir(slug: string): string {
  if (!FILM_ID.test(slug)) throw new Error(`invalid film id "${slug}": lowercase letters, digits and dashes only`);
  return path.join(getVideosDir(), slug);
}

/** A package's film.json exists but is not valid JSON. */
export class CorruptFilmError extends Error {
  readonly slug: string;
  readonly file: string;

  // Names the package and the file so the message tells the owner exactly what to repair.
  constructor(slug: string, file: string, cause: unknown) {
    super(`film.json for "${slug}" is not valid JSON (${file}): ${cause instanceof Error ? cause.message : String(cause)}. Fix or restore the file.`);
    this.name = "CorruptFilmError";
    this.slug = slug;
    this.file = file;
  }
}

/** A film as read from disk, with the revision of the bytes it came from (what a studio save must name). */
export interface StoredFilm {
  film: Film;
  rev: string;
  source: "package";
  /** The film.json as it is on disk, byte for byte. */
  text: string;
}

/** True when a package has a film, readable or not. */
export function hasFilm(slug: string): boolean {
  return fs.existsSync(path.join(resolvePackageDir(slug), "film.json"));
}

/** True when a file name ends in film.json: a package's film, or its reel film or a copy beside its design. The Studio's film watcher reacts to these. */
export function isFilmFileName(fileName: string): boolean {
  return fileName.endsWith("film.json");
}

/** Where the long film of a package is, in the package folder given. */
export function packageFilmFilePath(pkgDir: string): string {
  return path.join(pkgDir, "film.json");
}

/** Where the reel film of a package is, in the package folder given (the long film's own folder, in videos/ or examples/). */
export function reelFilmFilePath(packageDir: string): string {
  return path.join(packageDir, "reel/film.json");
}

/** Where a package's film is written in the videos folder, whether it exists or not. Unlike filmFilePath it never falls back to examples/. */
export function writtenFilmFilePath(slug: string): string {
  return path.join(packageDir(slug), "film.json");
}

/** Reads the package manifest and its exact revision, returning null only for a missing film. */
export function readStoredFilm(slug: string): StoredFilm | null {
  if (!FILM_ID.test(slug)) throw new Error(`invalid film id "${slug}": lowercase letters, digits and dashes only`);
  const file = filmFilePath(slug);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let film: Film;
  try {
    film = JSON.parse(text) as Film;
  } catch (error) {
    throw new CorruptFilmError(slug, file, error);
  }
  return { film: dropLegacyFilmBlocks(film), rev: filmRevision(text), source: "package", text };
}

/** Loads a film (see readStoredFilm): null when the package has none, CorruptFilmError when its film.json is broken. */
export function readFilm(slug: string): Film | null {
  return readStoredFilm(slug)?.film ?? null;
}

/** Reads only the title string from a package directory's film.json, returning null when missing or unreadable. */
export function readFilmTitleInDir(dir: string): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, "film.json"), "utf8")) as { title?: unknown };
    return typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title.trim() : null;
  } catch {
    return null;
  }
}

export { readFilm as readPackageFilm, readStoredFilm as readPackageRevision };

/** A write was based on a film that is no longer the one on disk. Nothing was written: the film on disk stays as it is. */
export class StaleFilmError extends Error {
  readonly code = "stale_revision";
  /** What both sides changed, when the writer knows it. */
  readonly both: string[];

  // Says in plain words what happened, that nothing was lost, and what to do.
  constructor(name: string, reason: string[] | "missing" = []) {
    const both = reason === "missing" ? [] : reason;
    super(reason === "missing"
      ? `film.json for "${name}" is missing. Nothing was written. If the file or its folder moved, put it back or reopen the film in its new location.`
      : (both.length > 0
        ? `"${name}" was changed by someone else while this edit was being made, and both changed the same thing: ${both.join(", ")}.`
        : `"${name}" was changed by someone else while this edit was being made.`) +
      " Nothing was written, so the other change is safe. Read the film again, and make this edit again if it is still wanted.",
    );
    this.name = "StaleFilmError";
    this.both = both;
  }
}

// A missing revision after a read means the file disappeared, not that somebody edited it.
function checkRevision(name: string, base: string | null, current: string | null): void {
  if (decideSave(base, current) === "stale") throw new StaleFilmError(name, current === null ? "missing" : []);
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
  /** AIDeos made this change itself (a design, music, assembled footage), so the next rebuild may replace it. Any other write is an edit, and every rebuild keeps it. */
  generated?: boolean;
  /** The newly made film before any edit went into it, for a write that replaces the whole film. */
  uneditedFilm?: Film;
  /** The film its design starts from, when this write moves that one along too. */
  baseFilm?: Film;
  /** Runs on the validated film before either file is written (for side data such as the studio soundtrack); a throw refuses the write. */
  beforeWrite?: (validated: Film) => void;
  /** Publish staged companions under the revision lock. Return a rollback for a failed manifest rename. */
  publishCompanions?: () => () => void;
}

/** How long a write waits for another process that is replacing the same film.json at this moment. */
const FILM_LOCK_WAIT_MS = 15_000;

/** Runs one check and replace of a file in a film's folder while no other process can do the same. */
export function withFilmLock<T>(dir: string, body: () => T): T {
  const deadline = Date.now() + FILM_LOCK_WAIT_MS;
  let release: () => void;
  for (;;) {
    try {
      release = lockfile.lockSync(dir, { realpath: false, lockfilePath: path.join(dir, ".film.lock"), stale: 10_000, onCompromised: () => {} });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ELOCKED" || Date.now() > deadline) throw error;
      sleepSync(20);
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
  { name = file, currentRev = () => filmFileRevision(file), beforeWrite, publishCompanions, afterWrite }: { name?: string; currentRev?: () => string | null; beforeWrite?: () => void; publishCompanions?: WriteFilmOptions["publishCompanions"]; afterWrite?: () => void } = {},
): void {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) checkRevision(name, baseRev, currentRev());
  fs.mkdirSync(dir, { recursive: true });
  withFilmLock(dir, () => {
    checkRevision(name, baseRev, currentRev());
    beforeWrite?.();
    const temp = path.join(dir, `.film.${process.pid}.${Date.now().toString(36)}.tmp`);
    try {
      fs.writeFileSync(temp, contents, "utf8");
      const restore = publishCompanions?.();
      try {
        fs.renameSync(temp, file);
      } catch (error) {
        restore?.();
        throw error;
      }
    } finally {
      fs.rmSync(temp, { force: true });
    }
    // Still inside the lock: what lies beside the film must name this film and not the one another writer replaces it with.
    afterWrite?.();
  });
}

/** The film as it is stored: checked, with its narration measured for the mixer, and its effects playing as in the film it was made from. */
export function asStored(film: Film, madeFrom: Film | undefined): Film {
  return parseFilm(keepEffectRules(prepareSoundtrack(parseFilm(film)), madeFrom));
}

// Names the record of the film without edits.
const uneditedFilmPath = (slug: string) => path.join(resolvePackageDir(slug), "design/unedited-film.json");

/** Reads the film as AIDeos would have it without anybody's edits, or null when that was never recorded. */
export function readUneditedFilm(slug: string): Film | null {
  try {
    const film = JSON.parse(fs.readFileSync(uneditedFilmPath(slug), "utf8")) as Film;
    return film.id === slug ? film : null;
  } catch {
    // Without a readable record the edits are worked out from the film the design started from (guessUnedited).
    return null;
  }
}

// Brings the record of the film without edits up to date after a write: a remade film replaces it, a part AIDeos made goes into it, and an edit leaves it alone.
function recordUnedited(slug: string, before: Film | null, written: Film, { generated, uneditedFilm }: WriteFilmOptions): void {
  const known = uneditedFilm || !generated ? null : readUneditedFilm(slug);
  const next = uneditedFilm ? asStored(uneditedFilm, written) : known && before ? uneditedAfterOwnWork(known, before, written) : null;
  if (next) writeJsonAtomic(uneditedFilmPath(slug), next);
}

/** Where a package's film.json is read, to report it or to hash its bytes. */
export function filmFilePath(slug: string): string {
  return path.join(resolvePackageDir(slug), "film.json");
}

/** Human-readable relative label for a package's film.json in diagnostics. */
export function filmDisplayPath(slug: string): string {
  return `videos/${slug}/film.json`;
}

/** Copies a package's film.json byte for byte, as the film a design starts from. */
export function copyFilmFile(slug: string, to: string): void {
  fs.copyFileSync(filmFilePath(slug), to);
}

/** Puts a package's film.json back to an earlier copy, byte for byte, unless the film has changed since `baseRev`. */
export function restoreFilmFile(slug: string, contents: string, baseRev: string | null): void {
  replaceFilmFile(filmFilePath(slug), contents, baseRev, { name: slug });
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
  checkRevision(slug, options.baseRev, current?.rev ?? null);
  // Undo in the Studio saves an earlier film: its own narration comes back with it, before the film is measured against it.
  const takeVoiceBack = options.owner && current ? followVoiceVersion(packageDir(slug), current.film, film) : null;
  try {
    return writeChecked(slug, film, options, current);
  } catch (error) {
    takeVoiceBack?.();
    throw error;
  }
}

// Validates and writes a film that is based on the one on disk.
function writeChecked(slug: string, film: Film, options: WriteFilmOptions, current: StoredFilm | null): Film {
  const validated = asStored(withVoiceAgain(carryCaptionPlacement(current?.film ?? null, film, options)), current?.film);
  const problems = newFilmWriteProblems(validated, current?.film ?? null);
  if (problems.length > 0) {
    throw new Error(`Cannot save film: ${problems.join("; ")}`);
  }
  if (options.protectHandEdits && isHandEdited(slug)) {
    if (!current || filmDifferences(parseFilm(keepEffectRules(current.film, current.film)), validated).length > 0) {
      throw new Error(`refusing to overwrite hand-edited film.json for ${slug}; move the fix into design/design.json or restore design/base-film.json before rebuilding`);
    }
  }
  const dir = packageDir(slug);
  const contents = JSON.stringify(validated, null, 2);
  replaceFilmFile(path.join(dir, "film.json"), contents, options.baseRev, {
    name: slug,
    currentRev: () => filmFileRevision(filmFilePath(slug)),
    beforeWrite: () => options.beforeWrite?.(validated),
    publishCompanions: options.publishCompanions,
    afterWrite: () => {
      noteFilmWrite(dir, contents);
      recordUnedited(slug, current?.film ?? null, validated, options);
      if (options.baseFilm) writeJsonAtomic(path.join(dir, "design/base-film.json"), options.baseFilm);
    },
  });
  traceBus.notifyFilmUpdated(slug, validated);
  return validated;
}

/**
 * Takes a change back: the package's film.json becomes the earlier one again, byte for byte, unless the film has changed
 * since `baseRev`. A film that was edited by hand before the change is still known as that afterwards.
 */
export function undoFilm(slug: string, earlier: { text: string; handEdited: boolean }, baseRev: string): void {
  const film = parseFilm(dropLegacyFilmBlocks(JSON.parse(earlier.text) as Film)), now = readStoredFilm(slug);
  const takeVoiceBack = now?.rev === baseRev ? followVoiceVersion(packageDir(slug), now.film, film) : null;
  try {
    restoreFilmFile(slug, earlier.text, baseRev);
  } catch (error) {
    takeVoiceBack?.();
    throw error;
  }
  if (!earlier.handEdited) noteFilmWrite(packageDir(slug), earlier.text);
  traceBus.notifyFilmUpdated(slug, film);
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

/** Reads the film a package's design started from, or null when it has none. */
export function readBaseFilm(slug: string): Film | null {
  try {
    return parseFilm(dropLegacyFilmBlocks(JSON.parse(fs.readFileSync(path.join(resolvePackageDir(slug), "design/base-film.json"), "utf8"))));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Copy of the film as it was before the first rebuild that could not tell a design's work from an edit to it. */
export const BEFORE_REBUILD = "design/before-rebuild.json";

/** A newly made film with the edits of the film on disk in it, and what the comparison was based on. */
export interface RemadeFilm extends KeptEdits {
  /** The film on disk without what AIDeos works out again (its music, cuts on the beat). */
  current: Film;
  /** The film the edits were found against. */
  unedited: Film;
  /** True when the film was made before AIDeos recorded it without edits, so a design's own work and an edit to it look the same. */
  guessed: boolean;
  /** For such a film: what the design replaces. When a design still follows, what differs from the design file as it is now. */
  replaced: string[];
}

// Names what the design replaces in a film that has no record of its edits.
function replacedIn(slug: string, now: Film, made: Film, undesigned: boolean): string[] {
  if (!undesigned) return replacedByDesign(now, made);
  const base = readBaseFilm(slug);
  try {
    return base ? replacedByDesign(now, asDesigned(now, base, JSON.parse(fs.readFileSync(path.join(resolvePackageDir(slug), "design/design.json"), "utf8")) as WrittenDesign)) : [];
  } catch {
    // Without a readable design file there is nothing to compare with; the copy of the film is kept all the same.
    return [];
  }
}

/**
 * Puts the edits made to the film on disk into a film AIDeos made anew. `undesigned`: the new film comes from the script
 * alone and a design follows. `sameInputs`: it was made from exactly what the last one was made from, so any difference is an edit. `replace`: the parts whose new version was chosen over the edit.
 */
export function withEdits(slug: string, current: Film, remade: Film, { undesigned = false, sameInputs = false, replace }: { undesigned?: boolean; sameInputs?: boolean; replace?: ReadonlySet<string> } = {}): RemadeFilm {
  // Music and effects AIDeos chose itself, and cuts it moved to the beat, are worked out again for the new film.
  const { film: owners, uncut } = withUncutArtwork(current), now = withoutGenerated(withoutBeatTiming(owners));
  const next = asStored(remade, current), recorded = readUneditedFilm(slug), base = recorded ? null : readBaseFilm(slug);
  // Putting the first film back by hand is how somebody starts over on purpose.
  const startOver = isDeepStrictEqual(now, readBaseFilm(slug));
  const unedited = startOver ? now : withoutGenerated(recorded ?? guessUnedited(now, base, next, sameInputs));
  const guessed = !recorded && !startOver && Boolean(now.design), made = keepEdits(unedited, now, next, { undesigned, followCut: true, uncut, replace });
  return { ...made, current: now, unedited, guessed, replaced: guessed ? replacedIn(slug, now, { ...made.film, scene: made.film.artworkBeforeCut?.scene ?? made.film.scene }, undesigned) : [] };
}

/**
 * Writes a film made anew from the script over the film on disk and keeps every edit made to that one, also an edit saved
 * while the new film was being made. Refused with EditClashError when the script now changes the same thing.
 */
export function remakeFilm(slug: string, compiled: Film): RemadeFilm {
  for (let attempt = 1; ; attempt++) {
    const stored = readStoredFilm(slug);
    const edited = stored?.film ?? null;
    const made = edited ? withEdits(slug, edited, compiled, { undesigned: true }) : { film: compiled, current: compiled, unedited: compiled, kept: [], clashes: [], guessed: false, replaced: [] };
    if (made.clashes.length > 0) {
      throw new EditClashError(slug, made.clashes, "Put the version you want into the script or the settings of this run, or undo the edit in the Studio, and run it again.");
    }
    const uneditedFilm = edited ? uneditedAfterScript(made.unedited, made.current, compiled) : compiled;
    if (made.guessed) copyFilmFile(slug, path.join(resolvePackageDir(slug), BEFORE_REBUILD));
    try {
      return { ...made, film: writeFilm(slug, made.film, { owner: false, protectHandEdits: true, baseRev: stored?.rev ?? null, uneditedFilm }) };
    } catch (error) {
      if (!(error instanceof StaleFilmError) || attempt === CHANGE_ATTEMPTS || !hasFilm(slug)) throw error;
    }
  }
}

// An unscoped command cannot overwrite a Studio selection, even when both use the default folder.
function selectionFile(): string {
  return path.join(getVideosDir(), environment.AIDEOS_VIDEOS_DIR ? ".active-film" : ".active-film-local");
}

/** Captures only an explicit selection. A default chosen while reading must never become a write. */
export function readActiveFilmSource(): string {
  try {
    const id = fs.readFileSync(selectionFile(), "utf8").trim();
    return FILM_ID.test(id) ? id : "";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

/** Saves only the id. The film itself always comes from its package. */
export function setActiveFilm(slug: string): void {
  if (!FILM_ID.test(slug)) throw new Error(`invalid film id "${slug}"`);
  writeFileAtomic(selectionFile(), slug + "\n");
}

/** Restores a selection, including the absence of one. */
export function restoreActiveFilmSource(id: string): void {
  if (id) setActiveFilm(id);
  else fs.rmSync(selectionFile(), { force: true });
}

// Skip broken packages when choosing a default, as the old package scanner did.
function selectable(slug: string): boolean {
  if (!FILM_ID.test(slug)) return false;
  try {
    return readFilm(slug)?.id === slug;
  } catch (error) {
    if (error instanceof CorruptFilmError) return false;
    throw error;
  }
}

/** Resolves the selection, then the first personal film, then the first example. */
export function readActiveFilmId(): string | null {
  const selected = readActiveFilmSource();
  if (selected && selectable(selected)) return selected;
  let example: string | null = null;
  for (const slug of listVideoPackages()) {
    if (!selectable(slug)) continue;
    if (resolvePackageDir(slug) === packageDir(slug)) return slug;
    example ??= slug;
  }
  return example;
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
  // A clip somebody pinned is that person's choice, so this counts as an edit and a rebuild keeps it.
  return writeFilm(slug, withFootage(stored.film, shotId, staticPath, caption), { owner: false, baseRev: stored.rev });
}
