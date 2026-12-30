/**
 * File Description: Saves, cleans, restores and attaches Voice Booth takes, keeping separate previews for the film and Short.
 * Inputs and outputs: Film, script, recording settings and dialog callbacks -> take state, comparison controls and actions.
 * Used by: editor/src/components/VoiceBoothModal.tsx.
 */

import { useCallback, useState } from "react";
import { takeRecording } from "../state/narration";
import type { LineToRecord } from "../../../backend/ownVoice";
import type { VoiceBoothAttachResult } from "../../../backend/audio/voiceBooth/boothTypes";
import type { TeleprompterLine } from "../../../backend/audio/voiceBooth/teleprompterDecks";

/** Measured cleanliness of one file (noise floor, breath level, cut discontinuity) as the server reports it. */
export interface MeasuredAudio {
  noiseBelowSpeechDb: number;
  breathBelowSpeechDb: number | null;
  breathsMeasured: number;
  digitalSilenceSec: number;
  noiseSwitches: number;
  hardCuts: number;
}

/** Processed audio result returned from POST /api/voice-booth/process or /clean-narration. The film's narration is not touched. */
export interface ProcessedTake {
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
  primaryScript: string;
  shortScript: string;
  longReadScript: string;
  shortReadScript: string;
  activeDeck: TeleprompterLine[];
  roomNoiseMode: "quiet" | "busy";
  setStep: (step: "preview-long" | "preview-short") => void;
  onAttached?: (takeKind: "long" | "short") => void;
  onNotify: (tone: "success" | "warn" | "danger" | "info", message: string) => void;
  onClose: () => void;
}

export function useBoothTakes({
  filmId, filmName, primaryScript, shortScript, longReadScript, shortReadScript, activeDeck, roomNoiseMode, setStep, onAttached, onNotify, onClose,
}: BoothTakeOptions) {
  const [processing, setProcessing] = useState(false);
  const [restoring, setRestoring] = useState<number | null>(null);
  const [longTake, setLongTake] = useState<ProcessedTake | null>(null);
  const [shortTake, setShortTake] = useState<ProcessedTake | null>(null);
  const [compareMode, setCompareMode] = useState<"master" | "raw">("master");
  const [attachedByTake, setAttachedByTake] = useState<Record<string, VoiceBoothAttachResult>>({});
  const [inUse, setInUse] = useState<{ long: ProcessedTake | null; short: ProcessedTake | null }>({ long: null, short: null });
  const [linesToRecord, setLinesToRecord] = useState<LineToRecord[]>([]);
  const [attachingTakeId, setAttachingTakeId] = useState<string | null>(null);

  // Shows a processed take of its kind in the preview step.
  const showTake = useCallback((take: ProcessedTake, takeKind: "long" | "short") => {
    if (takeKind === "long") {
      setLongTake(take);
      setStep("preview-long");
    } else {
      setShortTake(take);
      setStep("preview-short");
    }
  }, [setStep]);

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
        showTake(data, takeKind);
        onNotify("success", `${takeKind === "long" ? primaryScript : shortScript} take polished and saved as its own take (${data.metrics.integratedLufs} LUFS). ${filmName} is unchanged.`);
      } catch (err) {
        onNotify("danger", err instanceof Error ? err.message : "Could not process recording.");
      } finally {
        setRestoring(null);
        setProcessing(false);
      }
    },
    [filmId, filmName, roomNoiseMode, onNotify, activeDeck, primaryScript, shortScript, showTake],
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
        showTake(data, takeKind);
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
      try {
        const readScript = take.takeKind === "short" ? shortReadScript : longReadScript;
        const data = await takeRecording(
          filmId,
          take.takeId,
          take.source === "recording" ? { readScript, asSpoken: true } : { asSpoken: false },
        );
        setAttachedByTake((prev) => ({ ...prev, [take.takeId]: data }));
        if (take.takeKind === "long") setLinesToRecord(data.linesToRecord ?? []);
        if (data.linesToRecord?.length) {
          onNotify("warn", `${filmName} keeps its voice for now: ${data.linesToRecord.length === 1 ? "one line still needs" : `${data.linesToRecord.length} lines still need`} your recording.`);
          return;
        }
        onAttached?.(take.takeKind);
        if (data.teamGoesOn) {
          onNotify("success", `${filmName} speaks in your voice. The team goes on.`);
          onClose();
          return;
        }
        setInUse((prev) => ({ ...prev, [take.takeKind]: take }));
        const timed = data.captions.status === "retimed" || data.captions.status === "kept";
        onNotify(
          timed ? "success" : "warn",
          data.captions.status === "retimed"
            ? take.takeKind === "short"
              ? `${filmName}'s Short now speaks in your recording and is ready to preview and export.`
              : `${filmName} now speaks in your recording and is timed to it.`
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
    [filmId, filmName, onAttached, onNotify, onClose, longReadScript, shortReadScript],
  );

  return {
    processing, restoring, longTake, setLongTake, shortTake, setShortTake, compareMode, setCompareMode,
    attachedByTake, inUse, linesToRecord, setLinesToRecord, attachingTakeId,
    uploadAndProcessTake, cleanCurrentNarration, attachTake,
  };
}
