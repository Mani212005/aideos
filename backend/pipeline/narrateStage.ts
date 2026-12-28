/**
 * File Description: The narrate stage of runProduction: builds the narration cache key, checks
 * whether an existing recorded narration in the package can be adopted or reused, guards untimed
 * Voice Booth recordings, runs produceAudioPipeline, writes narration.json, reports narration
 * diagnostics, and synthesizes the spoken end-card line.
 * Inputs and outputs: plain narrate stage inputs (slug, pkgDir, script, voice/pace settings, production controls, progress callback) -> ProduceAudioResult and warnings.
 * Used by: backend/pipeline/run.ts.
 */

import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { DELIVERY_CONFIG } from "../../src/dl/delivery";
import { HOUSE_PACE, narrationAt } from "../../src/dl/pacingProfile";
import type { ProductionControls } from "../../src/dl/productionControls";
import { produceAudioPipeline, type ProduceAudioResult } from "../audio";
import { voiceBoothTakesDir } from "../audio/voiceBooth/attachedTake";
import { narrationVoiceOf, pacedVoice, synthesizeEndCardLine } from "../endCard/voice";
import { narrationCleanupFingerprint } from "../narrationCleanup";
import { DEFAULT_PRONUNCIATION_LEXICON, lexiconFingerprint, narrationLineNotes } from "../narrationPronunciation";
import { ownVoiceState } from "../ownVoice";
import { DEFAULT_KOKORO_SPEED, type TtsBackendName } from "../tts";
import type { VcdLanguagePreference } from "../vcdClient";
import { readRecordedNarration } from "./recordedNarration";
import { stageFingerprint } from "./runMachine";
import type { StageRecord } from "./types";

/** Inputs that decide whether a previous narration can be reused. */
export interface NarrateFingerprintInput {
  script: string;
  ttsBackend?: TtsBackendName;
  voice?: string;
  narrationRate?: number;
  speed?: number;
  language?: VcdLanguagePreference;
  cta?: ProductionControls["cta"];
}

/** Inputs to check whether an existing recorded narration on disk should be adopted before running narrate. */
export interface AdoptNarrationInput {
  pkgDir: string;
  script: string;
  record: StageRecord;
  hasAuthoredTiming: boolean;
  resume: boolean;
  forced: boolean;
  keepRecordedNarration?: boolean;
}

/** Inputs for running the narrate stage synthesis and end-card line generation. */
export interface RunNarrateStageInput {
  slug: string;
  pkgDir: string;
  script: string;
  intakeSource: string;
  ttsBackend?: TtsBackendName;
  voice?: string;
  language?: VcdLanguagePreference;
  speed?: number;
  production?: ProductionControls;
  cinema: boolean;
  onProgress: (message: string, progress?: number) => void;
}

/** Result of running the narrate stage. */
export interface RunNarrateStageResult {
  result: ProduceAudioResult;
  warnings: string[];
}

// Resolves narration rate, speed, and inter-line gaps identically for fingerprinting and synthesis.
function resolveSpokenPace(narrationRate: number | undefined, speed: number | undefined) {
  return narrationRate === undefined ? { narrationRate: HOUSE_PACE.narrationRate, speed } : narrationAt(narrationRate);
}

/** Computes the cache fingerprint for the narrate stage. */
export function narrateFingerprint(input: NarrateFingerprintInput): string {
  const spokenAt = resolveSpokenPace(input.narrationRate, input.speed);
  return stageFingerprint(
    input.script,
    input.ttsBackend ?? "auto",
    input.voice ?? "default",
    spokenAt.speed ?? DEFAULT_KOKORO_SPEED,
    // The narration rate, pronunciation lexicon and voice cleanup setting all shape the final narration.
    `rate:${spokenAt.narrationRate}`,
    `lex:${lexiconFingerprint(DEFAULT_PRONUNCIATION_LEXICON)}`,
    narrationCleanupFingerprint(),
    ...(input.language && input.language !== "auto" ? [input.language] : []),
    ...(input.cta ? [input.cta] : []),
  );
}

/**
 * Returns an existing recorded narration when the package already carries one spoken from this
 * script (a recorded voice, a package without run-state.json, or a finished stage kept via
 * keepRecordedNarration) so the pipeline adopts it instead of synthesizing again.
 */
export function findAdoptableNarration(input: AdoptNarrationInput): ProduceAudioResult | null {
  const keepsRecorded = !input.record.fingerprint || (input.keepRecordedNarration === true && input.record.status === "done");
  return !input.hasAuthoredTiming && input.resume && !input.forced && keepsRecorded
    ? readRecordedNarration(input.pkgDir, input.script)
    : null;
}

/** Reuses the package's stored narration when complete and still spoken from this script. */
export function checkCachedNarration(pkgDir: string, script: string): ProduceAudioResult | null {
  return readRecordedNarration(pkgDir, script);
}

/** Runs narration synthesis, saves narration.json, emits diagnostics, and synthesizes the end-card line. */
export async function runNarrateStage(input: RunNarrateStageInput): Promise<RunNarrateStageResult> {
  const { slug, pkgDir, script, intakeSource, ttsBackend, voice, language, speed, production, cinema, onProgress } = input;
  const warnings: string[] = [];
  const spokenAt = resolveSpokenPace(production?.narrationRate, speed);

  // Old takes without metadata cannot be safely matched to script lines.
  const recording = ownVoiceState(pkgDir);
  if (recording?.state === "untimed" && !fs.existsSync(voiceBoothTakesDir(pkgDir, recording.takeId, "take.json"))) {
    throw new Error(`The narration of "${slug}" is the owner's own recording (Voice Booth take ${recording.takeId}). Open the Voice Booth to time it before continuing. Your recording was kept.`);
  }

  const result = await produceAudioPipeline(script, pkgDir, {
    intakeSource,
    backend: ttsBackend,
    voice,
    language,
    ...spokenAt,
    onProgress: (done, total, label) => onProgress(`synthesizing ${done}/${total}: "${label}"`, done / total),
    onIntakeNotice: (issue) => onProgress(issue.message),
  });
  await fsp.writeFile(path.join(pkgDir, "narration.json"), JSON.stringify(result, null, 2), "utf8");
  onProgress(`${result.segments.length} segment(s), ${result.totalAudioDuration.toFixed(2)}s via ${result.ttsBackend}`);
  if (result.cleanup) {
    onProgress(`voice cleanup: ${result.cleanup.summary}`);
  }
  if (result.flowCheck) {
    onProgress(`flow check: ${result.flowCheck.summary}`);
  }
  if (result.pronunciationCheck) {
    const check = result.pronunciationCheck;
    onProgress(
      check.reason
        ? `pronunciation check (${check.status}): ${check.reason}`
        : `pronunciation check (${check.status}, ${check.method}): ${check.terms.length} lexicon term(s) checked`,
    );
    for (const note of narrationLineNotes(check)) {
      onProgress(note);
      if (/^(NOT CHECKED|CHECK THIS WORD)/.test(note)) warnings.push(note);
    }
  }
  // The end card's spoken line, once, in the voice the story was just narrated in.
  const line = DELIVERY_CONFIG.endCard.spokenLine.trim();
  const narrationVoice = narrationVoiceOf(result);
  if (!cinema && production?.cta !== "off" && DELIVERY_CONFIG.endCard.enabled && line && narrationVoice) {
    try {
      const record = await synthesizeEndCardLine(pkgDir, line, pacedVoice(narrationVoice, production));
      onProgress(`end card line, ${record.durationSec.toFixed(2)}s`);
    } catch (err) {
      warnings.push(`end card line was not synthesized (${err instanceof Error ? err.message : String(err)}); the card stays silent`);
    }
  }
  return { result, warnings };
}
