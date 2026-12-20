/**
 * File Description: Guided 4-step Long-to-Short Voice Booth pop-up modal for Studio (script split, teleprompter recording with VU & room noise check, Raw vs Studio Master preview, and Short Reel handoff).
 * Inputs and outputs: Open film metadata, readOnly flag, and toast callback -> saved raw/master long and short vocal tracks in the active project.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Mic,
  RotateCcw,
  Sparkles,
  Square,
  Upload,
  Volume2,
  X,
} from "lucide-react";
import { Badge, Button, Spinner } from "./ui";
import {
  splitScriptIntoDecks,
  type DeliveryCue,
  type TeleprompterLine,
  type VoiceBoothDecks,
} from "../utils/voiceBoothSplitter";

/** Processed audio result returned from POST /api/voice-booth/process. */
interface ProcessedTake {
  filmId: string;
  takeKind: "long" | "short";
  rawUrl: string;
  masterUrl: string;
  savedProjectTrackPath: string | null;
  metrics: {
    rawDurationSec: number;
    masterDurationSec: number;
    trimmedSec: number;
    roomNoiseMode: "quiet" | "busy";
    integratedLufs: number;
    truePeakDbtp: number;
  };
}

type BoothStep = "setup" | "record-long" | "preview-long" | "record-short" | "preview-short" | "done";

/** Props for the Studio Voice Booth pop-up modal. */
export interface VoiceBoothModalProps {
  open: boolean;
  filmId: string;
  filmTitle: string;
  initialScript: string;
  readOnly: boolean;
  onClose: () => void;
  onNotify: (tone: "success" | "warn" | "danger" | "info", message: string) => void;
}

// Converts a browser Blob or File into a raw base64 string for POST /api/voice-booth/process.
function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error("Could not read recorded audio blob."));
    reader.readAsDataURL(blob);
  });
}

// Picks a semantic Studio Badge tone for a plain-English delivery cue.
function cueBadgeTone(cue: DeliveryCue): "select" | "warn" | "success" | "quiet" {
  if (cue === "CURIOUS - LEAN IN") return "select";
  if (cue === "PUNCHLINE" || cue === "EMPHASIZE") return "warn";
  if (cue === "SHORT PAUSE") return "success";
  return "quiet";
}

// Formats seconds into a short human-readable duration like "1m 12s" or "38s".
function formatSec(sec: number): string {
  const rounded = Math.max(0, Math.round(sec));
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
}

// Guided 4-step Long-to-Short Voice Booth modal with teleprompter, VU meter, room check, and A/B polish preview.
export function VoiceBoothModal({
  open,
  filmId,
  filmTitle,
  initialScript,
  readOnly,
  onClose,
  onNotify,
}: VoiceBoothModalProps) {
  const [step, setStep] = useState<BoothStep>("setup");
  const [scriptText, setScriptText] = useState(initialScript);
  const [decks, setDecks] = useState<VoiceBoothDecks | null>(null);
  const [splitting, setSplitting] = useState(false);

  const [lineIndex, setLineIndex] = useState(0);
  const [isRecording, setIsRecording] = useState(false);
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [roomNoiseMode, setRoomNoiseMode] = useState<"quiet" | "busy">("quiet");
  const [micError, setMicError] = useState<string | null>(null);

  const [processing, setProcessing] = useState(false);
  const [longTake, setLongTake] = useState<ProcessedTake | null>(null);
  const [shortTake, setShortTake] = useState<ProcessedTake | null>(null);
  const [compareMode, setCompareMode] = useState<"master" | "raw">("master");

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Sync script text when opening the modal for a film.
  useEffect(() => {
    if (!open) return;
    setStep("setup");
    setLineIndex(0);
    setMicError(null);
    setCompareMode("master");
    if (initialScript.trim()) {
      setScriptText(initialScript);
      setDecks(splitScriptIntoDecks(initialScript));
    } else {
      void fetch(`/api/scripts/${encodeURIComponent(filmId)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { content?: string } | null) => {
          const text = typeof data?.content === "string" ? data.content : "";
          setScriptText(text);
          if (text.trim()) setDecks(splitScriptIntoDecks(text));
        })
        .catch(() => {
          // Ignore script fetch errors when starting from a blank project.
        });
    }
  }, [open, filmId, initialScript]);

  // Tears down active microphone stream, analyser RAF loop, and recording timer.
  const stopAudioHardware = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) track.stop();
      mediaStreamRef.current = null;
    }
    setMicLevel(0);
  }, []);

  // Clean up mic hardware whenever modal closes or unmounts.
  useEffect(() => {
    if (!open) stopAudioHardware();
    return () => stopAudioHardware();
  }, [open, stopAudioHardware]);

  // Splits the script through POST /api/voice-booth/split with clean local fallback.
  const handleSplitScript = useCallback(async () => {
    if (!scriptText.trim()) {
      onNotify("warn", "Paste or write a script first.");
      return;
    }
    setSplitting(true);
    try {
      const res = await fetch("/api/voice-booth/split", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script: scriptText, filmId }),
      });
      if (res.ok) {
        const parsed = (await res.json()) as VoiceBoothDecks;
        setDecks(parsed);
      } else {
        setDecks(splitScriptIntoDecks(scriptText));
      }
    } catch {
      setDecks(splitScriptIntoDecks(scriptText));
    } finally {
      setSplitting(false);
    }
  }, [scriptText, filmId, onNotify]);

  // Sends a recorded or uploaded audio blob to POST /api/voice-booth/process for auto-clean + Studio Polish.
  const uploadAndProcessTake = useCallback(
    async (blob: Blob, takeKind: "long" | "short") => {
      setProcessing(true);
      setCompareMode("master");
      try {
        const audioBase64 = await blobToBase64(blob);
        const res = await fetch("/api/voice-booth/process", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filmId,
            takeKind,
            audioBase64,
            mimeType: blob.type || "audio/webm",
            roomNoiseMode,
            saveToProject: true,
            useWhisper: true,
          }),
        });
        const data = (await res.json()) as ProcessedTake & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || "Voice Booth processing failed.");
        }
        if (takeKind === "long") {
          setLongTake(data);
          setStep("preview-long");
        } else {
          setShortTake(data);
          setStep("preview-short");
        }
        onNotify("success", `${takeKind === "long" ? "Long" : "Short Reel"} take polished (${data.metrics.integratedLufs} LUFS).`);
      } catch (err) {
        onNotify("danger", err instanceof Error ? err.message : "Could not process recording.");
      } finally {
        setProcessing(false);
      }
    },
    [filmId, roomNoiseMode, onNotify],
  );

  const activeTakeKind: "long" | "short" = step === "record-short" || step === "preview-short" ? "short" : "long";
  const activeDeck: TeleprompterLine[] =
    activeTakeKind === "short" ? (decks?.shortDeck ?? []) : (decks?.longDeck ?? []);

  // Starts browser microphone capture with live VU meter and automatic room-noise detection.
  const startRecording = useCallback(async () => {
    if (readOnly || isRecording || processing) return;
    setMicError(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        throw new Error("Microphone recording is unavailable in this browser. Use Upload Audio below.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: { ideal: 48000 },
          channelCount: { ideal: 1 },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      mediaStreamRef.current = stream;

      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);

      const samples = new Float32Array(analyser.fftSize);
      const noiseFloorReadings: number[] = [];
      const pollLevel = () => {
        analyser.getFloatTimeDomainData(samples);
        let sumSq = 0;
        for (let i = 0; i < samples.length; i++) sumSq += samples[i] * samples[i];
        const rms = Math.sqrt(sumSq / samples.length);
        const normalized = Math.min(1, rms * 6.5);
        setMicLevel(normalized);
        if (noiseFloorReadings.length < 18) {
          noiseFloorReadings.push(rms);
          if (noiseFloorReadings.length === 18) {
            const avgFloor = noiseFloorReadings.reduce((a, b) => a + b, 0) / noiseFloorReadings.length;
            setRoomNoiseMode(avgFloor > 0.025 ? "busy" : "quiet");
          }
        }
        rafRef.current = requestAnimationFrame(pollLevel);
      };
      rafRef.current = requestAnimationFrame(pollLevel);

      chunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        stopAudioHardware();
        setIsRecording(false);
        void uploadAndProcessTake(blob, activeTakeKind);
      };

      recorder.start();
      setIsRecording(true);
      setRecordElapsedSec(0);
      timerRef.current = window.setInterval(() => {
        setRecordElapsedSec((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      stopAudioHardware();
      setIsRecording(false);
      setMicError(err instanceof Error ? err.message : "Microphone permission denied. Use Upload Audio below.");
    }
  }, [readOnly, isRecording, processing, stopAudioHardware, uploadAndProcessTake, activeTakeKind]);

  // Stops the active MediaRecorder session and triggers processing.
  const stopRecording = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") {
      rec.stop();
    } else {
      stopAudioHardware();
      setIsRecording(false);
    }
  }, [stopAudioHardware]);

  // Handles keyboard shortcuts (Space = next line, ArrowUp/Down = step, R = record/stop, Escape = close).
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      const inInput = target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT");
      if (ev.key === "Escape" && !isRecording && !processing) {
        onClose();
        return;
      }
      if (inInput) return;
      if (step !== "record-long" && step !== "record-short") return;

      if (ev.code === "Space" || ev.key === "ArrowDown") {
        ev.preventDefault();
        setLineIndex((i) => Math.min(Math.max(0, activeDeck.length - 1), i + 1));
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        setLineIndex((i) => Math.max(0, i - 1));
      } else if (ev.key === "r" || ev.key === "R") {
        ev.preventDefault();
        if (isRecording) stopRecording();
        else void startRecording();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, step, isRecording, processing, activeDeck.length, startRecording, stopRecording, onClose]);

  if (!open) return null;

  const currentLine = activeDeck[lineIndex] ?? null;
  const nextLine = activeDeck[lineIndex + 1] ?? null;
  const previewTake = step === "preview-short" ? shortTake : longTake;

  const stepIndex =
    step === "setup" ? 1
    : step === "record-long" ? 2
    : step === "preview-long" ? 3
    : 4;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Guided Voice Booth"
      className="fixed inset-0 z-50 flex items-center justify-center bg-matte/80 p-4 backdrop-blur-sm"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-line bg-paper text-ink shadow-xl">
        {/* Header */}
        <header className="flex shrink-0 items-center justify-between gap-4 border-b border-line bg-paper-2 px-6 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-select-tint text-select">
              <Mic className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate font-title text-base font-semibold text-ink">
                Voice Booth - {filmTitle || filmId}
              </h2>
              <p className="text-xs text-ink-soft">
                Guided Long-to-Short recording with adaptive Studio Polish
              </p>
            </div>
          </div>

          <div className="hidden items-center gap-1.5 sm:flex">
            {[
              { n: 1, label: "1. Split" },
              { n: 2, label: "2. Long Take" },
              { n: 3, label: "3. Polish" },
              { n: 4, label: "4. Short Reel" },
            ].map((item) => (
              <Badge
                key={item.n}
                tone={stepIndex === item.n ? "select" : stepIndex > item.n ? "success" : "quiet"}
              >
                {item.label}
              </Badge>
            ))}
          </div>

          <Button
            tone="ghost"
            size="sm"
            iconOnly
            onClick={onClose}
            disabled={isRecording || processing}
            aria-label="Close Voice Booth"
            title="Close Voice Booth"
          >
            <X className="h-4 w-4" />
          </Button>
        </header>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          {step === "setup" && (
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="vb-script-input" className="text-sm font-semibold text-ink">
                    Project Script
                  </label>
                  <Button
                    size="sm"
                    tone="select"
                    onClick={() => void handleSplitScript()}
                    disabled={splitting || !scriptText.trim()}
                  >
                    {splitting ? <Spinner /> : <Sparkles className="h-4 w-4" />}
                    <span>Split into Long + Short Decks</span>
                  </Button>
                </div>
                <textarea
                  id="vb-script-input"
                  value={scriptText}
                  onChange={(ev) => {
                    setScriptText(ev.target.value);
                    setDecks(splitScriptIntoDecks(ev.target.value));
                  }}
                  rows={5}
                  placeholder="Paste your narration script here (screenplay tags like [NARRATION] are stripped automatically)..."
                  className="w-full rounded-lg border border-line bg-paper-2 p-3 font-sans text-sm text-ink placeholder:text-ink-soft focus:border-select focus:outline-none"
                />
              </div>

              {decks && decks.longDeck.length > 0 ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {/* Take 1: Long Script Deck */}
                  <div className="flex flex-col gap-3 rounded-lg border border-line bg-paper-2 p-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="text-sm font-semibold text-ink">Take 1: Long Script</h3>
                        <p className="text-xs text-ink-soft">
                          {decks.stats.longLineCount} breath lines - ~{formatSec(decks.stats.estimatedLongSec)}
                        </p>
                      </div>
                      <Badge tone="select">Full Story</Badge>
                    </div>
                    <ol className="flex max-h-56 flex-col gap-2 overflow-y-auto pr-1">
                      {decks.longDeck.map((line) => (
                        <li key={line.id} className="rounded-md border border-line bg-sunken p-2.5 text-xs">
                          <div className="mb-1">
                            <Badge tone={cueBadgeTone(line.cue)}>{line.cue}</Badge>
                          </div>
                          <p className="text-ink">{line.text}</p>
                        </li>
                      ))}
                    </ol>
                  </div>

                  {/* Take 2: Short Reel Deck */}
                  <div className="flex flex-col gap-3 rounded-lg border border-line bg-paper-2 p-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="text-sm font-semibold text-ink">Take 2: Short Reel</h3>
                        <p className="text-xs text-ink-soft">
                          {decks.stats.shortLineCount} breath lines - ~{formatSec(decks.stats.estimatedShortSec)}
                        </p>
                      </div>
                      <Badge tone="warn">Punchy Cut</Badge>
                    </div>
                    <ol className="flex max-h-56 flex-col gap-2 overflow-y-auto pr-1">
                      {decks.shortDeck.map((line) => (
                        <li key={line.id} className="rounded-md border border-line bg-sunken p-2.5 text-xs">
                          <div className="mb-1">
                            <Badge tone={cueBadgeTone(line.cue)}>{line.cue}</Badge>
                          </div>
                          <p className="text-ink">{line.text}</p>
                        </li>
                      ))}
                    </ol>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-line bg-sunken p-6 text-center text-sm text-ink-soft">
                  Paste your script above to generate single-breath teleprompter decks for both Long and Short takes.
                </div>
              )}
            </div>
          )}

          {(step === "record-long" || step === "record-short") && (
            <div className="flex flex-col gap-5">
              {/* Top status strip: Take indicator + Room Noise Check + Live VU Meter */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-paper-2 px-4 py-3">
                <div className="flex items-center gap-2">
                  <Badge tone={activeTakeKind === "long" ? "select" : "warn"}>
                    {activeTakeKind === "long" ? "Take 1: Long Script" : "Take 2: Short Reel"}
                  </Badge>
                  <button
                    type="button"
                    onClick={() => setRoomNoiseMode((m) => (m === "quiet" ? "busy" : "quiet"))}
                    className="rounded-md border border-line bg-sunken px-2.5 py-1 text-xs font-medium text-ink transition hover:bg-sunken-2"
                    title="Click to toggle room noise cleanup mode"
                  >
                    {roomNoiseMode === "quiet" ? "Quiet Room" : "Busy Room - Adaptive Cleanup Ready"}
                  </button>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-xs font-medium text-ink-soft">Mic Level</span>
                  <div className="h-2.5 w-32 overflow-hidden rounded-full bg-sunken-2">
                    <div
                      className="h-full rounded-full bg-success transition-all duration-75"
                      style={{ width: `${Math.round(micLevel * 100)}%` }}
                    />
                  </div>
                  {isRecording && (
                    <span className="font-mono text-xs font-semibold text-danger tabular-nums">
                      REC {formatSec(recordElapsedSec)}
                    </span>
                  )}
                </div>
              </div>

              {/* Distraction-free high-contrast teleprompter stage */}
              <div className="flex min-h-[260px] flex-col items-center justify-center gap-5 rounded-xl bg-matte px-8 py-10 text-center text-matte-text">
                {currentLine ? (
                  <>
                    <Badge tone={cueBadgeTone(currentLine.cue)}>{currentLine.cue}</Badge>
                    <p className="max-w-2xl font-title text-2xl font-semibold leading-snug text-matte-text sm:text-3xl">
                      {currentLine.text}
                    </p>
                    <p className="max-w-xl text-base text-matte-text/50">
                      {nextLine ? nextLine.text : "End of deck - hit Stop when finished."}
                    </p>
                  </>
                ) : (
                  <p className="text-sm text-matte-text/70">No lines in deck.</p>
                )}
              </div>

              {/* Reassuring creator hint + line navigation */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-ink-soft">
                  Stumbled? Don't stop - pause half a second and repeat the line. Shortcuts: <kbd className="rounded border border-line bg-sunken px-1.5 py-0.5 font-mono text-xs">Space</kbd> next line, <kbd className="rounded border border-line bg-sunken px-1.5 py-0.5 font-mono text-xs">R</kbd> record/stop.
                </p>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-xs text-ink-soft tabular-nums">
                    Line {Math.min(activeDeck.length, lineIndex + 1)} / {activeDeck.length}
                  </span>
                  <Button
                    size="sm"
                    tone="ghost"
                    iconOnly
                    onClick={() => setLineIndex((i) => Math.max(0, i - 1))}
                    disabled={lineIndex <= 0}
                    aria-label="Previous line"
                  >
                    <ChevronUp className="h-4 w-4" />
                  </Button>
                  <Button
                    size="sm"
                    tone="ghost"
                    iconOnly
                    onClick={() => setLineIndex((i) => Math.min(Math.max(0, activeDeck.length - 1), i + 1))}
                    disabled={lineIndex >= activeDeck.length - 1}
                    aria-label="Next line"
                  >
                    <ChevronDown className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {micError && (
                <div role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-2.5 text-xs text-danger">
                  {micError}
                </div>
              )}

              {/* Primary Record / Stop controls + Upload Audio fallback */}
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                {processing ? (
                  <div className="flex items-center gap-2 text-sm font-medium text-ink">
                    <Spinner />
                    <span>Running auto-trim and Studio Polish...</span>
                  </div>
                ) : (
                  <>
                    <Button
                      size="lg"
                      tone={isRecording ? "danger" : "primary"}
                      disabled={readOnly}
                      onClick={() => {
                        if (isRecording) stopRecording();
                        else void startRecording();
                      }}
                    >
                      {isRecording ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                      <span>{isRecording ? "Stop & Polish Take" : "Start Recording (R)"}</span>
                    </Button>

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="audio/*"
                      className="hidden"
                      onChange={(ev) => {
                        const file = ev.target.files?.[0];
                        if (file) void uploadAndProcessTake(file, activeTakeKind);
                        ev.target.value = "";
                      }}
                    />
                    <Button
                      size="md"
                      tone="ghost"
                      disabled={readOnly || isRecording}
                      onClick={() => fileInputRef.current?.click()}
                      title="Upload a pre-recorded audio file instead of using the microphone"
                    >
                      <Upload className="h-4 w-4" />
                      <span>Upload Audio File</span>
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}

          {(step === "preview-long" || step === "preview-short") && previewTake && (
            <div className="flex flex-col gap-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-title text-lg font-semibold text-ink">
                    {step === "preview-long" ? "Take 1 (Long) Polished" : "Take 2 (Short Reel) Polished"}
                  </h3>
                  <p className="text-xs text-ink-soft">
                    Compare Raw vs Studio Master before moving on.
                  </p>
                </div>
                <Badge tone="success">Saved to Project</Badge>
              </div>

              {/* Before / After metrics */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-line bg-paper-2 p-3">
                  <p className="text-xs text-ink-soft">Raw to Clean</p>
                  <p className="mt-1 font-mono text-sm font-semibold text-ink">
                    {previewTake.metrics.rawDurationSec}s to {previewTake.metrics.masterDurationSec}s
                  </p>
                </div>
                <div className="rounded-lg border border-line bg-paper-2 p-3">
                  <p className="text-xs text-ink-soft">Silence Trimmed</p>
                  <p className="mt-1 font-mono text-sm font-semibold text-success">
                    -{previewTake.metrics.trimmedSec}s
                  </p>
                </div>
                <div className="rounded-lg border border-line bg-paper-2 p-3">
                  <p className="text-xs text-ink-soft">Room Cleanup</p>
                  <p className="mt-1 text-sm font-semibold text-ink">
                    {previewTake.metrics.roomNoiseMode === "busy" ? "Busy (Adaptive)" : "Quiet Room"}
                  </p>
                </div>
                <div className="rounded-lg border border-line bg-paper-2 p-3">
                  <p className="text-xs text-ink-soft">Broadcast Level</p>
                  <p className="mt-1 font-mono text-sm font-semibold text-ink">
                    {previewTake.metrics.integratedLufs} LUFS
                  </p>
                </div>
              </div>

              {/* Raw vs Studio Master A/B Player */}
              <div className="flex flex-col gap-3 rounded-xl border border-line bg-paper-2 p-5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                    <Volume2 className="h-4 w-4 text-select" />
                    <span>Instant A/B Preview</span>
                  </div>
                  <div className="flex items-center gap-1 rounded-lg bg-sunken p-1">
                    <Button
                      size="sm"
                      tone={compareMode === "raw" ? "select" : "ghost"}
                      onClick={() => setCompareMode("raw")}
                    >
                      Raw
                    </Button>
                    <Button
                      size="sm"
                      tone={compareMode === "master" ? "primary" : "ghost"}
                      onClick={() => setCompareMode("master")}
                    >
                      Studio Master
                    </Button>
                  </div>
                </div>
                <audio
                  key={`${previewTake.takeKind}-${compareMode}-${previewTake.masterUrl}`}
                  controls
                  className="w-full"
                  src={compareMode === "master" ? previewTake.masterUrl : previewTake.rawUrl}
                />
              </div>
            </div>
          )}

          {step === "done" && (
            <div className="flex flex-col items-center gap-4 py-8 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-success/15 text-success">
                <CheckCircle2 className="h-7 w-7" />
              </span>
              <h3 className="font-title text-xl font-semibold text-ink">
                Both Mastered Vocal Tracks Ready
              </h3>
              <p className="max-w-md text-sm text-ink-soft">
                Your Long Script (`voiceover.wav`) and Short Reel (`reel/voiceover.wav`) takes are cleaned, broadcast-leveled, and saved inside the project ready for rendering.
              </p>
              <div className="mt-2 flex flex-wrap justify-center gap-3">
                {longTake && (
                  <Badge tone="success">
                    Long: {longTake.metrics.masterDurationSec}s ({longTake.metrics.integratedLufs} LUFS)
                  </Badge>
                )}
                {shortTake && (
                  <Badge tone="success">
                    Short Reel: {shortTake.metrics.masterDurationSec}s ({shortTake.metrics.integratedLufs} LUFS)
                  </Badge>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-line bg-paper-2 px-6 py-4">
          {step === "setup" && (
            <>
              <span className="text-xs text-ink-soft">
                Record both Long and Short takes in one calm session.
              </span>
              <Button
                tone="primary"
                disabled={readOnly || !decks || decks.longDeck.length === 0}
                onClick={() => {
                  setLineIndex(0);
                  setStep("record-long");
                }}
              >
                <span>Start Take 1: Long Script</span>
                <ArrowRight className="h-4 w-4" />
              </Button>
            </>
          )}

          {step === "record-long" && (
            <>
              <Button tone="ghost" disabled={isRecording || processing} onClick={() => setStep("setup")}>
                Back to Split
              </Button>
              <span className="text-xs text-ink-soft">
                {readOnly ? "Local Studio required to record." : "Recording automatically advances to Studio Polish."}
              </span>
            </>
          )}

          {step === "preview-long" && (
            <>
              <Button
                tone="ghost"
                onClick={() => {
                  setLineIndex(0);
                  setStep("record-long");
                }}
              >
                <RotateCcw className="h-4 w-4" />
                <span>Re-record Long</span>
              </Button>
              <Button
                tone="primary"
                onClick={() => {
                  setLineIndex(0);
                  setStep("record-short");
                }}
              >
                <span>Continue to Take 2: Short Reel</span>
                <ArrowRight className="h-4 w-4" />
              </Button>
            </>
          )}

          {step === "record-short" && (
            <>
              <Button
                tone="ghost"
                disabled={isRecording || processing}
                onClick={() => setStep(longTake ? "preview-long" : "setup")}
              >
                Back
              </Button>
              <span className="text-xs text-ink-soft">
                Short Reel deck loaded ({decks?.shortDeck.length ?? 0} lines).
              </span>
            </>
          )}

          {step === "preview-short" && (
            <>
              <Button
                tone="ghost"
                onClick={() => {
                  setLineIndex(0);
                  setStep("record-short");
                }}
              >
                <RotateCcw className="h-4 w-4" />
                <span>Re-record Short Reel</span>
              </Button>
              <Button tone="primary" onClick={() => setStep("done")}>
                <CheckCircle2 className="h-4 w-4" />
                <span>Save Both Tracks & Finish</span>
              </Button>
            </>
          )}

          {step === "done" && (
            <>
              <Button tone="ghost" onClick={() => setStep("setup")}>
                Record Another Session
              </Button>
              <Button tone="primary" onClick={onClose}>
                Return to Studio
              </Button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
