/**
 * File Description: Synthetic ffmpeg tone generator and narrow-bandpass RMS measurement helpers for soundtrack mix tests.
 * Inputs and outputs: tone parameters or WAV path + time window + frequency -> synthesized WAV file or measured RMS level in dB.
 * Used by: backend/soundtrack.test.ts, backend/soundtrack.golden.test.ts and backend/soundtrackEffectDuck.test.ts.
 */

import { execFileSync, spawnSync } from "node:child_process";

/** Writes a mono 48 kHz tone, optionally gated by an ffmpeg expression and normalized to a loudness. */
export function tone(file: string, frequency: number, duration: number, options: { gate?: string; lufs?: number; amplitude?: number } = {}): void {
  const amplitude = options.amplitude ?? 0.1;
  execFileSync("ffmpeg", [
    "-v", "error", "-y", "-f", "lavfi", "-i",
    `aevalsrc='${amplitude}*sin(2*PI*${frequency}*t)${options.gate ? `*(${options.gate})` : ""}':s=48000:d=${duration}`,
    ...(options.lufs === undefined ? [] : ["-af", `loudnorm=I=${options.lufs}:TP=-1:LRA=11`]),
    "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", file,
  ]);
}

/** Measures one tone's RMS through two narrow bandpasses so the other stems do not leak into the reading. */
export function rms(file: string, from: number, to: number, frequency: number, label = ""): number {
  const result = spawnSync("ffmpeg", [
    "-hide_banner", "-ss", String(from), "-t", String(to - from), "-i", file,
    "-af", `aformat=channel_layouts=stereo,bandpass=f=${frequency}:width_type=q:w=20,bandpass=f=${frequency}:width_type=q:w=20,astats`, "-f", "null", "-",
  ], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  const value = /RMS level dB:\s*([^\s]+)/.exec(result.stderr)?.[1];
  if (!value) throw new Error(`Missing${label ? ` ${label}` : ""} RMS result: ${result.stderr}`);
  return Number(value);
}
