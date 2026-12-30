/**
 * File Description: Loads the script and existing voiceover, then follows narration revisions without replacing unsaved edits.
 * Inputs and outputs: Film and player controls -> editable story, selected voice, recording status and reload actions.
 * Used by: editor/src/components/ScriptEditor.tsx.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import type { Film } from "../../../src/dl/schema";
import type { StorySection } from "../../../backend/storyScript";
import type { NarrationLogEntry } from "../../../backend/narrationLog";
import type { VcdServiceStatus } from "../../../backend/vcdClient";
import { readStory } from "./readStory";
import { answerOf, reply } from "./ask";
import { voiceOf } from "./narration";

/** The server's view of the narration: the change list plus which lines already have a recording. */
interface NarrationState {
  revision: string;
  entries: NarrationLogEntry[];
  /** `recorded`: the chosen voice has this line stored. `heard`: the film says it now, in whichever voice. */
  lines: Array<{ text: string; recorded: boolean; heard: boolean }>;
  projectVoice?: string | null;
  voiceService?: VcdServiceStatus | null;
}

interface ScriptControls {
  audioRef: RefObject<HTMLAudioElement | null>;
  setAudioUrl: (url: string) => void;
}

export function useScriptLoading(
  film: Film,
  { audioRef, setAudioUrl }: ScriptControls,
) {
  const [selectedVoice, setSelectedVoice] = useState<string>(voiceOf(film));
  const userPickedVoiceRef = useRef<boolean>(false);
  // The story is the editable model; the tagged script is derived from it only when saving or recording,
  // so typing never round-trips through the parser (which would trim a trailing space as it is typed).
  const [story, setStory] = useState<StorySection[]>([]);
  const [dirty, setDirty] = useState<boolean>(false);
  const [narration, setNarration] = useState<NarrationState | null>(null);
  const [narrationStatus, setNarrationStatus] = useState<"loading" | "loaded" | "none">("loading");
  const [diskChanged, setDiskChanged] = useState<boolean>(false);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState<boolean>(true);
  const [statusMsg, setStatusMsg] = useState<{
    type: "success" | "error" | "info";
    text: string;
    /** Offers to have the new scenes designed. */
    design?: boolean;
  } | null>(null);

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
    setNarration(null);
    setNarrationStatus("loading");
    const currentFilm = filmRef.current;
    userPickedVoiceRef.current = false;
    setSelectedVoice(voiceOf(currentFilm));
    setDiskChanged(false);
    readStory(film.id)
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
  }, [film.id, audioRef, setAudioUrl, setSelectedVoice, userPickedVoiceRef]);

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
    const res = await reply<NarrationState>(`/api/narration/${film.id}?voice=${encodeURIComponent(selectedVoice)}`);
    if (res.status === 404) {
      setNarration(null);
      setNarrationStatus("none");
      return;
    }
    const data = answerOf(res, (status) => `Narration request failed (${status})`);
    setNarration(data);
    setNarrationStatus("loaded");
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
        const sections = await readStory(film.id);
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

  /** Reloads the story from disk, discarding unsaved edits. */
  const reloadFromDisk = async () => {
    if (loadError) setLoading(true);
    try {
      const sections = await readStory(film.id);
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

  return {
    selectedVoice, setSelectedVoice, userPickedVoiceRef,
    story, setStory, dirty, setDirty, narration, narrationStatus, diskChanged, setDiskChanged,
    loadError, loading, statusMsg, setStatusMsg, refreshNarration, reloadFromDisk,
  };
}
