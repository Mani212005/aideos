/**
 * File Description: The steps from words to a spoken film, as requests: save the script, build the scenes that say it, and have a voice speak it or take the owner's recording.
 * Inputs and outputs: a film and its script -> the mark of the saved words, the film with its scenes, or what came of the voice.
 * Used by: editor/src/components/ScriptEditor.tsx, editor/src/components/VoiceBoothModal.tsx, editor/src/components/team/TakeRecording.tsx, editor/src/components/team/WordsPage.tsx.
 */

import type { Film } from "../../../src/dl/schema";
import { withBuiltScenes } from "../../../backend/scriptIntake";
import { readResponseJson } from "./readResponseJson";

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

// Sends a JSON body and reads the JSON answer.
async function post<T>(path: string, body: unknown): Promise<{ ok: boolean; status: number; data: T & Refusal }> {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { ok: res.ok, status: res.status, data: ((await readResponseJson(res)) ?? {}) as T & Refusal };
}

/** Writes the words into the film's script and returns their mark. */
export async function storeScript(filmId: string, script: string): Promise<string> {
  const { ok, data } = await post<{ mark: string }>(`/api/scripts/${filmId}`, { script });
  if (!ok) throw new Error(data.error || "The script was not saved");
  return data.mark;
}

/** The film with the scenes its script asks for, and how many those are. They take the place of a design. */
export async function buildScenes(film: Film, script: string): Promise<{ film: Film; scenes: number }> {
  const { ok, data } = await post<Parameters<typeof withBuiltScenes>[1] & { ok: boolean }>("/api/parse-script-scenes", { script, filmTitle: film.title, targetDurationSec: film.voiceover?.durationSec, projectId: film.id });
  if (!ok || !data.ok) throw new Error(data.error || "Failed to parse scenes");
  return { film: withBuiltScenes(film, data), scenes: data.shots.length };
}

/** A line of the script the owner's recording does not have yet. */
export interface LineToRecord {
  line: number;
  text: string;
  why: string;
  /** Set for a line of the Short's own cut. */
  short?: true;
}

/** What came of taking a recording. */
export interface TakenRecording {
  filmId: string;
  takeId: string;
  takeKind: "long" | "short";
  attachedPath: string;
  alreadyAttached: boolean;
  keptPreviousPath: string | null;
  captions: { status: "retimed" | "saved" | "kept" | "out-of-date" | "waiting"; wordCount?: number; message: string };
  /** The film keeps its voice until these lines are recorded too. */
  linesToRecord?: LineToRecord[];
  /** The team had waited for it and works on. */
  teamGoesOn?: true;
}

/** Makes a recording the voice of the film; where the owner said a line in other words, the script follows them. `readScript` is what they read, when it was not the whole script; a cleaned copy of a narration is not `asSpoken`. */
export async function takeRecording(filmId: string, takeId: string, { readScript, asSpoken = true }: { readScript?: string; asSpoken?: boolean } = {}): Promise<TakenRecording> {
  const { ok, data } = await post<TakenRecording>("/api/voice-booth/attach", { filmId, takeId, asSpoken, ...(readScript ? { script: readScript } : {}) });
  if (!ok) throw new Error(data.error || "The recording could not be used.");
  return data;
}

/** Has a voice speak the script. The answer holds the film the server timed to it, or the reason why nothing was spoken. */
export function speakScript(filmId: string, script: string, voice: string, replaceOwnRecording = false) {
  return post<Spoken>("/api/generate-voiceover", { script, voice, projectId: filmId, ...(replaceOwnRecording ? { replaceOwnRecording } : {}) });
}
