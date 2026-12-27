/**
 * File Description: Story-first Script & Narration Studio. The script is shown as the plain story, one block per
 * paragraph, with the agent's visual and on-screen notes as collapsible notes beside each paragraph (the
 * [VISUAL]/[NARRATION]/[ON SCREEN] tags stay internal). It also lists every narration change made by the user or
 * the agent, shows which lines still need recording, triggers per-line voiceover synthesis via
 * /api/generate-voiceover, builds scenes via /api/parse-script-scenes, and prompts the agent via /api/prompt-agent.
 * Inputs and outputs: film manifest and update/navigation callbacks -> story editor UI, saved tagged script via /api/scripts/:id, voiceover playback, and agent prompts.
 * Used by: editor/src/screens/ScriptStage.tsx.
 */

import { useState, useEffect, useMemo, useRef } from "react";
import {
  FileEdit,
  Mic,
  Save,
  Sparkles,
  Loader2,
  X,
  Volume2,
  Download,
  Film as FilmIcon,
  Play,
  Pause,
  Plus,
  Trash2,
  Bot,
  Copy,
  Check,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  History,
  StickyNote,
} from "lucide-react";
import type { Film } from "../../../src/dl/schema";
import { Badge, Button, Skeleton, SkeletonRows } from "./ui";
import { usePaneDelivery, type PaneDeliveryView } from "../state/paneDelivery";
import { autoPromptBadge, createSingleFlight } from "../state/autoPromptState";
import { generateAgentPrompt } from "../../../backend/scriptIntake";
import { useStudioReadOnly } from "../state/studioAccess";
import { useFilmSave } from "../state/FilmSaveContext";
import { readStory } from "../state/readStory";
import { readResponseJson } from "../state/readResponseJson";
import { narrationLines, scriptToStory, storyToScript } from "../../../backend/storyScript";
import type { StoryParagraph, StorySection } from "../../../backend/storyScript";
import { formatTimecode } from "../utils/time";
import { editWritten, spokenPairs, stripSpokenMarkup } from "../../../src/dl/spokenMarkup";

interface ScriptEditorProps {
  film: Film;
  onUpdateFilm: (film: Film) => void;
  onNavigateToVideo?: () => void;
}

const DEFAULT_VOICE_ID = "vcd-my-voice";

const VOICES = [
  // OWNER CLONED VOICE (LOCAL VCD SERVICE)
  {
    id: "vcd-my-voice",
    name: "My voice",
    provider: "My Cloned Voice",
  },
  {
    id: "vcd-my-voice-hi",
    name: "My voice (Hindi / Hinglish)",
    provider: "My Cloned Voice",
  },

  // KOKORO LOCAL NEURAL VOICES (ONNX)
  {
    id: "kokoro-am_adam",
    name: "Kokoro: Adam (Crisp Explainer - Male)",
    provider: "Kokoro Neural",
  },
  {
    id: "kokoro-af_heart",
    name: "Kokoro: Heart (Default Narrative - Female)",
    provider: "Kokoro Neural",
  },
  {
    id: "kokoro-af_bella",
    name: "Kokoro: Bella (Warm Narrative - Female)",
    provider: "Kokoro Neural",
  },
  {
    id: "kokoro-af_sarah",
    name: "Kokoro: Sarah (Clear Professional - Female)",
    provider: "Kokoro Neural",
  },
  {
    id: "kokoro-am_michael",
    name: "Kokoro: Michael (Deep Narrative - Male)",
    provider: "Kokoro Neural",
  },
  {
    id: "kokoro-af_nicole",
    name: "Kokoro: Nicole (Dynamic Tech - Female)",
    provider: "Kokoro Neural",
  },
  {
    id: "kokoro-am_echo",
    name: "Kokoro: Echo (Cinematic - Male)",
    provider: "Kokoro Neural",
  },

  // DEEPGRAM AURA NEURAL VOICES
  {
    id: "aura-helios-en",
    name: "Deepgram: Helios (Tech Lead - Male)",
    provider: "Deepgram Aura",
  },
  {
    id: "aura-asteria-en",
    name: "Deepgram: Asteria (Clear Narrative - Female)",
    provider: "Deepgram Aura",
  },
  {
    id: "aura-luna-en",
    name: "Deepgram: Luna (Warm Explainer - Female)",
    provider: "Deepgram Aura",
  },
  {
    id: "aura-orion-en",
    name: "Deepgram: Orion (Deep Narrative - Male)",
    provider: "Deepgram Aura",
  },
  {
    id: "aura-arcas-en",
    name: "Deepgram: Arcas (Calm Technical - Male)",
    provider: "Deepgram Aura",
  },
  {
    id: "aura-angus-en",
    name: "Deepgram: Angus (Dynamic Fast - Male)",
    provider: "Deepgram Aura",
  },
  {
    id: "aura-athena-en",
    name: "Deepgram: Athena (Polished Corporate - Female)",
    provider: "Deepgram Aura",
  },

  // MACOS SYSTEM VOICES
  {
    id: "macos-daniel",
    name: "macOS: Daniel (UK English Male)",
    provider: "macOS System",
  },
  {
    id: "macos-samantha",
    name: "macOS: Samantha (US English Female)",
    provider: "macOS System",
  },
  {
    id: "macos-alex",
    name: "macOS: Alex (US Classic Male)",
    provider: "macOS System",
  },
  {
    id: "macos-eddy",
    name: "macOS: Eddy (UK English Male)",
    provider: "macOS System",
  },
  {
    id: "macos-flo",
    name: "macOS: Flo (UK English Female)",
    provider: "macOS System",
  },
];

/** One entry of the narration change list, as the server returns it. */
interface NarrationEntry {
  id: number;
  at: string;
  source: "user" | "agent";
  kind: "added" | "edited" | "removed";
  before?: string;
  after?: string;
}

/** Availability summary for the local vcd cloned-voice service. */
interface VoiceServiceStatus {
  available: boolean;
  url: string;
  voiceId: string | null;
  voiceName: string | null;
  message: string | null;
}

/** The server's view of the narration: the change list plus which lines already have a recording. */
interface NarrationState {
  revision: string;
  entries: NarrationEntry[];
  /** `recorded`: the chosen voice has this line stored. `heard`: the film says it now, in whichever voice. */
  lines: Array<{ text: string; recorded: boolean; heard: boolean }>;
  projectVoice?: string | null;
  voiceService?: VoiceServiceStatus | null;
}

/** True when a section's title is just the opening words of its first paragraph, so it need not be shown twice. */
function isDerivedTitle(section: StorySection): boolean {
  const first = section.paragraphs[0]?.narration.replace(/\s+/g, " ").trim() ?? "";
  return !section.title || first.startsWith(section.title.replace(/[.?!]+$/, ""));
}

/** Splits a notes textarea into its lines as typed (blank ones are dropped when the script is written, not while typing). */
function noteLines(value: string): string[] {
  return value.split("\n");
}

/** One narration paragraph with its collapsible visual and on-screen notes beside it. */
function StoryParagraphRow({
  paragraph,
  needsRecording,
  onChange,
  onAddBelow,
  onRemove,
}: {
  paragraph: StoryParagraph;
  needsRecording: boolean;
  onChange: (patch: Partial<StoryParagraph>) => void;
  onAddBelow: () => void;
  onRemove: () => void;
}) {
  const readOnly = useStudioReadOnly();
  const noteCount = [...paragraph.visual, ...paragraph.onScreen].filter((note) => note.trim()).length;
  const [open, setOpen] = useState<boolean>(noteCount > 0);
  const written = stripSpokenMarkup(paragraph.narration);
  const words = written.split(/\s+/).filter(Boolean).length;
  const pairs = [...new Map(spokenPairs(paragraph.narration).map((pair) => [`${pair.written}|${pair.spoken}`, pair])).values()];

  return (
    <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,260px)] gap-3 items-start" data-testid="story-paragraph">
      <div className="flex flex-col gap-1">
        <textarea
          readOnly={readOnly}
          value={written}
          onChange={(e) => onChange({ narration: editWritten(paragraph.narration, e.target.value.replace(/\s*\n+\s*/g, " ")) })}
          placeholder="Write what the narrator says..."
          aria-label="Narration paragraph"
          rows={Math.max(2, Math.ceil(written.length / 90))}
          className="w-full bg-paper border border-line p-3 text-sm leading-relaxed text-ink outline-hidden resize-none focus:border-select placeholder:text-ink-mute font-sans"
        />
        <div className="flex flex-wrap items-center gap-3 text-xs text-ink-soft">
          <span className="font-mono">{words} words</span>
          {needsRecording && paragraph.narration.trim() && (
            <span className="font-mono font-semibold text-ink bg-warn/10 border border-warn/40 px-2">needs recording</span>
          )}
          {pairs.length > 0 && (
            <span>The voice says {pairs.map((pair) => `"${pair.spoken}" for ${pair.written}`).join(", ")}</span>
          )}
          <button disabled={readOnly} onClick={onAddBelow} className="disabled:opacity-40 inline-flex items-center gap-1 hover:text-ink" title="Add a paragraph below">
            <Plus size={11} /> paragraph
          </button>
          <button disabled={readOnly} onClick={onRemove} className="disabled:opacity-40 inline-flex items-center gap-1 hover:text-ink" title="Remove this paragraph">
            <Trash2 size={11} /> remove
          </button>
        </div>
      </div>

      <div className="border border-line bg-paper-3">
        <button
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-ink"
        >
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <StickyNote size={12} /> Notes
          <span className="ml-auto font-mono font-normal text-ink-soft">{noteCount === 0 ? "empty" : `${noteCount}`}</span>
        </button>
        {open && (
          <div className="flex flex-col gap-2 px-2.5 pb-2.5">
            <label className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">
              Visual
              <textarea
                readOnly={readOnly}
                value={paragraph.visual.join("\n")}
                onChange={(e) => onChange({ visual: noteLines(e.target.value) })}
                placeholder="Your agent fills this in"
                rows={2}
                className="w-full bg-paper border border-line p-1.5 text-xs font-normal normal-case tracking-normal text-ink outline-hidden resize-none placeholder:text-ink-mute"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">
              On screen
              <textarea
                readOnly={readOnly}
                value={paragraph.onScreen.join("\n")}
                onChange={(e) => onChange({ onScreen: noteLines(e.target.value) })}
                placeholder="Your agent fills this in"
                rows={2}
                className="w-full bg-paper border border-line p-1.5 text-xs font-normal normal-case tracking-normal text-ink outline-hidden resize-none placeholder:text-ink-mute"
              />
            </label>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Story-first Script & Narration Editor component with scene building, agent prompting, and server-backed voiceover synthesis.
 */
export function ScriptEditor({
  film,
  onUpdateFilm,
  onNavigateToVideo,
}: ScriptEditorProps) {
  const readOnly = useStudioReadOnly();
  const saveFilm = useFilmSave();
  // The story is the editable model; the tagged script is derived from it only when saving or recording,
  // so typing never round-trips through the parser (which would trim a trailing space as it is typed).
  const [story, setStory] = useState<StorySection[]>([]);
  const [dirty, setDirty] = useState<boolean>(false);
  const [narration, setNarration] = useState<NarrationState | null>(null);
  const [diskChanged, setDiskChanged] = useState<boolean>(false);
  const [pasteText, setPasteText] = useState<string>("");
  const script = useMemo(() => storyToScript(story), [story]);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [generating, setGenerating] = useState<boolean>(false);
  const [buildingScenes, setBuildingScenes] = useState<boolean>(false);
  const [selectedVoice, setSelectedVoice] = useState<string>(film.voiceover?.voice || DEFAULT_VOICE_ID);
  const userPickedVoiceRef = useRef<boolean>(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);
  /** Why the server asks first: the film is spoken by the owner's own recording. */
  const [askToReplace, setAskToReplace] = useState<string | null>(null);

  // Agent Directing Directive & Prompt state
  const [agentDirective, setAgentDirective] = useState<{
    prompt: string;
    taskFile?: string;
    shotCount?: number;
    durationSec?: number;
  } | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState<boolean>(false);
  const [promptingAgent, setPromptingAgent] = useState<boolean>(false);
  const [lastDispatchResult, setLastDispatchResult] = useState<{
    channel: string;
    message: string;
    session?: string;
    pane?: PaneDeliveryView;
    /** True when the server reused a task that was already queued instead of creating another. */
    duplicate?: boolean;
  } | null>(null);
  const paneDelivery = usePaneDelivery(lastDispatchResult?.pane);
  // Held outside render state: a second click in the same tick still sees the first request in flight.
  const [autoPromptFlight] = useState(createSingleFlight);
  const autoPromptBadgeView = lastDispatchResult ? autoPromptBadge(lastDispatchResult.duplicate, paneDelivery) : null;

  const copyToClipboard = (text: string) => {
    if (typeof navigator !== "undefined" && navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(text);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 3000);
    }
  };

  const handlePromptAgentDirectly = (customInstruction?: string) =>
    autoPromptFlight.run(() => promptAgentOnce(customInstruction));

  const promptAgentOnce = async (customInstruction?: string) => {
    setPromptingAgent(true);
    setStatusMsg({
      type: "info",
      text: "⚡ Auto-prompter is transmitting directing instructions to your terminal coding agent...",
    });

    try {
      const res = await fetch("/api/prompt-agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filmId: film.id,
          filmTitle: film.title,
          event: customInstruction ? "custom_directive" : "auto_build_scenes",
          customInstruction,
          script,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to prompt agent");

      if (data.dispatch) {
        setLastDispatchResult(data.dispatch);
        setStatusMsg({
          type: "success",
          text: data.dispatch.duplicate
            ? "⚡ Auto-prompter already has this task: it was not queued twice, see the AUTO-PROMPTER bar above"
            : data.dispatch.pane
              ? "⚡ Auto-prompter has the task: its progress shows in the AUTO-PROMPTER bar above"
              : `⚡ ${data.dispatch.message || "Auto-prompted active coding agent in terminal!"}`,
        });
      }
    } catch (err: any) {
      setStatusMsg({
        type: "error",
        text: `Auto-prompter error: ${err.message}`,
      });
    } finally {
      setPromptingAgent(false);
    }
  };

  // Audio player state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const voiceSec = duration || film.voiceover?.durationSec || 0;
  const [playbackRate, setPlaybackRate] = useState<number>(1.0);

  // Keep the latest film available to the film-switch effect without forcing it to re-run on every edit
  const filmRef = useRef(film);
  useEffect(() => {
    filmRef.current = film;
  }, [film]);

  // Load existing script and audio on mount or when active film changes
  useEffect(() => {
    let isMounted = true;
    setLoading(true);
    setLoadError("");
    setStory([]);
    const currentFilm = filmRef.current;
    userPickedVoiceRef.current = false;
    setSelectedVoice(currentFilm.voiceover?.voice || DEFAULT_VOICE_ID);
    setDiskChanged(false);
    fetch(`/api/scripts/${film.id}`)
      .then(readStory)
      .then((sections) => {
        if (!isMounted) return;
        setStory(sections);
        setDirty(false);
        setLoading(false);
      })
      .catch((error) => {
        if (!isMounted) return;
        setLoadError(error instanceof Error ? error.message : String(error));
        setLoading(false);
      });

    // Check if voiceover audio already exists on disk
    const existingAudio =
      currentFilm.voiceover?.src || `videos/${film.id}/voiceover.wav`;
    fetch(existingAudio, { method: "HEAD" })
      .then((res) => {
        // The dev server answers an unknown path with the app page, so only an audio response counts as a recording.
        if (isMounted && res.ok && (res.headers.get("content-type") ?? "").startsWith("audio")) {
          setAudioUrl(`${existingAudio}?t=${Date.now()}`);
        }
      })
      .catch((error) => {
        if (isMounted) console.warn("[Studio] Could not check the existing voiceover", error);
      });

    const audio = audioRef.current;
    return () => {
      isMounted = false;
      if (audio) {
        audio.pause();
        audio.currentTime = 0;
      }
    };
  }, [film.id]);

  // Narration lines, in order: exactly what the voiceover will speak.
  const spokenBlocks = narrationLines(script);
  const spokenWords = stripSpokenMarkup(spokenBlocks.join(" ")).split(/\s+/).filter(Boolean);
  const paragraphCount = story.reduce((sum, section) => sum + section.paragraphs.length, 0);
  const unrecordedCount = narration ? narration.lines.filter((line) => !line.recorded).length : 0;
  // What the voiceover would actually say for each paragraph (quotes and markup removed), to tell whether it is recorded.
  const spokenByParagraph = useMemo(
    () =>
      new Map(
        story.flatMap((section) =>
          section.paragraphs.map((p): [string, string] => [
            p.id,
            narrationLines(storyToScript([{ id: "p", title: "p", paragraphs: [{ ...p, visual: [], onScreen: [] }] }]))[0] ?? "",
          ]),
        ),
      ),
    [story],
  );
  const silentCount = narration ? narration.lines.filter((line) => !line.recorded && !line.heard).length : 0;
  const recordedLines = new Set(narration ? narration.lines.filter((line) => line.recorded || line.heard).map((line) => line.text) : []);

  const revisionRef = useRef<string>("");
  const dirtyRef = useRef<boolean>(false);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  const refreshErrorRef = useRef<NonNullable<typeof statusMsg> | null>(null);
  const statusMsgRef = useRef(statusMsg);
  useEffect(() => {
    statusMsgRef.current = statusMsg;
  }, [statusMsg]);

  /**
   * Fetches the narration change list and recording status. A script that changed on disk behind the
   * editor's back (the agent wrote it) reloads into the story when nothing here is unsaved, and is
   * flagged otherwise.
   */
  const syncNarration = async (adopt: boolean) => {
    const res = await fetch(`/api/narration/${film.id}?voice=${encodeURIComponent(selectedVoice)}`);
    if (res.status === 404) return;
    const data = (await readResponseJson(res)) as (NarrationState & { ok?: boolean; error?: string }) | null;
    if (!res.ok || !data) throw new Error(data?.error || `Narration request failed (${res.status})`);
    setNarration(data);
    if (
      !userPickedVoiceRef.current &&
      !filmRef.current.voiceover?.voice &&
      data.projectVoice &&
      data.projectVoice !== selectedVoice
    ) {
      setSelectedVoice(data.projectVoice);
    }
    if (adopt || !revisionRef.current) {
      revisionRef.current = data.revision;
      return;
    }
    if (data.revision !== revisionRef.current) {
      if (dirtyRef.current) {
        setDiskChanged(true);
      } else {
        const scriptRes = await fetch(`/api/scripts/${film.id}`);
        const sections = await readStory(scriptRes);
        if (filmRef.current.id !== film.id) return;
        if (dirtyRef.current) {
          setDiskChanged(true);
          return;
        }
        setStory(sections);
        setLoadError("");
        revisionRef.current = data.revision;
        setDiskChanged(false);
      }
    }
  };

  /** Runs one narration sync, reporting a failing streak once and clearing that report when a sync succeeds. */
  const refreshNarration = async (adopt = false) => {
    try {
      await syncNarration(adopt);
    } catch (error) {
      if (refreshErrorRef.current || statusMsgRef.current) return;
      const message = { type: "error" as const, text: `Could not refresh narration. ${error instanceof Error ? error.message : String(error)}` };
      refreshErrorRef.current = message;
      setStatusMsg((current) => current ?? message);
      return;
    }
    const shown = refreshErrorRef.current;
    if (!shown) return;
    refreshErrorRef.current = null;
    setStatusMsg((current) => (current === shown ? null : current));
  };

  // Load the change list when the project or voice changes, and keep it fresh while the stage is open.
  useEffect(() => {
    revisionRef.current = "";
    void refreshNarration();
    const timer = setInterval(() => void refreshNarration(), 4000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [film.id, selectedVoice]);

  /** Replaces the story's edited paragraph and marks the script as having unsaved edits. */
  const updateParagraph = (sectionIdx: number, paraIdx: number, patch: Partial<StoryParagraph>) => {
    setStory((current) =>
      current.map((section, si) =>
        si !== sectionIdx ? section : { ...section, paragraphs: section.paragraphs.map((p, pi) => (pi === paraIdx ? { ...p, ...patch } : p)) },
      ),
    );
    setDirty(true);
  };

  /** Adds an empty paragraph below the given one (or a first section when the story is empty). */
  const addParagraphBelow = (sectionIdx: number, paraIdx: number) => {
    setStory((current) => {
      if (current.length === 0) {
        return [{ id: "part-1", title: "Part 1", paragraphs: [{ id: "part-1-1", narration: "", visual: [], onScreen: [] }] }];
      }
      return current.map((section, si) => {
        if (si !== sectionIdx) return section;
        const next = [...section.paragraphs];
        next.splice(paraIdx + 1, 0, { id: `${section.id}-new-${Date.now()}`, narration: "", visual: [], onScreen: [] });
        return { ...section, paragraphs: next };
      });
    });
    setDirty(true);
  };

  /** Removes a paragraph, and its section when it was the last one in it. */
  const removeParagraph = (sectionIdx: number, paraIdx: number) => {
    setStory((current) =>
      current
        .map((section, si) => (si !== sectionIdx ? section : { ...section, paragraphs: section.paragraphs.filter((_, pi) => pi !== paraIdx) }))
        .filter((section) => section.paragraphs.length > 0),
    );
    setDirty(true);
  };

  /** Turns pasted text (a plain story or an already tagged script) into story paragraphs. */
  const addPastedStory = () => {
    const pasted = scriptToStory(pasteText);
    if (pasted.length === 0) return;
    setStory((current) => [...current, ...pasted]);
    setPasteText("");
    setDirty(true);
  };

  /** Reloads the story from disk, discarding unsaved edits. */
  const reloadFromDisk = async () => {
    if (loadError) setLoading(true);
    try {
      const sections = await readStory(await fetch(`/api/scripts/${film.id}`));
      if (filmRef.current.id !== film.id) return;
      setStory(sections);
      setLoadError("");
      setDirty(false);
      setDiskChanged(false);
      await refreshNarration(true);
    } catch (error) {
      if (filmRef.current.id !== film.id) return;
      const text = error instanceof Error ? error.message : String(error);
      if (loadError) setLoadError(text);
      else setStatusMsg({ type: "error", text });
    } finally {
      if (loadError && filmRef.current.id === film.id) setLoading(false);
    }
  };

  /**
   * Saves the current script text to disk as videos/<projectId>/script.md.
   */
  const handleSaveScript = async () => {
    setSaving(true);
    setStatusMsg({ type: "info", text: "Saving screenplay script to disk..." });
    try {
      const res = await fetch(`/api/scripts/${film.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save script");
      setDirty(false);
      setDiskChanged(false);
      await refreshNarration(true);
      setStatusMsg({ type: "success", text: `Script saved to ${data.file}` });
      setTimeout(() => setStatusMsg(null), 3500);
    } catch (err: any) {
      setStatusMsg({ type: "error", text: `Error: ${err.message}` });
    } finally {
      setSaving(false);
    }
  };

  /**
   * Parses director timestamps, on-screen text, and visual directions into film shots.
   */
  const handleAutoBuildScenes = async () => {
    if (!script.trim()) {
      setStatusMsg({
        type: "error",
        text: "Please enter a script before building scenes.",
      });
      return;
    }
    setBuildingScenes(true);
    setStatusMsg({
      type: "info",
      text: "Parsing screenplay into video scenes, visual metaphors, and canvas nodes...",
    });
    try {
      const res = await fetch("/api/parse-script-scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          script,
          filmTitle: film.title,
          targetDurationSec: film.voiceover?.durationSec,
          projectId: film.id,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to parse scenes");

      if (!data.shots || data.shots.length === 0) {
        setStatusMsg({
          type: "error",
          text: "No video scenes were generated from the script. Please check your script content.",
        });
        return;
      }

      const updatedFilm: Film = {
        ...film,
        canvas: {
          nodes: data.nodes.length > 0 ? data.nodes : film.canvas.nodes,
          edges: data.edges.length > 0 ? data.edges : film.canvas.edges,
        },
        shots: data.shots,
      };

      onUpdateFilm(updatedFilm);

      const saved = await saveFilm(updatedFilm, "Update script");
      if (!saved.ok) throw new Error(saved.reason);

      const prompt = data.agentPrompt || generateAgentPrompt({
        projectId: film.id,
        filmTitle: film.title,
        shotCount: data.shots.length,
        durationSec: data.durationSec || film.voiceover?.durationSec,
      });

      setAgentDirective({
        prompt,
        taskFile: data.taskFile || `videos/${film.id}/director_task.md`,
        shotCount: data.shots.length,
        durationSec: data.durationSec || film.voiceover?.durationSec,
      });

      if (data.dispatch) {
        setLastDispatchResult(data.dispatch);
      }

      setStatusMsg({
        type: "success",
        text: data.dispatch?.ok
          ? `⚡ Built ${data.shots.length} scenes & ${data.dispatch.message}`
          : `Successfully built ${data.shots.length} video scenes and graph nodes from screenplay!`,
      });
      setTimeout(() => setStatusMsg(null), 6000);
    } catch (err: any) {
      setStatusMsg({
        type: "error",
        text: `Scene parsing error: ${err.message}`,
      });
    } finally {
      setBuildingScenes(false);
    }
  };

  const selectedVoiceLabel = VOICES.find((v) => v.id === selectedVoice)?.name ?? selectedVoice;

  /**
   * Synthesizes ONLY the spoken dialogue lines from the screenplay into a studio-grade .wav audio file.
   */
  const handleGenerateVoiceover = async (replaceOwnRecording = false) => {
    setAskToReplace(null);
    if (!script.trim()) {
      setStatusMsg({
        type: "error",
        text: "Please enter some script text before generating voiceover.",
      });
      return;
    }
    setGenerating(true);
    setStatusMsg({
      type: "info",
      text: `Recording ${unrecordedCount > 0 ? `${unrecordedCount} new or changed line${unrecordedCount === 1 ? "" : "s"}` : "the narration"} (${spokenWords.length} spoken words) using ${selectedVoiceLabel}...`,
    });
    try {
      const res = await fetch("/api/generate-voiceover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          script,
          voice: selectedVoice,
          projectId: film.id,
          ...(replaceOwnRecording ? { replaceOwnRecording } : {}),
        }),
      });
      const data = await res.json();
      if (res.status === 409 && data.code === "own_recording") {
        setStatusMsg(null);
        setAskToReplace(data.error);
        return;
      }
      if (!res.ok) throw new Error([data.error || "Voice synthesis failed", data.detail].filter(Boolean).join(" "));

      setAudioUrl(data.audioSrc);
      if (data.actualDurationSec) {
        setDuration(data.actualDurationSec);
      }

      // The server writes the film with the new voiceover and returns it with its revision; without one, the studio
      // builds that voiceover itself (its path is repo-relative under the film's package, as the server writes it).
      const serverWrote = Boolean(data.film && typeof data.rev === "string");
      const updatedFilm: Film = data.film || {
        ...film,
        shots: data.shots || film.shots,
        voiceover: {
          src: `videos/${film.id}/${data.filename}`,
          volume: 1.0,
          version: Date.now().toString(),
          speed: film.voiceover?.speed ?? 1.0,
          durationSec: data.actualDurationSec || data.estimatedDurationSec,
          voice: selectedVoice,
        },
        audioClips: undefined, // Clear stale clip overrides so fresh voiceover spine takes effect across the player
      };
      const prompt = data.agentPrompt || generateAgentPrompt({
        projectId: film.id,
        filmTitle: film.title,
        shotCount: data.shots?.length || updatedFilm.shots.length,
        durationSec: data.actualDurationSec || data.estimatedDurationSec,
      });

      setAgentDirective({
        prompt,
        taskFile: data.taskFile || `videos/${film.id}/director_task.md`,
        shotCount: data.shots?.length || updatedFilm.shots.length,
        durationSec: data.actualDurationSec || data.estimatedDurationSec,
      });

      if (data.dispatch) {
        setLastDispatchResult(data.dispatch);
      }

      // Lines another voice spoke because the selected one failed are said plainly, never passed off as the selected voice.
      const otherVoices: { voice: string; lines: number }[] = Array.isArray(data.otherVoices) ? data.otherVoices : [];
      const otherVoiceNote = otherVoices.length
        ? ` ${selectedVoiceLabel} was unavailable for ${otherVoices
            .map((v) => `${v.lines} line${v.lines === 1 ? "" : "s"} (spoken by ${VOICES.find((known) => known.id === v.voice)?.name ?? v.voice})`)
            .join(" and ")}.`
        : "";
      setStatusMsg({
        type: otherVoices.length ? "info" : "success",
        text: (data.dispatch?.ok
          ? `⚡ Synthesized voiceover (${data.actualDurationSec ? data.actualDurationSec.toFixed(1) : data.estimatedDurationSec}s) & ${data.dispatch.message}`
          : `Voiceover ready (${data.spokenWordCount} spoken words, ${data.actualDurationSec ? data.actualDurationSec.toFixed(1) : data.estimatedDurationSec}s)${
              data.lines ? `: ${data.lines.recorded} line${data.lines.recorded === 1 ? "" : "s"} recorded, ${data.lines.reused} kept as they were` : ""
            }.`) + otherVoiceNote,
      });
      setDirty(false);
      void refreshNarration(true);

      // One undo step. A film the server already wrote is adopted at its revision; saving it again would be based on
      // the revision before that write and come back as a conflict.
      const saved = await saveFilm(
        updatedFilm,
        "Record voiceover",
        serverWrote ? { savedAs: { rev: data.rev, order: typeof data.order === "number" ? data.order : 0 } } : {},
      );
      if (!saved.ok) setStatusMsg({ type: "error", text: `The voiceover was recorded but the film was not saved: ${saved.reason}` });

      if (audioRef.current) {
        audioRef.current.load();
        audioRef.current.play().catch((error) => {
          if (error?.name !== "AbortError") console.warn("[Studio] Could not autoplay the recording", error);
        });
      }
    } catch (err: any) {
      setStatusMsg({ type: "error", text: `Synthesis error: ${err.message}` });
    } finally {
      setGenerating(false);
    }
  };

  /**
   * Toggles audio playback for the generated voiceover track.
   */
  const togglePlayAudio = () => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
    } else {
      audioRef.current.play().catch((error) => {
        if (error?.name !== "AbortError") setStatusMsg({ type: "error", text: "Could not play the voiceover." });
      });
    }
  };

  if (loadError) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 p-6 text-sm text-ink">
        <p>{loadError}</p>
        <Button onClick={reloadFromDisk} disabled={loading}>Retry</Button>
      </div>
    );
  }

  return (
    <div className="w-full h-full bg-paper text-ink flex flex-col p-workspace overflow-y-auto font-sans">
      {/* Top Header & Project Metadata */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-line">
        <div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <FileEdit size={18} className="text-select-text" />
            <h2 className="whitespace-nowrap text-lg font-semibold">
              Script & Voiceover Studio
            </h2>
            <span className="text-xs bg-paper-3 text-ink-soft border border-line px-2.5 py-0.5 font-mono">
              {film.id}
            </span>
          </div>
          <p className="text-xs text-ink-soft mt-1">
            Write your story as paragraphs. Your agent adds the visuals and
            on-screen text beside them; the voiceover is recorded line by line.
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            onClick={handleSaveScript}
            disabled={readOnly || saving || loading}
          >
            {saving ? (
              "Saving..."
            ) : (
              <>
                <Save size={13} /> Save Script
              </>
            )}
          </Button>

          <Button
            onClick={handleAutoBuildScenes}
            disabled={readOnly || buildingScenes || loading || !script.trim()}
            tone="select"
            title="Automatically parse timestamped scenes into video shots and dispatch to terminal AI agent"
          >
            {buildingScenes ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Sparkles size={13} />
            )}
            <span>
              {buildingScenes
                ? "Parsing & Prompting..."
                : "Auto-Build Scenes from Script"}
            </span>
          </Button>

          <Button
            onClick={() => handlePromptAgentDirectly()}
            disabled={readOnly || promptingAgent || loading}
            className="bg-info/10 hover:bg-info/20"
            title="Automatically dispatch current directing prompt into active terminal coding agent in tmux session"
          >
            {promptingAgent ? (
              <Loader2 size={13} className="animate-spin text-ink" />
            ) : (
              <Bot size={13} className="text-ink" />
            )}
            <span>{promptingAgent ? "Prompting..." : "⚡ Auto-Prompt Agent"}</span>
          </Button>

          <Button
            onClick={() => void handleGenerateVoiceover()}
            disabled={readOnly || generating || loading || !script.trim()}
            tone="primary"
          >
            <Mic size={13} className={generating ? "animate-pulse" : ""} />
            <span>
              {generating
                ? "Synthesizing Audio..."
                : "Generate Voiceover (.wav)"}
            </span>
          </Button>
        </div>
      </div>

      {/* Live Auto-Prompter Dispatch Status */}
      {lastDispatchResult && (
        <div className="mt-3 px-3.5 py-2.5 bg-success/20 border border-line flex items-center justify-between font-mono text-xs">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-success animate-ping" />
            <span className="font-semibold text-ink">AUTO-PROMPTER:</span>
            <span className="text-ink">
              {paneDelivery?.state === "sent" && !paneDelivery.duplicate
                ? `Prompt sent to your ${paneDelivery.agent} agent`
                : lastDispatchResult.message}
            </span>
            {autoPromptBadgeView && (
              <Badge tone={autoPromptBadgeView.tone} title={autoPromptBadgeView.title}>
                {autoPromptBadgeView.label}
              </Badge>
            )}
            {paneDelivery?.state === "failed" && <span className="text-ink-soft">{paneDelivery.error}</span>}
          </div>
          <button
            onClick={() => setLastDispatchResult(null)}
            className="text-ink-soft hover:text-ink text-xs ml-2 p-0.5"
            title="Dismiss status"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Agent Directing Bridge Banner */}
      {agentDirective && (
        <div className="mt-4 bg-paper-2 border border-line p-4 flex flex-col gap-3 font-sans">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="p-2 bg-primary border border-line text-primary-ink">
                <Bot size={18} />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-ink tracking-tight flex items-center gap-2">
                  <span>🎬 Agent Directing Prompt Ready</span>
                  <span className="text-xs font-mono bg-success/25 border border-line text-ink px-1.5 py-0.5 font-semibold">
                    ACTIVE DIRECTIVE
                  </span>
                </h3>
                <p className="text-xs text-ink-soft mt-0.5">
                  Narration audio spine and base scene timing are compiled. Pass this directive to the coding agent in your terminal to design the visual metaphors, custom SVGs, and B-roll.
                </p>
              </div>
            </div>
            <button
              onClick={() => setAgentDirective(null)}
              className="text-ink-soft hover:text-ink p-1"
              title="Dismiss directive banner"
            >
              <X size={16} />
            </button>
          </div>

          <div className="relative bg-sunken border border-line p-3 rounded-none">
            <pre className="text-xs font-mono text-ink whitespace-pre-wrap select-all leading-relaxed overflow-x-auto max-h-36">
              {agentDirective.prompt}
            </pre>
          </div>

          <div className="flex items-center justify-between flex-wrap gap-2 pt-1">
            <div className="flex items-center gap-2.5">
              <button
                onClick={() => copyToClipboard(agentDirective.prompt)}
                className="inline-flex h-8 items-center gap-2 rounded-lg border border-line px-3 font-sans text-xs font-semibold transition-colors duration-nb ease-nb bg-primary text-primary-ink"
              >
                {copiedPrompt ? (
                  <>
                    <Check size={13} />
                    <span>Copied to Clipboard!</span>
                  </>
                ) : (
                  <>
                    <Copy size={13} />
                    <span>Copy Agent Prompt</span>
                  </>
                )}
              </button>
              {agentDirective.taskFile && (
                <span className="text-xs font-mono text-ink-soft">
                  Saved: <span className="font-semibold text-ink">{agentDirective.taskFile}</span> & <span className="font-semibold text-ink">.aideos_task.md</span>
                </span>
              )}
            </div>

            {onNavigateToVideo && (
              <button
                onClick={onNavigateToVideo}
                className="inline-flex h-8 items-center gap-2 rounded-lg border border-line px-3 font-sans text-xs font-semibold transition-colors duration-nb ease-nb bg-paper-3 text-ink"
              >
                <span>Open Studio Timeline</span>
                <ArrowRight size={13} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Status banner */}
      {askToReplace && (
        <div role="alert" data-testid="ask-replace-recording" className="mt-4 flex flex-wrap items-center gap-3 border border-line bg-info/25 p-3 text-xs font-medium text-ink">
          <span className="min-w-0 flex-1 basis-64">{askToReplace}</span>
          <Button size="sm" tone="primary" onClick={() => setAskToReplace(null)}>
            Keep my recording
          </Button>
          <Button size="sm" tone="ghost" onClick={() => void handleGenerateVoiceover(true)}>
            Replace it with {selectedVoiceLabel}
          </Button>
        </div>
      )}

      {statusMsg && (
        <div
          className={`mt-4 p-3 border text-xs font-medium flex items-center justify-between transition-all ${
            statusMsg.type === "success"
              ? "bg-success/25 border border-line text-ink"
              : statusMsg.type === "error"
                ? "bg-danger/25 border border-line text-ink"
                : "bg-info/25 border border-line text-ink"
          }`}
        >
          <span>{statusMsg.text}</span>
          <button
            onClick={() => setStatusMsg(null)}
            className="text-ink-soft hover:text-ink px-2"
          >
            <X size={14} className="hover:text-ink" />
          </button>
        </div>
      )}

      {/* Main Grid: Script Editor + Settings */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 mt-6 flex-1 min-h-0">
        {/* LEFT 3 COLS: Big Screenplay Editor */}
        <div className="lg:col-span-3 flex flex-col gap-3 min-h-[420px]">
          {/* Story header bar */}
          <div className="flex items-center justify-between bg-paper-3 border border-line px-4 py-2 flex-wrap gap-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-soft">
              {loading ? <Skeleton className="w-48" /> : (
                <>
                  <span className="whitespace-nowrap">
                    <strong>Paragraphs:</strong>{" "}
                    <span className="text-ink font-mono font-semibold">{paragraphCount}</span>
                  </span>
                  <span className="whitespace-nowrap">
                    <strong>Spoken:</strong>{" "}
                    <span className="text-ink font-mono font-semibold">{spokenWords.length} words</span>
                  </span>
                  <span className="whitespace-nowrap">
                    <strong>Duration:</strong>{" "}
                    {voiceSec > 0 ? (
                      <span className="text-ink font-mono font-semibold">{formatTimecode(voiceSec)}</span>
                    ) : (
                      <span className="text-ink-soft">no voice yet</span>
                    )}
                  </span>
                </>
              )}
              {dirty && (
                <span className="text-xs bg-warn/40 text-ink px-2 py-0.5 border border-line font-medium">
                  Unsaved edits
                </span>
              )}
            </div>
          </div>

          {diskChanged && (
            <div className="px-3.5 py-2.5 bg-info/25 border border-line text-xs flex items-center justify-between gap-3" role="status">
              <span>Your agent changed the script while you had unsaved edits here. Save to keep yours, or reload to see the agent's version.</span>
              <button onClick={reloadFromDisk} className="border border-line px-2.5 py-1 font-semibold text-xs bg-paper-3">
                Reload
              </button>
            </div>
          )}

          {/* The story: one block per paragraph, notes beside it */}
          <div className="flex-1 relative bg-paper-3 border-x border-b border-line overflow-hidden flex flex-col">
            <div className="w-full h-full min-h-[380px] p-4 bg-paper overflow-y-auto flex flex-col gap-5" data-testid="story-editor">
              {loading && <SkeletonRows label="Loading the story..." rows={5} />}

              {!loading && readOnly && story.length === 0 && <p>This project has no script yet.</p>}
              {!loading && !readOnly && story.length === 0 && (
                <div className="flex flex-col gap-3" data-testid="story-empty">
                  <p className="text-sm text-ink">
                    This project has no script yet. Write or paste your story below (paragraphs, and markers like
                    <code className="mx-1 text-ink">#Start</code> or <code className="mx-1 text-ink">#Conclusion</code> if you like),
                    or ask your agent to write it for you.
                  </p>
                  <textarea
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    placeholder={"#Start\nOne idea per paragraph...\n\n#Conclusion\nHow it ends."}
                    aria-label="Paste your story"
                    rows={8}
                    className="w-full bg-paper-3 border border-line p-3 text-sm text-ink outline-hidden focus:border-select resize-y placeholder:text-ink-mute"
                  />
                  <div className="flex gap-2">
                    <button
                      onClick={addPastedStory}
                      disabled={!pasteText.trim()}
                      className="inline-flex h-8 items-center gap-2 rounded-lg border border-line px-3 text-xs font-semibold bg-primary text-primary-ink disabled:opacity-40"
                    >
                      <Plus size={13} /> Add to story
                    </button>
                    <button
                      onClick={() => addParagraphBelow(0, 0)}
                      className="inline-flex h-8 items-center gap-2 rounded-lg border border-line px-3 text-xs font-semibold bg-paper-3 text-ink"
                    >
                      Start with a blank paragraph
                    </button>
                  </div>
                </div>
              )}

              {story.map((section, si) => (
                <section key={section.id} className="flex flex-col gap-3" data-testid="story-section">
                  {(!isDerivedTitle(section) || section.timeStart) && (
                    <div className="flex items-center gap-2 border-b border-line pb-1">
                      {!isDerivedTitle(section) && <h3 className="text-sm font-semibold tracking-tight text-ink">{section.title}</h3>}
                      {section.timeStart && section.timeEnd && (
                        <span className="text-xs bg-paper-3 text-ink-soft border border-line px-2 py-0.5 font-mono">
                          {section.timeStart}-{section.timeEnd}
                        </span>
                      )}
                    </div>
                  )}
                  {section.paragraphs.map((paragraph, pi) => (
                    <StoryParagraphRow
                      key={paragraph.id}
                      paragraph={paragraph}
                      needsRecording={narration !== null && Boolean(spokenByParagraph.get(paragraph.id)) && !recordedLines.has(spokenByParagraph.get(paragraph.id) ?? "")}
                      onChange={(patch) => updateParagraph(si, pi, patch)}
                      onAddBelow={() => addParagraphBelow(si, pi)}
                      onRemove={() => removeParagraph(si, pi)}
                    />
                  ))}
                </section>
              ))}
            </div>
          </div>

          {/* AUDIO PLAYER EMBEDDED BELOW SCRIPT */}
          {audioUrl && (
            <div className="mt-2 bg-paper-3 border border-line p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 bg-select/20 text-select-text flex items-center justify-center font-semibold text-sm">
                    <Volume2 size={16} className="text-select-text" />
                  </div>
                  <div>
                    <h4 className="text-sm font-semibold text-ink">
                      Generated Voiceover Audio
                    </h4>
                    <p className="text-xs text-ink-soft font-mono break-all">
                      videos/{film.id}/voiceover.wav ({formatTimecode(duration)}) ·{" "}
                      {spokenWords.length} spoken words
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <a
                    href={audioUrl}
                    download={`voiceover_${film.id}.wav`}
                    className="text-xs px-3 py-1.5 bg-paper-3 hover:bg-sunken border border-line text-ink hover:text-ink font-medium flex items-center gap-1.5"
                  >
                    <Download size={13} /> Download .wav
                  </a>
                  {onNavigateToVideo && (
                    <button
                      onClick={() => {
                        if (audioRef.current) {
                          audioRef.current.pause();
                          setIsPlaying(false);
                        }
                        onNavigateToVideo();
                      }}
                      className="text-xs px-3 py-1.5 bg-success hover:bg-success text-select-ink font-semibold flex items-center gap-1.5"
                    >
                      <FilmIcon size={13} /> View in Video Player
                    </button>
                  )}
                </div>
              </div>

              {/* Hidden Native Audio Element */}
              <audio
                ref={audioRef}
                src={audioUrl}
                onTimeUpdate={() => {
                  if (audioRef.current)
                    setCurrentTime(audioRef.current.currentTime);
                }}
                onLoadedMetadata={() => {
                  if (audioRef.current) setDuration(audioRef.current.duration);
                }}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => {
                  setIsPlaying(false);
                  setCurrentTime(0);
                }}
              />

              {/* Custom High-Fidelity Audio Controls */}
              <div className="flex items-center gap-4 bg-paper border border-line p-3">
                <button
                  onClick={togglePlayAudio}
                  className="w-10 h-10 bg-select hover:bg-select text-select-ink flex items-center justify-center font-semibold text-sm nb-interactive shrink-0"
                  title={isPlaying ? "Pause audio" : "Play voiceover"}
                >
                  {isPlaying ? (
                    <Pause size={14} className="fill-current" />
                  ) : (
                    <Play size={14} className="fill-current" />
                  )}
                </button>

                <span className="text-xs font-mono text-ink-soft w-12 text-right">
                  {formatTimecode(currentTime)}
                </span>

                <input
                  type="range"
                  min={0}
                  max={duration || 100}
                  step={0.1}
                  value={currentTime}
                  onChange={(e) => {
                    const newTime = parseFloat(e.target.value);
                    setCurrentTime(newTime);
                    if (audioRef.current)
                      audioRef.current.currentTime = newTime;
                  }}
                  aria-label="Voiceover playback position"
                  className="flex-1 accent-select cursor-pointer h-1.5 bg-sunken"
                />

                <span className="text-xs font-mono text-ink w-12">
                  {formatTimecode(duration)}
                </span>

                <div className="flex items-center gap-1 bg-paper-3 p-0.5 border border-line">
                  {[1.0, 1.25, 1.5].map((speed) => (
                    <button
                      key={speed}
                      onClick={() => {
                        setPlaybackRate(speed);
                        if (audioRef.current)
                          audioRef.current.playbackRate = speed;
                      }}
                      className={`text-xs px-2 py-0.5 font-mono ${
                        playbackRate === speed
                          ? "bg-select text-select-ink font-semibold"
                          : "text-ink-soft hover:text-ink"
                      }`}
                    >
                      {speed}x
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* RIGHT 1 COL: Voice Settings & Workflow Guide */}
        <div className="flex flex-col gap-4">
          {/* Voice Model Selector Card */}
          <div className="bg-paper-3 border border-line p-4 flex flex-col gap-3">
            <h3 className="text-sm font-semibold text-ink flex items-center gap-1.5">
              <Mic size={15} className="text-select-text" /> AI Voice Synthesis
              Engine
            </h3>
            <p className="text-xs text-ink-soft">
              Defaults to your local cloned voice (My voice), or pick Kokoro ONNX, Deepgram Aura, or macOS voices:
            </p>

            <select
              disabled={readOnly}
              value={selectedVoice}
              onChange={(e) => {
                userPickedVoiceRef.current = true;
                setSelectedVoice(e.target.value);
              }}
              aria-label="Narration voice"
              data-testid="voice-selector"
              className="w-full bg-paper-3 border border-line p-2.5 text-xs text-ink outline-hidden focus:border-select font-medium"
            >
              <optgroup label="My Cloned Voice (Local vcd)">
                {VOICES.filter((v) => v.provider === "My Cloned Voice").map(
                  (v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ),
                )}
              </optgroup>
              <optgroup label="Kokoro Local Neural (ONNX)">
                {VOICES.filter((v) => v.provider === "Kokoro Neural").map(
                  (v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ),
                )}
              </optgroup>
              <optgroup label="Deepgram Aura Neural">
                {VOICES.filter((v) => v.provider === "Deepgram Aura").map(
                  (v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ),
                )}
              </optgroup>
              <optgroup label="macOS System High-Definition">
                {VOICES.filter((v) => v.provider === "macOS System").map(
                  (v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ),
                )}
              </optgroup>
              {!VOICES.some((v) => v.id === selectedVoice) && (
                <optgroup label="Saved Project Voice">
                  <option value={selectedVoice}>{selectedVoice}</option>
                </optgroup>
              )}
            </select>

            {selectedVoice.startsWith("vcd-") && narration?.voiceService && !narration.voiceService.available && (
              <div
                className="p-2.5 bg-warn/10 border border-warn/40 text-xs text-ink space-y-1"
                role="status"
                data-testid="vcd-unavailable-notice"
              >
                <div className="font-semibold">Local voice service not reachable</div>
                <p className="text-ink-soft leading-relaxed">
                  {narration.voiceService.message || `Start the local vcd service at ${narration.voiceService.url} with \`vcd serve\`, or choose another voice above.`}
                </p>
              </div>
            )}

            {selectedVoice.startsWith("vcd-") && narration?.voiceService?.available && (
              <div
                className="px-2.5 py-1.5 bg-success/20 border border-line text-xs text-ink"
                data-testid="vcd-ready-notice"
              >
                My voice ready via local service ({narration.voiceService.url})
              </div>
            )}

            <div className="p-2.5 bg-paper-3 border border-line text-xs text-ink-soft space-y-1">
              <div>
                {loading ? <Skeleton className="w-2/3" /> : (
                  <>• <strong>Spoken Narration:</strong> {spokenWords.length} spoken dialogue words</>
                )}
              </div>
              <div>
                • <strong>Location:</strong>{" "}
                <code className="text-ink break-all">
                  videos/{film.id}/voiceover.wav
                </code>
              </div>
            </div>
          </div>

          {/* Narration change list */}
          <div className="bg-paper-3 border border-line p-4 flex flex-col gap-3" data-testid="narration-changes">
            <h3 className="text-sm font-semibold text-ink flex items-center gap-1.5">
              <History size={15} className="text-select-text" /> Narration changes
            </h3>
            <p className="text-xs text-ink-soft">
              {narration
                ? silentCount === 0
                  ? "Every narration line has a recording."
                  : `${silentCount} of ${narration.lines.length} line${narration.lines.length === 1 ? "" : "s"} need recording.`
                : "Loading..."}
            </p>
            {narration && narration.entries.length === 0 && (
              <p className="text-xs text-ink-soft border-t border-line pt-2">
                No changes yet. Edits you or your agent make to the narration are listed here.
              </p>
            )}
            {narration && narration.entries.length > 0 && (
              <ul className="flex flex-col gap-2 border-t border-line pt-2 max-h-72 overflow-y-auto">
                {narration.entries.map((entry) => (
                  <li key={entry.id} className="text-xs text-ink flex flex-col gap-0.5" data-testid="narration-change">
                    <div className="flex items-center gap-1.5">
                      <span className={`font-mono font-semibold px-1.5 border border-line ${entry.source === "agent" ? "bg-info/40" : "bg-success/30"}`}>
                        {entry.source === "agent" ? "Agent" : "You"}
                      </span>
                      <span className="font-semibold">{entry.kind}</span>
                      <span className="ml-auto font-mono text-ink-soft">{new Date(entry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                    </div>
                    {entry.before !== undefined && <div className="text-ink-soft line-through break-words">{stripSpokenMarkup(entry.before)}</div>}
                    {entry.after !== undefined && <div className="break-words">{stripSpokenMarkup(entry.after)}</div>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
