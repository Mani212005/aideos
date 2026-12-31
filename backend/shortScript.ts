/**
 * File Description: The words the Short has right now, whichever way it holds them: its own saved script, else the lines of its cut, else the words of its own scenes.
 * Inputs and outputs: a film's folder and id -> the Short's script ("" when it has none) and where it comes from.
 * Used by: backend/server/routes/scripts.ts, backend/mcp/wordTools.ts, backend/studioChat/chat.ts.
 */

import { shortLines } from "./audio/voiceBooth/filmLines";
import { hasShortScriptFile, readShortScriptText } from "./narrationLog";
import { hasOwnShortFilm, readReelFilm } from "./reelCut/store";
import { screenplayFromFilmShots } from "./scriptIntake";

export interface ShortScript {
  script: string;
  /** "file" is reel/script.md; "cut" and "scenes" are words the Short takes from its pictures. */
  from: "file" | "cut" | "scenes" | "none";
}

/** Reads the Short's words as the Script page shows them. */
export function shortScriptNow(pkgDir: string, filmId: string): ShortScript {
  if (hasShortScriptFile(pkgDir)) return { script: readShortScriptText(pkgDir), from: "file" };
  const cutLines = shortLines(pkgDir);
  if (cutLines.length > 0) return { script: cutLines.map((line) => `[NARRATION]\n${line}`).join("\n\n") + "\n", from: "cut" };
  const reelFilm = readReelFilm(filmId);
  if (reelFilm && (hasOwnShortFilm(pkgDir, filmId) || reelFilm.shots.some((shot) => shot.scriptText?.trim()))) {
    const script = screenplayFromFilmShots(reelFilm.shots);
    if (script.trim()) return { script, from: "scenes" };
  }
  return { script: "", from: "none" };
}
