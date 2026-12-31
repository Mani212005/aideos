/**
 * File Description: The Start box. The story, then a few questions about what the owner wants (VisionForm), and one button. Press Start and the studio saves the answers with the film, names the film from the first words, compiles a first cut and opens Words. It replaces the New project dialog, which asked for a title, an id, a script, a theme and a voice before the film existed.
 * Inputs and outputs: the film ids that exist -> a story box with its questions; on Start the new film is passed to onStarted.
 * Used by: editor/src/components/shell/FilmsHome.tsx.
 */

import { ArrowRight, Film as FilmIcon, Grid2x2, Upload, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Connection } from "../../../../backend/agentRun/connectionTypes";
import type { Seat, Team } from "../../../../backend/team/types";
import type { Film } from "../../../../src/dl/schema";
import {
  checkOwnerStoryboardFiles,
  isStartVideoFile,
  OWNER_STORYBOARD_ACCEPT,
} from "../../../../src/storyboard/ownerStoryboardTypes";
import { clipProgress, startFromRawClip } from "../../state/rawClipRequests";
import { startFilm } from "../../state/startFilm";
import { TeamButton, type Who } from "../team/TeamButton";
import { blindStoryboardSeats, type BlindStoryboardSeat } from "../team/teamModels";
import { useRoomShort } from "../../state/useRoomShort";
import { Button, Note, Spinner, Textarea } from "../ui";
import { STORYBOARD_DRAG_MIME, StoryboardStrip, type StoryboardDraftPicture } from "./StoryboardStrip";
import { VisionForm, finishedVision, type VisionDraft } from "./VisionForm";

export interface StartBoxProps {
  /** The ids of the films that exist, so the new film gets an id of its own. */
  filmIds: readonly string[];
  /** The one agent by name, or null when nobody is connected and the owner starts by hand. */
  agent: string | null;
  /** Whether a new film starts with the team or one agent. */
  who: Who;
  /** True once the owner picked the team for this film; until then the picked model does every job. */
  teamPicked: boolean;
  /** The current single-agent seat, shown on the team button in One agent mode. */
  seat: Seat | null;
  /** The usual team seats, used to warn honestly when a seat cannot look at storyboard pictures. */
  team?: Team | null;
  /** Why the seated maker cannot work now, if anything. */
  trouble: string | null;
  connections: readonly Connection[];
  /** Called with the new film once the server has made it, and with the story when the team shall make it. */
  onStarted: (film: Film, forTeam: string | null, source: "clip" | "story") => Promise<boolean>;
  /** Opens the Fish Tank window. */
  onOpenTeam: () => void;
}

const IMPORT_KEY = "studio.rawClipImport";
const STEPS = [
  ["copying", "Copying your video"],
  ["listening", "Listening to your words"],
  ["repeats", "Finding repeats"],
  ["draft", "Making the draft"],
];

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatBlindWarning(who: Who, seats: readonly BlindStoryboardSeat[]): string {
  if (who === "alone" || seats.length === 1) {
    const only = seats[0];
    const whoText = who === "team" && only.jobLabel ? `${only.modelLabel} (${only.jobLabel})` : only.modelLabel;
    return `${whoText} cannot look at pictures, so it will not see your storyboard. Switch model or maker if you want it to follow your pictures.`;
  }
  const uniqueModels = [...new Set(seats.map((s) => s.modelLabel))];
  if (uniqueModels.length === 1) {
    const roles = seats.map((s) => s.jobLabel).filter(Boolean).join(", ");
    return `${uniqueModels[0]} (${roles}) cannot look at pictures, so it will not see your storyboard. Switch model or maker if you want the film to follow your pictures.`;
  }
  const parts = seats.map((s) => (s.jobLabel ? `${s.jobLabel} (${s.modelLabel})` : s.modelLabel)).join(", ");
  return `${parts} cannot look at pictures, so they will not see your storyboard. Switch model or maker if you want the film to follow your pictures.`;
}

/** The story field (or a dropped raw clip of yourself), the questions that follow an idea, and the Start button. */
export function StartBox({ filmIds, agent, who, teamPicked, seat, team = null, trouble, connections, onStarted, onOpenTeam }: StartBoxProps) {
  const [story, setStory] = useState("");
  const [draft, setDraft] = useState<VisionDraft>({});
  const [clipFile, setClipFile] = useState<File | null>(null);
  const [clipConsent, setClipConsent] = useState(false);
  const [storyboard, setStoryboard] = useState<StoryboardDraftPicture[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [job, setJob] = useState(() => localStorage.getItem(IMPORT_KEY));
  const [step, setStep] = useState("copying");
  const [saving, setBusy] = useState(false);
  const busy = saving || Boolean(job);
  const started = useRef(onStarted);
  useEffect(() => { started.current = onStarted; }, [onStarted]);
  const [error, setError] = useState<string | null>(null);
  const clipInputRef = useRef<HTMLInputElement | null>(null);
  const storyboardInputRef = useRef<HTMLInputElement | null>(null);
  const storyboardRef = useRef<StoryboardDraftPicture[]>([]);
  const objectUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    storyboardRef.current = storyboard;
  }, [storyboard]);

  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const clearStoryboard = () => {
    for (const item of storyboardRef.current) {
      URL.revokeObjectURL(item.previewUrl);
      objectUrlsRef.current.delete(item.previewUrl);
    }
    storyboardRef.current = [];
    setStoryboard([]);
  };

  const vision = finishedVision(draft);
  const hasStory = story.trim() !== "";
  const hasIdea = hasStory || storyboard.length > 0;
  const canStart = clipFile ? clipConsent : Boolean(hasIdea && vision);
  // What the model button says is what will work on the film.
  const shown: Who = who === "team" && teamPicked ? "team" : "alone";
  const blindSeats = useMemo(
    () => (agent && storyboard.length > 0 && !clipFile ? blindStoryboardSeats(shown, seat, team, connections) : []),
    [agent, storyboard.length, clipFile, shown, seat, team, connections],
  );

  const attachClip = (file: File | null | undefined) => {
    if (!file) return;
    setError(null);
    clearStoryboard();
    setClipFile(file);
    setClipConsent(false);
  };

  const attachStoryboardFiles = (fileList: FileList | readonly File[] | null | undefined) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    const current = storyboardRef.current;
    const existingBytes = current.reduce((sum, item) => sum + item.file.size, 0);
    const { accepted, errors } = checkOwnerStoryboardFiles(files, current.length, existingBytes);
    if (errors.length > 0) {
      const unique = [...new Set(errors)];
      setError(unique.slice(0, 2).join(" "));
    } else {
      setError(null);
    }
    if (accepted.length === 0) return;
    const added = accepted.map((file): StoryboardDraftPicture => {
      const previewUrl = URL.createObjectURL(file);
      objectUrlsRef.current.add(previewUrl);
      return { id: crypto.randomUUID(), file, previewUrl };
    });
    const next = [...current, ...added];
    storyboardRef.current = next;
    setStoryboard(next);
  };

  const reorderStoryboard = (fromIndex: number, toIndex: number) => {
    const current = storyboardRef.current;
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= current.length || toIndex >= current.length) {
      return;
    }
    const next = [...current];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    storyboardRef.current = next;
    setStoryboard(next);
  };

  const removeStoryboardItem = (id: string) => {
    const current = storyboardRef.current;
    const target = current.find((item) => item.id === id);
    if (target) {
      URL.revokeObjectURL(target.previewUrl);
      objectUrlsRef.current.delete(target.previewUrl);
    }
    const next = current.filter((item) => item.id !== id);
    storyboardRef.current = next;
    setStoryboard(next);
  };

  useEffect(() => {
    if (!job) return;
    let live = true;
    let timer: number;
    const finish = () => {
      if (localStorage.getItem(IMPORT_KEY) === job) localStorage.removeItem(IMPORT_KEY);
      setJob(null);
    };
    const poll = async () => {
      try {
        const progress = await clipProgress(job);
        if (!live) return;
        if (progress.step === "cancelled") return finish();
        if (progress.error) throw new Error(progress.error);
        setStep(progress.step);
        if (progress.film) {
          const opened = await started.current(progress.film, null, "clip");
          finish();
          if (opened) {
            setStory("");
            setClipFile(null);
            setClipConsent(false);
          }
          return;
        }
        timer = window.setTimeout(poll, 300);
      } catch (err) {
        if (!live) return;
        setError(err instanceof Error ? err.message : String(err));
        finish();
      }
    };
    timer = window.setTimeout(poll, 300);
    return () => { live = false; window.clearTimeout(timer); };
  }, [job]);

  // Makes the film from either the dropped raw clip or the typed idea, or shows why it failed.
  const roomShort = useRoomShort();
  const start = async () => {
    if (!canStart || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (clipFile) {
        const id = crypto.randomUUID();
        localStorage.setItem(IMPORT_KEY, id);
        setStep("copying");
        setJob(id);
        void startFromRawClip(clipFile, id, {
          title: story.trim() || undefined,
          consentNote: "Owner confirmed this is their own clip (or everyone in it agreed).",
        }).catch(err => {
          if (localStorage.getItem(IMPORT_KEY) === id && err instanceof Error) setError(err.message);
        });
        return;
      }
      if (!vision) return;
      const storyboardFiles = storyboard.map((item) => item.file);
      const teamWish = story.trim() || (storyboardFiles.length > 0 ? "Make a film from my storyboard." : "");
      if (await onStarted(await startFilm(story, vision, filmIds, storyboardFiles), agent && who === "team" ? teamWish : null, "story")) {
        setStory("");
        setDraft({});
        clearStoryboard();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (job) {
    const index = Math.max(0, STEPS.findIndex(([key]) => key === step));
    return (
      <section className="flex flex-col gap-3 rounded-lg bg-sunken p-5" data-testid="clip-progress">
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm" role="status">
            <Spinner /> {index + 1} of {STEPS.length} · {STEPS[index][1]}
          </p>
          <Button type="button" tone="ghost" size="sm" onClick={() => {
            void clipProgress(job, true).catch(err => setError(String(err)));
          }}>Cancel</Button>
        </div>
        <ol className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
          {STEPS.map(([key, label], i) => (
            <li key={key} className={`border-t-2 pt-2 ${i <= index ? "border-select text-ink" : "border-line text-ink-mute"}`}>
              {i < index ? "✓ " : ""}{label}
            </li>
          ))}
        </ol>
        {error && <Note tone="danger">{error}</Note>}
      </section>
    );
  }

  return (
    <form
      className={`flex flex-col gap-4 rounded-lg transition-colors${dragOver ? " bg-sunken" : ""}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(STORYBOARD_DRAG_MIME)) return;
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes(STORYBOARD_DRAG_MIME)) return;
        e.preventDefault();
        setDragOver(false);
        const files = Array.from(e.dataTransfer.files ?? []);
        if (files.length === 0) return;
        const videoFile = files.find(isStartVideoFile);
        if (videoFile) {
          attachClip(videoFile);
          return;
        }
        if (!clipFile) {
          attachStoryboardFiles(files);
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <input
        ref={clipInputRef}
        type="file"
        accept="video/*,.mp4,.mov,.webm,.m4v,.mkv"
        className="hidden"
        data-testid="start-drop-clip-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          attachClip(file);
        }}
      />

      <input
        ref={storyboardInputRef}
        type="file"
        accept={OWNER_STORYBOARD_ACCEPT}
        multiple
        className="hidden"
        data-testid="start-storyboard-input"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = "";
          attachStoryboardFiles(files);
        }}
      />

      <Textarea
        id="start-story"
        aria-label="Story"
        value={story}
        onChange={(e) => setStory(e.target.value)}
        rows={clipFile ? 2 : 3}
        className="min-h-20 resize-y rounded-md border-0 bg-transparent px-1 py-0.5 text-base"
        placeholder={
          clipFile
            ? "Optional title or what you want from this clip..."
            : agent
              ? "Say your idea, or paste your story..."
              : "Paste your story here..."
        }
        disabled={busy}
      />

      {!clipFile && storyboard.length > 0 ? (
        <StoryboardStrip
          items={storyboard}
          disabled={busy}
          onReorder={reorderStoryboard}
          onRemove={removeStoryboardItem}
        />
      ) : null}

      {blindSeats.length > 0 ? (
        <Note tone="warn" role="status" data-testid="storyboard-no-vision-warning">
          <div className="flex flex-wrap items-center justify-between gap-2 font-sans">
            <span className="min-w-0 flex-1">{formatBlindWarning(shown, blindSeats)}</span>
            <Button type="button" tone="default" size="xs" className="shrink-0" disabled={busy} onClick={onOpenTeam}>
              {shown === "team" ? "Change team" : "Change model"}
            </Button>
          </div>
        </Note>
      ) : null}

      {clipFile ? (
        <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-sunken px-3 py-2.5" data-testid="start-clip-card">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 text-sm text-ink">
              <FilmIcon className="h-4 w-4 shrink-0 text-select" aria-hidden />
              <span className="truncate font-medium">{clipFile.name}</span>
              <span className="shrink-0 text-xs text-ink-soft">{formatFileSize(clipFile.size)}</span>
            </div>
            <button
              type="button"
              aria-label="Remove video clip"
              disabled={busy}
              onClick={() => {
                setClipFile(null);
                setClipConsent(false);
              }}
              className="rounded p-1 text-ink-soft hover:bg-paper hover:text-ink disabled:opacity-40"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-soft">
            <input
              type="checkbox"
              checked={clipConsent}
              disabled={busy}
              onChange={(e) => setClipConsent(e.target.checked)}
              data-testid="start-clip-consent"
              className="h-3.5 w-3.5 rounded border-line accent-select"
            />
            <span>This is my own clip (or everyone in it agreed).</span>
          </label>
        </div>
      ) : hasIdea ? (
        <VisionForm draft={draft} onChange={setDraft} disabled={busy} />
      ) : null}

      {error ? <Note tone="danger">{error}</Note> : null}

      <div className="flex flex-wrap items-center justify-end gap-3">
        <div className="mr-auto flex min-w-0 flex-wrap items-center gap-2">
          {agent && !clipFile ? (
            <TeamButton who={shown} team={team} seat={seat} trouble={trouble} connections={connections} onOpen={onOpenTeam} />
          ) : null}
          {!clipFile ? (
            <Button
              type="button"
              tone="ghost"
              size="sm"
              disabled={busy}
              onClick={() => clipInputRef.current?.click()}
              data-testid="start-drop-clip-btn"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden />
              Drop a video of yourself
            </Button>
          ) : null}
          {!clipFile ? (
            <Button
              type="button"
              tone="ghost"
              size="sm"
              disabled={busy}
              onClick={() => storyboardInputRef.current?.click()}
              data-testid="start-storyboard-btn"
            >
              <Grid2x2 className="h-3.5 w-3.5" aria-hidden />
              {storyboard.length > 0 ? "Add more pictures" : "Add your storyboard"}
            </Button>
          ) : null}
        </div>
        {!clipFile && hasIdea && !vision ? <p role="status" className="text-xs text-ink-mute">Pick a channel and a voice to start.</p> : null}
        {roomShort ? <p role="status" className="text-xs text-warn" data-testid="start-room">{roomShort}</p> : null}
        {clipFile && !clipConsent ? <p role="status" className="text-xs text-ink-mute">Tick the consent box to start.</p> : null}
        <Button type="submit" tone="primary" size="lg" className="min-w-28" disabled={busy || !canStart} data-testid="start-submit-btn">
          {busy ? <Spinner /> : <ArrowRight size={18} aria-hidden />}
          Start
        </Button>
      </div>
    </form>
  );
}
