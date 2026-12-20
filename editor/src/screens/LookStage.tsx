/**
 * File Description: Look lens for Aideos Studio. One lens, no sub-views. It shows the chosen shot as a picture with the Ask box under it (components/LookAsk.tsx), the footage action for a shot that needs footage, the look plan, the two film-wide choices (accent and background) and the shots with their pictures. The old theme gallery, Styleboard and shot modal are gone: texture, fonts, camera angle and per-shot fields are not director choices here, and an agent changes them through Ask.
 * Inputs and outputs: film project, accent, chosen shot -> the Look lens; accent and background changes as film commits.
 * Used by: editor/src/App.tsx.
 */

import { useStudioReadOnly } from "../state/studioAccess";
import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { filmDirection } from "../../../src/dl/productionControls";
import type { BackgroundPreset, Film } from "../../../src/dl/schema";
import { CinemaLookScout } from "../components/cinema/CinemaLookScout";
import { DesignView } from "../components/DesignView";
import { LookAsk } from "../components/LookAsk";
import { LookChoices } from "../components/LookChoices";
import { LookFootage } from "../components/LookFootage";
import { Button, Panel, PanelBody, type NoteTone } from "../components/ui";

export interface LookStageProps {
  film: Film;
  commit: (next: Film, label: string) => void;
  accent: string;
  onAccentChange: (color: string) => void;
  notify: (tone: NoteTone, text: string) => number;
}

/** The Look lens: picture, Ask, look plan, accent, background and the shots. */
export function LookStage({ film, commit, accent, onAccentChange, notify }: LookStageProps) {
  const readOnly = useStudioReadOnly();
  // The shot that Ask applies to. It follows the shot list and the Shot select.
  const [shotId, setShotId] = useState(film.shots[0]?.id ?? "");
  const [scoutOpen, setScoutOpen] = useState(false);
  const [cinemaAvailable, setCinemaAvailable] = useState(false);
  const isCinema = cinemaAvailable || filmDirection(film) === "cinema" || Boolean(film.cinema?.manifest || film.cinema?.reelManifest);

  // Checks if this film has a Cinema manifest so Style Scout is available directly inside the Look lens.
  useEffect(() => {
    const abort = new AbortController();
    fetch(`/api/cinema/project?slug=${encodeURIComponent(film.id)}&format=reel`, { signal: abort.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { available?: boolean } | null) => {
        if (!abort.signal.aborted) setCinemaAvailable(Boolean(data?.available));
      })
      .catch(() => {
        if (!abort.signal.aborted) setCinemaAvailable(false);
      });
    return () => abort.abort();
  }, [film.id]);
  // Keep the chosen shot valid when the film changes under it.
  useEffect(() => {
    if (!film.shots.some((s) => s.id === shotId)) setShotId(film.shots[0]?.id ?? "");
  }, [film.shots, shotId]);
  // Sets the film background as one undo step.
  const setBackground = (background: BackgroundPreset) => {
    commit({ ...film, theme: { ...(film.theme ?? {}), background } }, "Change background");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <DesignView
        film={film}
        onSelectShot={setShotId}
        selectedShotId={shotId}
        topPanel={
          <>
            <LookAsk film={film} shotId={shotId} onShotChange={setShotId} notify={notify} />
            {!readOnly ? <LookFootage film={film} shotId={shotId} commit={commit} /> : null}
          </>
        }
        choicesPanel={
          <div className="flex flex-col gap-3">
            {isCinema ? (
              <Panel>
                <PanelBody scroll={false} className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-mono text-xs font-semibold text-ink">Cinema Style Scout</h3>
                    <Button size="xs" tone="primary" onClick={() => setScoutOpen(true)} data-testid="look-open-style-scout">
                      <Sparkles className="h-3.5 w-3.5" />
                      3-Way Look Test
                    </Button>
                  </div>
                  <p className="font-sans text-xs leading-relaxed text-ink-soft">
                    Preview Swiss Industrial 3D, Obsidian Blueprint, and Editorial Ivory on your real Cinema shots.
                  </p>
                </PanelBody>
              </Panel>
            ) : null}
            <fieldset disabled={readOnly} className="contents disabled:[&_button]:cursor-default">
              <LookChoices film={film} accent={accent} onAccentChange={onAccentChange} onBackgroundChange={setBackground} />
            </fieldset>
          </div>
        }
      />
      <CinemaLookScout
        open={scoutOpen}
        film={film}
        format="reel"
        readOnly={readOnly}
        onCommit={commit}
        onClose={() => setScoutOpen(false)}
      />
    </div>
  );
}
