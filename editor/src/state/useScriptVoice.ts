/**
 * File Description: Chooses a narration voice and records the script, asking before replacing an owner's recording.
 * Inputs and outputs: Film, loaded narration, draft and audio controls -> voice picker, availability and recording actions.
 * Used by: editor/src/components/ScriptEditor.tsx.
 */
import { useRef, useState, type RefObject } from "react";
import type { Film } from "../../../src/dl/schema";
import { voiceTrouble } from "../../../backend/voiceTrouble";
import { useFilmSave } from "./FilmSaveContext";
import { speakScript } from "./narration";
import type { useScriptLoading } from "./useScriptLoading";
import type { useScriptSaving } from "./useScriptSaving";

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

/** The groups of the voice picker: the label shown and the provider of the voices in it. */
const VOICE_GROUPS = [
  { label: "My own voice", provider: "My Cloned Voice" },
  { label: "Kokoro Local Neural (ONNX)", provider: "Kokoro Neural" },
  { label: "Deepgram Aura Neural", provider: "Deepgram Aura" },
  { label: "macOS System High-Definition", provider: "macOS System" },
] as const;

const voiceGroups = VOICE_GROUPS.map(({ label, provider }) => ({
  label, provider, voices: VOICES.filter((voice) => voice.provider === provider),
}));

interface RecordingPlayer {
  audioRef: RefObject<HTMLAudioElement | null>;
  setAudioUrl: (url: string) => void;
  setDuration: (seconds: number) => void;
}

export function useScriptVoice(
  film: Film,
  { selectedVoice, setSelectedVoice, userPickedVoiceRef, narration, refreshNarration, setStatusMsg, setDirty }: ReturnType<typeof useScriptLoading>,
  { script, unrecordedCount, spokenWords }: ReturnType<typeof useScriptSaving>,
  { audioRef, setAudioUrl, setDuration }: RecordingPlayer,
) {
  const saveFilm = useFilmSave();
  const [generating, setGenerating] = useState<boolean>(false);
  const voiceList = useRef<HTMLSelectElement>(null);
  const [tryingVoice, setTryingVoice] = useState<boolean>(false);
  /** Why the server asks first: the film is spoken by the owner's own recording. */
  const [askToReplace, setAskToReplace] = useState<string | null>(null);

  const pickVoice = (voice: string) => {
    userPickedVoiceRef.current = true;
    setSelectedVoice(voice);
  };
  const savedVoiceOnly = !VOICES.some((v) => v.id === selectedVoice);
  const voiceReady = selectedVoice.startsWith("vcd-") && narration?.voiceService?.available;
  const voiceProblem = selectedVoice.startsWith("vcd-") && narration?.voiceService && !narration.voiceService.available ? voiceTrouble(narration.voiceService.problem) : null;
  /** Looks for the owner's own voice at once instead of at the next round. */
  const tryVoiceAgain = async () => {
    setTryingVoice(true);
    await refreshNarration();
    setTryingVoice(false);
  };
  const chooseVoice = () => {
    voiceList.current?.focus();
    voiceList.current?.showPicker();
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
      const { ok, status, data } = await speakScript(film.id, script, selectedVoice, replaceOwnRecording);
      if (status === 409 && data.code === "own_recording") {
        setStatusMsg(null);
        setAskToReplace(data.error);
        return;
      }
      if (data.code === "voice_not_used") {
        setStatusMsg({ type: "error", text: data.error });
        return;
      }
      if (!ok) throw new Error([data.error || "Voice synthesis failed", data.detail].filter(Boolean).join(" "));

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
      // Lines another voice spoke because the selected one failed are said plainly, never passed off as the selected voice.
      const otherVoices: { voice: string; lines: number }[] = Array.isArray(data.otherVoices) ? data.otherVoices : [];
      const otherVoiceNote = otherVoices.length
        ? ` ${selectedVoiceLabel} was unavailable for ${otherVoices
            .map((v) => `${v.lines} line${v.lines === 1 ? "" : "s"} (spoken by ${VOICES.find((known) => known.id === v.voice)?.name ?? v.voice})`)
            .join(" and ")}.`
        : "";
      setStatusMsg({
        type: otherVoices.length ? "info" : "success",
        text: `Voiceover ready (${data.spokenWordCount} spoken words, ${data.actualDurationSec ? data.actualDurationSec.toFixed(1) : data.estimatedDurationSec}s)${
              data.lines ? `: ${data.lines.recorded} line${data.lines.recorded === 1 ? "" : "s"} recorded, ${data.lines.reused} kept as they were` : ""
            }.` + otherVoiceNote,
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
    } catch (err) {
      setStatusMsg({ type: "error", text: voiceProblem ? `Nothing was recorded. ${voiceProblem}` : `Nothing was recorded. ${(err as Error).message}` });
    } finally {
      setGenerating(false);
    }
  };

  return {
    voiceList, voiceGroups, savedVoiceOnly, selectedVoice, selectedVoiceLabel, pickVoice, chooseVoice,
    voiceProblem, voiceReady, tryingVoice, tryVoiceAgain, generating, askToReplace, setAskToReplace, handleGenerateVoiceover,
  };
}
