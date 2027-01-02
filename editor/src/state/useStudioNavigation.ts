/**
 * File Description: URL hash view routing for the Studio shell (including legacy #review, #check, #look, and #voice-booth redirects).
 * Inputs and outputs: browser location hash/query -> current view and view setter.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useState } from "react";
import type { Stage } from "../components/shell/StudioPath";

/** What the surface shows: one page of the film, or the start page with the films. */
export type View = Stage | "films";

/** The pages of a film in the order of the keys 1 to 3. */
export const STAGES: Stage[] = ["script", "storyboard", "cut"];

/** Old links that now open the page that took over their work. */
const LEGACY_STAGE_HASH: Record<string, Stage> = {
  review: "cut",
  check: "cut",
  look: "cut",
  motion: "cut",
  captions: "cut",
  edit: "cut",
  "voice-booth": "script",
};

// Read current and legacy deep links. The bare address has no view: editor/index.html sends it to the front page.
function readView(): View | null {
  const hash = window.location.hash.slice(1);
  if (!hash) return new URLSearchParams(window.location.search).has("film") ? "films" : null;
  if (hash === "films") return hash;
  return STAGES.find((stage) => stage === (LEGACY_STAGE_HASH[hash] ?? hash)) ?? "script";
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
