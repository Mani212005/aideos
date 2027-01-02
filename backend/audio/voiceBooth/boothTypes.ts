/**
 * File Description: The shapes the Voice Booth hands around: what a clean-up did to a take, the result of cleaning and of attaching a take, the caption status, the take id rule and the longest a clean-up may run. They live apart from the routes so tests, the editor and the cleaning and attaching code can name them without loading a route handler.
 * Inputs and outputs: none -> types, the take id pattern and the clean-up time limit.
 * Used by: backend/preview/voiceBoothRoutes.ts, backend/voiceBoothRoutes.test.ts, backend/journeys/own_voice.journey.ts, editor/src/state/narration.ts and editor/src/components/VoiceBoothModal.tsx.
 */

import type { LineToRecord, SaidLine } from "../../ownVoice";
import type { TranscribedWord } from "../../transcribe";
import type { TrimReport } from "./trimPlan";
import type { CleanlinessMetrics } from "./voiceContinuity";

/** What the shared voice cleanup really did to one take; every field is taken from what ran, never from what was asked for. */
export interface VoiceBoothCleanup {
  /** Denoise and tone engine that ran: the local neural enhancer, or the FFmpeg adaptive chain. */
  denoise: "neural" | "ffmpeg";
  /** Device the neural enhancer ran on, when it ran. */
  neuralDevice?: "mps" | "cpu";
  /** Cleanup strength the FFmpeg chain applied, chosen from the room measured on the uncut take and the Booth room switch. */
  ffmpegStrength?: "quiet" | "moderate" | "noisy-room";
  /** Why the neural enhancer did not run on this machine. */
  neuralSkipped?: string;
  /** A new alignment, saved word timings, or pauses only. */
  alignment: "whisper-cli" | "supplied" | "none";
  /** Why whisper-cli did not run on this machine. */
  alignmentSkipped?: string;
  /** Cuts made in the take; each one is crossfaded. */
  cuts: number;
  /** Longest crossfade used at a cut, in milliseconds (0 when there was no cut). */
  crossfadeMs: number;
  /** Fillers and restarts removed (whisper-cli only). */
  removedFillers: number;
  removedRetakes: number;
  retakeCuts?: TrimReport["retakeCuts"];
  breathsLowered: number;
  maxBreathReductionDb: number;
  /** Digital-silence gaps filled with the take's own room tone. */
  digitalGapsFilled: number;
  roomToneFilledSec: number;
  /** True when no cut was made, so the master keeps the source timing exactly. */
  keptTiming: boolean;
  /** Plain sentences, one per step, saying what ran and what did not. */
  steps: string[];
}

/** Processed audio metrics returned after Voice Booth cleanup. */
export interface VoiceBoothProcessMetrics {
  rawDurationSec: number;
  masterDurationSec: number;
  trimmedSec: number;
  roomNoiseMode: "quiet" | "busy";
  integratedLufs: number;
  truePeakDbtp: number;
  cleanup: VoiceBoothCleanup;
  /** Measured noise floor, breath level and cut discontinuity of the raw take and of the master. */
  measured: { raw: CleanlinessMetrics; master: CleanlinessMetrics };
}

/** Thrown when a take to process or attach does not exist, so the route answers 404 instead of 400. */
export class VoiceBoothTakeNotFoundError extends Error {}

/** Response payload returned by POST /api/voice-booth/save: the raw take is safe on disk and nothing has been cleaned, cut, transcribed or used yet. */
export interface VoiceBoothSavedTake {
  filmId: string;
  takeId: string;
  takeKind: "long" | "short";
  /** Real 1-based ordinal among all recording takes of this shape (kept across reloads). */
  takeNumber?: number;
  source: "recording";
  state: "raw";
  createdAt: string;
  rawUrl: string;
  rawDurationSec: number;
}

/** Response payload returned by POST /api/voice-booth/process and /clean-narration: the take lives under its own name and the film is untouched. */
export interface VoiceBoothProcessResult {
  filmId: string;
  takeId: string;
  takeKind: "long" | "short";
  /** Real 1-based ordinal among all recording takes of this shape (kept across reloads). */
  takeNumber?: number;
  /** Where the raw audio came from: a recording or upload, or a copy of the film's current narration. */
  source: "recording" | "film-narration";
  rawUrl: string;
  masterUrl: string;
  metrics: VoiceBoothProcessMetrics;
}

/** One take in the Script page's per-shape take list (either still raw or polished and waiting for approval). */
export type VoiceBoothShapeTake =
  | (VoiceBoothSavedTake & { takeNumber: number })
  | (VoiceBoothProcessResult & { state: "processed"; createdAt: string; takeNumber: number });

/** What attaching did to the timing: "retimed" timed the whole film to the recording; "saved" only wrote word timings and captions.vtt, because the recording does not say the film's script; "kept" changed nothing because the timing did not change; "out-of-date" could not hear the words; "waiting" keeps the film's voice until every line is recorded. */
export interface VoiceBoothCaptionStatus {
  status: "retimed" | "saved" | "kept" | "out-of-date" | "waiting";
  wordCount?: number;
  /** Plain-language account of what happened to the timings and what the film still needs. */
  message: string;
}

/** Response payload returned by POST /api/voice-booth/attach. */
export interface VoiceBoothAttachResult {
  filmId: string;
  takeId: string;
  takeKind: "long" | "short";
  /** Film-relative path the take was attached as (voiceover.wav or reel/voiceover.wav). */
  attachedPath: string;
  /** True when the film already carried exactly this audio, so nothing was replaced. */
  alreadyAttached: boolean;
  /** Film-relative folder holding the narration this attach replaced, or null when the film had none. */
  keptPreviousPath: string | null;
  captions: VoiceBoothCaptionStatus;
  /** Lines of the script that still need the owner's recording; the film keeps its voice until they are there. */
  linesToRecord?: LineToRecord[];
  /** Lines the owner said in other words; the script says them that way now. */
  said?: SaidLine[];
  /** Set when the team had waited for this recording and works on. */
  teamGoesOn?: true;
  /** Set when attaching this recording started the team on an undesigned film with the accepted script and voice. */
  teamStarted?: true;
  /** Plain sentence when the team could not start after attaching (for example no maker signed in). */
  teamRefused?: string;
  /** Set when the voice was saved, and the Short needs the team to design scenes for changed/new lines or a designed film's look. */
  needsScenes?: boolean;
  /** Set when a Short was built on plain scene cards for a film whose wide version is designed. */
  plainTemplateNotice?: boolean;
}

/** Aligns a WAV to word timings; undefined means no local recognizer is available. Injected by tests. */
export type VoiceBoothAligner = (wavPath: string, durationSec: number) => TranscribedWord[] | undefined | Promise<TranscribedWord[] | undefined>;

/** Take folder names: kind, UTC second, and a random suffix so two takes in one second never collide. */
export const TAKE_ID = /^(long|short)-\d{8}T\d{6}Z-[0-9a-f]{6}$/;

/** Longest a child cleanup may run: whisper-cli (up to 10 min) plus the neural enhancer (up to 30 min) plus the FFmpeg passes. */
export const VOICE_CLEANUP_TIMEOUT_MS = 45 * 60_000;
