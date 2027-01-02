/**
 * File Description: The Paper Page Script and Voice experience: one calm porcelain page where a person writes the Full film and Short scripts independently, edits lines and paragraphs with autosave and Undo, clicks Record to read right on the page with 0 px layout shift, reviews Raw vs Studio Master in place, and applies the take to the film or Short.
 * Inputs and outputs: Film manifest, shape flags and Studio callbacks -> unified Script and Recording surface.
 * Used by: editor/src/screens/ScriptStage.tsx.
 */

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import {
  Check,
  Clock,
  Copy,
  FileText,
  Mic,
  Settings,
  VolumeX,
  X,
} from "lucide-react";
import type { ShownScript } from "../../state/useShownScript";
import { narratorForShape } from "../../../../src/dl/productionControls";
import type { Film } from "../../../../src/dl/schema";
import type { LineToRecord } from "../../../../backend/ownVoice";
import type { VoiceBoothAttachResult, VoiceBoothSavedTake, VoiceBoothShapeTake } from "../../../../backend/audio/voiceBooth/boothTypes";
import { revisionOfFilm } from "../../../../backend/filmRevision";
import type { RawClipCutlist } from "../../../../backend/rawClip/cutlist";
import { getRawClipCutlist, toggleRawClipCutRequest } from "../../state/rawClipRequests";
import { useStudioReadOnly } from "../../state/studioAccess";
import { useBoothVoiceFollowing } from "../useBoothVoiceFollowing";
import { isRawTake, useBoothTakes } from "../useBoothTakes";
import { Button, SegmentedTabs, SkeletonRows, Spinner } from "../ui";
import { madeVoiceName } from "./voiceChoice";
import { useNoClonedVoice, useVoiceChoice } from "./useVoiceChoice";
import {
  flattenPaperLines,
  formatClock,
  insertPastedText,
  mergeOrRemoveOnBackspace,
  padLineNumber,
  paperDocToDeck,
  paperReadingStats,
  restoreSkippedLine,
  splitLineOnEnter,
  startNewParagraphBelow,
  updateLineText,
  updateParagraphNotes,
  type FlatPaperLine,
} from "./paperModel";
import { usePaperScripts, type PaperScriptUndo, type ScriptShape } from "./usePaperScripts";
import { PaperNotesPane, type NarrationSummary } from "./PaperNotesPane";
import { PaperCutBar } from "./PaperCutBar";
import { PaperCutView } from "./PaperCutView";
import { PaperSettingsPopover } from "./PaperSettingsPopover";
import { PaperTakeBar } from "./PaperTakeBar";
import { CleaningProgress } from "./CleaningProgress";
import "./paperPage.css";

/** Static resting waveform heights matching the approved Paper Page bar rhythm. */
const METER_BARS = [4, 9, 13, 8, 6, 12, 18, 24, 15, 11, 19, 13, 6, 9, 16, 11, 5, 7, 12, 6, 4, 8, 12, 6, 10, 15, 23, 14, 9, 5, 11, 8];

export interface PaperPageProps {
  film: Film;
  reelFilm: Film | null;
  shortOnly: boolean;
  bothShapes: boolean;
  initialShape?: ScriptShape;
  teamWaits: boolean;
  designer: string | null;
  onUpdateFilm: (next: Film) => void;
  onRefreshFilm: () => Promise<void>;
  onGoToCut: () => void;
  onBeforeAttach?: () => void;
  onAttachNotice?: (result: VoiceBoothAttachResult) => void;
  onSelectFormat: (format: "long" | "reel") => void;
  onAskForDesign: (shape?: ScriptShape) => void;
  onNotify: (tone: "success" | "warn" | "danger" | "info", message: string) => void;
  onUndoHandle?: (handle: PaperScriptUndo | null) => void;
  /** Told which tab is open. */
  onShape?: (shape: ScriptShape) => void;
  /** A tab to open and read again, asked for from outside the page. */
  wanted?: ShownScript | null;
  onShown?: () => void;
}

interface PaperLineRowProps {
  line: FlatPaperLine;
  isCurrent: boolean;
  isRecording: boolean;
  readOnly: boolean;
  placeholder: string;
  registerInput: (id: string, el: HTMLTextAreaElement | null) => void;
  registerRow: (index: number, el: HTMLLIElement | null) => void;
  onFocusLine: (index: number) => void;
  onJumpLine: (index: number) => void;
  onChangeText: (paragraphIndex: number, lineInParagraph: number, text: string) => void;
  onKeyDownLine: (e: KeyboardEvent<HTMLTextAreaElement>, line: FlatPaperLine) => void;
  onPasteLine: (e: ClipboardEvent<HTMLTextAreaElement>, line: FlatPaperLine) => void;
}

/** Single numbered line on the Paper Page; auto-sizes cleanly for long lines and Hindi/IME text. */
const PaperLineRow = memo(function PaperLineRow({
  line,
  isCurrent,
  isRecording,
  readOnly,
  placeholder,
  registerInput,
  registerRow,
  onFocusLine,
  onJumpLine,
  onChangeText,
  onKeyDownLine,
  onPasteLine,
}: PaperLineRowProps) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // Only manually resize textareas in browsers without CSS field-sizing: content.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el || isRecording) return;
    const supportsFieldSizing = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");
    if (supportsFieldSizing) {
      el.style.height = "";
      return;
    }
    const sync = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [line.text, isRecording]);

  return (
    <li
      ref={(el) => registerRow(line.globalIndex, el)}
      className={`pp-line${line.isParagraphBreak ? " pp-break" : ""}${isCurrent ? " pp-current" : ""}`}
      data-index={line.globalIndex}
      data-testid="paper-line"
    >
      <span className="pp-num" aria-hidden="true">
        <span>{padLineNumber(line.globalIndex + 1)}</span>
      </span>

      {isRecording ? (
        <button
          type="button"
          className="pp-words"
          onClick={() => onJumpLine(line.globalIndex)}
        >
          {line.text || "\u00a0"}
        </button>
      ) : (
        <textarea
          ref={(el) => {
            inputRef.current = el;
            registerInput(line.id, el);
          }}
          className="pp-words"
          rows={1}
          readOnly={readOnly}
          value={line.text}
          aria-label={`Line ${line.globalIndex + 1}`}
          placeholder={placeholder}
          spellCheck={false}
          onFocus={() => onFocusLine(line.globalIndex)}
          onChange={(e) => onChangeText(line.paragraphIndex, line.lineInParagraph, e.target.value)}
          onKeyDown={(e) => onKeyDownLine(e, line)}
          onPaste={(e) => onPasteLine(e, line)}
        />
      )}
    </li>
  );
});

/** Unified Paper Page Script & Voice surface. */
export function PaperPage({
  film,
  reelFilm,
  shortOnly,
  bothShapes,
  initialShape,
  teamWaits,
  designer,
  onUpdateFilm,
  onRefreshFilm,
  onGoToCut,
  onBeforeAttach,
  onAttachNotice,
  onSelectFormat,
  onAskForDesign,
  onNotify,
  onUndoHandle,
  onShape,
  wanted,
  onShown,
}: PaperPageProps) {
  const readOnly = useStudioReadOnly();
  const [activeShape, setActiveShape] = useState<ScriptShape>(() => (bothShapes && initialShape === "reel" ? "reel" : "long"));
  const [notesOpen, setNotesOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<"" | "settings" | "silent" | "notes">("");
  const [compactViewport, setCompactViewport] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 820px)").matches : false,
  );
  const [followEnabled, setFollowEnabled] = useState(true);
  const [cursorByShape, setCursorByShape] = useState<Record<ScriptShape, number>>({ long: 0, reel: 0 });
  const [takeSerialByShape, setTakeSerialByShape] = useState<Record<ScriptShape, number>>({ long: 0, reel: 0 });
  const [savedLabelByShape, setSavedLabelByShape] = useState<Record<ScriptShape, string | null>>({ long: null, reel: null });
  const [lastAttachByShape, setLastAttachByShape] = useState<Record<ScriptShape, VoiceBoothAttachResult | null>>({ long: null, reel: null });
  const [voicedByShape, setVoicedByShape] = useState<Record<ScriptShape, boolean>>({ long: false, reel: false });
  const [rawCutlist, setRawCutlist] = useState<RawClipCutlist | null>(null);
  const [selectedCutId, setSelectedCutId] = useState<string | null>(null);
  const [cutError, setCutError] = useState<string | null>(null);
  const [togglingCut, setTogglingCut] = useState(false);

  const frameRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollByShapeRef = useRef<Record<ScriptShape, number>>({ long: 0, reel: 0 });
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lineInputsRef = useRef<Map<string, HTMLTextAreaElement>>(new Map());
  const lineRowsRef = useRef<Array<HTMLLIElement | null>>([]);
  const pendingFocusRef = useRef<{ id: string; caret?: number } | null>(null);

  // Reset shape to long when switching to a single-shape film.
  useEffect(() => {
    if (!bothShapes && activeShape !== "long") setActiveShape("long");
  }, [bothShapes, activeShape]);

  // Track compact viewport for desktop side pane vs compact Notes popover.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 820px)");
    const update = () => setCompactViewport(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // Load voice existence, lines needing the owner's voice, and any raw-clip Paper Cut list when film changes.
  useEffect(() => {
    let alive = true;
    setSavedLabelByShape({ long: null, reel: null });
    setLastAttachByShape({ long: null, reel: null });
    setTakeSerialByShape({ long: 0, reel: 0 });
    takes.clearTakes("long");
    takes.clearTakes("short");
    setRawCutlist(null);
    setCutError(null);
    setSelectedCutId(null);
    void fetch(`/api/voice-booth/lines?filmId=${encodeURIComponent(film.id)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{
        linesToRecord?: LineToRecord[];
        voiced?: boolean;
        shortVoiced?: boolean;
        rawTake?: VoiceBoothSavedTake | null;
        shortRawTake?: VoiceBoothSavedTake | null;
        takes?: VoiceBoothShapeTake[];
        shortTakes?: VoiceBoothShapeTake[];
      }>) : null))
      .then((data) => {
        if (!alive || !data) return;
        setVoicedByShape({ long: data.voiced === true, reel: data.shortVoiced === true });
        if (Array.isArray(data.linesToRecord)) {
          takes.setLinesToRecord(data.linesToRecord);
        }
        const longList = Array.isArray(data.takes) && data.takes.length > 0
          ? data.takes
          : data.rawTake
            ? [{ ...data.rawTake, state: "raw" as const }]
            : [];
        if (longList.length > 0) {
          takes.restoreTakes("long", longList);
          const maxNum = Math.max(...longList.map((t, i) => t.takeNumber ?? i + 1));
          setTakeSerialByShape((prev) => ({ ...prev, long: Math.max(maxNum, prev.long) }));
        }
        const shortList = Array.isArray(data.shortTakes) && data.shortTakes.length > 0
          ? data.shortTakes
          : data.shortRawTake
            ? [{ ...data.shortRawTake, state: "raw" as const }]
            : [];
        if (shortList.length > 0) {
          takes.restoreTakes("short", shortList);
          const maxNum = Math.max(...shortList.map((t, i) => t.takeNumber ?? i + 1));
          setTakeSerialByShape((prev) => ({ ...prev, reel: Math.max(maxNum, prev.reel) }));
        }
      })
      .catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [film.id, readOnly]);

  // Film updates from another tab also carry a new voice version.
  useEffect(() => {
    let alive = true;
    if (!readOnly) {
      void getRawClipCutlist(film.id)
        .then((reply) => {
          if (!alive) return;
          setRawCutlist(reply.cutlist);
          const first = reply.cutlist?.cuts.find((c) => c.flagged) ?? reply.cutlist?.cuts[0] ?? null;
          setSelectedCutId(id => id ?? first?.id ?? null);
        })
        .catch(() => {});
    }
    return () => { alive = false; };
  }, [film.id, film.voiceover?.version, readOnly]);

  const handleToggleRawCut = useCallback(async (cutId: string) => {
    if (!rawCutlist || togglingCut) return;
    setCutError(null);
    setTogglingCut(true);
    try {
      onBeforeAttach?.();
      const res = await toggleRawClipCutRequest(film.id, cutId, revisionOfFilm(film));
      setRawCutlist(res.cutlist);
      await onRefreshFilm();
    } catch (err) {
      setCutError(err instanceof Error ? err.message : String(err));
      scrollRef.current?.scrollTo({ top: 0 });
    } finally {
      setTogglingCut(false);
    }
  }, [film, onBeforeAttach, onRefreshFilm, rawCutlist, togglingCut]);

  const selectedRawCut = useMemo(
    () => rawCutlist?.cuts.find((c) => c.id === selectedCutId) ?? null,
    [rawCutlist, selectedCutId],
  );

  const scripts = usePaperScripts({
    film,
    reelFilm,
    activeShape,
    bothShapes,
    readOnly,
    onUpdateFilm,
    onRefreshFilm,
    onNotify,
    onUndoHandle,
  });

  const activeDoc = scripts.docs[activeShape];
  const flatLines = useMemo(() => flattenPaperLines(activeDoc), [activeDoc]);
  const stats = useMemo(() => paperReadingStats(activeDoc), [activeDoc]);
  const fullStats = useMemo(() => paperReadingStats(scripts.docs.long), [scripts.docs.long]);
  const activeTakeKind: "long" | "short" = activeShape === "reel" ? "short" : "long";
  const activeDeck = useMemo(
    () => paperDocToDeck(activeDoc, activeTakeKind),
    [activeDoc, activeTakeKind],
  );
  const nonEmptyGlobalIndices = useMemo(
    () => flatLines.filter((l) => l.text.trim().length > 0).map((l) => l.globalIndex),
    [flatLines],
  );

  // Voice following + microphone capture.
  const following = useBoothVoiceFollowing(
    true,
    followEnabled ? (activeShape === "reel" ? "record-short" : "record-long") : null,
    activeDeck,
  );
  const {
    microphone, speechSupported, trackingMode, followStatus, followError,
    chooseTracking, startVoiceTracking, cadenceWpm, setCadenceWpm,
    activeLineIndex: trackedDeckIndex, setActiveWordIndex, tokensByLine, resetPosition,
  } = following;
  const {
    isRecording, recordElapsedSec, micLevel, roomNoiseMode, setRoomNoiseMode,
    micError, setMicError, devices, selectedDeviceId, setSelectedDeviceId, activeDeviceLabel,
    startCapture, stopRecording,
  } = microphone;

  // Let the Studio server know while a live take is recording so another window cannot delete this film mid-take.
  useEffect(() => {
    if (readOnly || !isRecording) return;
    const filmId = film.id;
    const ping = (active: boolean) => {
      void fetch("/api/voice-booth/recording", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filmId, active }),
        keepalive: !active,
      }).catch(() => {});
    };
    ping(true);
    const timer = window.setInterval(() => ping(true), 25_000);
    return () => {
      window.clearInterval(timer);
      ping(false);
    };
  }, [readOnly, isRecording, film.id]);

  const filmName = film.title || film.id;
  void shortOnly;

  const takes = useBoothTakes({
    filmId: film.id,
    filmName,
    longReadScript: scripts.serializedByShape.long,
    shortReadScript: scripts.serializedByShape.reel,
    activeDeck,
    roomNoiseMode,
    onNewTake: (takeKind) => {
      const shape: ScriptShape = takeKind === "short" ? "reel" : "long";
      setTakeSerialByShape((prev) => ({ ...prev, [shape]: prev[shape] + 1 }));
    },
    onBeforeAttach,
    onAttached: (kind, result) => {
      const shape: ScriptShape = kind === "short" ? "reel" : "long";
      setLastAttachByShape((prev) => ({ ...prev, [shape]: result }));
      if (result.captions.status === "waiting") {
        // Nothing was published yet (e.g. drawn Short waiting for new scenes): keep the take bar open with "Use for" ready.
        return;
      }
      setVoicedByShape((prev) => ({ ...prev, [shape]: true }));
      setSavedLabelByShape((prev) => ({
        ...prev,
        [shape]: takes.compareMode === "master" ? "Studio Master" : "Raw",
      }));
      // Clear the active take bar and list back to the calm resting footer once attached cleanly.
      takes.clearTakes(kind);
      onAttachNotice?.(result);
      void onRefreshFilm();
      void scripts.refreshNarration(shape, true);
      onSelectFormat(kind === "short" ? "reel" : "long");
      onGoToCut();
    },
    onNotify,
  });

  const activeTake = activeShape === "reel" ? takes.shortTake : takes.longTake;
  const activeShapeTakes = activeShape === "reel" ? takes.shortTakes : takes.longTakes;
  const activeTakeNumber = activeTake?.takeNumber ?? Math.max(1, takeSerialByShape[activeShape]);
  const [voiceChoice, setVoiceChoice] = useVoiceChoice(film.id, activeShape, narratorForShape(film.production, activeShape));
  const voiceName = madeVoiceName(scripts.selectedVoice, scripts.selectedVoiceLabel);
  const speaker = voiceName.speaks ?? voiceName.side;
  const noClonedVoice = useNoClonedVoice(!readOnly && voiceChoice === "voice" && scripts.selectedVoice.startsWith("vcd-"));
  const madeTake = voiceChoice === "voice" && scripts.madeVoice
    ? { takeId: scripts.madeVoice.id, rawUrl: scripts.madeVoice.url, masterUrl: scripts.madeVoice.url, metrics: { rawDurationSec: scripts.madeVoice.durationSec, masterDurationSec: scripts.madeVoice.durationSec } }
    : null;

  // Uses the voice the owner listened to; the film then goes on as after a recording.
  const takeMadeVoice = async (replaceOwn: boolean) => {
    onBeforeAttach?.();
    const used = await scripts.handleSpeakScript(replaceOwn);
    if (!used) return;
    if (used.teamRefused) onNotify("warn", used.teamRefused);
    onSelectFormat(activeShape);
    onGoToCut();
  };
  const activeCursor = Math.min(cursorByShape[activeShape] ?? 0, Math.max(0, flatLines.length - 1));
  const trackedGlobalIndex = nonEmptyGlobalIndices[trackedDeckIndex] ?? activeCursor;
  const highlightedLineIndex = isRecording
    ? (followEnabled ? trackedGlobalIndex : activeCursor)
    : activeCursor;

  // Keep cursor synchronized with voice-following while recording, and scroll gently into view.
  useEffect(() => {
    if (!isRecording) return;
    const row = lineRowsRef.current[highlightedLineIndex];
    const scroller = scrollRef.current;
    if (!row || !scroller) return;
    const sRect = scroller.getBoundingClientRect();
    const rRect = row.getBoundingClientRect();
    const relTop = rRect.top - sRect.top;
    if (relTop < sRect.height * 0.12 || rRect.bottom - sRect.top > sRect.height * 0.76) {
      scroller.scrollTo({
        top: scroller.scrollTop + relTop - sRect.height * 0.34,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
    }
  }, [highlightedLineIndex, isRecording]);

  // Apply deferred focus after Enter / Backspace / Restore updates the line list.
  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    const input = lineInputsRef.current.get(pending.id);
    if (!input) return;
    pendingFocusRef.current = null;
    input.focus();
    const pos = pending.caret ?? 0;
    input.setSelectionRange(pos, pos);
  }, [flatLines]);

  const registerInput = useCallback((id: string, el: HTMLTextAreaElement | null) => {
    if (el) lineInputsRef.current.set(id, el);
    else lineInputsRef.current.delete(id);
  }, []);

  const registerRow = useCallback((index: number, el: HTMLLIElement | null) => {
    lineRowsRef.current[index] = el;
  }, []);

  const jumpToLine = useCallback((globalIndex: number) => {
    setCursorByShape((prev) => ({ ...prev, [activeShape]: globalIndex }));
    const deckPos = nonEmptyGlobalIndices.indexOf(globalIndex);
    if (deckPos >= 0) {
      const firstToken = tokensByLine[deckPos]?.[0];
      if (firstToken) setActiveWordIndex(firstToken.globalIndex);
    }
  }, [activeShape, nonEmptyGlobalIndices, setActiveWordIndex, tokensByLine]);

  const handleFocusLine = useCallback((globalIndex: number) => {
    setCursorByShape((prev) => ({ ...prev, [activeShape]: globalIndex }));
  }, [activeShape]);

  const handleChangeText = useCallback((paragraphIndex: number, lineInParagraph: number, text: string) => {
    const singleLine = text.replace(/\r?\n/g, " ");
    scripts.editShape(
      activeShape,
      (prev) => updateLineText(prev, paragraphIndex, lineInParagraph, singleLine),
      "Edit script",
      `line-${paragraphIndex}-${lineInParagraph}`,
    );
  }, [activeShape, scripts]);

  const handleKeyDownLine = useCallback((e: KeyboardEvent<HTMLTextAreaElement>, line: FlatPaperLine) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget;
    if (e.key === "Escape") {
      el.blur();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
      e.preventDefault();
      scripts.undoActiveShape();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void scripts.saveShapeNow(activeShape);
      return;
    }
    if (e.key === "Enter" && !readOnly) {
      e.preventDefault();
      const offset = el.selectionStart ?? line.text.length;
      if (e.shiftKey) {
        let nextId = "";
        scripts.editShape(activeShape, (prev) => {
          const res = startNewParagraphBelow(prev, line.paragraphIndex, line.lineInParagraph, offset);
          nextId = res.focusLineId;
          return res.doc;
        }, "New paragraph");
        if (nextId) pendingFocusRef.current = { id: nextId, caret: 0 };
      } else {
        let nextId = "";
        scripts.editShape(activeShape, (prev) => {
          const res = splitLineOnEnter(prev, line.paragraphIndex, line.lineInParagraph, offset);
          nextId = res.focusLineId;
          return res.doc;
        }, "Add line");
        if (nextId) pendingFocusRef.current = { id: nextId, caret: 0 };
      }
      return;
    }
    if (e.key === "Backspace" && !readOnly && el.selectionStart === 0 && el.selectionEnd === 0) {
      let target: { id: string; caret: number } | null = null;
      scripts.editShape(activeShape, (prev) => {
        const res = mergeOrRemoveOnBackspace(prev, line.paragraphIndex, line.lineInParagraph);
        if (!res) return prev;
        target = { id: res.focusLineId, caret: res.caretOffset };
        return res.doc;
      }, "Remove line");
      if (target) {
        e.preventDefault();
        pendingFocusRef.current = target;
      }
      return;
    }
    if (e.key === "ArrowUp" && el.selectionStart === 0 && el.selectionEnd === 0 && line.globalIndex > 0) {
      e.preventDefault();
      const prevLine = flatLines[line.globalIndex - 1];
      const prevInput = prevLine ? lineInputsRef.current.get(prevLine.id) : null;
      if (prevInput) {
        prevInput.focus();
        prevInput.setSelectionRange(prevInput.value.length, prevInput.value.length);
      }
    } else if (
      e.key === "ArrowDown" &&
      el.selectionStart === el.value.length &&
      el.selectionEnd === el.value.length &&
      line.globalIndex < flatLines.length - 1
    ) {
      e.preventDefault();
      const nextLine = flatLines[line.globalIndex + 1];
      const nextInput = nextLine ? lineInputsRef.current.get(nextLine.id) : null;
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(0, 0);
      }
    }
  }, [activeShape, flatLines, readOnly, scripts]);

  const handlePasteLine = useCallback((e: ClipboardEvent<HTMLTextAreaElement>, line: FlatPaperLine) => {
    if (readOnly) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text.includes("\n")) return;
    e.preventDefault();
    scripts.editShape(
      activeShape,
      (prev) => insertPastedText(prev, line.paragraphIndex, line.lineInParagraph, text),
      "Paste script",
    );
  }, [activeShape, readOnly, scripts]);

  // Switch between Full film and Short without shifting layout, preserving scroll position and flushing unsaved text.
  const switchShape = useCallback((next: ScriptShape) => {
    if (isRecording || takes.saving || takes.processing || next === activeShape) return;
    if (scrollRef.current) {
      scrollByShapeRef.current[activeShape] = scrollRef.current.scrollTop;
    }
    if (scripts.dirty[activeShape]) {
      void scripts.saveShapeNow(activeShape);
    }
    setOpenMenu("");
    setActiveShape(next);
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollByShapeRef.current[next] ?? 0;
    });
  }, [activeShape, isRecording, scripts, takes.processing, takes.saving]);

  useEffect(() => { onShape?.(activeShape); }, [activeShape, onShape]);
  // The chat wrote or took back a script: open its tab and read it at once.
  useEffect(() => {
    if (!wanted) return;
    if (wanted.shape === "long" || bothShapes) switchShape(wanted.shape);
    // Read the file itself: a tab that was never polled would otherwise keep what it showed. Unsaved typing stays, with the usual "changed on disk".
    void (scripts.dirty[wanted.shape] ? scripts.refreshNarration(wanted.shape) : scripts.reloadShapeFromDisk(wanted.shape));
    onShown?.();
    // Only a new request moves the page; the other values are read as they are then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);

  // Start or stop recording directly on the page.
  const beginRecording = useCallback(() => {
    if (readOnly || stats.wordCount === 0 || takes.saving || takes.processing || voiceChoice === "voice") return;
    if (scripts.dirty[activeShape]) {
      void scripts.saveShapeNow(activeShape);
    }
    setOpenMenu("");
    setLastAttachByShape((prev) => ({ ...prev, [activeShape]: null }));
    if (activeShape === "reel") takes.setShortTake(null);
    else takes.setLongTake(null);
    resetPosition();
    void startCapture(
      () => {
        if (followEnabled) startVoiceTracking(trackingMode);
      },
      (blob) => {
        void takes.saveRawTake(blob, activeTakeKind);
      },
    );
  }, [
    activeShape,
    activeTakeKind,
    followEnabled,
    readOnly,
    resetPosition,
    scripts,
    startCapture,
    startVoiceTracking,
    stats.wordCount,
    takes,
    trackingMode,
    voiceChoice,
  ]);

  const handleRetake = useCallback(() => {
    setLastAttachByShape((prev) => ({ ...prev, [activeShape]: null }));
    if (activeShape === "reel") takes.setShortTake(null);
    else takes.setLongTake(null);
  }, [activeShape, takes]);

  // Close popovers on outside click.
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".pp-pop, [data-pp-trigger]")) return;
      setOpenMenu("");
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [openMenu]);

  // Keyboard shortcuts: Space / R starts & stops recording only when nobody is typing; Arrows jump while recording; Esc closes menus.
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && openMenu) {
        e.preventDefault();
        setOpenMenu("");
        return;
      }
      const target = e.target as HTMLElement | null;
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable ||
        Boolean(target?.closest(".pp-pop, [role='dialog']"));
      if (typing) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void scripts.saveShapeNow(activeShape);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        scripts.undoActiveShape();
        return;
      }
      if (isRecording && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        const delta = e.key === "ArrowUp" ? -1 : 1;
        jumpToLine(Math.max(0, Math.min(flatLines.length - 1, highlightedLineIndex + delta)));
        return;
      }
      // Space toggles Record / Stop when focus is not on an unrelated button.
      const onOtherButton = target instanceof HTMLButtonElement && !target.hasAttribute("data-pp-record");
      if (e.key === " " && !e.repeat && !onOtherButton && !activeTake && !takes.saving && !takes.processing) {
        e.preventDefault();
        if (isRecording) stopRecording();
        else beginRecording();
        return;
      }
      if (e.key.toLowerCase() === "r" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !activeTake && !takes.saving && !takes.processing) {
        e.preventDefault();
        if (isRecording) stopRecording();
        else beginRecording();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeShape,
    activeTake,
    beginRecording,
    flatLines.length,
    highlightedLineIndex,
    isRecording,
    jumpToLine,
    openMenu,
    scripts,
    stopRecording,
    takes.processing,
    takes.saving,
  ]);

  const currentFlat = flatLines[activeCursor] ?? flatLines[0];
  const currentParagraphIndex = currentFlat?.paragraphIndex ?? 0;
  const currentParagraph = activeDoc.paragraphs[currentParagraphIndex] ?? null;

  const narrationSummary: NarrationSummary = useMemo(() => {
    const info = scripts.narrationByShape[activeShape];
    const status = scripts.narrationStatus[activeShape];
    const lines = info?.lines ?? [];
    const silentCount = lines.filter((l) => !l.recorded && !l.heard).length;
    return {
      status,
      entries: info?.entries ?? [],
      totalLines: lines.length,
      silentCount,
      hasVoice: voicedByShape[activeShape] || Boolean(activeShape === "long" ? film.voiceover?.src : false),
    };
  }, [activeShape, film.voiceover?.src, scripts.narrationByShape, scripts.narrationStatus, voicedByShape]);

  const lastAttach = lastAttachByShape[activeShape];
  const savedLabel = savedLabelByShape[activeShape];
  const activeNotReadAloud = activeDoc.notReadAloud;
  const showNotesSidePane = notesOpen && !compactViewport;
  const showNotesPopover = openMenu === "notes" && compactViewport;

  const toggleNotes = () => {
    if (compactViewport) {
      setOpenMenu((prev) => (prev === "notes" ? "" : "notes"));
    } else {
      setOpenMenu("");
      setNotesOpen((prev) => !prev);
    }
  };

  if (scripts.loadError) {
    return (
      <div className="pp-shell">
        <div className="pp-frame items-center justify-center p-8 text-center" role="alert">
          <p className="mb-3 text-sm text-ink">{scripts.loadError}</p>
          <Button onClick={scripts.reloadAll}>Try again</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="pp-shell" data-testid="paper-page">
      <div
        ref={frameRef}
        className={`pp-frame${isRecording ? " pp-live pp-reading" : ""}${activeTake || madeTake ? " pp-review" : ""}`}
        aria-label="Script and voice"
        data-testid="paper-frame"
      >
        {/* Hidden audio file upload input used by Settings -> Upload audio */}
        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            setOpenMenu("");
            setLastAttachByShape((prev) => ({ ...prev, [activeShape]: null }));
            void takes.saveRawTake(file, activeTakeKind);
          }}
        />

        {/* Single quiet top bar inside the Paper Page (StudioHeader and StudioPath stay above; no duplicate Back to film) */}
        <header className="pp-header">
          <div className="pp-left">
            {scripts.saving[activeShape] ? (
              <span className="pp-tip">Saving...</span>
            ) : null}
          </div>

          {bothShapes && !rawCutlist ? (
            <div className="pp-selector" role="group" aria-label="Script" data-testid="pp-shape-switch">
              <button
                type="button"
                aria-pressed={activeShape === "long"}
                disabled={isRecording || takes.saving || takes.processing}
                onClick={() => switchShape("long")}
                data-testid="pp-shape-long"
              >
                Full film
              </button>
              <button
                type="button"
                aria-pressed={activeShape === "reel"}
                disabled={isRecording || takes.saving || takes.processing}
                onClick={() => switchShape("reel")}
                data-testid="pp-shape-short"
              >
                Short
              </button>
            </div>
          ) : (
            <div />
          )}

          <div className="pp-right">
            <button
              type="button"
              className="pp-btn"
              data-pp-trigger
              aria-expanded={compactViewport ? showNotesPopover : showNotesSidePane}
              onClick={toggleNotes}
              aria-label="Notes"
              title="Notes"
            >
              <FileText className="h-4 w-4" aria-hidden />
              <span className="pp-note-label">Notes</span>
            </button>

            {activeNotReadAloud.length > 0 && (
              <button
                type="button"
                className="pp-btn pp-silent"
                data-pp-trigger
                data-testid="pp-not-read-aloud-btn"
                aria-expanded={openMenu === "silent"}
                aria-label={`${activeNotReadAloud.length} not read aloud`}
                title={`${activeNotReadAloud.length} not read aloud`}
                onClick={() => setOpenMenu((prev) => (prev === "silent" ? "" : "silent"))}
              >
                <VolumeX className="h-3.5 w-3.5" aria-hidden />
                <span className="pp-long-label">{activeNotReadAloud.length} not read aloud</span>
                <span className="pp-short-label">{activeNotReadAloud.length}</span>
              </button>
            )}
          </div>
        </header>

        {/* Main scrolling manuscript + optional Notes side pane */}
        <div className="pp-work">
          {!rawCutlist && (
            <>
              {/* Non-shifting floating notices */}
              {scripts.diskChanged[activeShape] && (
                <div className="pp-banner" role="status">
                  <span>Your script changed on disk while you had edits here.</span>
                  <Button size="xs" onClick={() => void scripts.reloadShapeFromDisk(activeShape)}>Reload</Button>
                </div>
              )}

              {!scripts.diskChanged[activeShape] && takes.linesToRecord.length > 0 && !isRecording && (
                <div className="pp-banner" data-testid="vb-lines-to-record" role="status">
                  <span>
                    {takes.linesToRecord.length === 1
                      ? "One line still needs your voice."
                      : `${takes.linesToRecord.length} lines still need your voice.`}
                  </span>
                  <Button size="xs" tone="primary" onClick={beginRecording}>Record</Button>
                </div>
              )}

              {!scripts.diskChanged[activeShape] && (micError || followError) && (
                <div className="pp-banner" role="alert" data-testid="pp-mic-error">
                  <span className="min-w-0 flex-1">{micError || followError}</span>
                  {micError && !readOnly && (
                    <Button size="xs" onClick={() => fileInputRef.current?.click()}>Upload audio</Button>
                  )}
                  <button
                    type="button"
                    className="pp-btn pp-btn-icon"
                    aria-label="Dismiss message"
                    onClick={() => setMicError(null)}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </div>
              )}

              {!micError && !scripts.diskChanged[activeShape] && lastAttach && (
                <div className="pp-banner" role="status" data-testid="vb-attached">
                  <span className="min-w-0 flex-1">
                    {lastAttach.keptPreviousPath ? "Earlier narration kept. " : ""}
                    {lastAttach.captions.message}
                  </span>
                  {lastAttach.needsScenes ? (
                    <>
                      <Button size="xs" tone="primary" onClick={() => onAskForDesign(activeShape)}>
                        {designer ? `Ask ${designer} for new scenes` : "Ask team for new scenes"}
                      </Button>
                      {lastAttach.plainTemplateNotice && (
                        <Button size="xs" tone="ghost" onClick={onGoToCut}>Watch in film</Button>
                      )}
                    </>
                  ) : (
                    <Button size="xs" tone="primary" onClick={onGoToCut}>Watch in film</Button>
                  )}
                  <button
                    type="button"
                    className="pp-btn pp-btn-icon"
                    aria-label="Dismiss notice"
                    onClick={() => setLastAttachByShape((prev) => ({ ...prev, [activeShape]: null }))}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </div>
              )}

              {!micError && !lastAttach && !scripts.diskChanged[activeShape] && scripts.statusBanner && (
                <div className="pp-banner" role="status">
                  <span className="min-w-0 flex-1">{scripts.statusBanner.text}</span>
                  {scripts.statusBanner.design && (
                    <Button size="xs" tone="primary" onClick={() => onAskForDesign(scripts.statusBanner?.designShape ?? activeShape)}>
                      {designer ? `Ask ${designer} for new scenes` : "Ask team for new scenes"}
                    </Button>
                  )}
                  <button
                    type="button"
                    className="pp-btn pp-btn-icon"
                    aria-label="Dismiss status"
                    onClick={() => scripts.setStatusBanner(null)}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </div>
              )}
            </>
          )}

          {/* Scrolling manuscript column (shows inline Paper Cut review when film started from a raw clip) */}
          <div ref={scrollRef} className="pp-scroll" data-testid="story-editor">
            {rawCutlist ? (
              <PaperCutView
                cutlist={rawCutlist}
                selectedCutId={selectedCutId}
                onSelectCut={setSelectedCutId}
                error={cutError}
                onOpenFilm={onGoToCut}
              />
            ) : scripts.loading ? (
              <div className="pp-script">
                <SkeletonRows label="Loading the story..." rows={5} />
              </div>
            ) : (
              <ol
                className="pp-script"
                aria-label={activeShape === "reel" ? "Short narration" : "Full film narration"}
                data-testid="paper-script-column"
              >
                {flatLines.map((line) => (
                  <PaperLineRow
                    key={line.id}
                    line={line}
                    isCurrent={highlightedLineIndex === line.globalIndex}
                    isRecording={isRecording}
                    readOnly={readOnly}
                    placeholder={
                      line.globalIndex === 0
                        ? activeShape === "reel"
                          ? "Write your Short here..."
                          : "Write your first line..."
                        : "Write a line"
                    }
                    registerInput={registerInput}
                    registerRow={registerRow}
                    onFocusLine={handleFocusLine}
                    onJumpLine={jumpToLine}
                    onChangeText={handleChangeText}
                    onKeyDownLine={handleKeyDownLine}
                    onPasteLine={handlePasteLine}
                  />
                ))}

                {/* Quiet one-click start from full film when Short is empty */}
                {!isRecording && !readOnly && activeShape === "reel" && stats.wordCount === 0 && fullStats.wordCount > 0 && (
                  <li className="pp-empty-hint" data-testid="pp-short-empty-hint">
                    <span>Start from nothing above, or</span>
                    <button
                      type="button"
                      className="pp-text-action"
                      onClick={scripts.startShortFromFull}
                      data-testid="pp-start-from-full"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden />
                      <span>Start from full film</span>
                    </button>
                  </li>
                )}

                {!isRecording && !readOnly && activeShape === "long" && stats.wordCount === 0 && (
                  <li className="pp-empty-hint">
                    <span>Type or paste your script. Press Enter for a new line, or Enter twice for a new paragraph.</span>
                  </li>
                )}
              </ol>
            )}
          </div>

          {/* Desktop Notes side pane */}
          {showNotesSidePane && (
            <PaperNotesPane
              compact={false}
              readOnly={readOnly}
              activeShape={activeShape}
              paragraph={currentParagraph}
              paragraphIndex={currentParagraphIndex}
              lineNumber={activeCursor + 1}
              hasText={stats.wordCount > 0}
              canStartFromFull={fullStats.wordCount > 0}
              shortHasWords={stats.wordCount > 0}
              buildingScenes={scripts.buildingScenes}
              askRebuild={scripts.askRebuild}
              narration={narrationSummary}
              onChangeNotes={(patch) =>
                scripts.editShape(
                  activeShape,
                  (prev) => updateParagraphNotes(prev, currentParagraphIndex, patch),
                  "Edit notes",
                  `note-${currentParagraphIndex}`,
                )
              }
              onBuildScenes={(confirm) => void scripts.handleBuildScenes(confirm)}
              onCancelRebuild={() => scripts.setAskRebuild(false)}
              onStartFromFull={scripts.startShortFromFull}
              onClose={() => setNotesOpen(false)}
            />
          )}
        </div>

        {/* Compact Notes popover */}
        {showNotesPopover && (
          <PaperNotesPane
            compact
            readOnly={readOnly}
            activeShape={activeShape}
            paragraph={currentParagraph}
            paragraphIndex={currentParagraphIndex}
            lineNumber={activeCursor + 1}
            hasText={stats.wordCount > 0}
            canStartFromFull={fullStats.wordCount > 0}
            shortHasWords={stats.wordCount > 0}
            buildingScenes={scripts.buildingScenes}
            askRebuild={scripts.askRebuild}
            narration={narrationSummary}
            onChangeNotes={(patch) =>
              scripts.editShape(
                activeShape,
                (prev) => updateParagraphNotes(prev, currentParagraphIndex, patch),
                "Edit notes",
                `note-${currentParagraphIndex}`,
              )
            }
            onBuildScenes={(confirm) => void scripts.handleBuildScenes(confirm)}
            onCancelRebuild={() => scripts.setAskRebuild(false)}
            onStartFromFull={scripts.startShortFromFull}
            onClose={() => setOpenMenu("")}
          />
        )}

        {/* "Not read aloud" popover */}
        {openMenu === "silent" && (
          <aside
            className="pp-pop"
            role="dialog"
            aria-label="Not read aloud"
            data-testid="vb-not-read-aloud"
            style={{ right: 18, top: 66 }}
          >
            <div className="pp-pop-heading">
              <h2>Not read aloud</h2>
              <button type="button" className="pp-btn pp-btn-icon" onClick={() => setOpenMenu("")} aria-label="Close">
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
            {activeNotReadAloud.length === 0 ? (
              <p className="pp-tip">Every line is spoken.</p>
            ) : (
              <div>
                {activeNotReadAloud.map((item) => (
                  <div key={item.id} className="pp-silent-row">
                    <div>
                      <p>{item.text}</p>
                      <p className="pp-tip">{item.reason}</p>
                    </div>
                    <button
                      type="button"
                      className="pp-text-action"
                      disabled={isRecording || readOnly}
                      onClick={() => {
                        let restoredId: string | null = null;
                        scripts.editShape(activeShape, (prev) => {
                          const res = restoreSkippedLine(prev, item.id);
                          restoredId = res.restoredLineId;
                          return res.doc;
                        }, "Restore line");
                        if (restoredId) pendingFocusRef.current = { id: restoredId, caret: 0 };
                        if (activeNotReadAloud.length <= 1) setOpenMenu("");
                      }}
                    >
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            )}
          </aside>
        )}

        {/* Grouped Settings popover */}
        {openMenu === "settings" && (
          <PaperSettingsPopover
            readOnly={readOnly}
            isRecording={isRecording}
            hasText={stats.wordCount > 0}
            hasActiveVoice={voicedByShape[activeShape]}
            activeShape={activeShape}
            devices={devices}
            selectedDeviceId={selectedDeviceId}
            onSelectDevice={setSelectedDeviceId}
            followEnabled={followEnabled}
            onToggleFollow={setFollowEnabled}
            trackingMode={trackingMode}
            onChooseTracking={chooseTracking}
            followStatus={followStatus}
            speechSupported={speechSupported}
            cadenceWpm={cadenceWpm}
            onCadenceWpm={setCadenceWpm}
            roomNoiseMode={roomNoiseMode}
            onRoomNoiseMode={setRoomNoiseMode}
            processing={takes.saving || takes.processing}
            onUploadClick={() => fileInputRef.current?.click()}
            onCleanCurrent={() => {
              setOpenMenu("");
              void takes.cleanCurrentNarration(activeTakeKind);
            }}
            voiceGroups={scripts.voiceGroups}
            savedVoiceOnly={scripts.savedVoiceOnly}
            selectedVoice={scripts.selectedVoice}
            onPickVoice={(voice) => {
              scripts.pickVoice(voice);
              setVoiceChoice("voice");
            }}
            voiceProblem={scripts.voiceProblem}
            voiceReady={scripts.voiceReady}
            tryingVoice={scripts.tryingVoice}
            onTryVoiceAgain={() => void scripts.tryVoiceAgain()}
            generating={scripts.generating}
            onSpeakScript={() => {
              setOpenMenu("");
              setVoiceChoice("voice");
              void scripts.makeVoice();
            }}
            onClose={() => setOpenMenu("")}
          />
        )}

        {/* Fixed-height bottom bar: Idle | Recording | Saving | Raw Review | Processing Steps | Take Review (0 px shift) */}
        <footer className={`pp-foot${rawCutlist || isRecording || activeTake || madeTake || takes.saving || takes.processing ? "" : " pp-foot-choice"}`} data-testid="paper-footer">
          {/* Floating take switcher anchored to footer top when 2+ takes wait (0 px footer height change, never pushes the script). */}
          {!rawCutlist && !isRecording && !takes.saving && !takes.processing && activeTake && activeShapeTakes.length > 1 && (
            <div className="pp-takes-tray" role="radiogroup" aria-label="Recorded takes" data-testid="pp-take-list">
              {activeShapeTakes.map((item, idx) => {
                const num = item.takeNumber ?? idx + 1;
                const selected = item.takeId === activeTake.takeId;
                const sec = isRawTake(item) ? item.rawDurationSec : item.metrics.masterDurationSec;
                const polished = !isRawTake(item);
                return (
                  <button
                    key={item.takeId}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`pp-take-option-${num}`}
                    data-take-id={item.takeId}
                    className={`pp-take-pill${selected ? " is-selected" : ""}`}
                    onClick={() => takes.selectTake(activeTakeKind, item.takeId)}
                  >
                    <span className="pp-take-pill-num">Take {padLineNumber(num)}</span>
                    <span className="pp-take-pill-meta">{formatClock(sec)}{polished ? " · Polish" : ""}</span>
                  </button>
                );
              })}
            </div>
          )}
          {rawCutlist ? (
            <PaperCutBar
              cutlist={rawCutlist}
              selectedCut={selectedRawCut}
              toggling={togglingCut}
              onToggleCut={(cutId) => void handleToggleRawCut(cutId)}
              onOpenFilm={onGoToCut}
            />
          ) : takes.saving ? (
            <div className="pp-take" role="status" data-testid="pp-saving">
              <Spinner />
              <span className="text-sm font-medium text-ink">Saving your recording...</span>
            </div>
          ) : takes.processing ? (
            <CleaningProgress filmId={film.id} variant="bar" />
          ) : activeTake && isRawTake(activeTake) && !isRecording ? (
            <PaperTakeBar
              key={activeTake.takeId}
              take={{
                takeId: activeTake.takeId,
                rawUrl: activeTake.rawUrl,
                masterUrl: activeTake.rawUrl,
                metrics: {
                  rawDurationSec: activeTake.rawDurationSec,
                  masterDurationSec: activeTake.rawDurationSec,
                },
              }}
              rawTake
              takeNumber={activeTakeNumber}
              filmName={filmName}
              teamWaits={teamWaits}
              compareMode="raw"
              onCompareMode={() => {}}
              attaching={false}
              attached={undefined}
              onRetake={handleRetake}
              onUse={() => void takes.processSavedTake(activeTake)}
              onDone={onGoToCut}
            />
          ) : activeTake && !isRawTake(activeTake) && !isRecording ? (
            <PaperTakeBar
              key={activeTake.takeId}
              take={activeTake}
              takeNumber={activeTakeNumber}
              filmName={filmName}
              teamWaits={teamWaits}
              compareMode={takes.compareMode}
              onCompareMode={takes.setCompareMode}
              attaching={takes.attachingTakeId === activeTake.takeId}
              attached={takes.attachedByTake[activeTake.takeId]}
              onRetake={handleRetake}
              onUse={() => void takes.attachTake(activeTake)}
              onDone={onGoToCut}
            />
          ) : madeTake && !isRecording ? (
            <PaperTakeBar
              take={madeTake}
              takeNumber={1}
              voiceName={speaker}
              replaceQuestion={scripts.askToReplace ? { text: scripts.askToReplace, onKeep: () => scripts.setAskToReplace(null), onReplace: () => void takeMadeVoice(true) } : undefined}
              filmName={filmName}
              teamWaits={teamWaits}
              compareMode="master"
              onCompareMode={() => {}}
              attaching={scripts.generating}
              attached={undefined}
              onRetake={scripts.discardMadeVoice}
              onUse={() => void takeMadeVoice(false)}
              onDone={onGoToCut}
            />
          ) : (
            <>
              <div className="pp-voice">
                {isRecording ? null : (
                  <SegmentedTabs
                    ariaLabel="Who speaks this script"
                    items={[{ value: "record", label: "I record it" }, { value: "voice", label: voiceName.side }]}
                    value={voiceChoice}
                    onChange={setVoiceChoice}
                  />
                )}
                {isRecording ? (
                  <>
                    <time className="pp-timer" data-testid="pp-rec-timer">
                      {formatClock(recordElapsedSec)}
                    </time>
                    <div className="pp-meter" aria-label="Microphone level">
                      {METER_BARS.map((base, idx) => {
                        const wave = 0.35 + 0.65 * Math.abs(Math.sin((idx * 0.7) + recordElapsedSec * 3.1));
                        const h = Math.max(3, Math.min(28, Math.round(3 + base * (0.2 + micLevel * 1.15) * wave)));
                        return <i key={idx} style={{ height: `${h}px` }} />;
                      })}
                    </div>
                  </>
                ) : voiceChoice === "voice" ? (
                  noClonedVoice ? <span className="pp-status pp-missing" data-testid="pp-no-voice">No cloned voice is set up on this computer.</span>
                  : voiceName.speaks ? <span className="pp-status pp-speaks" data-testid="pp-speaks">{voiceName.speaks} speaks</span> : null
                ) : savedLabel ? (
                  <span className="pp-status" data-testid="pp-saved-status">
                    <Check className="h-4 w-4" aria-hidden />
                    <span>{savedLabel} in use</span>
                  </span>
                ) : (
                    <button
                      type="button"
                      className="pp-mic-btn"
                      data-pp-trigger
                      onClick={() => setOpenMenu((prev) => (prev === "settings" ? "" : "settings"))}
                      title={`Microphone: ${activeDeviceLabel}`}
                    >
                      <Mic className="h-4 w-4 shrink-0" aria-hidden />
                      <span className="pp-mic-label">{activeDeviceLabel}</span>
                    </button>
                )}
              </div>

              {voiceChoice === "voice" && !isRecording ? (
                <button
                  type="button"
                  className="pp-record pp-make"
                  data-testid="pp-make-btn"
                  disabled={readOnly || noClonedVoice || scripts.loading || scripts.making !== null || stats.wordCount === 0}
                  onClick={() => void scripts.makeVoice()}
                >
                  {scripts.making ? <Spinner /> : null}
                  <span role="status">{scripts.making === "waking" ? "Waking your voice..." : scripts.making ? "Making the voice..." : "Make the voice"}</span>
                </button>
              ) : <button
                type="button"
                className="pp-record"
                data-pp-record
                data-testid="pp-record-btn"
                disabled={readOnly || (!isRecording && (scripts.loading || stats.wordCount === 0))}
                aria-label={isRecording ? "Stop" : "Record"}
                title={isRecording ? "Stop recording (Space)" : "Start recording (Space)"}
                onClick={isRecording ? stopRecording : beginRecording}
              >
                {isRecording ? (
                  <>
                    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4">
                      <rect x="4" y="4" width="16" height="16" rx="3" fill="currentColor" />
                    </svg>
                    <span>Stop</span>
                  </>
                ) : (
                  <>
                    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4">
                      <circle cx="12" cy="12" r="8.5" fill="currentColor" />
                    </svg>
                    <span>Record</span>
                  </>
                )}
              </button>}

              <div className="pp-right">
                <div className="pp-estimate" title="Estimated reading time" data-testid="pp-read-time">
                  <Clock className="h-4 w-4" aria-hidden />
                  <span>
                    <span className="tabular-nums">{formatClock(stats.estimatedSec)}</span>
                    <span className="pp-read-label"> read</span>
                  </span>
                </div>
                <span className="pp-divider" aria-hidden="true" />
                <button
                  type="button"
                  className="pp-btn pp-btn-icon"
                  data-pp-trigger
                  data-testid="pp-settings-btn"
                  aria-label="Settings"
                  title="Settings"
                  aria-expanded={openMenu === "settings"}
                  onClick={() => setOpenMenu((prev) => (prev === "settings" ? "" : "settings"))}
                >
                  <Settings className="h-4 w-4" aria-hidden />
                </button>
              </div>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
