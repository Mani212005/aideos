/**
 * File Description: Owns both independent Paper Page scripts (Full film and Short): loading, editing with Undo, debounced autosave and flush-on-unload, external disk-change alerts, narration history, scene building, and computer-voice generation.
 * Inputs and outputs: Film, active shape, readOnly flag and Studio callbacks -> per-shape PaperDoc state, edit/undo/save actions, narration summary, build scenes and voice synthesis controls.
 * Used by: editor/src/components/paper/PaperPage.tsx.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Film } from "../../../../src/dl/schema";
import type { NarrationLogEntry } from "../../../../backend/narrationLog";
import type { VcdServiceStatus } from "../../../../backend/vcdClient";
import { isDesigned } from "../../../../backend/scriptToFilm";
import { voiceTrouble } from "../../../../backend/voiceTrouble";
import { answerOf, reply } from "../../state/ask";
import { useFilmSave } from "../../state/FilmSaveContext";
import { buildScenes, previewScript, speakScript, wakeVoice, storeScript, undoShortScenes, voiceOf } from "../../state/narration";
import { readScriptFile } from "../../state/readStory";
import { isKnownVoice, VOICE_GROUPS, voiceLabelOf } from "../../state/voiceCatalog";
import {
  emptyPaperDoc,
  parsePaperDoc,
  serializePaperDoc,
  type PaperDoc,
} from "./paperModel";

export type ScriptShape = "long" | "reel";

/** A voice that was made and waits to be listened to. It goes when the script or the voice changes, so what is used is what was heard. */
export interface MadeVoice {
  id: string;
  script: string;
  voice: string;
  url: string;
  durationSec: number;
}

interface NarrationApiReply {
  revision: string;
  entries: NarrationLogEntry[];
  lines: Array<{ text: string; recorded: boolean; heard: boolean }>;
  projectVoice?: string | null;
  voiceService?: VcdServiceStatus | null;
}

interface UndoEntry {
  doc: PaperDoc;
  label: string;
  at: number;
  coalesceKey?: string;
}

export interface PaperScriptUndo {
  canUndo: boolean;
  label: string | null;
  undo: () => void;
}

interface UsePaperScriptsInput {
  film: Film;
  reelFilm: Film | null;
  activeShape: ScriptShape;
  bothShapes: boolean;
  readOnly: boolean;
  onUpdateFilm: (next: Film) => void;
  onRefreshFilm: () => Promise<void>;
  onNotify: (tone: "success" | "warn" | "danger" | "info", message: string) => void;
  onUndoHandle?: (handle: PaperScriptUndo | null) => void;
}

const AUTOSAVE_MS = 550;
const COALESCE_MS = 900;
const MAX_UNDO = 80;

/** Ensures an editable doc always has at least one paragraph/line slot to type in. */
function editableDoc(doc: PaperDoc): PaperDoc {
  return doc.paragraphs.length > 0 ? doc : emptyPaperDoc();
}

/** Clones a PaperDoc with fresh paragraph/line ids (used by one-click "Start from full film"). */
function cloneAsShortDraft(source: PaperDoc): PaperDoc {
  const stamp = Date.now().toString(36);
  return {
    notReadAloud: [],
    paragraphs: source.paragraphs.map((p, pi) => ({
      ...p,
      id: `short-p-${stamp}-${pi}`,
      sectionId: `short-s-${pi + 1}`,
      lines: p.lines.map((l, li) => ({
        id: `short-ln-${stamp}-${pi}-${li}`,
        text: l.text,
      })),
    })),
  };
}

export function usePaperScripts({
  film,
  reelFilm,
  activeShape,
  bothShapes,
  readOnly,
  onUpdateFilm,
  onRefreshFilm,
  onNotify,
  onUndoHandle,
}: UsePaperScriptsInput) {
  const saveFilm = useFilmSave();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [docs, setDocs] = useState<Record<ScriptShape, PaperDoc>>({
    long: emptyPaperDoc(),
    reel: emptyPaperDoc(),
  });
  const [dirty, setDirty] = useState<Record<ScriptShape, boolean>>({ long: false, reel: false });
  const [saving, setSaving] = useState<Record<ScriptShape, boolean>>({ long: false, reel: false });
  const [diskChanged, setDiskChanged] = useState<Record<ScriptShape, boolean>>({ long: false, reel: false });
  const [undoStacks, setUndoStacks] = useState<Record<ScriptShape, UndoEntry[]>>({ long: [], reel: [] });

  const [narrationByShape, setNarrationByShape] = useState<Record<ScriptShape, NarrationApiReply | null>>({
    long: null,
    reel: null,
  });
  const [narrationStatus, setNarrationStatus] = useState<Record<ScriptShape, "loading" | "loaded" | "none">>({
    long: "loading",
    reel: "loading",
  });

  const [selectedVoice, setSelectedVoice] = useState<string>(() => voiceOf(film));
  const userPickedVoiceRef = useRef(false);
  const [tryingVoice, setTryingVoice] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [askToReplace, setAskToReplace] = useState<string | null>(null);
  const [made, setMade] = useState<Record<ScriptShape, MadeVoice | null>>({ long: null, reel: null });
  const [making, setMaking] = useState<"waking" | "speaking" | null>(null);
  const [buildingScenes, setBuildingScenes] = useState(false);
  const [askRebuild, setAskRebuild] = useState(false);
  const [shortSnapshotUndoCount, setShortSnapshotUndoCount] = useState(0);
  const [statusBanner, setStatusBanner] = useState<{
    type: "success" | "error" | "info";
    text: string;
    design?: boolean;
    designShape?: ScriptShape;
  } | null>(null);

  const filmRef = useRef(film);
  const reelFilmRef = useRef(reelFilm);
  const docsRef = useRef(docs);
  const dirtyRef = useRef(dirty);
  const revisionRef = useRef<Record<ScriptShape, string>>({ long: "", reel: "" });
  const saveTimerRef = useRef<Record<ScriptShape, number | null>>({ long: null, reel: null });

  useEffect(() => { filmRef.current = film; }, [film]);
  useEffect(() => { reelFilmRef.current = reelFilm; }, [reelFilm]);
  useEffect(() => { docsRef.current = docs; }, [docs]);
  useEffect(() => { dirtyRef.current = dirty; }, [dirty]);

  // Load both Full film and Short scripts when the open film changes.
  const loadAll = useCallback(async (filmId: string) => {
    setLoading(true);
    setLoadError("");
    setDiskChanged({ long: false, reel: false });
    setDirty({ long: false, reel: false });
    setUndoStacks({ long: [], reel: [] });
    setNarrationByShape({ long: null, reel: null });
    setNarrationStatus({ long: "loading", reel: "loading" });
    setAskRebuild(false);
    setAskToReplace(null);
    setStatusBanner(null);
    setShortSnapshotUndoCount(0);
    revisionRef.current = { long: "", reel: "" };

    try {
      const longLoaded = await readScriptFile(filmId, "long");
      const reelLoaded = bothShapes
        ? await readScriptFile(filmId, "reel").catch(() => ({ script: "", sections: [], hasOwnShortScript: false }))
        : { script: "", sections: [], hasOwnShortScript: false };
      if (filmRef.current.id !== filmId) return;
      const nextLong = editableDoc(parsePaperDoc(longLoaded.script));
      const nextReel = editableDoc(parsePaperDoc(reelLoaded.script));
      setDocs({ long: nextLong, reel: nextReel });
      setLoading(false);
    } catch (err) {
      if (filmRef.current.id !== filmId) return;
      setLoadError(err instanceof Error ? err.message : String(err));
      setLoading(false);
    }
  }, [bothShapes]);

  useEffect(() => {
    userPickedVoiceRef.current = false;
    setSelectedVoice(voiceOf(filmRef.current));
    void loadAll(film.id);
    const timers = saveTimerRef.current;
    return () => {
      for (const shape of ["long", "reel"] as const) {
        if (timers[shape] !== null) {
          window.clearTimeout(timers[shape]!);
          timers[shape] = null;
        }
      }
    };
  }, [film.id, loadAll]);

  /** Saves one shape immediately to disk (script.md or reel/script.md). */
  const saveShapeNow = useCallback(async (shape: ScriptShape, overrideDoc?: PaperDoc): Promise<boolean> => {
    if (readOnly) return true;
    if (saveTimerRef.current[shape] !== null) {
      window.clearTimeout(saveTimerRef.current[shape]!);
      saveTimerRef.current[shape] = null;
    }
    const targetDoc = overrideDoc ?? docsRef.current[shape];
    const serialized = serializePaperDoc(targetDoc);
    const currentFilmId = filmRef.current.id;
    setSaving((prev) => ({ ...prev, [shape]: true }));
    try {
      const mark = await storeScript(currentFilmId, serialized, shape);
      if (filmRef.current.id === currentFilmId) {
        revisionRef.current[shape] = mark;
        setDirty((prev) => ({ ...prev, [shape]: false }));
        setDiskChanged((prev) => ({ ...prev, [shape]: false }));
      }
      return true;
    } catch (err) {
      onNotify("danger", `Could not save script: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    } finally {
      if (filmRef.current.id === currentFilmId) {
        setSaving((prev) => ({ ...prev, [shape]: false }));
      }
    }
  }, [onNotify, readOnly]);

  /** Schedules a debounced autosave for one shape. */
  const scheduleAutosave = useCallback((shape: ScriptShape) => {
    if (readOnly) return;
    if (saveTimerRef.current[shape] !== null) {
      window.clearTimeout(saveTimerRef.current[shape]!);
    }
    saveTimerRef.current[shape] = window.setTimeout(() => {
      saveTimerRef.current[shape] = null;
      void saveShapeNow(shape);
    }, AUTOSAVE_MS);
  }, [readOnly, saveShapeNow]);

  // Flush any dirty edits via keepalive fetch on pagehide / beforeunload so reload while writing never loses text.
  useEffect(() => {
    if (readOnly) return;
    const flushDirty = () => {
      const filmId = filmRef.current.id;
      for (const shape of ["long", "reel"] as const) {
        if (!dirtyRef.current[shape]) continue;
        const script = serializePaperDoc(docsRef.current[shape]);
        const qs = shape === "reel" ? "?format=reel" : "";
        try {
          void fetch(`/api/scripts/${encodeURIComponent(filmId)}${qs}`, {
            method: "POST",
            keepalive: true,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ script, format: shape }),
          });
        } catch {
          // Best-effort flush on tab close/reload.
        }
      }
    };
    window.addEventListener("pagehide", flushDirty);
    window.addEventListener("beforeunload", flushDirty);
    return () => {
      window.removeEventListener("pagehide", flushDirty);
      window.removeEventListener("beforeunload", flushDirty);
      flushDirty();
    };
  }, [readOnly]);

  /** Applies an edit to the active shape, pushing an undo step and scheduling autosave. */
  const editShape = useCallback((
    shape: ScriptShape,
    updater: (prev: PaperDoc) => PaperDoc,
    label: string,
    coalesceKey?: string,
  ) => {
    if (readOnly) return;
    setDocs((prevAll) => {
      const before = prevAll[shape];
      const after = updater(before);
      if (after === before) return prevAll;
      const now = Date.now();
      setUndoStacks((stacks) => {
        const list = stacks[shape];
        const last = list[list.length - 1];
        if (coalesceKey && last && last.coalesceKey === coalesceKey && now - last.at < COALESCE_MS) {
          return {
            ...stacks,
            [shape]: [...list.slice(0, -1), { ...last, at: now }],
          };
        }
        return {
          ...stacks,
          [shape]: [...list.slice(-(MAX_UNDO - 1)), { doc: before, label, at: now, coalesceKey }],
        };
      });
      return { ...prevAll, [shape]: after };
    });
    setDirty((prev) => ({ ...prev, [shape]: true }));
    scheduleAutosave(shape);
  }, [readOnly, scheduleAutosave]);

  /** Undoes the last script edit on the active shape and saves the restored text. */
  const undoActiveShape = useCallback(() => {
    const list = undoStacks[activeShape];
    if (list.length === 0) return;
    const entry = list[list.length - 1];
    setUndoStacks((stacks) => ({
      ...stacks,
      [activeShape]: stacks[activeShape].slice(0, -1),
    }));
    setDocs((prev) => ({ ...prev, [activeShape]: entry.doc }));
    setDirty((prev) => ({ ...prev, [activeShape]: true }));
    void saveShapeNow(activeShape, entry.doc);
  }, [activeShape, saveShapeNow, undoStacks]);

  /** Restores the Short's previous manifest snapshot after a Short rebuild. */
  const undoShortRebuild = useCallback(async () => {
    try {
      await undoShortScenes(filmRef.current.id);
      setShortSnapshotUndoCount((n) => Math.max(0, n - 1));
      await onRefreshFilm();
      const fresh = await readScriptFile(filmRef.current.id, "reel").catch(() => null);
      if (fresh) {
        setDocs((prev) => ({ ...prev, reel: editableDoc(parsePaperDoc(fresh.script)) }));
        setDirty((prev) => ({ ...prev, reel: false }));
      }
      setStatusBanner({ type: "info", text: "Restored the Short as it was before rebuilding scenes." });
    } catch (err) {
      onNotify("danger", err instanceof Error ? err.message : "Could not undo the Short rebuild.");
    }
  }, [onNotify, onRefreshFilm]);

  // Expose active script undo (or Short manifest rebuild undo) to StudioHeader Undo button.
  useEffect(() => {
    if (!onUndoHandle) return;
    const list = undoStacks[activeShape];
    const top = list[list.length - 1];
    if (top) {
      onUndoHandle({ canUndo: true, label: top.label, undo: undoActiveShape });
    } else if (activeShape === "reel" && shortSnapshotUndoCount > 0) {
      onUndoHandle({ canUndo: true, label: "Build Short scenes", undo: () => void undoShortRebuild() });
    } else {
      onUndoHandle(null);
    }
    return () => onUndoHandle(null);
  }, [activeShape, onUndoHandle, shortSnapshotUndoCount, undoActiveShape, undoShortRebuild, undoStacks]);

  /** Copies the Full film's script into Short as an independent first draft (one click, no line picker). */
  const startShortFromFull = useCallback(() => {
    if (readOnly) return;
    const cloned = cloneAsShortDraft(docsRef.current.long);
    editShape("reel", () => cloned, "Start Short from full film");
    void saveShapeNow("reel", cloned);
  }, [editShape, readOnly, saveShapeNow]);

  /** Polls narration status & change log for the open shape without overwriting unsaved edits. */
  const refreshNarration = useCallback(async (shape: ScriptShape, adopt = false) => {
    const filmId = filmRef.current.id;
    const qs = new URLSearchParams({ voice: selectedVoice });
    if (shape === "reel") qs.set("format", "reel");
    try {
      const res = await reply<NarrationApiReply>(`/api/narration/${filmId}?${qs.toString()}`);
      if (filmRef.current.id !== filmId) return;
      if (res.status === 404) {
        setNarrationByShape((prev) => ({ ...prev, [shape]: null }));
        setNarrationStatus((prev) => ({ ...prev, [shape]: "none" }));
        return;
      }
      const data = answerOf(res, (status) => `Narration request failed (${status})`);
      setNarrationByShape((prev) => ({ ...prev, [shape]: data }));
      setNarrationStatus((prev) => ({ ...prev, [shape]: "loaded" }));
      if (
        shape === "long" &&
        !userPickedVoiceRef.current &&
        !filmRef.current.voiceover?.voice &&
        data.projectVoice &&
        data.projectVoice !== selectedVoice
      ) {
        setSelectedVoice(data.projectVoice);
      }
      if (adopt || !revisionRef.current[shape]) {
        revisionRef.current[shape] = data.revision;
        return;
      }
      if (data.revision !== revisionRef.current[shape]) {
        if (dirtyRef.current[shape]) {
          setDiskChanged((prev) => ({ ...prev, [shape]: true }));
        } else {
          const fresh = await readScriptFile(filmId, shape);
          if (filmRef.current.id !== filmId) return;
          if (dirtyRef.current[shape]) {
            setDiskChanged((prev) => ({ ...prev, [shape]: true }));
            return;
          }
          setDocs((prev) => ({ ...prev, [shape]: editableDoc(parsePaperDoc(fresh.script)) }));
          revisionRef.current[shape] = data.revision;
          setDiskChanged((prev) => ({ ...prev, [shape]: false }));
        }
      }
    } catch {
      // Quietly ignore transient poll errors; real actions surface errors directly.
    }
  }, [selectedVoice]);

  useEffect(() => {
    void refreshNarration(activeShape);
    const id = window.setInterval(() => void refreshNarration(activeShape), 4500);
    return () => window.clearInterval(id);
  }, [activeShape, film.id, refreshNarration]);

  const reloadShapeFromDisk = useCallback(async (shape: ScriptShape) => {
    try {
      const fresh = await readScriptFile(filmRef.current.id, shape);
      setDocs((prev) => ({ ...prev, [shape]: editableDoc(parsePaperDoc(fresh.script)) }));
      setDirty((prev) => ({ ...prev, [shape]: false }));
      setDiskChanged((prev) => ({ ...prev, [shape]: false }));
      await refreshNarration(shape, true);
    } catch (err) {
      onNotify("danger", err instanceof Error ? err.message : "Could not reload script.");
    }
  }, [onNotify, refreshNarration]);

  // Build scenes for whichever script is currently open (Full film or Short). Asks first on both a drawn Full film and a drawn Short.
  const designedLong = isDesigned(film);
  const designedReel = Boolean(reelFilm && isDesigned(reelFilm));
  const handleBuildScenes = useCallback(async (confirmRebuild = false) => {
    const shape = activeShape;
    const designedNow = shape === "reel" ? designedReel : designedLong;
    if (designedNow && !confirmRebuild) {
      setAskRebuild(true);
      return;
    }
    setAskRebuild(false);
    const serialized = serializePaperDoc(docsRef.current[shape]);
    if (!serialized.trim()) {
      onNotify("warn", "Write at least one line before building scenes.");
      return;
    }
    setBuildingScenes(true);
    try {
      const built = await buildScenes(filmRef.current, serialized, shape, confirmRebuild);
      if (built.needsConfirm) {
        setAskRebuild(true);
        return;
      }
      if (dirtyRef.current[shape]) {
        await saveShapeNow(shape);
      }
      const { film: updatedFilm, scenes, hadBackup } = built;
      if (shape === "reel") {
        if (hadBackup) setShortSnapshotUndoCount((n) => n + 1);
        await onRefreshFilm();
        setStatusBanner({
          type: "success",
          text: `Built ${scenes} ${scenes === 1 ? "scene" : "scenes"} for the Short.`,
          design: true,
          designShape: "reel",
        });
      } else {
        onUpdateFilm(updatedFilm);
        const saved = await saveFilm(updatedFilm, "Build scenes from script");
        if (!saved.ok) throw new Error(saved.reason);
        setStatusBanner({
          type: "success",
          text: `Built ${scenes} ${scenes === 1 ? "scene" : "scenes"} from the script.`,
          design: true,
          designShape: "long",
        });
      }
      void refreshNarration(shape, true);
    } catch (err) {
      onNotify("danger", `Could not build scenes: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBuildingScenes(false);
    }
  }, [activeShape, designedLong, designedReel, onNotify, onRefreshFilm, onUpdateFilm, refreshNarration, saveFilm, saveShapeNow]);

  // Synthesize voiceover with the chosen voice for whichever script is currently open (Full film or Short).
  const pickVoice = useCallback((voice: string) => {
    userPickedVoiceRef.current = true;
    setSelectedVoice(voice);
  }, []);

  const activeNarration = narrationByShape[activeShape];
  const savedVoiceOnly = !isKnownVoice(selectedVoice);
  const voiceReady = selectedVoice.startsWith("vcd-") && Boolean(activeNarration?.voiceService?.available);
  const voiceProblem = selectedVoice.startsWith("vcd-") && activeNarration?.voiceService && !activeNarration.voiceService.available
    ? voiceTrouble(activeNarration.voiceService.problem)
    : null;
  const selectedVoiceLabel = voiceLabelOf(selectedVoice);

  const tryVoiceAgain = useCallback(async () => {
    setTryingVoice(true);
    await refreshNarration(activeShape);
    setTryingVoice(false);
  }, [activeShape, refreshNarration]);

  const discardMadeVoice = useCallback(() => {
    setAskToReplace(null);
    setMade((before) => ({ ...before, [activeShape]: null }));
  }, [activeShape]);

  /** Wakes the owner's voice if it sleeps and speaks the open script, to be listened to. */
  const makeVoice = useCallback(async () => {
    setAskToReplace(null);
    const shape = activeShape;
    const serialized = serializePaperDoc(docsRef.current[shape]);
    if (!serialized.trim()) {
      onNotify("warn", "Write at least one line first.");
      return;
    }
    const filmId = filmRef.current.id;
    try {
      if (dirtyRef.current[shape]) await saveShapeNow(shape);
      if (selectedVoice.startsWith("vcd-")) {
        setMaking("waking");
        await wakeVoice();
      }
      setMaking("speaking");
      const spoken = await previewScript(filmId, serialized, selectedVoice, shape);
      if (filmRef.current.id !== filmId) return;
      setMade((before) => ({ ...before, [shape]: { id: `voice-${Date.now()}`, script: serialized, voice: selectedVoice, url: `data:audio/wav;base64,${spoken.audioBase64}`, durationSec: spoken.durationSec } }));
    } catch (err) {
      onNotify("danger", err instanceof Error ? err.message : "Could not make the voice.");
    } finally {
      setMaking(null);
    }
  }, [activeShape, onNotify, saveShapeNow, selectedVoice]);

  /** Makes the voice the film's own, after the owner listened. Answers null when the film did not take it. */
  const handleSpeakScript = useCallback(async (replaceOwn = false): Promise<{ teamRefused?: string } | null> => {
    setAskToReplace(null);
    const shape = activeShape;
    const serialized = serializePaperDoc(docsRef.current[shape]);
    if (!serialized.trim()) {
      onNotify("warn", "Write at least one line first.");
      return null;
    }
    setGenerating(true);
    try {
      if (dirtyRef.current[shape]) {
        await saveShapeNow(shape);
      }
      const { ok, status, data } = await speakScript(filmRef.current.id, serialized, selectedVoice, replaceOwn, shape, true);
      if (status === 409 && data.code === "own_recording") {
        setAskToReplace(data.error);
        return null;
      }
      if (status === 422 && (data.code === "short_scenes_mismatch" || data.needsScenes)) {
        setStatusBanner({
          type: "info",
          text: data.error || "The Short still plays with its old voice until new scenes are made for the changed lines.",
          design: true,
          designShape: "reel",
        });
        return null;
      }
      if (data.code === "voice_not_used") {
        onNotify("danger", data.error);
        return null;
      }
      if (!ok) throw new Error([data.error || "Voice generation failed", data.detail].filter(Boolean).join(" "));

      if (shape === "reel") {
        await onRefreshFilm();
        if (data.needsScenes && data.notice) {
          setStatusBanner({
            type: "info",
            text: data.notice,
            design: true,
            designShape: "reel",
          });
        } else {
          onNotify("success", data.notice || `Short voice ready (${data.actualDurationSec?.toFixed(1) ?? data.estimatedDurationSec}s).`);
        }
      } else {
        const serverWrote = Boolean(data.film && typeof data.rev === "string");
        const updatedFilm: Film = data.film || {
          ...filmRef.current,
          shots: data.shots || filmRef.current.shots,
          voiceover: {
            src: `videos/${filmRef.current.id}/${data.filename}`,
            volume: 1.0,
            version: Date.now().toString(),
            speed: filmRef.current.voiceover?.speed ?? 1.0,
            durationSec: data.actualDurationSec || data.estimatedDurationSec,
            voice: selectedVoice,
          },
          audioClips: undefined,
        };
        const saved = await saveFilm(
          updatedFilm,
          "Make voice from script",
          serverWrote ? { savedAs: { rev: data.rev, order: typeof data.order === "number" ? data.order : 0 } } : {},
        );
        if (!saved.ok) throw new Error(saved.reason);
        onNotify("success", `Voice ready (${data.actualDurationSec?.toFixed(1) ?? data.estimatedDurationSec}s).`);
      }
      setDirty((prev) => ({ ...prev, [shape]: false }));
      void refreshNarration(shape, true);
      setMade((before) => ({ ...before, [shape]: null }));
      return data.needsScenes ? null : { teamRefused: (data as { teamRefused?: string }).teamRefused };
    } catch (err) {
      onNotify("danger", voiceProblem || (err instanceof Error ? err.message : "Could not make the voice."));
      return null;
    } finally {
      setGenerating(false);
    }
  }, [activeShape, onNotify, onRefreshFilm, refreshNarration, saveFilm, saveShapeNow, selectedVoice, voiceProblem]);

  const serializedByShape = useMemo(
    () => ({
      long: serializePaperDoc(docs.long),
      reel: serializePaperDoc(docs.reel),
    }),
    [docs],
  );

  return {
    loading,
    loadError,
    reloadAll: () => void loadAll(film.id),
    docs,
    serializedByShape,
    dirty,
    saving,
    diskChanged,
    editShape,
    saveShapeNow,
    undoActiveShape,
    startShortFromFull,
    reloadShapeFromDisk,
    narrationByShape,
    narrationStatus,
    refreshNarration,
    buildingScenes,
    askRebuild,
    setAskRebuild,
    handleBuildScenes,
    voiceGroups: VOICE_GROUPS,
    savedVoiceOnly,
    selectedVoice,
    selectedVoiceLabel,
    pickVoice,
    voiceProblem,
    voiceReady,
    tryingVoice,
    tryVoiceAgain,
    generating,
    askToReplace,
    setAskToReplace,
    handleSpeakScript,
    madeVoice: made[activeShape]?.script === serializedByShape[activeShape] && made[activeShape]?.voice === selectedVoice ? made[activeShape] : null,
    making,
    makeVoice,
    discardMadeVoice,
    statusBanner,
    setStatusBanner,
  };
}
