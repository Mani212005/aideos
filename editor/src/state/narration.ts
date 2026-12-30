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
  return film.voiceover?.voice || (film.production?.narrator === "other" ? "kokoro-af_heart" : "vcd-my-voice");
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
): Promise<{ film: Film; reelFilm?: Film; scenes: number }> {
  const data = await send<Parameters<typeof withBuiltScenes>[1] & { ok: boolean; reelFilm?: Film }>(
    "/api/parse-script-scenes",
    jsonInit("POST", { script, filmTitle: film.title, targetDurationSec: film.voiceover?.durationSec, projectId: film.id, format }),
    "Failed to parse scenes",
  );
  if (!data.ok) throw new Error(data.error || "Failed to parse scenes");
  return {
    film: format === "reel" ? film : withBuiltScenes(film, data),
    reelFilm: data.reelFilm,
    scenes: data.shots.length,
  };
}

/** Makes a recording the voice of the film; where the owner said a line in other words, the script follows them. `readScript` is what they read, when it was not the whole script; a cleaned copy of a narration is not `asSpoken`. */
export async function takeRecording(filmId: string, takeId: string, { readScript, asSpoken = true }: { readScript?: string; asSpoken?: boolean } = {}): Promise<VoiceBoothAttachResult> {
  return send<VoiceBoothAttachResult>("/api/voice-booth/attach", jsonInit("POST", { filmId, takeId, asSpoken, ...(readScript ? { script: readScript } : {}) }), "The recording could not be used.");
}

/** Has a voice speak the script (Full film or Short). The answer holds the film the server timed to it, or the reason why nothing was spoken. */
export async function speakScript(
  filmId: string,
  script: string,
  voice: string,
  replaceOwnRecording = false,
  format: "long" | "reel" = "long",
): Promise<{ ok: boolean; status: number; data: Spoken & Refusal & { reelFilm?: Film } }> {
  const answer = await reply<Spoken & Refusal & { reelFilm?: Film }>(
    "/api/generate-voiceover",
    jsonInit("POST", { script, voice, projectId: filmId, format, ...(replaceOwnRecording ? { replaceOwnRecording } : {}) }),
  );
  // A good answer that cannot be read says so; a refusal that cannot be read has no reason to show.
  if (answer.ok) answerOf(answer);
  return { ok: answer.ok, status: answer.status, data: (answer.data ?? {}) as Spoken & Refusal & { reelFilm?: Film } };
}
