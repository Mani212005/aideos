/**
 * File Description: Guided 4-step Long-to-Short Voice Booth pop-up modal with a hands-free teleprompter that follows the voice on this computer (or through the browser's speech service when chosen), WPM cadence scrolling, 48 kHz studio mic capture, Raw vs Studio Master preview with what the cleanup really did and measured before/after levels, and a cleaned copy of the film's current narration.
 * Inputs and outputs: Open film metadata, readOnly flag, and toast callback -> every take (and every cleaned narration copy) saved under its own name, and the film's narration changed only by the explicit "Use for <film>" action.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Mic,
  Pause,
  Play,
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
import { followVoiceOnDevice, getReadyToFollow, readFollowStatus, type FollowStatus } from "../utils/followVoice";
import { advanceWordCursor, tokenizeDeck, type TeleprompterToken } from "../utils/teleprompterTracker";

/** Measured cleanliness of one file (noise floor, breath level, cut discontinuity) as the server reports it. */
interface MeasuredAudio {
  noiseBelowSpeechDb: number;
  breathBelowSpeechDb: number | null;
  breathsMeasured: number;
  digitalSilenceSec: number;
  noiseSwitches: number;
  hardCuts: number;
}

/** Processed audio result returned from POST /api/voice-booth/process or /clean-narration. The film's narration is not touched. */
interface ProcessedTake {
  filmId: string;
  takeId: string;
  takeKind: "long" | "short";
  source: "recording" | "film-narration";
  rawUrl: string;
  masterUrl: string;
  metrics: {
    rawDurationSec: number;
    masterDurationSec: number;
    trimmedSec: number;
    roomNoiseMode: "quiet" | "busy";
    integratedLufs: number;
    truePeakDbtp: number;
    cleanup: {
      denoise: "neural" | "ffmpeg";
      neuralDevice?: "mps" | "cpu";
      ffmpegStrength?: string;
      neuralSkipped?: string;
      alignment: "whisper-cli" | "supplied" | "none";
      retakeCuts?: Array<{ start: number; end: number; text: string }>;
      keptTiming: boolean;
      steps: string[];
    };
    measured: { raw: MeasuredAudio; master: MeasuredAudio };
  };
}

/** A line of the script the owner's recording does not have yet. */
interface LineToRecord {
  line: number;
  text: string;
  why: string;
  /** Set for a line of the Short's own cut. */
  short?: true;
}

/** Result returned from POST /api/voice-booth/attach. */
interface AttachResult {
  filmId: string;
  takeId: string;
  takeKind: "long" | "short";
  attachedPath: string;
  alreadyAttached: boolean;
  keptPreviousPath: string | null;
  captions: { status: "retimed" | "saved" | "kept" | "out-of-date" | "waiting"; wordCount?: number; message: string };
  /** The film keeps its voice until these lines are recorded too. */
  linesToRecord?: LineToRecord[];
}

/** Minimal browser Web Speech API interface for hands-free live voice tracking. */
interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { results: ArrayLike<{ 0?: { transcript?: string } }> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;
type BoothStep = "setup" | "record-long" | "preview-long" | "record-short" | "preview-short" | "done";
/** How the teleprompter moves: on-device listening, the browser's cloud speech service, or a fixed speed. */
type TrackingMode = "device" | "browser" | "cadence";

/** The choices as the page names them, each with a plain statement of where the voice goes. */
const TRACKING_CHOICES: Array<{ mode: TrackingMode; label: string; privacy: string }> = [
  { mode: "device", label: "Follow on this computer", privacy: "Follows your voice on this computer. For this, your voice is not sent to the internet." },
  { mode: "browser", label: "Follow with browser service", privacy: "Your browser sends your microphone audio to its speech service while you record. In Chrome that is Google." },
  { mode: "cadence", label: "Scroll at a set speed", privacy: "Scrolls at the speed you set. It does not listen to your voice." },
];

/** Props for the Studio Voice Booth pop-up modal. */
export interface VoiceBoothModalProps {
  open: boolean;
  filmId: string;
  filmTitle: string;
  shortOnly?: boolean;
  initialScript: string;
  readOnly: boolean;
  onClose: () => void;
  onNotify: (tone: "success" | "warn" | "danger" | "info", message: string) => void;
}

// Returns the browser SpeechRecognition constructor when supported (Chrome/Edge/Safari).
function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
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

// Guided 4-step Long-to-Short Voice Booth modal with continuous hands-free karaoke teleprompter and A/B polish preview.
export function VoiceBoothModal({
  open,
  filmId,
  filmTitle,
  shortOnly = false,
  initialScript,
  readOnly,
  onClose,
  onNotify,
}: VoiceBoothModalProps) {
  const [step, setStep] = useState<BoothStep>("setup");
  const [scriptText, setScriptText] = useState(initialScript);
  const [decks, setDecks] = useState<VoiceBoothDecks | null>(null);
  const [splitting, setSplitting] = useState(false);

  const speechSupported = useMemo(() => getSpeechRecognitionCtor() !== null, []);
  // Scrolls at a set speed until the Studio says whether it can listen on this computer, so no audio leaves by default meanwhile.
  const [trackingMode, setTrackingMode] = useState<TrackingMode>("cadence");
  const [followStatus, setFollowStatus] = useState<FollowStatus | null>(null);
  const [followError, setFollowError] = useState<string | null>(null);
  const trackingChosenRef = useRef(false);
  const stopFollowRef = useRef<(() => void) | null>(null);
  const [cadenceWpm, setCadenceWpm] = useState(165);
  const [cadencePaused, setCadencePaused] = useState(false);
  const [voiceTrackActive, setVoiceTrackActive] = useState(false);
  const [activeWordIndex, setActiveWordIndex] = useState(0);

  const [isRecording, setIsRecording] = useState(false);
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [roomNoiseMode, setRoomNoiseMode] = useState<"quiet" | "busy">("quiet");
  const [micError, setMicError] = useState<string | null>(null);

  const [processing, setProcessing] = useState(false);
  const [restoring, setRestoring] = useState<number | null>(null);
  const [longTake, setLongTake] = useState<ProcessedTake | null>(null);
  const [shortTake, setShortTake] = useState<ProcessedTake | null>(null);
  const [compareMode, setCompareMode] = useState<"master" | "raw">("master");
  const [attachedByTake, setAttachedByTake] = useState<Record<string, AttachResult>>({});
  const [inUse, setInUse] = useState<{ long: ProcessedTake | null; short: ProcessedTake | null }>({ long: null, short: null });
  const [linesToRecord, setLinesToRecord] = useState<LineToRecord[]>([]);
  const [attachingTakeId, setAttachingTakeId] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const isRecordingRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lineRefs = useRef<Array<HTMLDivElement | null>>([]);
  const lastScrolledLineRef = useRef<number>(-1);

  const filmName = filmTitle || filmId;
  const primaryFormat = shortOnly ? "Short" : "Full film";
  const primaryScript = `${filmName} (${primaryFormat})`;
  const shortScript = `${filmName} (Short)`;
  const activeTakeKind: "long" | "short" = step === "record-short" || step === "preview-short" ? "short" : "long";
  const activeDeck: TeleprompterLine[] = useMemo(
    () => (activeTakeKind === "short" ? (decks?.shortDeck ?? []) : (decks?.longDeck ?? [])),
    [activeTakeKind, decks],
  );
  const tokens: TeleprompterToken[] = useMemo(() => tokenizeDeck(activeDeck), [activeDeck]);
  const tokensByLine = useMemo(() => {
    const grouped: TeleprompterToken[][] = activeDeck.map(() => []);
    for (const tok of tokens) {
      if (grouped[tok.lineIndex]) grouped[tok.lineIndex].push(tok);
    }
    return grouped;
  }, [activeDeck, tokens]);
  const activeLineIndex = tokens[activeWordIndex]?.lineIndex ?? 0;

  // Sync script text when opening the modal for a film.
  useEffect(() => {
    if (!open) return;
    setStep("setup");
    setActiveWordIndex(0);
    lastScrolledLineRef.current = -1;
    setMicError(null);
    setCompareMode("master");
    setCadencePaused(false);
    setLinesToRecord([]);
    void fetch(`/api/voice-booth/lines?filmId=${encodeURIComponent(filmId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { linesToRecord?: LineToRecord[] } | null) => setLinesToRecord(data?.linesToRecord ?? []))
      .catch(() => {
        // The hosted preview has no Booth routes; the run itself still names the lines.
      });
    if (initialScript.trim()) {
      setScriptText(initialScript);
      setDecks(splitScriptIntoDecks(initialScript));
    } else {
      void fetch(`/api/scripts/${encodeURIComponent(filmId)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { script?: string } | null) => {
          const text = typeof data?.script === "string" ? data.script : "";
          setScriptText(text);
          if (text.trim()) setDecks(splitScriptIntoDecks(text));
        })
        .catch(() => {
          // Ignore script fetch errors when starting from a blank project.
        });
    }
  }, [open, filmId, initialScript]);

  // Smoothly keeps the currently spoken line centered in the teleprompter viewport with zero clicks.
  useEffect(() => {
    if (step !== "record-long" && step !== "record-short") return;
    if (lastScrolledLineRef.current === activeLineIndex) return;
    lastScrolledLineRef.current = activeLineIndex;
    const node = lineRefs.current[activeLineIndex];
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [step, activeLineIndex]);

  // Picks the default once per opening: follow on this computer when it can, else scroll at a set speed. The browser service sends audio away, so only the reader turns it on.
  useEffect(() => {
    if (!open) return;
    let current = true;
    void readFollowStatus().then((status) => {
      if (!current) return;
      setFollowStatus(status);
      if (trackingChosenRef.current || isRecordingRef.current) return;
      setTrackingMode(status.available ? "device" : "cadence");
    });
    return () => {
      current = false;
    };
  }, [open]);

  // Loads the on-device recognizer as soon as the recording step opens; a failure is reported when the take starts.
  useEffect(() => {
    if (!open || trackingMode !== "device" || (step !== "record-long" && step !== "record-short")) return;
    const abort = new AbortController();
    void getReadyToFollow(abort.signal).catch(() => {});
    return () => abort.abort();
  }, [open, step, trackingMode]);

  // Stops whichever live voice tracking is running.
  const stopVoiceTracking = useCallback(() => {
    stopFollowRef.current?.();
    stopFollowRef.current = null;
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onend = null;
      rec.onresult = null;
      rec.onerror = null;
      try {
        rec.stop();
      } catch {
        // Ignore already-stopped recognition instances.
      }
    }
    setVoiceTrackActive(false);
  }, []);

  // Starts following the voice the chosen way, matched forward-only against the teleprompter script tokens. A failure never switches to a service the reader did not choose.
  const startVoiceTracking = useCallback((mode: TrackingMode) => {
    stopVoiceTracking();
    setFollowError(null);
    if (mode === "cadence") return;
    if (mode === "device") {
      const stream = mediaStreamRef.current;
      if (!stream) return;
      try {
        stopFollowRef.current = followVoiceOnDevice(
          stream,
          () => setVoiceTrackActive(true),
          (words) => setActiveWordIndex((prev) => advanceWordCursor(tokens, prev, words)),
          (reason) => {
            stopFollowRef.current = null;
            setVoiceTrackActive(false);
            setTrackingMode("cadence");
            setFollowError(`Following on this computer stopped (${reason}). The script now scrolls at a set speed. Your recording continues.`);
          },
        );
      } catch (err) {
        setTrackingMode("cadence");
        setFollowError(`Following on this computer could not start (${err instanceof Error ? err.message : String(err)}). The script scrolls at a set speed.`);
      }
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setTrackingMode("cadence");
      return;
    }
    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = "en-US";
      rec.onresult = (ev) => {
        let combined = "";
        for (let i = Math.max(0, ev.results.length - 3); i < ev.results.length; i++) {
          const part = ev.results[i]?.[0]?.transcript;
          if (part) combined += ` ${part}`;
        }
        const trimmed = combined.trim();
        if (!trimmed) return;
        setActiveWordIndex((prev) => advanceWordCursor(tokens, prev, trimmed));
      };
      rec.onerror = (ev) => {
        if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
          setTrackingMode("cadence");
          setVoiceTrackActive(false);
        }
      };
      rec.onend = () => {
        // Auto-restart seamlessly if the browser pauses recognition mid-take.
        if (isRecordingRef.current && recognitionRef.current === rec) {
          try {
            rec.start();
          } catch {
            setVoiceTrackActive(false);
          }
        } else {
          setVoiceTrackActive(false);
        }
      };
      recognitionRef.current = rec;
      rec.start();
      setVoiceTrackActive(true);
    } catch {
      setTrackingMode("cadence");
      setVoiceTrackActive(false);
    }
  }, [stopVoiceTracking, tokens]);

  // Runs smooth WPM cadence auto-scroll when in fallback cadence mode while recording.
  useEffect(() => {
    if ((step !== "record-long" && step !== "record-short") || !isRecording) return;
    if (trackingMode !== "cadence" || cadencePaused || tokens.length === 0) return;
    const msPerWord = Math.max(180, Math.round(60_000 / Math.max(80, cadenceWpm)));
    const id = window.setInterval(() => {
      setActiveWordIndex((prev) => Math.min(tokens.length - 1, prev + 1));
    }, msPerWord);
    return () => window.clearInterval(id);
  }, [step, isRecording, trackingMode, cadencePaused, cadenceWpm, tokens.length]);

  // Tears down active microphone stream, analyser RAF loop, speech recognition, and recording timer.
  const stopAudioHardware = useCallback(() => {
    isRecordingRef.current = false;
    stopVoiceTracking();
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
  }, [stopVoiceTracking]);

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
    async (blob: Blob | { takeId: string; start: number }, takeKind: "long" | "short") => {
      setProcessing(true);
      setCompareMode("master");
      try {
        if (!(blob instanceof Blob)) setRestoring(blob.start);
        const source = blob instanceof Blob
          ? { audioBase64: await blobToBase64(blob), mimeType: blob.type || "audio/webm", expectedLines: activeDeck.map((line) => line.text) }
          : { restore: blob };
        const res = await fetch("/api/voice-booth/process", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filmId,
            takeKind,
            ...source,
            roomNoiseMode,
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
        onNotify("success", `${takeKind === "long" ? primaryScript : shortScript} take polished and saved as its own take (${data.metrics.integratedLufs} LUFS). ${filmName} is unchanged.`);
      } catch (err) {
        onNotify("danger", err instanceof Error ? err.message : "Could not process recording.");
      } finally {
        setRestoring(null);
        setProcessing(false);
      }
    },
    [filmId, filmName, roomNoiseMode, onNotify, activeDeck, primaryScript, shortScript],
  );

  // Cleans the narration the open film already uses into a new take through POST /api/voice-booth/clean-narration (the film's file is only read).
  const cleanCurrentNarration = useCallback(
    async (takeKind: "long" | "short") => {
      setProcessing(true);
      setCompareMode("master");
      try {
        const res = await fetch("/api/voice-booth/clean-narration", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filmId, takeKind, roomNoiseMode }),
        });
        const data = (await res.json()) as ProcessedTake & { error?: string };
        if (!res.ok) throw new Error(data.error || "Could not clean the narration.");
        if (takeKind === "long") {
          setLongTake(data);
          setStep("preview-long");
        } else {
          setShortTake(data);
          setStep("preview-short");
        }
        onNotify("success", `Cleaned copy of ${filmName}'s ${takeKind === "long" ? "narration" : "reel narration"} saved as its own take. The original is unchanged.`);
      } catch (err) {
        onNotify("danger", err instanceof Error ? err.message : "Could not clean the narration.");
      } finally {
        setProcessing(false);
      }
    },
    [filmId, filmName, roomNoiseMode, onNotify],
  );

  // Attaches one processed take as the open film's narration through POST /api/voice-booth/attach (the only action that changes it).
  const attachTake = useCallback(
    async (take: ProcessedTake) => {
      setAttachingTakeId(take.takeId);
      try {
        const res = await fetch("/api/voice-booth/attach", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filmId, takeId: take.takeId, ...(take.takeKind === "long" && take.source === "recording" ? { script: scriptText } : {}) }),
        });
        const data = (await res.json()) as AttachResult & { error?: string };
        if (!res.ok) throw new Error(data.error || "Could not attach the take.");
        setAttachedByTake((prev) => ({ ...prev, [take.takeId]: data }));
        if (take.takeKind === "long") setLinesToRecord(data.linesToRecord ?? []);
        if (data.linesToRecord?.length) {
          onNotify("warn", `${filmName} keeps its voice for now: ${data.linesToRecord.length === 1 ? "one line still needs" : `${data.linesToRecord.length} lines still need`} your recording.`);
          return;
        }
        setInUse((prev) => ({ ...prev, [take.takeKind]: take }));
        const timed = data.captions.status === "retimed" || data.captions.status === "kept";
        onNotify(
          timed ? "success" : "warn",
          data.captions.status === "retimed"
            ? `${filmName} now speaks in your recording and is timed to it.`
            : data.captions.status === "kept"
            ? `${filmName} now uses the cleaned narration. Its timing is unchanged, so captions still match.`
            : data.captions.status === "saved"
              ? `${filmName} now uses this take. Word timings saved; re-time or rebuild the film so its captions match.`
              : `${filmName} now uses this take. Captions are out of date.`,
        );
      } catch (err) {
        onNotify("danger", err instanceof Error ? err.message : "Could not attach the take.");
      } finally {
        setAttachingTakeId(null);
      }
    },
    [filmId, filmName, onNotify, scriptText],
  );

  // Puts only the lines that still need the owner's voice on the teleprompter.
  const recordOnly = useCallback((lines: LineToRecord[]) => {
    const script = lines.map(({ text }) => `[NARRATION] ${text}`).join("\n\n");
    setScriptText(script);
    setDecks(splitScriptIntoDecks(script));
    setActiveWordIndex(0);
    lastScrolledLineRef.current = -1;
    setLongTake(null);
    setStep("record-long");
  }, []);

  // Starts full-bandwidth 48 kHz studio mic capture with VU meter, room-noise check, and live voice tracking.
  const startRecording = useCallback(async () => {
    if (readOnly || isRecording || processing) return;
    setMicError(null);
    setCadencePaused(false);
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
        setMicLevel(Math.min(1, rms * 6.5));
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
      isRecordingRef.current = true;
      setIsRecording(true);
      setRecordElapsedSec(0);
      startVoiceTracking(trackingMode);
      timerRef.current = window.setInterval(() => {
        setRecordElapsedSec((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      stopAudioHardware();
      setIsRecording(false);
      setMicError(err instanceof Error ? err.message : "Microphone permission denied. Use Upload Audio below.");
    }
  }, [readOnly, isRecording, processing, stopAudioHardware, uploadAndProcessTake, activeTakeKind, trackingMode, startVoiceTracking]);

  // Stops the active MediaRecorder session and triggers auto-clean + Studio Polish.
  const stopRecording = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") {
      rec.stop();
    } else {
      stopAudioHardware();
      setIsRecording(false);
    }
  }, [stopAudioHardware]);

  // Handles keyboard shortcuts (R = record/stop, Space = pause/resume cadence scroll, Escape = close).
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

      if (ev.code === "Space" && trackingMode === "cadence") {
        ev.preventDefault();
        setCadencePaused((p) => !p);
      } else if (ev.key === "r" || ev.key === "R") {
        ev.preventDefault();
        if (isRecording) stopRecording();
        else void startRecording();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, step, isRecording, processing, trackingMode, startRecording, stopRecording, onClose]);

  if (!open) return null;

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
      className="fixed inset-0 z-50 flex items-center justify-center bg-matte/80 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-line bg-paper text-ink shadow-xl">
        {/* Header with explicit flex separation so step pills and X close button never collide */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-paper-2 px-5 py-3.5">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-select-tint text-select">
              <Mic className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate font-title text-base font-semibold text-ink">
                Voice Booth - {filmTitle || filmId}
              </h2>
              <p className="truncate text-xs text-ink-soft">
                {primaryFormat} script and recording
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="hidden shrink-0 items-center gap-1.5 whitespace-nowrap md:flex">
              {[
                { n: 1, label: "1. Script" },
                { n: 2, label: "2. Record" },
                { n: 3, label: "3. Polish" },
                ...(shortOnly ? [] : [{ n: 4, label: "4. Short" }]),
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
              className="ml-1 shrink-0"
              onClick={onClose}
              disabled={isRecording || processing}
              aria-label="Close Voice Booth"
              title="Close Voice Booth"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </header>

        {/* Open-film strip: shown on every step so it is clear which film a take could be attached to, and that recording alone changes nothing */}
        <div
          data-testid="vb-open-film"
          className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-sunken px-6 py-2 text-xs text-ink"
        >
          <span className="font-semibold">Open film: {filmName}</span>
          {filmName !== filmId && <span className="font-mono text-ink-soft">{filmId}</span>}
          <span className="text-ink-soft">
            Recording never changes this film's narration. Every take is kept under its own name until you choose Use for {filmName}.
          </span>
          {step === "setup" && (
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                tone="ghost"
                data-testid="vb-clean-narration"
                disabled={readOnly || processing}
                onClick={() => void cleanCurrentNarration("long")}
                title="Make a cleaned copy of the narration this film already uses: room tone instead of digital silence, quieter breaths, less noise, same timing"
              >
                {processing ? <Spinner /> : <Sparkles className="h-4 w-4" />}
                <span>Clean current narration</span>
              </Button>
              {!shortOnly && (<Button
                size="sm"
                tone="ghost"
                disabled={readOnly || processing}
                onClick={() => void cleanCurrentNarration("short")}
                title="Make a cleaned copy of this film's reel narration (reel/voiceover.wav), same timing"
              >
                <span>Clean reel narration</span>
              </Button>)}
            </span>
          )}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          {linesToRecord.length > 0 && step !== "record-long" && step !== "record-short" && (
            <div data-testid="vb-lines-to-record" className="mb-5 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-line bg-paper-2 p-4">
              <div className="min-w-0 flex-1 basis-64">
                <p className="text-sm font-semibold text-ink">
                  {linesToRecord.length === 1 ? "One line still needs your voice." : `${linesToRecord.length} lines still need your voice.`} The rest of your recording stays as it is.
                </p>
                <ul className="mt-2 flex flex-col gap-1.5 text-xs text-ink">
                  {linesToRecord.map(({ line, text, why, short }) => (
                    <li key={`${short ? "short" : "film"}-${line}`}>
                      <span className="font-semibold">{short ? "Short, line" : "Line"} {line}</span> {why}: {text}
                    </li>
                  ))}
                </ul>
              </div>
              <Button tone="primary" disabled={readOnly || processing} onClick={() => recordOnly(linesToRecord)}>
                <Mic className="h-4 w-4" />
                <span>{linesToRecord.length === 1 ? "Record this line" : "Record these lines"}</span>
              </Button>
            </div>
          )}
          {step === "setup" && (
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="vb-script-input" className="text-sm font-semibold text-ink">
                    {primaryScript}
                  </label>
                  <Button
                    size="sm"
                    tone="select"
                    onClick={() => void handleSplitScript()}
                    disabled={splitting || !scriptText.trim()}
                  >
                    {splitting ? <Spinner /> : <Sparkles className="h-4 w-4" />}
                    <span>{shortOnly ? "Prepare script" : "Prepare both scripts"}</span>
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
                  className="w-full rounded-lg border border-line bg-paper-2 p-3 font-sans text-sm text-ink placeholder:text-ink-soft focus:border-select focus:outline-hidden"
                />
              </div>

              {decks && decks.longDeck.length > 0 ? (
                <div className={shortOnly ? "grid gap-4" : "grid grid-cols-1 gap-4 md:grid-cols-2"}>
                  <div className="flex flex-col gap-3 rounded-lg border border-line bg-paper-2 p-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="text-sm font-semibold text-ink">{primaryScript}</h3>
                        <p className="text-xs text-ink-soft">
                          {decks.stats.longLineCount} breath lines - ~{formatSec(decks.stats.estimatedLongSec)}
                        </p>
                      </div>
                      <Badge tone="select">{primaryFormat}</Badge>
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

                  {!shortOnly && (<div className="flex flex-col gap-3 rounded-lg border border-line bg-paper-2 p-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="text-sm font-semibold text-ink">{shortScript}</h3>
                        <p className="text-xs text-ink-soft">
                          {decks.stats.shortLineCount} breath lines - ~{formatSec(decks.stats.estimatedShortSec)}
                        </p>
                      </div>
                      <Badge tone="warn">Short</Badge>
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
                  </div>)}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-line bg-sunken p-6 text-center text-sm text-ink-soft">
                  Paste the script for {primaryScript} to prepare the teleprompter.
                </div>
              )}
            </div>
          )}

          {(step === "record-long" || step === "record-short") && (
            <div className="flex flex-col gap-4">
              {/* Top status strip: Take indicator + Room Noise + Tracking Mode + Live VU Meter */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-paper-2 px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={activeTakeKind === "long" ? "select" : "warn"}>
                    {activeTakeKind === "long" ? primaryScript : shortScript}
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
                  <span className="text-xs font-medium text-ink-soft">Mic</span>
                  <div className="h-2.5 w-28 overflow-hidden rounded-full bg-sunken-2">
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

              {/* How the script moves, and where the voice goes for it */}
              <div data-testid="vb-follow" className="flex flex-col gap-2 rounded-lg border border-line bg-paper-2 px-4 py-3">
                <div role="group" aria-label="How the script follows you" className="flex flex-wrap items-center gap-2">
                  {TRACKING_CHOICES.map((choice) => {
                    const unavailable = (choice.mode === "device" && !followStatus?.available) || (choice.mode === "browser" && !speechSupported);
                    return (
                      <Button
                        key={choice.mode}
                        size="sm"
                        tone={trackingMode === choice.mode ? "select" : "ghost"}
                        aria-pressed={trackingMode === choice.mode}
                        disabled={unavailable}
                        onClick={() => {
                          trackingChosenRef.current = true;
                          setTrackingMode(choice.mode);
                          if (isRecording) startVoiceTracking(choice.mode);
                        }}
                      >
                        <span>{choice.label}</span>
                      </Button>
                    );
                  })}
                  {isRecording && trackingMode !== "cadence" && (
                    <Badge tone={voiceTrackActive ? "success" : "quiet"}>{voiceTrackActive ? "Listening" : "Getting ready"}</Badge>
                  )}
                </div>
                <p data-testid="vb-follow-privacy" className="text-xs text-ink">
                  {TRACKING_CHOICES.find((choice) => choice.mode === trackingMode)?.privacy}
                </p>
                {followStatus && !followStatus.available && (
                  <p className="text-xs text-ink-soft">
                    Following on this computer is not available{followStatus.reason ? `: ${followStatus.reason}` : ""}.
                  </p>
                )}
                {followError && <p role="alert" className="text-xs font-semibold text-warn">{followError}</p>}
              </div>

              {/* Scroll speed, when the script scrolls at a set speed */}
              {trackingMode === "cadence" && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-sunken px-4 py-2 text-xs text-ink">
                  <div className="flex items-center gap-3">
                    <span className="font-medium text-ink-soft">Scroll Speed</span>
                    <input
                      type="range"
                      min={110}
                      max={220}
                      step={5}
                      value={cadenceWpm}
                      onChange={(ev) => setCadenceWpm(Number(ev.target.value))}
                      aria-label="Teleprompter WPM speed"
                      className="w-32 accent-primary"
                    />
                    <span className="font-mono tabular-nums">{cadenceWpm} WPM</span>
                  </div>
                  <Button
                    size="sm"
                    tone="ghost"
                    onClick={() => setCadencePaused((p) => !p)}
                    disabled={!isRecording}
                  >
                    {cadencePaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                    <span>{cadencePaused ? "Resume (Space)" : "Pause (Space)"}</span>
                  </Button>
                </div>
              )}

              {/* Continuous full-script hands-free karaoke teleprompter */}
              <div
                aria-label="Continuous teleprompter script"
                className="h-[340px] overflow-y-auto scroll-smooth rounded-xl bg-matte px-8 py-12 text-matte-text sm:h-[380px]"
              >
                {activeDeck.length > 0 ? (
                  <div className="mx-auto flex max-w-2xl flex-col gap-8">
                    {activeDeck.map((line, lIdx) => {
                      const lineTokens = tokensByLine[lIdx] ?? [];
                      const isCurrentLine = lIdx === activeLineIndex;
                      const isPastLine = lIdx < activeLineIndex;
                      return (
                        <div
                          key={line.id}
                          ref={(el) => {
                            lineRefs.current[lIdx] = el;
                          }}
                          className={`flex flex-col gap-2 rounded-lg px-4 py-3 transition-opacity duration-200 ${
                            isCurrentLine ? "bg-matte-text/5" : isPastLine ? "opacity-55" : "opacity-95"
                          }`}
                        >
                          <div>
                            <Badge tone={cueBadgeTone(line.cue)}>{line.cue}</Badge>
                          </div>
                          <p className="font-title text-2xl font-medium leading-loose tracking-normal sm:text-3xl sm:leading-loose">
                            {lineTokens.map((tok) => {
                              const isCurrentWord = tok.globalIndex === activeWordIndex;
                              const isSpoken = tok.globalIndex < activeWordIndex;
                              return (
                                <span
                                  key={tok.globalIndex}
                                  onClick={() => {
                                    if (!isRecording) setActiveWordIndex(tok.globalIndex);
                                  }}
                                  className={`mr-2 inline-block rounded px-1 transition-colors duration-150 ${
                                    isCurrentWord
                                      ? "bg-primary text-primary-ink shadow-xs"
                                      : isSpoken
                                        ? "text-matte-text/35"
                                        : "text-matte-text"
                                  } ${isRecording ? "" : "cursor-pointer hover:bg-matte-text/10"}`}
                                >
                                  {tok.display}
                                </span>
                              );
                            })}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-center text-sm text-matte-text/70">No lines in deck.</p>
                )}
              </div>

              {/* Reassuring hands-free hint + reset-to-top button */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
                <p>
                  Hands-free mode: just speak naturally - no clicking needed. Stumbled? Pause half a second and repeat the line.
                </p>
                <Button
                  size="sm"
                  tone="ghost"
                  disabled={activeWordIndex === 0}
                  onClick={() => {
                    lastScrolledLineRef.current = -1;
                    setActiveWordIndex(0);
                  }}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset to Top</span>
                </Button>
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
                    {previewTake.source === "film-narration"
                      ? `Cleaned ${step === "preview-long" ? "Narration" : "Reel Narration"}`
                      : `${step === "preview-long" ? primaryScript : shortScript} - polished`}
                  </h3>
                  <p className="text-xs text-ink-soft">
                    Compare Raw vs Studio Master before moving on.
                  </p>
                </div>
                <Badge tone="success">Saved as its own take</Badge>
              </div>

              {!!previewTake.metrics.cleanup.retakeCuts?.length && (
                <section className="rounded-xl border border-line p-4">
                  <h4 className="text-sm font-semibold">Removed restarts ({previewTake.metrics.cleanup.retakeCuts.length})</h4>
                  <p className="mt-1 text-xs text-ink-soft">Times refer to the original recording. Restoring a restart saves a new take.</p>
                  <ul className="mt-2 max-h-48 overflow-y-auto">
                    {previewTake.metrics.cleanup.retakeCuts.map(({ start, end, text }) => (
                      <li key={start} className="flex items-center gap-3 border-t border-line py-2 text-xs">
                        <span className="shrink-0 font-mono">{start.toFixed(1)}s - {end.toFixed(1)}s</span>
                        <span className="min-w-0 flex-1 break-words">{text}</span>
                        <Button size="sm" tone="ghost" disabled={processing || readOnly || attachingTakeId !== null}
                          onClick={() => void uploadAndProcessTake({ takeId: previewTake.takeId, start }, previewTake.takeKind)}>
                          {restoring === start ? <Spinner /> : "Restore"}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <div
                data-testid="vb-attach"
                className="flex flex-col gap-3 rounded-xl border border-line bg-paper-2 p-4"
              >
                {(() => {
                  const attached = attachedByTake[previewTake.takeId];
                  const reelWord = previewTake.takeKind === "short" ? "reel narration (reel/voiceover.wav)" : "narration (voiceover.wav)";
                  if (!attached) {
                    return (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <p className="max-w-xl text-xs text-ink-soft">
                          Take <span className="font-mono">{previewTake.takeId}</span> is saved in {filmName} under voice-booth/takes.
                          {" "}{filmName}'s {reelWord} has not changed. Using this take replaces it; any earlier narration is kept.
                        </p>
                        <Button
                          tone="primary"
                          disabled={processing || readOnly || attachingTakeId !== null}
                          onClick={() => void attachTake(previewTake)}
                        >
                          {attachingTakeId === previewTake.takeId ? <Spinner /> : <CheckCircle2 className="h-4 w-4" />}
                          <span>Use for {filmName}</span>
                        </Button>
                      </div>
                    );
                  }
                  return (
                    <div data-testid="vb-attached" className="flex flex-col gap-1.5 text-xs text-ink">
                      <p className={attached.linesToRecord?.length ? "font-semibold text-ink" : "font-semibold text-success"}>
                        {attached.linesToRecord?.length
                          ? `Your lines are kept. ${filmName} still has its earlier voice.`
                          : attached.alreadyAttached
                          ? `${filmName} already uses this take (${attached.attachedPath}).`
                          : `${filmName} now uses this take as ${attached.attachedPath}.`}
                      </p>
                      {attached.keptPreviousPath && (
                        <p>
                          Earlier narration kept in <span className="font-mono">{attached.keptPreviousPath}</span>.
                        </p>
                      )}
                      {!attached.linesToRecord?.length && (
                        <p role="alert" className={attached.captions.status === "retimed" ? "text-ink" : "font-semibold text-warn"}>
                          {attached.captions.message}
                        </p>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-line bg-paper-2 p-3">
                  <p className="text-xs text-ink-soft">Raw to Clean</p>
                  <p className="mt-1 font-mono text-sm font-semibold text-ink">
                    {previewTake.metrics.rawDurationSec}s to {previewTake.metrics.masterDurationSec}s
                  </p>
                </div>
                <div className="rounded-lg border border-line bg-paper-2 p-3">
                  <p className="text-xs text-ink-soft">{previewTake.metrics.cleanup.keptTiming ? "Timing" : "Silence Trimmed"}</p>
                  <p className="mt-1 font-mono text-sm font-semibold text-success">
                    {previewTake.metrics.cleanup.keptTiming
                      ? "Unchanged"
                      : previewTake.metrics.trimmedSec > 0 ? `-${previewTake.metrics.trimmedSec}s` : "None"}
                  </p>
                </div>
                <div className="rounded-lg border border-line bg-paper-2 p-3">
                  <p className="text-xs text-ink-soft">Denoise Engine</p>
                  <p className="mt-1 text-sm font-semibold text-ink" title={previewTake.metrics.cleanup.neuralSkipped}>
                    {previewTake.metrics.cleanup.denoise === "neural"
                      ? `Neural (${previewTake.metrics.cleanup.neuralDevice ?? "local"})`
                      : `FFmpeg (${previewTake.metrics.cleanup.ffmpegStrength ?? "adaptive"})`}
                  </p>
                </div>
                <div className="rounded-lg border border-line bg-paper-2 p-3">
                  <p className="text-xs text-ink-soft">Broadcast Level</p>
                  <p className="mt-1 font-mono text-sm font-semibold text-ink">
                    {previewTake.metrics.integratedLufs} LUFS
                  </p>
                </div>
              </div>

              {previewTake.metrics.cleanup.denoise !== "neural" && (
                <p role="status" data-testid="vb-simple-cleanup" className="text-xs font-semibold text-warn">
                  Simpler cleanup used: {previewTake.metrics.cleanup.neuralSkipped ?? "the neural enhancer did not run"}. Room noise and echo are reduced less than usual.
                </p>
              )}

              <div data-testid="vb-cleanup" className="grid gap-3 rounded-xl border border-line bg-paper-2 p-4 md:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <p className="text-xs font-semibold text-ink">What the cleanup did</p>
                  <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-ink-soft">
                    {previewTake.metrics.cleanup.steps.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
                <table className="self-start text-xs text-ink">
                  <thead>
                    <tr className="text-ink-soft">
                      <th className="py-1 pr-3 text-left font-medium">Measured</th>
                      <th className="py-1 pr-3 text-right font-medium">Raw</th>
                      <th className="py-1 text-right font-medium">Master</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono">
                    {(
                      [
                        ["Room noise below speech", (m: MeasuredAudio) => `${m.noiseBelowSpeechDb} dB`],
                        ["Breaths below speech", (m: MeasuredAudio) => (m.breathBelowSpeechDb === null ? "none found" : `${m.breathBelowSpeechDb} dB`)],
                        ["Digital silence", (m: MeasuredAudio) => `${m.digitalSilenceSec} s`],
                        ["Noise on/off switches", (m: MeasuredAudio) => String(m.noiseSwitches)],
                        ["Hard cuts (clicks)", (m: MeasuredAudio) => String(m.hardCuts)],
                      ] as Array<[string, (m: MeasuredAudio) => string]>
                    ).map(([label, show]) => (
                      <tr key={label} className="border-t border-line">
                        <td className="py-1 pr-3 font-sans text-ink-soft">{label}</td>
                        <td className="py-1 pr-3 text-right">{show(previewTake.metrics.measured.raw)}</td>
                        <td className="py-1 text-right">{show(previewTake.metrics.measured.master)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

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
              <h3 className="font-title text-xl font-semibold text-ink">Takes saved</h3>
              <p className="max-w-md text-sm text-ink-soft">
                Every take is kept under its own name in {filmName}. Only takes marked "In use" below are the film's narration now.
              </p>
              <div className="mt-2 flex flex-col items-center gap-2">
                {[inUse.long, longTake, inUse.short, shortTake]
                  .filter((take, i, all): take is ProcessedTake => take !== null && all.findIndex((t) => t?.takeId === take.takeId) === i)
                  .map((take) => {
                    const takeInUse = inUse[take.takeKind]?.takeId === take.takeId;
                    return (
                      <div key={take.takeId} className="flex flex-wrap items-center justify-center gap-2">
                        <Badge tone={takeInUse ? "success" : "quiet"}>
                          {take.takeKind === "long" ? primaryScript : shortScript}: {take.metrics.masterDurationSec}s ({take.metrics.integratedLufs} LUFS)
                        </Badge>
                        {takeInUse ? (
                          <Badge tone="success">In use by {filmName}</Badge>
                        ) : (
                          <>
                            <Badge tone="quiet">Not in use</Badge>
                            <Button
                              size="sm"
                              tone="ghost"
                              disabled={processing || readOnly || attachingTakeId !== null}
                              onClick={() => void attachTake(take)}
                            >
                              Use for {filmName}
                            </Button>
                          </>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-line bg-paper-2 px-6 py-4">
          {step === "setup" && (
            <>
              <span className="text-xs text-ink-soft">
                Your recording is saved as a separate take.
              </span>
              <Button
                tone="primary"
                disabled={readOnly || !decks || decks.longDeck.length === 0}
                onClick={() => {
                  lastScrolledLineRef.current = -1;
                  setActiveWordIndex(0);
                  setStep("record-long");
                }}
              >
                <span>Start Take 1 ({primaryFormat})</span>
                <ArrowRight className="h-4 w-4" />
              </Button>
            </>
          )}

          {step === "record-long" && (
            <>
              <Button tone="ghost" disabled={isRecording || processing} onClick={() => setStep("setup")}>
                Back to script
              </Button>
              <span className="text-xs text-ink-soft">
                {readOnly ? "Local Studio required to record." : "Recording automatically advances to Studio Polish."}
              </span>
            </>
          )}

          {restoring !== null && <span role="status" className="text-sm text-ink-soft">Restoring the reading at {restoring.toFixed(1)}s in a new take...</span>}
          {step === "preview-long" && !processing && (
            <>
              <Button
                tone="ghost"
                onClick={() => {
                  lastScrolledLineRef.current = -1;
                  setActiveWordIndex(0);
                  setStep("record-long");
                }}
              >
                <RotateCcw className="h-4 w-4" />
                <span>{shortOnly ? "Re-record Short" : "Re-record Long film"}</span>
              </Button>
              {shortOnly ? <Button tone="primary" onClick={() => setStep("done")}>Finish</Button> : (<Button
                tone="primary"
                onClick={() => {
                  lastScrolledLineRef.current = -1;
                  setActiveWordIndex(0);
                  setStep("record-short");
                }}
              >
                <span>Record Short</span>
                <ArrowRight className="h-4 w-4" />
              </Button>)}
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
                {shortScript} ready ({decks?.shortDeck.length ?? 0} lines).
              </span>
            </>
          )}

          {step === "preview-short" && !processing && (
            <>
              <Button
                tone="ghost"
                onClick={() => {
                  lastScrolledLineRef.current = -1;
                  setActiveWordIndex(0);
                  setStep("record-short");
                }}
              >
                <RotateCcw className="h-4 w-4" />
                <span>Record Short again</span>
              </Button>
              <Button tone="primary" onClick={() => setStep("done")}>
                <CheckCircle2 className="h-4 w-4" />
                <span>Finish</span>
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
