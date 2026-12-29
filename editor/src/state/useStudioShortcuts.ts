/**
 * File Description: Global Studio keyboard shortcuts (save, undo, and stage switching with `[`, `]`, and `1` to `4`).
 * Inputs and outputs: active stage, loading/access/Voice Booth guards, save and undo callbacks -> window keydown listener.
 * Used by: editor/src/App.tsx.
 */

import { useEffect } from "react";
import { STAGES, type View } from "./useStudioNavigation";

interface UseStudioShortcutsInput {
  filmId: string;
  boothFilm: string | null;
  isLoading: boolean;
  readOnly: boolean;
  stage: View;
  setStage: (view: View) => void;
  save: () => Promise<void>;
  askUndo: () => void;
}

/** Registers the Studio-wide keyboard shortcuts outside timeline-specific handlers. */
export function useStudioShortcuts({
  filmId,
  boothFilm,
  isLoading,
  readOnly,
  stage,
  setStage,
  save,
  askUndo,
}: UseStudioShortcutsInput): void {
  useEffect(() => {
    if (boothFilm === filmId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (isLoading) return;
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!readOnly) void save();
        return;
      }
      const undoes = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z";
      // A field takes back its own words. A slider has none, so there the film is meant.
      if (typing && !(undoes && target instanceof HTMLInputElement && target.type === "range")) return;

      // The one owner of undo; no lens registers its own handler for these keys.
      if (undoes) {
        e.preventDefault();
        // A held key asks once, and with Shift it asks nothing: there is no way forward again.
        if (!e.shiftKey && !e.repeat) askUndo();
        return;
      }
      // An open window has the other keys for itself.
      if (target?.closest?.('[role="dialog"]')) return;
      if (e.key === "]" || e.key === "[") {
        e.preventDefault();
        const idx = STAGES.findIndex((s) => s === stage);
        const next = e.key === "]" ? Math.min(STAGES.length - 1, idx + 1) : Math.max(0, idx - 1);
        setStage(STAGES[Math.max(0, next)]);
        return;
      }
      if (/^[1-4]$/.test(e.key)) {
        e.preventDefault();
        setStage(STAGES[Number(e.key) - 1]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isLoading, save, stage, setStage, readOnly, boothFilm, filmId, askUndo]);
}
