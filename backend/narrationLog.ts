/**
 * File Description: The visible change list for a project's narration. It remembers the narration lines
 * last seen in videos/<slug>/script.md (in narration_log.json) and, each time it is synced, appends one
 * entry per added, edited or removed line, tagged with who changed it. Because it compares against what
 * was last seen rather than hooking each writer, an agent that edits script.md on disk, over MCP or through
 * the studio is recorded the same way. The first sync only sets the baseline, so the user's own story is never
 * listed as a change.
 * Inputs and outputs: a package directory and a source ("user" or "agent") -> new change entries, persisted.
 * Used by: backend/server/routes/scripts.ts (api/scripts, api/narration), backend/server/routes/voiceover.ts (api/generate-voiceover), backend/server/routes/projects.ts (api/projects/new), backend/spokenLine.ts, backend/story_script.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic, writeJsonAtomic } from "./fsAtomic";
import { diffNarration, narrationLines, type NarrationChangeKind } from "./storyScript";

/** Who made a narration change: the person in the studio, or the connected agent. */
export type NarrationSource = "user" | "agent";

/** One recorded narration change. */
export interface NarrationLogEntry {
  /** 1-based, increasing, never reused. */
  id: number;
  /** ISO time the change was noticed. */
  at: string;
  source: NarrationSource;
  kind: NarrationChangeKind;
  before?: string;
  after?: string;
}

/** The persisted file: the narration last seen plus every change since the baseline. */
export interface NarrationLogFile {
  version: 1;
  current: string[];
  entries: NarrationLogEntry[];
  /** True once the owner has saved spoken words in script.md; false when an agent drafted from an empty script. */
  ownerSaved?: boolean;
}

/** Where a package keeps its narration change list. */
export function narrationLogPath(pkgDir: string): string {
  return path.join(pkgDir, "narration_log.json");
}

/** Reads the change list, or null when the project has none yet (or it is unreadable). */
export function readNarrationLog(pkgDir: string): NarrationLogFile | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(narrationLogPath(pkgDir), "utf8")) as NarrationLogFile;
    return parsed.version === 1 && Array.isArray(parsed.current) && Array.isArray(parsed.entries) ? parsed : null;
  } catch {
    return null;
  }
}

/** Reads the project's current script.md text ("" when there is none). */
export function readScriptText(pkgDir: string): string {
  try {
    return fs.readFileSync(path.join(pkgDir, "script.md"), "utf8");
  } catch {
    return "";
  }
}

/** Where a package stores the Short's own script file (videos/<slug>/reel/script.md). */
function shortScriptPath(pkgDir: string): string {
  return path.join(pkgDir, "reel", "script.md");
}

/** True when the package has its own saved Short script file (reel/script.md). */
export function hasShortScriptFile(pkgDir: string): boolean {
  return fs.existsSync(shortScriptPath(pkgDir));
}

/** Reads the Short's own script (reel/script.md), or "" when there is none. */
export function readShortScriptText(pkgDir: string): string {
  try {
    return fs.readFileSync(shortScriptPath(pkgDir), "utf8");
  } catch {
    return "";
  }
}

/** Writes reel/script.md and records what changed in reel/narration_log.json without touching script.md. */
export function writeShortScriptWithLog(pkgDir: string, text: string, by: NarrationSource = "user"): void {
  writeScriptWithLog(path.join(pkgDir, "reel"), text, by);
}

/** True when script.md holds spoken words saved by the owner (as opposed to an empty script or an agent-only draft). */
export function hasOwnerSavedWords(pkgDir: string): boolean {
  const lines = narrationLines(readScriptText(pkgDir));
  if (lines.length === 0) return false;
  const log = readNarrationLog(pkgDir);
  if (!log) return true;
  return log.ownerSaved !== false;
}

/**
 * Compares script.md's narration with what the log last saw, appends an entry per difference (tagged
 * with `source`) and remembers the new narration. The first call for a project records the baseline and
 * returns no entries. Returns only the entries this call added.
 */
export function syncNarrationLog(pkgDir: string, source: NarrationSource, now: Date = new Date()): NarrationLogEntry[] {
  // Never recreate a deleted film folder (or a missing reel folder) when syncing its log.
  if (!fs.existsSync(pkgDir)) return [];
  const lines = narrationLines(readScriptText(pkgDir));
  const log = readNarrationLog(pkgDir);
  if (!log) {
    const ownerSaved = source === "user" && lines.length > 0;
    writeJsonAtomic(narrationLogPath(pkgDir), { version: 1, current: lines, entries: [], ownerSaved });
    return [];
  }

  const changes = diffNarration(log.current, lines);
  const ownerSaved = source === "user" && lines.length > 0 ? true : log.ownerSaved;
  if (changes.length === 0) {
    if (ownerSaved !== log.ownerSaved) {
      writeJsonAtomic(narrationLogPath(pkgDir), { ...log, ownerSaved });
    }
    return [];
  }

  let nextId = (log.entries[log.entries.length - 1]?.id ?? 0) + 1;
  const added: NarrationLogEntry[] = changes.map((change) => ({ id: nextId++, at: now.toISOString(), source, ...change }));
  writeJsonAtomic(narrationLogPath(pkgDir), {
    version: 1,
    current: lines,
    entries: [...log.entries, ...added],
    ...(ownerSaved !== undefined ? { ownerSaved } : {}),
  });
  return added;
}

/** Writes script.md and records what changed in the narration. A line that changed on disk since the last look is an agent's change; what this write changes is the user's, unless an agent wrote it. */
export function writeScriptWithLog(pkgDir: string, text: string, by: NarrationSource = "user"): void {
  fs.mkdirSync(pkgDir, { recursive: true });
  syncNarrationLog(pkgDir, readNarrationLog(pkgDir) ? "agent" : by);
  writeFileAtomic(path.join(pkgDir, "script.md"), text);
  syncNarrationLog(pkgDir, by);
}


/** The script and its change list as they are on disk, null where there is no file, for an Undo that puts them back. */
export interface ScriptCopy {
  script: string | null;
  log: string | null;
}

/** Copies the words of a package as they are now. */
export function copyScript(pkgDir: string): ScriptCopy {
  const read = (file: string): string | null => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
  return { script: read(path.join(pkgDir, "script.md")), log: read(narrationLogPath(pkgDir)) };
}

/** Puts copied words back, byte for byte. Whoever calls this has made sure that nothing newer is lost. */
export function putScriptBack(pkgDir: string, copy: ScriptCopy): void {
  for (const [file, contents] of [[path.join(pkgDir, "script.md"), copy.script], [narrationLogPath(pkgDir), copy.log]] as const) {
    if (contents === null) fs.rmSync(file, { force: true });
    else writeFileAtomic(file, contents);
  }
}
