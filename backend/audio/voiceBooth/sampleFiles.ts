/**
 * File Description: Move float samples between local audio files and memory at the Voice Booth's 48 kHz sample clock.
 * Inputs and outputs: Local audio file -> interleaved float samples and channel count; float samples -> 48 kHz float WAV.
 * Used by: backend/audio/voiceBooth/autoTrim.ts, backend/audio/voiceBooth/studioPolish.ts and the Voice Booth tests.
 */
import fs from "node:fs";
import { execFileSyncBounded } from "../../proc";
import { runAudio } from "./analyzeRoom";
import { RATE } from "./trimPlan";

// Reads the first audio stream of a local file as interleaved float samples at 48 kHz, plus its channel count.
export function readSamples(file: string): { samples: Float32Array; channels: number } {
  const channels = Number(execFileSyncBounded("ffprobe", ["-v", "error", "-select_streams", "a:0",
    "-show_entries", "stream=channels", "-of", "csv=p=0", file], { encoding: "utf8" }));
  if (!Number.isInteger(channels) || channels < 1) throw new Error("Could not read the channel count of the recording");
  const bytes = execFileSyncBounded("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-ar", String(RATE), "-f", "f32le", "-"],
    { encoding: "buffer", maxBuffer: 2 * 1024 * 1024 * 1024 });
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length - (bytes.length % 4));
  return { samples: new Float32Array(copy), channels };
}

// Writes interleaved float samples as a 48 kHz float WAV.
export function writeFloatWav(samples: Float32Array, channels: number, wav: string): void {
  const raw = `${wav}.f32`;
  fs.writeFileSync(raw, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
  try {
    runAudio(["-v", "error", "-y", "-f", "f32le", "-ar", String(RATE), "-ac", String(channels), "-i", raw, "-c:a", "pcm_f32le", wav]);
  } finally {
    fs.rmSync(raw, { force: true });
  }
}
