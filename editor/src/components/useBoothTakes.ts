/**
 * File Description: Saves, cleans, restores and attaches recorded takes, keeping separate previews for Full film and Short.
 * Inputs and outputs: Film, scripts, recording settings and callbacks -> take state, comparison controls and actions.
 * Used by: editor/src/components/paper/PaperPage.tsx.
 */

import { useCallback, useState } from "react";
import { takeRecording } from "../state/narration";
import type { LineToRecord } from "../../../backend/ownVoice";
import type { VoiceBoothAttachResult } from "../../../backend/audio/voiceBooth/boothTypes";
import type { TeleprompterLine } from "../../../backend/audio/voiceBooth/teleprompterDecks";

/** Measured cleanliness of one file (noise floor, breath level, cut discontinuity) as the server reports it. */
interface MeasuredAudio {
  noiseBelowSpeechDb: number;
  breathBelowSpeechDb: number | null;
  breathsMeasured: number;
  digitalSilenceSec: number;
  noiseSwitches: number;
  hardCuts: number;
}

/** Saved raw take returned from POST /api/voice-booth/save. Nothing is cleaned, cut, transcribed or used yet. */
export interface SavedRawTake {
  state: "raw";
  filmId: string;
  takeId: string;
  takeKind: "long" | "short";
  source: "recording";
  createdAt: string;
  rawUrl: string;
  rawDurationSec: number;
}

/** Processed audio result returned from POST /api/voice-booth/process or /clean-narration. The film's narration is not touched. */
export interface ProcessedTake {
  state?: "processed";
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

export type BoothTake = SavedRawTake | ProcessedTake;

/** True while a take is still raw on disk and waiting for the owner to choose "Use this take" or "Record again". */
export function isRawTake(take: BoothTake | null): take is SavedRawTake {
  return take !== null && take.state === "raw";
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

interface BoothTakeOptions {
  filmId: string;
  filmName: string;
  longReadScript: string;
  shortReadScript: string;
  activeDeck: TeleprompterLine[];
  roomNoiseMode: "quiet" | "busy";
  onNewTake?: (takeKind: "long" | "short") => void;
  onBeforeAttach?: () => void;
  onAttached?: (takeKind: "long" | "short", result: VoiceBoothAttachResult) => void;
  onNotify: (tone: "success" | "warn" | "danger" | "info", message: string) => void;
}

export function useBoothTakes({
  filmId, filmName, longReadScript, shortReadScript, activeDeck, roomNoiseMode, onNewTake, onBeforeAttach, onAttached, onNotify,
}: BoothTakeOptions) {
  const [saving, setSaving] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [restoring, setRestoring] = useState<number | null>(null);
  const [longTake, setLongTake] = useState<BoothTake | null>(null);
  const [shortTake, setShortTake] = useState<BoothTake | null>(null);
  const [compareMode, setCompareMode] = useState<"master" | "raw">("master");
  const [attachedByTake, setAttachedByTake] = useState<Record<string, VoiceBoothAttachResult>>({});
  const [inUse, setInUse] = useState<{ long: ProcessedTake | null; short: ProcessedTake | null }>({ long: null, short: null });
  const [linesToRecord, setLinesToRecord] = useState<LineToRecord[]>([]);
  const [attachingTakeId, setAttachingTakeId] = useState<string | null>(null);

  // Shows a raw or processed take of its kind in the inline take bar.
  const showTake = useCallback((take: BoothTake, takeKind: "long" | "short", countAsNew: boolean) => {
    if (takeKind === "long") setLongTake(take);
    else setShortTake(take);
    if (countAsNew) onNewTake?.(takeKind);
  }, [onNewTake]);

  // Saves a recorded or uploaded audio blob directly onto disk as a raw take without cleaning, cutting, transcribing or using it yet.
  const saveRawTake = useCallback(
    async (blob: Blob, takeKind: "long" | "short") => {
      setSaving(true);
      setCompareMode("raw");
      try {
        const res = await fetch("/api/voice-booth/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filmId,
            takeKind,
            audioBase64: await blobToBase64(blob),
            mimeType: blob.type || "audio/webm",
            expectedLines: activeDeck.map((line) => line.text),
          }),
        });
        const data = (await res.json()) as SavedRawTake & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || "Could not save your recording.");
        }
        showTake({ ...data, state: "raw" }, takeKind, true);
      } catch (err) {
        onNotify("danger", err instanceof Error ? err.message : "Could not save your recording.");
      } finally {
        setSaving(false);
      }
    },
    [filmId, activeDeck, onNotify, showTake],
  );

  // Processes an already-saved raw take after the owner chooses "Use this take".
  const processSavedTake = useCallback(
    async (take: SavedRawTake) => {
      setProcessing(true);
      setCompareMode("master");
      try {
        const res = await fetch("/api/voice-booth/process", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filmId,
            takeKind: take.takeKind,
            takeId: take.takeId,
            roomNoiseMode,
            useWhisper: true,
          }),
        });
        const data = (await res.json()) as ProcessedTake & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || "Voice Booth processing failed.");
        }
        showTake({ ...data, state: "processed" }, take.takeKind, false);
      } catch (err) {
        onNotify("danger", err instanceof Error ? err.message : "Could not process recording.");
      } finally {
        setProcessing(false);
      }
    },
    [filmId, roomNoiseMode, onNotify, showTake],
  );

  // Sends a recorded or uploaded audio blob (or a restart restore) to POST /api/voice-booth/process.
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
        showTake({ ...data, state: "processed" }, takeKind, true);
      } catch (err) {
        onNotify("danger", err instanceof Error ? err.message : "Could not process recording.");
      } finally {
        setRestoring(null);
        setProcessing(false);
      }
    },
    [filmId, roomNoiseMode, onNotify, activeDeck, showTake],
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
        showTake({ ...data, state: "processed" }, takeKind, true);
        onNotify("success", `Cleaned copy of ${filmName}'s ${takeKind === "long" ? "narration" : "reel narration"} saved as its own take. The original is unchanged.`);
      } catch (err) {
        onNotify("danger", err instanceof Error ? err.message : "Could not clean the narration.");
      } finally {
        setProcessing(false);
      }
    },
    [filmId, filmName, roomNoiseMode, onNotify, showTake],
  );

  // Attaches one processed take as the open film's narration through POST /api/voice-booth/attach (the only action that changes it).
  const attachTake = useCallback(
    async (take: ProcessedTake) => {
      setAttachingTakeId(take.takeId);
      onBeforeAttach?.();
      try {
        const readScript = take.takeKind === "short" ? shortReadScript : longReadScript;
        const data = await takeRecording(
          filmId,
          take.takeId,
          take.source === "recording" ? { readScript, asSpoken: true } : { asSpoken: false },
        );
        if (take.takeKind === "long") setLinesToRecord(data.linesToRecord ?? []);
        if (data.linesToRecord?.length) {
          onNotify("warn", `${filmName} keeps its voice for now: ${data.linesToRecord.length === 1 ? "one line still needs" : `${data.linesToRecord.length} lines still need`} your recording.`);
          return;
        }
        if (data.captions.status === "waiting") {
          // Drawn Short kept its old voice while waiting for new scenes: keep the take open so "Use for" stays ready once new scenes arrive.
          onAttached?.(take.takeKind, data);
          return;
        }
        setAttachedByTake((prev) => ({ ...prev, [take.takeId]: data }));
        if (!data.teamGoesOn && !data.teamStarted) {
          setInUse((prev) => ({ ...prev, [take.takeKind]: take }));
        }
        // Studio goes straight to the Film page which displays the real status itself; do not cover it with a toast.
        onAttached?.(take.takeKind, data);
      } catch (err) {
        onNotify("danger", err instanceof Error ? err.message : "Could not attach the take.");
      } finally {
        setAttachingTakeId(null);
      }
    },
    [filmId, filmName, onAttached, onBeforeAttach, onNotify, longReadScript, shortReadScript],
  );

  return {
    saving, processing, restoring, longTake, setLongTake, shortTake, setShortTake, compareMode, setCompareMode,
    attachedByTake, inUse, linesToRecord, setLinesToRecord, attachingTakeId,
    saveRawTake, processSavedTake, uploadAndProcessTake, cleanCurrentNarration, attachTake,
  };
}
