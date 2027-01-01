/**
 * File Description: The steps from words to a spoken film, as requests: save the script, build the scenes that say it, and have a voice speak it or take the owner's recording.
 * Inputs and outputs: a film and its script -> the mark of the saved words, the film with its scenes, or what came of the voice.
 * Used by: editor/src/components/ScriptEditor.tsx, editor/src/components/VoiceBoothModal.tsx, editor/src/components/team/TakeRecording.tsx, editor/src/components/team/WordsPage.tsx.
 */

import type { Film } from "../../../src/dl/schema";
import { withBuiltScenes } from "../../../backend/scriptToFilm";
import type { VoiceBoothAttachResult } from "../../../backend/audio/voiceBooth/boothTypes";
import { answerOf, jsonInit, reply, send } from "./ask";

/** The voice of a film: the one that speaks it, else the kind its owner asked for at the start, and without an answer their cloned voice. */
export function voiceOf(film: Film): string {
  if (film.voiceover?.voice) return film.voiceover.voice;
  if (film.production?.narrator !== "other") return "vcd-my-voice";
  const voice = film.production.brand?.voice;
  return voice?.provider === "kokoro" ? `kokoro-${voice.id}` : "kokoro-af_heart";
}

/** Why the Studio did not do it; there only when it did not. */
interface Refusal {
  error: string;
  detail: string;
  code: string;
}

/** What the voice made: the sound, and the film the server timed to it. */
interface Spoken {
  film: Film;
  rev: string;
  order: number;
  shots: Film["shots"];
  audioSrc: string;
  filename: string;
  actualDurationSec: number;
  estimatedDurationSec: number;
  spokenWordCount: number;
  lines: { recorded: number; reused: number };
  otherVoices: Array<{ voice: string; lines: number }>;
}

/** Writes the words into the film's script (Full film or Short) and returns their mark. */
export async function storeScript(filmId: string, script: string, format: "long" | "reel" = "long"): Promise<string> {
  const qs = format === "reel" ? "?format=reel" : "";
  const data = await send<{ mark: string }>(`/api/scripts/${filmId}${qs}`, jsonInit("POST", { script, format }), "The script was not saved");
  return data.mark;
}

/** The film (or Short) with the scenes its script asks for, and how many those are. They take the place of a design. */
export async function buildScenes(
  film: Film,
  script: string,
  format: "long" | "reel" = "long",
  confirmRebuild = false,
): Promise<{ film: Film; reelFilm?: Film; scenes: number; hadBackup?: boolean; needsConfirm?: boolean; error?: string }> {
  const res = await reply<Parameters<typeof withBuiltScenes>[1] & { ok?: boolean; reelFilm?: Film; hadBackup?: boolean; code?: string; error?: string }>(
    "/api/parse-script-scenes",
    jsonInit("POST", {
      script,
      filmTitle: film.title,
      targetDurationSec: film.voiceover?.durationSec,
      projectId: film.id,
      format,
      ...(confirmRebuild ? { confirmRebuild: true } : {}),
    }),
  );
  if (res.status === 409 && res.data?.code === "short_designed") {
    return { film, scenes: 0, needsConfirm: true, error: res.data.error };
  }
  const data = answerOf(res, "Failed to parse scenes");
  if (!data.ok) throw new Error(data.error || "Failed to parse scenes");
  return {
    film: format === "reel" ? film : withBuiltScenes(film, data),
    reelFilm: data.reelFilm,
    scenes: data.shots.length,
    hadBackup: data.hadBackup,
  };
}

/** Restores the Short's previous manifest and voice snapshot after a rebuild or re-time. */
export async function undoShortScenes(filmId: string): Promise<Film> {
  const data = await send<{ ok: boolean; reelFilm: Film }>(
    `/api/scripts/${encodeURIComponent(filmId)}/undo-short`,
    jsonInit("POST", {}),
    "Could not undo the Short change",
  );
  return data.reelFilm;
}

/** Makes a recording the voice of the film; where the owner said a line in other words, the script follows them. `readScript` is what they read, when it was not the whole script; a cleaned copy of a narration is not `asSpoken`. */
export async function takeRecording(filmId: string, takeId: string, { readScript, asSpoken = true }: { readScript?: string; asSpoken?: boolean } = {}): Promise<VoiceBoothAttachResult> {
  return send<VoiceBoothAttachResult>("/api/voice-booth/attach", jsonInit("POST", { filmId, takeId, asSpoken, ...(readScript ? { script: readScript } : {}) }), "The recording could not be used.");
}

/** Starts the local voice service when it sleeps. Refuses with a sentence the owner can read. */
export async function voiceSetUp(): Promise<boolean> {
  return (await send<{ setUp: boolean }>("/api/voice-service", undefined, "Could not look for your voice.")).setUp;
}

/** Wakes the voice service. Only for the owner's own click. */
export async function wakeVoice(): Promise<void> {
  await send<{ ok: boolean }>("/api/voice-service/wake", jsonInit("POST", {}), "Your voice could not wake up.");
}

/** Has a voice speak the script to be listened to; the film stays as it is. */
export async function previewScript(filmId: string, script: string, voice: string, format: "long" | "reel"): Promise<{ audioBase64: string; durationSec: number }> {
  return send<{ audioBase64: string; durationSec: number }>("/api/generate-voiceover", jsonInit("POST", { script, voice, projectId: filmId, format, preview: true }), "Could not make the voice.");
}

/** Has a voice speak the script (Full film or Short). The answer holds the film the server timed to it, or the reason why nothing was spoken. */
export async function speakScript(
  filmId: string,
  script: string,
  voice: string,
  replaceOwnRecording = false,
  format: "long" | "reel" = "long",
  /** The owner has listened to this voice and uses it, so the team goes on as after a recording. */
  accepted = false,
): Promise<{
  ok: boolean;
  status: number;
  data: Spoken & Refusal & { reelFilm?: Film; shortStatus?: string; needsScenes?: boolean; plainTemplateNotice?: boolean; notice?: string };
}> {
  const answer = await reply<Spoken & Refusal & { reelFilm?: Film; shortStatus?: string; needsScenes?: boolean; plainTemplateNotice?: boolean; notice?: string }>(
    "/api/generate-voiceover",
    jsonInit("POST", { script, voice, projectId: filmId, format, ...(replaceOwnRecording ? { replaceOwnRecording } : {}), ...(accepted ? { accepted } : {}) }),
  );
  // A good answer that cannot be read says so; a refusal that cannot be read has no reason to show.
  if (answer.ok) answerOf(answer);
  return {
    ok: answer.ok,
    status: answer.status,
    data: (answer.data ?? {}) as Spoken & Refusal & { reelFilm?: Film; shortStatus?: string; needsScenes?: boolean; plainTemplateNotice?: boolean; notice?: string },
  };
}
