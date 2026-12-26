/**
 * File Description: The voice of choice. A new film is held to the voice its owner chose for it
 * (`production.narrator`). A film from before that question is held to the owner's cloned voice (the local `vcd`
 * service, Studio keys vcd-my-voice and vcd-my-voice-hi). This module names that rule once and reads a recorded narrator (the `ttsBackend` string a narration.json holds,
 * such as "vcd:voice_abc:auto", "kokoro:af_heart" or "aura-asteria-en") to say whether it is the voice
 * of choice. It stays pure (no Node imports) so the design check and any test can use it.
 * Inputs and outputs: a recorded ttsBackend string and an environment -> a narrator kind, a yes or no, or a design finding message.
 * Used by: backend/designCheck/designCheck.ts, backend/ownVoice.ts, backend/voiceOfChoice.test.ts.
 */

import type { Narrator } from "../src/dl/productionControls";
import { environment } from "./env";

/** The one speech backend that speaks with the owner's cloned voice. */
export const VOICE_OF_CHOICE_BACKEND = "vcd";

/** The narrator a narration.json records when the owner recorded the voice in the Voice Booth. */
export const OWN_RECORDING = "own-recording";

/** Environment switch that lets a run keep another narrator; only the captain may say to set it. */
export const OTHER_VOICE_OVERRIDE_ENV = "AIDEOS_ALLOW_OTHER_VOICE";

/** A design check message about a narrator that is not the voice of choice. */
export interface VoiceOfChoiceFinding {
  severity: "error" | "warning";
  message: string;
}

// Reads the narrator kind (the leading word) out of a recorded backend name or Studio voice key.
export function narratorKind(ttsBackend: unknown): string {
  if (typeof ttsBackend !== "string") return "";
  return ttsBackend.trim().toLowerCase().split(/[:|-]/)[0];
}

// True when a recorded narrator is the owner: the cloned voice or an own recording.
export function isVoiceOfChoiceNarrator(ttsBackend: unknown): boolean {
  return narratorKind(ttsBackend) === VOICE_OF_CHOICE_BACKEND || ttsBackend === OWN_RECORDING;
}

// True when the environment explicitly lets this run keep a narrator other than the voice of choice.
export function otherVoiceOverrideActive(env: NodeJS.ProcessEnv = environment): boolean {
  const value = env[OTHER_VOICE_OVERRIDE_ENV]?.trim().toLowerCase();
  return value === "1" || value === "true";
}

/** What a package knows about its narrator. */
export interface RecordedNarrator {
  ttsBackend?: unknown;
  /** True when the film plays a take the owner recorded. */
  ownRecording?: boolean;
}

// Judges the recorded narrator against the voice the owner chose for this film.
export function chosenVoiceFinding(narrator: RecordedNarrator, chosen: Narrator): VoiceOfChoiceFinding | null {
  const kind = narratorKind(narrator.ttsBackend);
  const ownRecording = narrator.ownRecording || narrator.ttsBackend === OWN_RECORDING;
  const fits = chosen === "cloned" ? kind === VOICE_OF_CHOICE_BACKEND : !["", "tone", VOICE_OF_CHOICE_BACKEND].includes(kind);
  const recorded = typeof narrator.ttsBackend === "string" && narrator.ttsBackend.trim() ? `"${narrator.ttsBackend.trim()}"` : "no named voice";
  if (chosen === "owner") {
    return ownRecording ? null : { severity: "warning", message: `the owner speaks this film themselves, and a stand-in (${recorded}) plays here. Ask the owner to record it in the Studio's Voice Booth.` };
  }
  if (ownRecording || fits) return null;
  const wanted = chosen === "cloned" ? "their cloned voice" : "another computer voice than their own";
  return { severity: "error", message: `narrated by ${recorded}, but the owner chose ${wanted} for this film. Narrate it again with that voice. If the owner changed their mind, save the new answer (aideos vision <film> --voice <answer>) and run the film again.` };
}

// Judges the narrator of a film from before the owner was asked about its voice: null for the voice of choice, an error for any other or missing narrator, a warning when an override allows it.
export function voiceOfChoiceFinding(ttsBackend: unknown, allowOther: boolean): VoiceOfChoiceFinding | null {
  if (isVoiceOfChoiceNarrator(ttsBackend)) return null;
  const recorded = typeof ttsBackend === "string" ? ttsBackend.trim() : "";
  const spoken = recorded
    ? `narrated by "${recorded}", not the voice of choice (the owner's cloned voice, vcd)`
    : "records no narrator (ttsBackend is missing or not a string), so it is not shown to be the voice of choice (the owner's cloned voice, vcd)";
  if (allowOther) {
    return { severity: "warning", message: `${spoken}; kept because ${OTHER_VOICE_OVERRIDE_ENV} is set. Only the captain may allow another voice.` };
  }
  return {
    severity: "error",
    message: `${spoken}. Narrate it again with the default voice (start the voice service, see "Voice of choice" in docs/MAKING_FILMS.md). Only the captain may allow another voice, by setting ${OTHER_VOICE_OVERRIDE_ENV}=1.`,
  };
}
