/**
 * File Description: A copy of a film as it was before an agent worked on it: film.json, its design with the build records, its drawings and its generated pictures. Undo puts such a copy back, and a design file an agent left half done goes back by itself. The film is only written through the guarded film store.
 * Inputs and outputs: a film id and a folder -> the copy in that folder, what it holds, and the film put back.
 * Used by: backend/filmWatch/agentWrites.ts, backend/filmWatch/workRecord.ts, backend/studioChat/chat.ts, backend/studioChat/store.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { dropLegacyFilmBlocks, type Film } from "../../src/dl/schema";
import { filmRevision } from "../filmRevision";
import { writeJsonAtomic } from "../fsAtomic";
import { putPicturesBack } from "../pictures/cache";
import { showPinnedTakes } from "../pictures/cli";
import { isHandEdited, packageDir, readStoredFilm, undoFilm } from "../pipeline/filmStore";
import { buildSvgSources } from "../scene/buildSvgSources";
import { resolvePackageDir } from "../videoPackageLoader";

/** Everything a change can touch besides film.json: the design with its build records, the drawings and the generated pictures. A copy names the parts it holds, and Undo leaves every other part alone. */
const DESIGN_FILES = ["design/design.json", "design/look.json", "design/LOOK.md", "design/base-film.json", "design/unedited-film.json", "design/status.json"];
const DRAWINGS = "visuals/*.svg", GENERATED = "visuals/generated";
const COPIED = [...DESIGN_FILES, DRAWINGS, GENERATED];
/** What a copy holds that was made before copies said so. */
const COPIED_BEFORE = ["design/design.json", "design/look.json", "design/base-film.json", DRAWINGS];

/** The package folder of a film the owner can change; example films have none. */
export function filmFolder(filmId: string): string {
  const dir = packageDir(filmId);
  if (resolvePackageDir(filmId) !== dir) throw new Error("This is an example film. Start a film of your own to change it.");
  return dir;
}

// The files of a folder with one ending, or none when it does not exist.
function filesIn(dir: string, ending: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith(ending)) : [];
}

// Copies a file, as a clone that takes no room where the file system can do that.
function copyFileClone(from: string, to: string): void {
  try {
    fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE);
  } catch {
    fs.copyFileSync(from, to);
  }
}

/** Replaces one file by a copy, atomically, or removes it when the copy has none. */
export function mirrorFile(from: string, to: string): void {
  if (!fs.existsSync(from)) return fs.rmSync(to, { force: true });
  if (fs.existsSync(to) && fs.readFileSync(from).equals(fs.readFileSync(to))) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const temp = `${to}.${process.pid}.tmp`;
  copyFileClone(from, temp);
  fs.renameSync(temp, to);
}

// Makes the design files and drawings of one folder equal to those of another, as far as `parts` names them.
function mirrorDesign(from: string, to: string, parts: readonly string[]): void {
  for (const rel of DESIGN_FILES) if (parts.includes(rel)) mirrorFile(path.join(from, rel), path.join(to, rel));
  if (!parts.includes(DRAWINGS)) return;
  const [source, target] = [path.join(from, "visuals"), path.join(to, "visuals")];
  for (const name of new Set([...filesIn(source, ".svg"), ...filesIn(target, ".svg")])) mirrorFile(path.join(source, name), path.join(target, name));
}

/** Reads every design file and SVG drawing of a film into memory for per-step rollback checks (generated pictures stay as unused takes on failure). */
export function readDesignState(filmId: string): Map<string, Buffer> {
  return designStateIn(filmFolder(filmId));
}

/** Reads every design file and SVG drawing of a film's folder or of a copy of one. */
export function designStateIn(pkg: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const rel of DESIGN_FILES) {
    const full = path.join(pkg, rel);
    if (fs.existsSync(full)) out.set(rel, fs.readFileSync(full));
  }
  for (const name of filesIn(path.join(pkg, "visuals"), ".svg")) {
    const rel = path.join("visuals", name);
    out.set(rel, fs.readFileSync(path.join(pkg, rel)));
  }
  return out;
}

/** Restores only the design/drawing files that this run wrote (matching `written` bytes) so concurrent owner edits and earlier good steps stay untouched. */
export function restoreAgentDesignWrites(
  filmId: string,
  baseline: Map<string, Buffer>,
  written: Map<string, Buffer | null>,
): void {
  const pkg = filmFolder(filmId);
  for (const [rel, agentBytes] of written.entries()) {
    const full = path.join(pkg, rel);
    const nowExists = fs.existsSync(full);
    const nowBytes = nowExists ? fs.readFileSync(full) : null;
    // Never overwrite a newer owner edit made after the agent's own write.
    const stillAgentVersion = agentBytes === null ? nowBytes === null : nowBytes !== null && nowBytes.equals(agentBytes);
    if (!stillAgentVersion) continue;
    const prev = baseline.get(rel);
    if (!prev) {
      fs.rmSync(full, { force: true });
    } else {
      writeWhole(full, prev);
    }
  }
}

// Writes one file in one step, so nobody reads half of it.
function writeWhole(file: string, contents: Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, contents);
  fs.renameSync(temp, file);
}

// Makes the design files and drawings of a folder exactly these; files that are the same already are left alone.
function writeDesignState(folder: string, design: Map<string, Buffer>): void {
  const now = designStateIn(folder);
  for (const rel of now.keys()) if (!design.has(rel)) fs.rmSync(path.join(folder, rel), { force: true });
  for (const [rel, contents] of design) if (!now.get(rel)?.equals(contents)) writeWhole(path.join(folder, rel), contents);
}

/** The film and the drawings as they were before the agent worked. */
export interface Snapshot {
  film: Film;
  rev: string;
  /** film.json byte for byte. */
  text: string;
  handEdited: boolean;
  /** The parts of the package this copy holds. */
  parts: readonly string[];
  dir: string;
}

/** Copies the film and its design files as they are now, into a folder of the caller. */
export function copyFilm(filmId: string, dir: string): void {
  const stored = readStoredFilm(filmId);
  if (!stored?.text) throw new Error(`There is no film "${filmId}".`);
  fs.rmSync(dir, { recursive: true, force: true });
  mirrorDesign(filmFolder(filmId), dir, COPIED);
  const pictures = path.join(filmFolder(filmId), GENERATED);
  for (const name of [".png", ".json"].flatMap((ending) => filesIn(pictures, ending))) mirrorFile(path.join(pictures, name), path.join(dir, GENERATED, name));
  writeJsonAtomic(path.join(dir, "before.json"), { text: stored.text, handEdited: isHandEdited(filmId), parts: COPIED });
}

/** Brings a copy up to date with changes that shall not be taken back with it; its pictures stay as they are. */
export function updateCopy(dir: string, text: string, handEdited: boolean, design: Map<string, Buffer>): void {
  writeDesignState(dir, design);
  writeJsonAtomic(path.join(dir, "before.json"), { text, handEdited, parts: COPIED });
}

/** Puts these design files and drawings into a film, with the pictures of a copy when it is given. */
export function putDesignBack(filmId: string, design: Map<string, Buffer>, copy: string | null): void {
  const pkg = filmFolder(filmId);
  writeDesignState(pkg, design);
  if (copy) putPicturesBack(path.join(copy, GENERATED), pkg);
  showPinnedTakes(filmId);
  buildSvgSources();
}

/** The copy in a folder, or null when it is gone. */
export function readCopy(dir: string): Snapshot | null {
  try {
    const { text, handEdited, parts = COPIED_BEFORE } = JSON.parse(fs.readFileSync(path.join(dir, "before.json"), "utf8")) as { text: string; handEdited: boolean; parts?: string[] };
    return { film: dropLegacyFilmBlocks(JSON.parse(text) as Film), rev: filmRevision(text), text, handEdited, parts, dir };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

// Puts the design files, drawings and pictures of a copy back. No picture is ever deleted: one that was made since stays as an unused take.
function restoreDesign(filmId: string, snapshot: Snapshot): void {
  const pkg = filmFolder(filmId);
  mirrorDesign(snapshot.dir, pkg, snapshot.parts);
  if (snapshot.parts.includes(GENERATED)) putPicturesBack(path.join(snapshot.dir, GENERATED), pkg);
  showPinnedTakes(filmId);
}

/** Puts a film back to a copy of it. A film with other spoken words takes its narration back with it. Whoever calls this has made sure that the film at `nowRev` holds nothing that would be lost. */
export function putFilmBack(filmId: string, before: Snapshot, nowRev: string): void {
  if (nowRev !== before.rev) undoFilm(filmId, before, nowRev);
  restoreDesign(filmId, before);
  buildSvgSources();
}

/** The drawings of a film as they are now, by name. */
export function readDrawings(filmId: string): Map<string, string> {
  const dir = path.join(filmFolder(filmId), "visuals");
  return new Map(filesIn(dir, ".svg").map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")]));
}

/** The names of the drawings that differ between a snapshot and the film's package now. */
export function changedDrawings(filmId: string, snapshot: Snapshot): string[] {
  const [before, now] = [path.join(snapshot.dir, "visuals"), path.join(filmFolder(filmId), "visuals")];
  const read = (dir: string, name: string) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), "utf8") : null);
  return [...new Set([...filesIn(before, ".svg"), ...filesIn(now, ".svg")])].filter((name) => read(before, name) !== read(now, name));
}
