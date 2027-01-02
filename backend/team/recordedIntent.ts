/**
 * File Description: Pure detection helpers and outcome types for owner chat messages saying a voice recording is ready and for local disk-full errors. Kept free of audio/attach imports so TeamRunner stays free of import cycles.
 * Inputs and outputs: owner chat text or an error value -> boolean classification and RecordedAnswerOutcome type.
 * Used by: backend/team/recordedAnswer.ts, backend/team/teamRunner.ts, backend/team/routes.ts, and backend/team/recordedAnswer.test.ts.
 */

import type { VoiceBoothAttachResult } from "../audio/voiceBooth/boothTypes";
import type { LineToRecord } from "../ownVoice";

/** Plain actionable sentence returned whenever local storage runs out of space. */
export const DISK_FULL_MESSAGE = "Your disk is full. Free up disk space, then try again.";

/** Negated recording, use, or readiness phrases (including simple non-native English). */
const NEGATED_RECORDING =
  /\b(?:not|never|haven'?t|hasn'?t|didn'?t|don'?t|cannot|can'?t|won'?t)\s+(?:\w+\s+){0,2}(?:record(?:ed|ing)?|use|take|attach|process|finish|done|ready|good|ok|okay|fine|clear|right)\b/i;

/** Bare "no ..." refusals or quality rejections (including simple non-native English like "recorded it no use" or "i recorded no good"). */
const NO_ACTION_OR_QUALITY = /\bno\s+(?:use|good|recording|voice|take|audio|sound)\b/i;

/** Quality complaints that mean the existing recording should not be used automatically. */
const BAD_QUALITY =
  /\b(?:bad|terrible|awful|horrible|wrong|noisy|noise|broken|corrupt(?:ed)?|distorted|muffled|clipped|glitch(?:y|ed)?|echo(?:ey|ing)?|static|ugly|mess(?:ed|y)|ruined|too\s+(?:quiet|loud|fast|slow)|sounds?\s+(?:bad|off|weird|wrong|terrible)|is\s+off|came\s+out\s+(?:bad|wrong))\b/i;

/** Phrases that mean the owner wants to change words, pause, or re-record rather than use an existing take. */
const REJECT_RECORDING =
  /\b(?:record again|re-?record|retake|new take|redo|try again|rewrite|shorten|change (?:the |line )|make it (?:shorter|longer|funnier)|but\s+(?:wait|hold\s+on|stop|cancel|skip|leave|ignore)|hold\s+on|wait\s+a\s+(?:sec|second|minute|moment)|cancel)\b/i;

/** Future-tense statements where the owner has not recorded yet. */
const FUTURE_RECORDING = /\b(?:will|going to|gonna|about to|want to|need to|have to|let me)\s+record\b/i;

/** Phrases that mean the owner has recorded their voice or wants the team to use the recording. */
const RECORDED_CONFIRMATION =
  /\b(?:i(?:'ve| have| already)?\s+(?:already\s+)?record(?:ed)?|already\s+record(?:ed)?|voice(?:over)?\s+(?:is\s+)?(?:record(?:ed)?|done|ready|uploaded|finished)|recording\s+(?:is\s+)?(?:done|ready|finished|there|uploaded)|done\s+recording|finished\s+recording|use\s+(?:my\s+|the\s+)?(?:recording|voice|take)|take\s+(?:my\s+|the\s+)?(?:recording|voice|take)|use\s+it|go\s+ahead\s+with\s+(?:my\s+|the\s+)?(?:recording|voice)|process\s+(?:my\s+|the\s+)?(?:recording|voice|take))\b/i;

/** True when the error indicates the local disk is out of space. */
export function isDiskFullError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return code === "ENOSPC" || /\bENOSPC\b|no space left on device|disk(?: is)? full/i.test(message);
}

/** True when an owner's chat message says they already recorded the film or wants the team to use the recording. */
export function saysRecorded(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.endsWith("?")) return false;
  if (
    NEGATED_RECORDING.test(trimmed) ||
    NO_ACTION_OR_QUALITY.test(trimmed) ||
    BAD_QUALITY.test(trimmed) ||
    REJECT_RECORDING.test(trimmed) ||
    FUTURE_RECORDING.test(trimmed)
  ) {
    return false;
  }
  return RECORDED_CONFIRMATION.test(trimmed);
}

export type RecordedAnswerOutcome =
  | { status: "attached"; takeId: string; attached: VoiceBoothAttachResult }
  | { status: "needs_approval"; takeId: string; message: string }
  | { status: "missing_lines"; takeId: string; linesToRecord: LineToRecord[]; message: string }
  | { status: "needs_action"; takeId: string; message: string }
  | { status: "disk_full"; message: string }
  | { status: "no_takes" };
