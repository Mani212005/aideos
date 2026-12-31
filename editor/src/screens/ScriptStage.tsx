/**
 * File Description: Script stage for Aideos Studio: hosts the unified Paper Page for writing, editing and recording both the Full film and Short scripts in place.
 * Inputs and outputs: Film project, shape flags and Studio callbacks -> PaperPage script and recording experience.
 * Used by: editor/src/App.tsx.
 */

import type { Film } from "../../../src/dl/schema";
import type { VoiceBoothAttachResult } from "../../../backend/audio/voiceBooth/boothTypes";
import { PaperPage } from "../components/paper/PaperPage";
import type { ShownScript } from "../state/useShownScript";
import type { PaperScriptUndo, ScriptShape } from "../components/paper/usePaperScripts";

export interface ScriptStageProps {
  film: Film;
  reelFilm: Film | null;
  shortOnly: boolean;
  bothShapes: boolean;
  initialShape?: ScriptShape;
  teamWaits: boolean;
  commit: (next: Film, label: string) => void;
  onRefreshFilm: () => Promise<void>;
  onGoToCut: () => void;
  onBeforeAttach?: () => void;
  onAttachNotice?: (result: VoiceBoothAttachResult) => void;
  onSelectFormat: (format: "long" | "reel") => void;
  /** Who would design the scenes; null when nobody is connected. */
  designer: string | null;
  /** Opens the chat with the request ready to send. */
  onAskForDesign: (shape?: ScriptShape) => void;
  onNotify: (tone: "success" | "warn" | "danger" | "info", message: string) => void;
  onUndoHandle?: (handle: PaperScriptUndo | null) => void;
  onShape?: (shape: ScriptShape) => void;
  wanted?: ShownScript | null;
  onShown?: () => void;
}

/** Screenplay writing, voice recording, and voiceover synthesis on one calm Paper Page. */
export function ScriptStage({
  film,
  reelFilm,
  shortOnly,
  bothShapes,
  initialShape,
  teamWaits,
  commit,
  onRefreshFilm,
  onGoToCut,
  onBeforeAttach,
  onAttachNotice,
  onSelectFormat,
  designer,
  onAskForDesign,
  onNotify,
  onUndoHandle,
  onShape,
  wanted,
  onShown,
}: ScriptStageProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <PaperPage
        film={film}
        reelFilm={reelFilm}
        shortOnly={shortOnly}
        bothShapes={bothShapes}
        initialShape={initialShape}
        teamWaits={teamWaits}
        designer={designer}
        onUpdateFilm={(next) => commit(next, "Update script")}
        onRefreshFilm={onRefreshFilm}
        onGoToCut={onGoToCut}
        onBeforeAttach={onBeforeAttach}
        onAttachNotice={onAttachNotice}
        onSelectFormat={onSelectFormat}
        onAskForDesign={onAskForDesign}
        onNotify={onNotify}
        onUndoHandle={onUndoHandle}
        onShape={onShape}
        wanted={wanted}
        onShown={onShown}
      />
    </div>
  );
}
