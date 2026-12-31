/**
 * File Description: Holds the voice choice of the open script and remembers it, and looks whether this computer has a cloned voice.
 * Inputs and outputs: film, script and the film's narrator -> the choice and a way to change it.
 * Used by: editor/src/components/paper/PaperPage.tsx.
 */

import { useCallback, useEffect, useState } from "react";
import { voiceSetUp } from "../../state/narration";
import { voiceChoiceKey, voiceChoiceOf, type VoiceChoice } from "./voiceChoice";

// A browser that keeps nothing still lets the owner choose for this visit.
function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** The choice of one script. */
export function useVoiceChoice(filmId: string, shape: "long" | "reel", narrator: "owner" | "cloned" | "other" | undefined): [VoiceChoice, (next: VoiceChoice) => void] {
  const [picked, setPicked] = useState<Record<string, VoiceChoice>>({});
  const key = voiceChoiceKey(filmId, shape);
  const choose = useCallback((next: VoiceChoice) => {
    setPicked((before) => ({ ...before, [key]: next }));
    try {
      window.localStorage.setItem(key, next);
    } catch {
      // Kept for this visit only.
    }
  }, [key]);
  return [picked[key] ?? voiceChoiceOf(read(key), narrator), choose];
}

/** True when the cloned voice is asked for and this computer has none. An answer that cannot be had says nothing. */
export function useNoClonedVoice(asked: boolean): boolean {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    voiceSetUp().then(
      (setUp) => live && setMissing(!setUp),
      (error) => console.warn("[Studio] Could not look for a cloned voice", error),
    );
    return () => {
      live = false;
    };
  }, [asked]);
  return asked && missing;
}
