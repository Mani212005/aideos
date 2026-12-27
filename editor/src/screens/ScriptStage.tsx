/**
 * File Description: Script stage for Aideos Studio.
 * The first step of the workflow: write or paste the screenplay, build scenes from it, and
 * synthesize the voiceover the rest of the timeline locks to. The stage frames the script editor
 * and keeps the "what do I do next" guidance visible rather than hiding it in a side panel.
 * Inputs and outputs: film project, screenplay parser, TTS options -> screenplay authoring and narration stage.
 * Used by: editor/src/App.tsx.
 */

import type { Film } from "../../../src/dl/schema";
import type { NoteTone } from "../components/ui";
import { ScriptEditor } from "../components/ScriptEditor";

export interface ScriptStageProps {
  film: Film;
  commit: (next: Film, label: string) => void;
  notify: (tone: NoteTone, text: string) => number;
  onGoToCut: () => void;
  /** Who would design the scenes; null when nobody is connected. */
  designer: string | null;
  /** Opens the chat with the request ready to send. */
  onAskForDesign: () => void;
}

/** Screenplay authoring and voiceover synthesis. */
export function ScriptStage({ film, commit, onGoToCut, designer, onAskForDesign }: ScriptStageProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <ScriptEditor
        film={film}
        onUpdateFilm={(next) => commit(next, "Update script")}
        onNavigateToVideo={onGoToCut}
        designer={designer}
        onAskForDesign={onAskForDesign}
      />
    </div>
  );
}
