/**
 * File Description: The chosen scene of the Look lens, playing as a loop. What should change in it is said to Claude in the chat beside it, which knows the chosen scene.
 * Inputs and outputs: film and chosen scene -> the scene select and the looping picture.
 * Used by: editor/src/screens/LookStage.tsx.
 */

import { useMemo } from "react";
import type { Film } from "../../../src/dl/schema";
import { buildTimeline } from "../../../src/dl/camera";
import { CONTROLS_PX, FilmPreviewCanvas } from "../preview/FilmPreviewCanvas";
import { usePreviewController } from "../preview/previewController";
import { sceneName } from "../utils/sceneName";
import { Panel, PanelBody, Select } from "./ui";

export interface LookSceneProps {
  film: Film;
  shotId: string;
  onShotChange: (id: string) => void;
}

/** The chosen scene as a looping picture. */
export function LookScene({ film, shotId, onShotChange }: LookSceneProps) {
  const timeline = useMemo(() => {
    try {
      return buildTimeline(film, film.voiceover?.durationSec);
    } catch {
      return null;
    }
  }, [film]);
  const timed = timeline?.find((t) => t.shot.id === shotId);
  // The scene's own playhead: the loop below plays only this scene.
  const preview = usePreviewController();

  return (
    <Panel>
      <PanelBody scroll={false} className="flex flex-col gap-2">
        <Select value={shotId} onChange={(e) => onShotChange(e.target.value)} aria-label="Shot" className="h-8 min-w-0 py-0 text-xs">
          {film.shots.map((shot) => (
            <option key={shot.id} value={shot.id}>
              {sceneName(film, shot.id)}
            </option>
          ))}
        </Select>
        {timed ? (
          <div className="relative box-content aspect-video w-full" style={{ paddingBottom: CONTROLS_PX }}>
            <div className="absolute inset-0">
              <FilmPreviewCanvas
                key={`${film.id}-${shotId}`}
                controller={preview}
                film={film}
                format="long"
                inFrame={timed.from}
                outFrame={Math.max(timed.from, timed.to - 1)}
                initialFrame={timed.from}
                loop
                controls
                clickToPlay
              />
            </div>
          </div>
        ) : (
          <p className="p-6 font-mono text-xs text-ink-soft">No picture.</p>
        )}
      </PanelBody>
    </Panel>
  );
}
