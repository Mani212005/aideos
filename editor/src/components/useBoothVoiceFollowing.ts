/**
 * File Description: Follows the reader on the active deck using local speech, browser speech or a fixed cadence.
 * Inputs and outputs: Booth visibility, recording step and deck -> microphone controls, tracking choices and word position.
 * Used by: editor/src/components/VoiceBoothModal.tsx.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBoothMicrophone } from "./useBoothMicrophone";
import type { TeleprompterLine } from "../../../backend/audio/voiceBooth/teleprompterDecks";
import { followVoiceOnDevice, getReadyToFollow, readFollowStatus, type FollowStatus } from "../utils/followVoice";
import { advanceWordCursor, tokenizeDeck, type TeleprompterToken } from "../utils/teleprompterTracker";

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

/** How the teleprompter moves: on-device listening, the browser's cloud speech service, or a fixed speed. */
export type TrackingMode = "device" | "browser" | "cadence";

// Returns the browser SpeechRecognition constructor when supported (Chrome/Edge/Safari).
function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function useBoothVoiceFollowing(
  open: boolean,
  step: "record-long" | "record-short" | null,
  activeDeck: TeleprompterLine[],
) {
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

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const lineRefs = useRef<Array<HTMLDivElement | null>>([]);
  const lastScrolledLineRef = useRef<number>(-1);

  const tokens: TeleprompterToken[] = useMemo(() => tokenizeDeck(activeDeck), [activeDeck]);
  const tokensByLine = useMemo(() => {
    const grouped: TeleprompterToken[][] = activeDeck.map(() => []);
    for (const tok of tokens) {
      if (grouped[tok.lineIndex]) grouped[tok.lineIndex].push(tok);
    }
    return grouped;
  }, [activeDeck, tokens]);
  const activeLineIndex = tokens[activeWordIndex]?.lineIndex ?? 0;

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

  const microphone = useBoothMicrophone(open, stopVoiceTracking);
  const { isRecording, isRecordingRef, mediaStreamRef } = microphone;

  const resetPosition = useCallback(() => {
    lastScrolledLineRef.current = -1;
    setActiveWordIndex(0);
  }, []);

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
  }, [open, isRecordingRef]);

  // Loads the on-device recognizer as soon as the recording step opens; a failure is reported when the take starts.
  useEffect(() => {
    if (!open || trackingMode !== "device" || (step !== "record-long" && step !== "record-short")) return;
    const abort = new AbortController();
    void getReadyToFollow(abort.signal).catch(() => {});
    return () => abort.abort();
  }, [open, step, trackingMode]);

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
  }, [stopVoiceTracking, tokens, mediaStreamRef, isRecordingRef]);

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

  const chooseTracking = (mode: TrackingMode) => {
    trackingChosenRef.current = true;
    setTrackingMode(mode);
    if (isRecording) startVoiceTracking(mode);
  };

  return {
    microphone, speechSupported, trackingMode, followStatus, followError, voiceTrackActive,
    chooseTracking, startVoiceTracking, cadenceWpm, setCadenceWpm, cadencePaused, setCadencePaused,
    activeWordIndex, setActiveWordIndex, activeLineIndex, tokensByLine, lineRefs, resetPosition,
  };
}
