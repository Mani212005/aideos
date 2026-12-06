/**
 * File Description: Splits the sound of a user video into sound.wav (48 kHz PCM, mono or stereo, lined up with the master's time 0) and measures its integrated loudness. The master itself never carries sound, so a clip's sound is its own file the mix can place later.
 * Inputs and outputs: the original, its first audio stream and the video stream's start time -> sound.wav on disk and a loudness in LUFS (null when the sound is silent).
 * Used by: backend/assets/store.ts.
 */

import type { MediaAudioStream } from "../media/probe";
import { ffmpegLog, runFfmpeg } from "./ffmpeg";

/** The sample rate of every sound.wav. */
export const SOUND_SAMPLE_RATE = 48_000;

/**
 * Plans the audio filter chain that lines the sound up with the master's first frame: sound that starts after the picture is
 * delayed by the difference, sound that starts before it is cut by the difference, and the result is resampled to 48 kHz.
 */
export function soundFilter(audioStartSec: number, videoStartSec: number): string {
  const offset = audioStartSec - videoStartSec;
  const steps: string[] = [];
  if (offset > 0.001) steps.push(`adelay=${Math.round(offset * 1000)}:all=1`);
  else if (offset < -0.001) steps.push(`atrim=start=${(-offset).toFixed(6)}`, "asetpts=PTS-STARTPTS");
  steps.push(`aresample=${SOUND_SAMPLE_RATE}`);
  return steps.join(",");
}

/** Writes sound.wav from the original's audio stream (more than two channels are mixed down to stereo). */
export async function buildSound(original: string, out: string, audio: MediaAudioStream, videoStartSec: number): Promise<void> {
  await runFfmpeg(
    ["-i", original, "-map", `0:${audio.index}`, "-vn", "-map_metadata", "-1", "-af", soundFilter(audio.startSec, videoStartSec), "-ac", String(Math.min(2, Math.max(1, audio.channels))), "-ar", String(SOUND_SAMPLE_RATE), "-c:a", "pcm_s16le", out],
    "undecodable",
    "ffmpeg could not read the sound track",
  );
}

/** Measures the integrated loudness (EBU R128, LUFS) of a sound file; null when it is silent or too short to measure. */
export async function measureLoudness(sound: string): Promise<number | null> {
  const log = await ffmpegLog(["-i", sound, "-af", "ebur128", "-f", "null", "-"], "undecodable", "ffmpeg could not measure the loudness");
  const summary = log.split("Summary:").pop() ?? "";
  const match = /\bI:\s+(-?\d+(?:\.\d+)?)\s+LUFS/.exec(summary);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > -70 ? Math.round(value * 10) / 10 : null;
}
