/**
 * File Description: What the Studio calls a scene: its number in the film and the first words spoken in it. A stored id such as "beat-07" stays the key in the film and is never shown.
 * Inputs and outputs: a film and the stored id of a scene -> "Scene 7", or "7. The username was SolidGoldMagikarp".
 * Used by: editor/src/components/{TimelineEditor,ClipInspector,DesignView,LookScene}.tsx.
 */

import type { Film } from "../../../src/dl/schema";
import { stripSpokenMarkup } from "../../../src/dl/spokenMarkup";

const WORDS = 6;

/** The scene by its number alone; the stored id when the film has no such scene. */
export function sceneNumber(film: Film, shotId: string): string {
  const index = film.shots.findIndex((shot) => shot.id === shotId);
  return index < 0 ? shotId : `Scene ${index + 1}`;
}

/** The scene by its number and first words; by its number alone when nothing is spoken in it. */
export function sceneName(film: Film, shotId: string): string {
  const index = film.shots.findIndex((shot) => shot.id === shotId);
  const words = stripSpokenMarkup(film.shots[index]?.scriptText ?? "").split(/\s+/).filter(Boolean);
  if (!words.length) return sceneNumber(film, shotId);
  return `${index + 1}. ${words.slice(0, WORDS).join(" ")}${words.length > WORDS ? "..." : ""}`;
}
