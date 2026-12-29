/**
 * File Description: URL hash view routing and Voice Booth deep-link state for the Studio shell.
 * Inputs and outputs: browser location hash/query -> current view, view setter, Voice Booth film id and open/close helpers.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useState } from "react";
import type { Stage } from "../components/shell/StudioPath";

/** What the surface shows: one page of the film, or the start page with the films. */
export type View = Stage | "films";

/** The pages of a film in the order of the keys 1 to 4. */
export const STAGES: Stage[] = ["cut", "script", "look", "review"];

/** Old links that now open the page that took over their work. */
const LEGACY_STAGE_HASH: Record<string, Stage> = { motion: "look", captions: "cut", edit: "cut" };

// Read current and legacy deep links. The bare address has no view: editor/index.html sends it to the front page.
function readView(): View | null {
  const hash = window.location.hash.slice(1);
  if (!hash) return new URLSearchParams(window.location.search).has("film") ? "films" : null;
  if (hash === "films") return hash;
  return STAGES.find((stage) => stage === (LEGACY_STAGE_HASH[hash] ?? hash)) ?? "script";
}

function linkedBoothFilm(): string | null {
  return window.location.hash === "#voice-booth" ? new URLSearchParams(window.location.search).get("film") : null;
}

/** Opens the front page: the bare address leads there. */
export function openFrontPage(): void {
  window.location.assign(window.location.pathname);
}

/** Follows the view in the URL hash and keeps Studio mounted across view changes. */
export function useStudioView() {
  const [stage, setView] = useState(readView);

  // A reload after an agent build must reopen the same page.
  const setStage = useCallback((next: View) => {
    setView(next);
    window.history.replaceState(null, "", `#${next}`);
  }, []);

  useEffect(() => {
    // Follow same-document links without rewriting the incoming hash.
    const followLink = () => {
      const next = readView();
      if (next) setView(next);
      else openFrontPage();
    };
    window.addEventListener("hashchange", followLink);
    return () => window.removeEventListener("hashchange", followLink);
  }, []);

  return { stage, setStage };
}

/** Tracks the `#voice-booth` hash deep link and opens the booth for the current film. */
export function useBoothLink(filmId: string) {
  const [boothFilm, setBoothFilm] = useState(linkedBoothFilm);
  useEffect(() => {
    const followBooth = () => setBoothFilm(linkedBoothFilm());
    window.addEventListener("hashchange", followBooth);
    return () => window.removeEventListener("hashchange", followBooth);
  }, []);
  const openBooth = () => {
    const url = new URL(window.location.href);
    url.searchParams.set("film", filmId);
    url.hash = "voice-booth";
    window.history.replaceState(null, "", url);
    setBoothFilm(filmId);
  };
  return { boothFilm, setBoothFilm, openBooth };
}
