/**
 * File Description: Sample-domain BPM musical-grid pause quantizer that aligns inter-clause silence gaps onto a musical subdivision grid without time-stretching speech.
 * Inputs and outputs: Narration PCM Float32Array, TimedWord[] and BPM grid options -> aligned PCM narration, remapped TimedWord[], and exact frame count.
 * Used by: backend/cinema/runner.ts, backend/cinema/cues.test.ts.
 */

import type { TimedWord } from "../pcm";

/** Options controlling musical-grid pause quantization. */
export interface RhythmQuantizeOptions {
  /** Tempo in beats per minute (e.g. 128). */
  bpm: number;
  /** Beat subdivisions per quarter note (e.g. 2 = eighth-notes, 4 = sixteenth-notes). */
  subdivision?: number;
  /** Minimum gap in seconds between spoken clauses to trigger a pause boundary. */
  minClauseGapSec?: number;
  /** Default musical rest added after a clause before rounding to the BPM grid. */
  clauseRestSec?: number;
  /** Stronger rest added after sentence-ending punctuation (. ! ?). */
  sentenceRestSec?: number;
  /** Lead-in offset in seconds before the first spoken word. */
  leadInSec?: number;
  /** Tail pad in seconds after the final spoken word. */
  tailPadSec?: number;
  /** Edge fade duration in milliseconds applied to each speech slice to prevent clicks. */
  fadeMs?: number;
  /** Frame rate used to align the total narration length to whole frames. */
  fps?: number;
}

/** One contiguous spoken clause extracted from the narration track. */
export interface SpokenClause {
  startWordIndex: number;
  endWordIndex: number;
  sourceStartSec: number;
  sourceEndSec: number;
  placedStartSec: number;
  placedEndSec: number;
  endsSentence: boolean;
}

/** Result of sample-domain BPM pause quantization. */
export interface QuantizedNarration {
  samples: Float32Array;
  sampleRate: number;
  words: TimedWord[];
  clauses: SpokenClause[];
  frameCount: number;
  durationSec: number;
  gridStepSec: number;
}

// Groups timed words into contiguous clauses separated by sentence punctuation or long silences.
function splitIntoClauses(words: readonly TimedWord[], minClauseGapSec: number): Array<{ startIdx: number; endIdx: number; endsSentence: boolean }> {
  if (words.length === 0) return [];
  const groups: Array<{ startIdx: number; endIdx: number; endsSentence: boolean }> = [];
  let startIdx = 0;

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const punctuated = w.punctuated_word ?? w.word;
    const endsSentence = /[.!?]["')\]]?$/.test(punctuated);
    const next = words[i + 1];
    const gapToNext = next ? next.start - w.end : Infinity;
    const isLast = i === words.length - 1;

    if (isLast || endsSentence || gapToNext >= minClauseGapSec) {
      groups.push({ startIdx, endIdx: i, endsSentence });
      startIdx = i + 1;
    }
  }
  return groups;
}

// Snaps a timestamp in seconds onto the nearest multiple of the BPM grid step, never earlier than floorSec.
export function snapToGrid(timeSec: number, gridStepSec: number, floorSec: number): number {
  const snapped = Math.round(timeSec / gridStepSec) * gridStepSec;
  if (snapped >= floorSec) return snapped;
  return Math.ceil(floorSec / gridStepSec) * gridStepSec;
}

// Aligns inter-clause silence gaps onto a configurable BPM subdivision grid in the sample domain without stretching speech.
export function quantizeNarrationPauses(
  sourceSamples: Float32Array,
  sampleRate: number,
  sourceWords: readonly TimedWord[],
  options: RhythmQuantizeOptions,
): QuantizedNarration {
  if (!Number.isFinite(options.bpm) || options.bpm <= 0) {
    throw new Error(`Invalid BPM ${options.bpm}.`);
  }
  const subdivision = options.subdivision ?? 2;
  const gridStepSec = 60 / options.bpm / subdivision;
  const minClauseGapSec = options.minClauseGapSec ?? 0.28;
  const clauseRestSec = options.clauseRestSec ?? 0.24;
  const sentenceRestSec = options.sentenceRestSec ?? 0.38;
  const leadInSec = options.leadInSec ?? 0.085;
  const tailPadSec = options.tailPadSec ?? 0.6;
  const fadeMs = options.fadeMs ?? 6;
  const fps = options.fps ?? 30;

  const groups = splitIntoClauses(sourceWords, minClauseGapSec);
  if (groups.length === 0) {
    const emptyFrames = Math.max(1, Math.ceil(tailPadSec * fps));
    const emptyDur = emptyFrames / fps;
    return {
      samples: new Float32Array(Math.round(emptyDur * sampleRate)),
      sampleRate,
      words: [],
      clauses: [],
      frameCount: emptyFrames,
      durationSec: emptyDur,
      gridStepSec,
    };
  }

  const clauses: SpokenClause[] = [];
  const remappedWords: TimedWord[] = [];
  let cursorSec = leadInSec;

  for (const g of groups) {
    const srcStart = sourceWords[g.startIdx].start;
    const srcEnd = sourceWords[g.endIdx].end;
    const span = Math.max(0.02, srcEnd - srcStart);
    const placedStart = cursorSec;
    const placedEnd = placedStart + span;
    const delta = placedStart - srcStart;

    clauses.push({
      startWordIndex: g.startIdx,
      endWordIndex: g.endIdx,
      sourceStartSec: srcStart,
      sourceEndSec: srcEnd,
      placedStartSec: Number(placedStart.toFixed(4)),
      placedEndSec: Number(placedEnd.toFixed(4)),
      endsSentence: g.endsSentence,
    });

    for (let i = g.startIdx; i <= g.endIdx; i++) {
      const w = sourceWords[i];
      remappedWords.push({
        ...w,
        start: Number((w.start + delta).toFixed(4)),
        end: Number((w.end + delta).toFixed(4)),
      });
    }

    const desiredRest = g.endsSentence ? sentenceRestSec : clauseRestSec;
    cursorSec = snapToGrid(placedEnd + desiredRest, gridStepSec, placedEnd + 0.06);
  }

  const lastPlacedEnd = clauses[clauses.length - 1].placedEndSec;
  const frameCount = Math.max(1, Math.ceil((lastPlacedEnd + tailPadSec) * fps));
  const durationSec = frameCount / fps;
  const totalSamples = Math.round(durationSec * sampleRate);
  const out = new Float32Array(totalSamples);

  const prePadSamples = Math.round(0.028 * sampleRate);
  const postPadSamples = Math.round(0.032 * sampleRate);
  const fadeSamples = Math.max(1, Math.round((fadeMs / 1000) * sampleRate));

  for (const clause of clauses) {
    const srcLo = Math.max(0, Math.round(clause.sourceStartSec * sampleRate) - prePadSamples);
    const srcHi = Math.min(sourceSamples.length, Math.round(clause.sourceEndSec * sampleRate) + postPadSamples);
    if (srcHi <= srcLo) continue;

    const sliceLen = srcHi - srcLo;
    const dstStart = Math.round((clause.placedStartSec - clause.sourceStartSec) * sampleRate) + srcLo;

    for (let i = 0; i < sliceLen; i++) {
      const dstIdx = dstStart + i;
      if (dstIdx < 0 || dstIdx >= totalSamples) continue;
      let gain = 1;
      if (i < fadeSamples) gain = Math.min(gain, i / fadeSamples);
      if (i >= sliceLen - fadeSamples) gain = Math.min(gain, (sliceLen - 1 - i) / fadeSamples);
      out[dstIdx] += sourceSamples[srcLo + i] * gain;
    }
  }

  return {
    samples: out,
    sampleRate,
    words: remappedWords,
    clauses,
    frameCount,
    durationSec,
    gridStepSec,
  };
}
