/**
 * File Description: Keeps the narration of a film together with the film. When a line is spoken again, the narration before it and after it are kept under the voice version their films name. A film that goes back to an earlier version (Undo in the chat or with the arrow of the Studio) takes the narration of that version with it, so the picture never plays to another voice than its own.
 * Inputs and outputs: a package folder and the film's voice version -> copies in voiceover_versions/, and the narration files, the script line and the films beside the design put back from them.
 * Used by: backend/spokenLine.ts, backend/filmRetime.ts, backend/pipeline/filmStore.ts, backend/studioChat/chat.ts, backend/server/routes/voiceover.ts (api/generate-voiceover).
 */

import fs from "node:fs";
import path from "node:path";
import type { Film } from "../src/dl/schema";
import { stripSpokenMarkup } from "../src/dl/spokenMarkup";
import { followWords } from "./designSpec/followWords";
import { writeJsonAtomic } from "./fsAtomic";
import { narrationLogPath, readScriptText, writeScriptWithLog } from "./narrationLog";
import { changeScriptLine, scriptLines } from "./storyScript";

/** What belongs to one narration besides the script, of which only the changed line goes back. */
const FILES = ["voiceover.wav", "voiceover_words.json", "captions.vtt", "narration.json", "design/base-film.json", "design/unedited-film.json"];
/** The design, whose cues name the spoken words. A narration kept before AIDeos kept them with it has none, and then the ones of today stay. */
const CUED = ["design/design.json", "design/look.json"];
const SCRIPT = "script.md";
/** How many narrations are kept; the oldest go first. */
const KEPT = 12;

const versionsDir = (pkgDir: string): string => path.join(pkgDir, "voiceover_versions");
// A film whose voice was never changed names no version.
const dirOf = (pkgDir: string, film: Film): string => path.join(versionsDir(pkgDir), encodeURIComponent(film.voiceover?.version ?? "first"));

// Replaces one file by a copy, or removes it when there is none. On a disk that can, the copy shares the bytes and takes no room.
function copyFile(from: string, to: string): void {
  if (!fs.existsSync(from)) return fs.rmSync(to, { force: true });
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const temp = `${to}.${process.pid}.tmp`;
  fs.copyFileSync(from, temp, fs.constants.COPYFILE_FICLONE);
  fs.renameSync(temp, to);
}

/** The script line of one change, as it was and as it is. */
interface LineChange {
  before: string;
  after: string;
}

// Changes lines of a script; one that is not there any more is left alone.
function withLines(script: string, changes: readonly LineChange[]): string {
  return changes.reduce((now, { before, after }) => {
    const at = scriptLines(now).indexOf(before);
    return at < 0 ? now : changeScriptLine(now, at, after) ?? now;
  }, script);
}

// The script a kept version speaks, or null when that version was never kept.
function scriptOf(pkgDir: string, film: Film): string | null {
  const file = path.join(dirOf(pkgDir, film), SCRIPT);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

/** Keeps the narration a package has now as the one of this film, with the script it speaks. A version that was kept before keeps its script: the one of today may hold lines nobody spoke yet. */
export function keepVoiceVersion(pkgDir: string, film: Film, script = readScriptText(pkgDir)): void {
  const dir = dirOf(pkgDir, film), [spoken, kept] = [pkgDir, dir].map((at) => path.join(at, "voiceover_words.json"));
  const known = fs.existsSync(path.join(dir, SCRIPT)) && fs.existsSync(spoken) && fs.existsSync(kept) && fs.readFileSync(spoken).equals(fs.readFileSync(kept));
  for (const name of [...FILES, ...CUED]) copyFile(path.join(pkgDir, name), path.join(dir, name));
  if (!known) fs.writeFileSync(path.join(dir, SCRIPT), script, "utf8");
  fs.utimesSync(dir, new Date(), new Date());
  const all = fs.readdirSync(versionsDir(pkgDir)).map((name) => ({ name, at: fs.statSync(path.join(versionsDir(pkgDir), name)).mtimeMs })).sort((a, b) => b.at - a.at);
  for (const { name } of all.slice(KEPT)) fs.rmSync(path.join(versionsDir(pkgDir), name), { recursive: true, force: true });
}

/** Changes the narration files and the film as one. Both versions of the narration are kept, and when anything fails the files are as they were. */
export function changeVoice(pkgDir: string, from: Film, changes: readonly LineChange[], change: () => Film): Film {
  const script = readScriptText(pkgDir), log = narrationLogPath(pkgDir), logged = fs.existsSync(log) ? fs.readFileSync(log) : null;
  // The script may have the new lines already, while they waited for the owner's recording.
  keepVoiceVersion(pkgDir, from, withLines(script, changes.map(({ before, after }) => ({ before: after, after: before }))));
  try {
    const written = change();
    keepVoiceVersion(pkgDir, written, withLines(scriptOf(pkgDir, from)!, changes));
    return written;
  } catch (error) {
    restoreVoiceVersion(pkgDir, from);
    fs.writeFileSync(path.join(pkgDir, SCRIPT), script, "utf8");
    if (logged) fs.writeFileSync(log, logged);
    else fs.rmSync(log, { force: true });
    throw error;
  }
}

/** Holds the narration and the script of a package as they are now, and keeps them as the ones of this film, so an Undo finds them. The returned function puts them back, for a new voice the film did not take after all. */
export function holdVoice(pkgDir: string, film?: Film): () => void {
  if (film?.voiceover && fs.existsSync(path.join(pkgDir, "voiceover.wav"))) keepVoiceVersion(pkgDir, film);
  const held = ["voiceover.wav", "voiceover_words.json", "captions.vtt", "narration.json", SCRIPT].map((name) => {
    const file = path.join(pkgDir, name);
    return { file, bytes: fs.existsSync(file) ? fs.readFileSync(file) : null };
  });
  return () => {
    for (const { file, bytes } of held) {
      if (bytes) fs.writeFileSync(file, bytes);
      else fs.rmSync(file, { force: true });
    }
  };
}

// Puts the kept narration of a film back into its package, with the design that was kept with it when that is wanted.
function restoreVoiceVersion(pkgDir: string, film: Film, withDesign = true): void {
  const dir = dirOf(pkgDir, film), cued = withDesign ? CUED.filter((one) => fs.existsSync(path.join(dir, one))) : [];
  for (const name of [...FILES, ...cued]) copyFile(path.join(dir, name), path.join(pkgDir, name));
}

/** Moves the cues of a film's design from the words of one film to those of another. */
export function followDesign(pkgDir: string, from: Film, to: Film): void {
  const says = (film: Film) => new Map(film.shots.map(({ id, scriptText }) => [id, stripSpokenMarkup(scriptText ?? "")]));
  const [before, after] = [says(from), says(to)];
  const scenes = new Map([...after].filter(([id, text]) => before.has(id) && before.get(id) !== text).map(([id, text]) => [id, { before: before.get(id)!, after: text }]));
  for (const file of CUED.map((name) => path.join(pkgDir, name)).filter((one) => fs.existsSync(one))) {
    const design: unknown = JSON.parse(fs.readFileSync(file, "utf8")), followed = followWords(design, scenes);
    if (JSON.stringify(followed) !== JSON.stringify(design)) writeJsonAtomic(file, followed);
  }
}

/** Whether somebody changed the design since the voice of this film was put in; a voice that was never changed, or whose design was not kept, tells nothing. */
export function designChangedSince(pkgDir: string, film: Film): boolean {
  const dir = dirOf(pkgDir, film);
  return CUED.some((name) => {
    const [kept, now] = [dir, pkgDir].map((at) => path.join(at, name));
    return fs.existsSync(kept) && !(fs.existsSync(now) && fs.readFileSync(kept).equals(fs.readFileSync(now)));
  });
}

/**
 * Lets the narration follow a film that is about to replace another one. Nothing happens unless the new film names another
 * voice version and its narration is kept. Returns how to take that back when the film is not written after all.
 */
export function followVoiceVersion(pkgDir: string, from: Film, to: Film): (() => void) | null {
  if (from.voiceover?.version === to.voiceover?.version || !from.voiceover || !to.voiceover || !fs.existsSync(path.join(dirOf(pkgDir, to), "voiceover.wav"))) return null;
  const script = readScriptText(pkgDir), [said, says] = [scriptOf(pkgDir, from) ?? script, scriptOf(pkgDir, to)!];
  // A design that was changed since stays, with its cues on the words of the other version.
  const changed = designChangedSince(pkgDir, from);
  keepVoiceVersion(pkgDir, from, script);
  restoreVoiceVersion(pkgDir, to, !changed);
  if (changed) followDesign(pkgDir, from, to);
  // Only the lines the two versions speak differently change; what the owner wrote in the script since stays.
  const [old, next] = [scriptLines(said), scriptLines(says)];
  const now = script === said ? says : old.length === next.length ? withLines(script, old.flatMap((before, i) => (before === next[i] ? [] : [{ before, after: next[i] }]))) : script;
  if (now !== script) writeScriptWithLog(pkgDir, now);
  return () => {
    restoreVoiceVersion(pkgDir, from);
    fs.writeFileSync(path.join(pkgDir, SCRIPT), script, "utf8");
  };
}
