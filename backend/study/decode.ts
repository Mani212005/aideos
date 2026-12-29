/**
 * File Description: Analysis frame sizing and PCM audio decoding for `aideos study`.
 * Inputs and outputs: Source dimensions -> analysis dimensions. Audio file -> mono 16 kHz samples.
 * Used by: backend/study/study.ts, backend/study/tone.ts, backend/study/audio.ts.
 */

import { spawnSyncBounded } from "../proc";
import { STUDY } from "./types";

/** Size of the frames the pixel analysis decodes. */
export interface FrameSize {
  width: number;
  height: number;
}

// The analysis frame size: the longest side is STUDY.analysisLongSide, the other keeps the aspect, both even.
export function analysisSize(width: number, height: number): FrameSize {
  const long = STUDY.analysisLongSide;
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return width >= height ? { width: long, height: even((long * height) / width) } : { width: even((long * width) / height), height: long };
}

// Decodes the audio track to mono 16 kHz float samples in -1..1; null when the file has no audio.
export function decodeAudioMono16k(file: string): Float32Array | null {
  const r = spawnSyncBounded("ffmpeg", ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], { maxBuffer: 1024 * 1024 * 1024 });
  if (r.error) throw new Error(`could not run ffmpeg: ${r.error.message}. Install ffmpeg to use aideos study.`);
  const bytes = r.stdout as Buffer;
  if (r.status !== 0 || bytes.length < 2) return null;
  const count = Math.floor(bytes.length / 2);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = bytes.readInt16LE(i * 2) / 32768;
  return out;
}
