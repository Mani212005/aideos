/**
 * File Description: What one piece of work changed in a film, so that it can be taken back alone, also when others changed the film meanwhile. Two copies decide it: the film as it would be without this work, and the film as this work left it last. Whatever somebody else changed in between goes into both. Taking it back keeps every change of others, and refuses when they changed the same thing. A cut they made is no clash: the artwork from before the work goes to the same words in the cut film.
 * Inputs and outputs: a film, a folder for the copies, and a call before and after every change of the work -> what the work changed in plain words, and the film without it, or the names of the things that stand in the way.
 * Used by: backend/team/teamRunner.ts, backend/filmWatch/workRecord.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Film } from "../../src/dl/schema";
import { withoutWork } from "../filmEdits";
import { readScriptText, writeScriptWithLog } from "../narrationLog";
import { isHandEdited, readStoredFilm, undoFilm } from "../pipeline/filmStore";
import { hasVoice } from "../spokenLine";
import { describeChange } from "../studioChat/changes";
import type { WorkChange } from "../team/types";
import { copyFilm, designStateIn, filmFolder, mirrorFile, putDesignBack, readCopy, readDesignState, updateCopy } from "./filmCopy";

type Design = Map<string, Buffer>;

/** The film, its design files and its script at one moment. */
interface FilmState {
  film: Film;
  rev: string;
  text: string;
  handEdited: boolean;
  design: Design;
}

/** The build's own report. It is written again by every build and says nothing the owner made. */
const REPORT = "design/status.json";
const SCRIPT = "script.md";
/** Stands in the way of taking a script back once the film speaks it. */
export const VOICED = "the voice already says the new words of the script";
const FILE_WORDS: Record<string, string> = {
  [SCRIPT]: "the script",
  "design/design.json": "the design",
  "design/look.json": "the look",
  "design/LOOK.md": "the look in words",
  "design/base-film.json": "the film the design starts from",
  "design/unedited-film.json": "the last build of the film",
};

/** What one piece of work changed in one film. */
export class WorkRecord {
  private readonly filmId: string;
  private readonly without: string;
  private readonly left: string;
  /** What others changed too while the work was going on. */
  private readonly blocked: Set<string>;

  // Plain fields rather than parameter properties: the editor build allows only erasable syntax.
  constructor(filmId: string, folder: string, known?: WorkChange) {
    this.filmId = filmId;
    this.without = path.join(folder, "without");
    this.left = path.join(folder, "left");
    this.blocked = new Set(known?.blocked);
  }

  /** Whether both copies are there and whole; a Studio that was killed may have left only half of one. */
  isWhole(): boolean {
    return readState(this.left) !== null && readState(this.without) !== null;
  }

  /** Before a change of the work: what others changed since its last one is not its own. */
  before(): void {
    const left = readState(this.left);
    if (!left) {
      copyAll(this.filmId, this.without);
      copyAll(this.filmId, this.left);
      return;
    }
    const now = stateNow(this.filmId);
    if (same(left, now)) return;
    const merged = withOthers(left, now, readState(this.without)!);
    if (merged.clashes.length > 0) for (const part of merged.clashes) this.blocked.add(part);
    else updateCopy(this.without, merged.state.text, merged.state.handEdited, merged.state.design);
  }

  /** After a change of the work. Returns everything it changed so far, or null when the film is as it would be without it. */
  after(): WorkChange | null {
    copyAll(this.filmId, this.left);
    const without = readState(this.without)!, now = readState(this.left)!;
    const change = withScript(describeChange(without.film, now.film, changedDrawings(without.design, now.design)), !equal(without.design.get(SCRIPT), now.design.get(SCRIPT)));
    return change && { ...change, ...(this.blocked.size > 0 ? { blocked: [...this.blocked] } : {}) };
  }

  /** Takes the work back and keeps what others changed. Returns what stands in the way; then nothing was changed. */
  undo(): string[] {
    if (this.blocked.size > 0) return [...this.blocked];
    const without = readState(this.without), left = readState(this.left);
    if (!without || !left) return ["the copy of the film from before this work, which is no longer kept"];
    const now = stateNow(this.filmId);
    const { clashes, state } = withOthers(left, now, without);
    // Work writes a script only while the film has no voice, so a voice that is there now was made for the new words.
    if (!equal(state.design.get(SCRIPT), now.design.get(SCRIPT)) && hasVoice(this.filmId)) clashes.push(VOICED);
    if (clashes.length > 0) return clashes;
    if (state.text !== now.text) undoFilm(this.filmId, state, now.rev);
    const script = state.design.get(SCRIPT), folder = filmFolder(this.filmId);
    if (!script) fs.rmSync(path.join(folder, SCRIPT), { force: true });
    else if (script.toString("utf8") !== readScriptText(folder)) writeScriptWithLog(folder, script.toString("utf8"));
    state.design.delete(SCRIPT);
    // Which picture is shown is written in the design, so the pictures go back only together with it.
    const design = "design/design.json";
    putDesignBack(this.filmId, state.design, equal(state.design.get(design), now.design.get(design)) ? null : this.without);
    return [];
  }
}

// The film and its design files as they are on disk now.
function stateNow(filmId: string): FilmState {
  const stored = readStoredFilm(filmId);
  if (!stored?.text) throw new Error(`There is no film "${filmId}".`);
  return { film: stored.film, rev: stored.rev, text: stored.text, handEdited: isHandEdited(filmId), design: withScriptOf(filmFolder(filmId), readDesignState(filmId)) };
}

// The film and its design files in a copy, or null when there is none.
function readState(folder: string): FilmState | null {
  const copy = readCopy(folder);
  return copy && { film: copy.film, rev: copy.rev, text: copy.text, handEdited: copy.handEdited, design: withScriptOf(folder, designStateIn(folder)) };
}

// Copies the film with its script, which the copies of the chat leave out.
function copyAll(filmId: string, folder: string): void {
  copyFilm(filmId, folder);
  mirrorFile(path.join(filmFolder(filmId), SCRIPT), path.join(folder, SCRIPT));
}

// Adds the script of a folder to its design files.
function withScriptOf(folder: string, design: Design): Design {
  const file = path.join(folder, SCRIPT);
  return fs.existsSync(file) ? design.set(SCRIPT, fs.readFileSync(file)) : design;
}

// Names the script in what was changed. It has no moment of its own in the film.
function withScript(change: WorkChange | null, changed: boolean): WorkChange | null {
  if (!changed) return change;
  return change ? { ...change, title: `${change.title}, the script` } : { title: "The script", fromSec: 0, toSec: 0 };
}

// Whether two files hold the same; a missing one is only equal to a missing one.
function equal(a: Buffer | undefined, b: Buffer | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.equals(b));
}

// Whether nobody changed anything between two states.
function same(a: FilmState, b: FilmState): boolean {
  return a.rev === b.rev && [...new Set([...a.design.keys(), ...b.design.keys()])].every((rel) => rel === REPORT || equal(a.design.get(rel), b.design.get(rel)));
}

// The names of the drawings that differ.
function changedDrawings(a: Design, b: Design): string[] {
  return [...new Set([...a.keys(), ...b.keys()])].filter((rel) => rel.startsWith("visuals/") && !equal(a.get(rel), b.get(rel))).map((rel) => path.basename(rel));
}

// Puts what others changed between `left` and `now` into the film without this work, and names what both changed.
function withOthers(left: FilmState, now: FilmState, without: FilmState): { state: FilmState; clashes: string[] } {
  const clashes: string[] = [];
  let state = without.rev === left.rev ? now : without;
  if (now.rev !== left.rev && without.rev !== left.rev) {
    const merged = withoutWork(left.film, now.film, without.film);
    clashes.push(...merged.clashes.map(({ part }) => part), ...keepCaptionPlaces(left.film, now.film, without.film, merged.film));
    state = { ...now, film: merged.film, text: JSON.stringify(merged.film, null, 2) };
  }
  const design: Design = new Map();
  for (const rel of new Set([...left.design.keys(), ...now.design.keys(), ...without.design.keys()])) {
    const [was, is, back] = [left.design.get(rel), now.design.get(rel), without.design.get(rel)];
    const file = equal(was, is) ? back : is;
    if (rel !== REPORT && !equal(was, is) && !equal(was, back) && !equal(is, back)) clashes.push(FILE_WORDS[rel] ?? `the drawing "${path.basename(rel, ".svg")}"`);
    if (file) design.set(rel, file);
  }
  return { state: { ...state, design }, clashes: [...new Set(clashes)] };
}

// A rebuild never moves a caption, so keepEdits leaves the places on disk. Here the work may have moved one: then it goes back, unless somebody moved it again.
function keepCaptionPlaces(left: Film, now: Film, without: Film, merged: Film): string[] {
  type Placed = { captionPlacement?: unknown };
  let clash = false;
  // Settles the caption place of the film or of one scene.
  const settle = (was: Placed | undefined, is: Placed | undefined, back: Placed | undefined, to: Placed): void => {
    if (!was || !is || !back || isDeepStrictEqual(was.captionPlacement, back.captionPlacement)) return;
    if (!isDeepStrictEqual(was.captionPlacement, is.captionPlacement)) clash = clash || !isDeepStrictEqual(is.captionPlacement, back.captionPlacement);
    else if (back.captionPlacement === undefined) delete to.captionPlacement;
    else to.captionPlacement = back.captionPlacement;
  };
  settle(left, now, without, merged);
  const shot = (film: Film, id: string) => film.shots.find((one) => one.id === id);
  for (const one of merged.shots) settle(shot(left, one.id), shot(now, one.id), shot(without, one.id), one);
  return clash ? ["the place of the captions"] : [];
}
