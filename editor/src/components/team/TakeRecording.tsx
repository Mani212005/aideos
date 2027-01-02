/**
 * File Description: The one step from the owner's recording to the team: which recording it is, what they said in other words than the written ones, and one button that takes it. The script then says what they said, the film gets their voice, and a team that waited goes on.
 * Inputs and outputs: the film and its recordings that wait -> the film in the owner's voice, or the lines that are still missing.
 * Used by: editor/src/components/team/TeamCard.tsx, editor/src/components/team/WordsPage.tsx, editor/src/components/VoiceBoothModal.tsx.
 */

import { useEffect, useState } from "react";
import type { RecordedTake } from "../../../../backend/team/types";
import { takeRecording } from "../../state/narration";
import { readResponseJson } from "../../state/readResponseJson";
import { CleaningProgress } from "../paper/CleaningProgress";
import { Button, Spinner, cn } from "../ui";
import { formatTimecode } from "../../utils/time";

interface Said {
  said: Array<{ line: number; written: string; said: string }>;
  linesToRecord: Array<{ line: number; text: string }>;
}

// When a recording was made, as the owner remembers it.
function whenOf(at: string): string {
  const made = new Date(at), time = made.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return made.toDateString() === new Date().toDateString() ? `Today, ${time}` : `${made.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
}

/** What the owner said in other words than the script, before they take the recording. */
function SaidLines({ filmId, takeId }: { filmId: string; takeId: string }) {
  const [heard, setHeard] = useState<Said | null | undefined>(undefined);
  useEffect(() => {
    let here = true;
    setHeard(undefined);
    fetch(`/api/voice-booth/said?filmId=${encodeURIComponent(filmId)}&takeId=${encodeURIComponent(takeId)}`)
      .then(async (res) => (res.ok ? ((await readResponseJson(res)) as Said) : null))
      .catch(() => null)
      .then((answer) => { if (here) setHeard(answer); });
    return () => { here = false; };
  }, [filmId, takeId]);
  if (heard === undefined) return <p role="status" className="flex items-center gap-2 font-sans text-xs text-ink-soft"><Spinner /> Listening to what you said</p>;
  if (!heard) return null;
  const { said, linesToRecord } = heard;
  if (linesToRecord.length > 0) return <p data-testid="said-lines" className="font-sans text-xs text-ink">{linesToRecord.length === 1 ? "One line is" : `${linesToRecord.length} lines are`} not in this recording. The ones that are will be kept.</p>;
  if (said.length === 0) return null;
  return (
    <details data-testid="said-lines" className="font-sans text-xs text-ink">
      <summary className="cursor-pointer">You said {said.length === 1 ? "one line" : `${said.length} lines`} a little differently. The words follow your voice.</summary>
      <ul className="mt-2 flex max-h-40 flex-col gap-2 overflow-y-auto">
        {said.map((one) => <li key={one.line}><span className="text-ink-soft">Line {one.line}: </span>{one.said || "You left this line out."}</li>)}
      </ul>
    </details>
  );
}

export interface TakeRecordingProps {
  filmId: string;
  /** Newest first, never empty. */
  takes: RecordedTake[];
  onRecordAgain: () => void;
  /** Called once the recording was accepted so the Studio can show the Film page. */
  onTaken?: () => void;
}

/** The recordings that wait, and the button that takes one. */
export function TakeRecording({ filmId, takes, onRecordAgain, onTaken }: TakeRecordingProps) {
  const [chosen, setChosen] = useState(takes[0].id);
  const [phase, setPhase] = useState<null | "cleaning" | "attaching">(null);
  const [problem, setProblem] = useState<string | null>(null);
  const take = takes.find(({ id, cleanedFrom }) => id === chosen || cleanedFrom === chosen) ?? takes[0];
  const busy = phase !== null;

  /** Processes a raw take only when the owner clicks "Use this take", then attaches it so the team goes on. */
  const use = async () => {
    setProblem(null);
    try {
      if (take.raw) {
        setPhase("cleaning");
        const takeKind = take.id.startsWith("short-") ? "short" : "long";
        const res = await fetch("/api/voice-booth/process", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filmId,
            takeKind,
            takeId: take.id,
            roomNoiseMode: "quiet",
            useWhisper: true,
          }),
        });
        const data = (await readResponseJson(res)) as { error?: string };
        if (!res.ok) throw new Error(data.error || "Could not process your recording.");
      }
      setPhase("attaching");
      const taken = await takeRecording(filmId, take.id);
      if (taken.teamGoesOn || (taken.captions.status !== "waiting" && !taken.linesToRecord?.length)) {
        onTaken?.();
      } else {
        setProblem(taken.captions.message);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setPhase(null);
    }
  };

  const audioFile = take.raw ? "raw.wav" : "master.wav";

  return (
    <div data-testid="take-recording" className="flex w-full min-w-0 flex-col gap-2.5">
      <div role="radiogroup" aria-label="Your recordings" className="flex flex-col gap-1">
        {takes.map(({ id, at, sec, heard, raw }) => (
          <button key={id} type="button" role="radio" aria-checked={id === take.id} disabled={busy} onClick={() => setChosen(id)}
            className={cn("rounded-lg border px-3 py-2 text-left font-sans text-sm", id === take.id ? "border-select bg-select-tint" : "border-line hover:bg-sunken")}>
            <span className="block font-semibold tabular-nums text-ink">{whenOf(at)}, {formatTimecode(sec)} long</span>
            {raw ? <span className="line-clamp-1 text-xs text-ink-soft">Raw take, not processed yet</span> : heard ? <span className="line-clamp-1 text-xs text-ink-soft">{heard}</span> : null}
          </button>
        ))}
      </div>
      <audio key={`${take.id}-${audioFile}`} controls preload="metadata" className="h-9 w-full" src={`/api/voice-booth/audio/${encodeURIComponent(filmId)}/${take.id}/${audioFile}`} />
      {take.raw ? null : <SaidLines filmId={filmId} takeId={take.id} />}
      {phase ? <CleaningProgress filmId={filmId} variant="list" phase={phase} /> : null}
      {problem ? <p role="alert" className="font-sans text-xs text-danger-text">{problem}</p> : null}
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" tone="primary" disabled={busy} onClick={() => void use()}>
          {busy ? <Spinner /> : null}
          <span role="status">
            {phase === "cleaning"
              ? "Working on your recording"
              : phase === "attaching"
                ? "Giving the film your voice"
                : take.raw
                  ? "Use this take"
                  : "Use it and go on"}
          </span>
        </Button>
        <Button size="sm" tone="ghost" disabled={busy} onClick={onRecordAgain}>Record again</Button>
      </div>
    </div>
  );
}
