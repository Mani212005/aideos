/**
 * File Description: Implements sidechain audio ducking calculation for the music track under voiceover narration, reading the shared voice activity timeline, and the narration's head and tail ramps (`voiceLevel`).
 * Inputs and outputs: speech intervals or a voice timeline, current frame, and ducking options -> calculated music audio volume; a frame, a level and the story length -> the narration volume.
 * Used by: backend/renderIr/emitAudio.ts (the native mix), backend/sync.test.ts, backend/voiceActivity.test.ts, backend/timeline/bug_audit_fixes.test.ts.
*/

import { buildVoiceTimeline, voiceContextAt, type VoiceTimeline } from "./voiceActivity";
import type { SpeechInterval } from "../schema";

// Calculates the narration volume at a frame: the level, ramped in over the first 6 frames and out over the last 12 of the story.
export const voiceLevel = (frame: number, level: number, total: number) =>
  level *
  Math.min(1, frame / 6) *
  Math.min(1, Math.max(0, total - frame) / 12);

// Music level under the voice, as a share of the base music volume.
const DUCKED_FACTOR = 0.25;
// Seconds the music takes to ramp between the ducked and the full level next to speech.
const RAMP_DURATION_SEC = 0.15;

export interface DuckingOptions {
  frame: number;
  fps: number;
  totalFrames: number;
  musicVolume: number;
  duckUnderVoiceover?: boolean;
  speechIntervals?: SpeechInterval[];
  /** Prebuilt voice timeline; takes precedence over speechIntervals so a per-frame caller builds it once. */
  voice?: VoiceTimeline;
}

/**
 * Calculates ducked music volume for a specific frame from the shared voice activity states.
 * When voiceover is active, music volume attenuates (default: 25% of base music volume).
 * In a gap (silence of at least the shared hold time), music volume returns to full base level.
 */
export function calculateDuckingVolume(options: DuckingOptions): number {
  const {
    frame,
    fps,
    totalFrames,
    musicVolume,
    duckUnderVoiceover = true,
    speechIntervals = [],
    voice,
  } = options;

  if (musicVolume <= 0) return 0;
  const timeline = voice ?? buildVoiceTimeline(speechIntervals);
  if (!duckUnderVoiceover || timeline.phrases.length === 0) {
    const headIn = Math.min(1, frame / 24);
    const tailOut = Math.max(0, Math.min(1, (totalFrames - frame) / 45));
    return Number((musicVolume * headIn * tailOut).toFixed(4));
  }

  const timeSec = frame / fps;
  // Speech and pauses inside a phrase keep the music down; only a gap lets it ramp back up.
  const context = voiceContextAt(timeline, timeSec);
  let duckLevel = 1.0;
  if (context.state !== "gap") {
    duckLevel = DUCKED_FACTOR;
  } else {
    const untilSpeech = context.nextStartSec - timeSec;
    const sinceSpeech = timeSec - context.previousEndSec;
    if (untilSpeech <= RAMP_DURATION_SEC) {
      duckLevel = DUCKED_FACTOR + (1.0 - DUCKED_FACTOR) * (untilSpeech / RAMP_DURATION_SEC);
    } else if (sinceSpeech <= RAMP_DURATION_SEC) {
      duckLevel = DUCKED_FACTOR + (1.0 - DUCKED_FACTOR) * (sinceSpeech / RAMP_DURATION_SEC);
    }
  }

  const headIn = Math.min(1, frame / 24);
  const tailOut = Math.max(0, Math.min(1, (totalFrames - frame) / 45));
  return Number((musicVolume * duckLevel * headIn * tailOut).toFixed(4));
}
