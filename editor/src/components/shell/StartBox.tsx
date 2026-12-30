/**
 * File Description: The Start box. The story, then a few questions about what the owner wants (VisionForm), and one button. Press Start and the studio saves the answers with the film, names the film from the first words, compiles a first cut and opens Words. It replaces the New project dialog, which asked for a title, an id, a script, a theme and a voice before the film existed.
 * Inputs and outputs: the film ids that exist -> a story box with its questions; on Start the new film is passed to onStarted.
 * Used by: editor/src/components/shell/FilmsHome.tsx.
 */

import { ArrowRight } from "lucide-react";
import { useState } from "react";
import type { Connection } from "../../../../backend/agentRun/connectionTypes";
import type { Seat } from "../../../../backend/team/types";
import type { Film } from "../../../../src/dl/schema";
import { startFilm } from "../../state/startFilm";
import { TeamButton, type Who } from "../team/TeamButton";
import { Button, Note, Spinner, Textarea } from "../ui";
import { VisionForm, finishedVision, type VisionDraft } from "./VisionForm";

export interface StartBoxProps {
  /** The ids of the films that exist, so the new film gets an id of its own. */
  filmIds: readonly string[];
  /** The one agent by name, or null when nobody is connected and the owner starts by hand. */
  agent: string | null;
  /** Whether a new film starts with the team or one agent. */
  who: Who;
  /** The current single-agent seat, shown on the team button in One agent mode. */
  seat: Seat | null;
  /** Why the seated maker cannot work now, if anything. */
  trouble: string | null;
  connections: readonly Connection[];
  /** Called with the new film once the server has made it, and with the story when the team shall make it. */
  onStarted: (film: Film, forTeam: string | null) => Promise<boolean>;
  /** Opens the Fish Tank window. */
  onOpenTeam: () => void;
}

/** The story field, the questions that follow it, and the Start button. */
export function StartBox({ filmIds, agent, who, seat, trouble, connections, onStarted, onOpenTeam }: StartBoxProps) {
  const [story, setStory] = useState("");
  const [draft, setDraft] = useState<VisionDraft>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const vision = finishedVision(draft);
  const hasStory = story.trim() !== "";

  // Makes the film from the story and hands it on, or shows why it failed.
  const start = async () => {
    if (!hasStory || !vision || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (await onStarted(await startFilm(story, vision, filmIds), agent && who === "team" ? story.trim() : null)) {
        setStory("");
        setDraft({});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <Textarea
        id="start-story"
        aria-label="Story"
        value={story}
        onChange={(e) => setStory(e.target.value)}
        rows={3}
        className="min-h-24 resize-y rounded-md border-0 bg-transparent px-1 py-0.5 text-base"
        placeholder={agent ? "Say your idea, or paste your story..." : "Paste your story here..."}
        disabled={busy}
      />
      {hasStory ? <VisionForm draft={draft} onChange={setDraft} disabled={busy} /> : null}
      {error ? <Note tone="danger">{error}</Note> : null}
      <div className="flex items-center justify-end gap-3">
        {agent ? (
          <div className="mr-auto flex min-w-0 items-center">
            <TeamButton who={who} seat={seat} trouble={trouble} connections={connections} onOpen={onOpenTeam} />
          </div>
        ) : null}
        {hasStory && !vision ? <p role="status" className="text-xs text-ink-mute">Pick a channel and a voice to start.</p> : null}
        <Button type="submit" tone="primary" size="lg" className="min-w-28" disabled={busy || !hasStory || !vision}>
          {busy ? <Spinner /> : <ArrowRight size={18} aria-hidden />}
          Start
        </Button>
      </div>
    </form>
  );
}
