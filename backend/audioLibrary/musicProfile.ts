/**
 * File Description: Measures where a recorded effect starts to sound, how much a music bed competes with narration (speech-band energy share and loudness swells), so the default scorer can choose beds by clarity, and where the music audibly ends, so the mixer can end a film on it.
 * Inputs and outputs: a cached music file (or 0.5 s RMS levels) -> a MusicProfile, and a cached effect file -> its onset in seconds, each stored on the audio library manifest item.
 * Used by: backend/audioLibrary/cli.ts (`aideos audio profile`) and backend/audioLibrary/musicProfile.test.ts.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { MusicProfile, MusicSwell } from "./schema";

const execute = promisify(execFile);

/** Length of one level window in seconds; 24000 samples at 48 kHz. */
export const PROFILE_WINDOW_SEC = 0.5;
const WINDOW_SAMPLES = 24000;
/** Windows averaged (in power) before swells are looked for, about 2 s, so beats and drum hits are not swells. */
const SMOOTH_WINDOWS = 4;
/** A swell is a rise of at least this many dB inside this many windows (8 s). */
export const SWELL_MIN_RISE_DB = 6;
const SWELL_HORIZON_WINDOWS = 16;
/** Windows ignored at both ends (about 3 s) so a track's own fade in and fade out are not swells. */
const EDGE_WINDOWS = 6;
/** Narration band: where the voice carries its consonants and vowels, so where a bed competes with it. */
export const SPEECH_BAND_HZ = { low: 300, high: 3400 } as const;
/** The last note is the last window no further than this under the track's own average level; lower in a fade, a mix already sounds silent. */
export const LAST_NOTE_UNDER_AVERAGE_DB = 12;
/** After the last note a film keeps up to this much of the track's own ring-out, so it does not end in the middle of the note... */
export const RING_OUT_MAX_SEC = 1;
/** ...but only while the ring-out itself is no further than this under the average level. */
export const RING_OUT_UNDER_AVERAGE_DB = 25;
/** An effect is audible from the first sample that reaches this share of its peak, the share Cinema aligns its effects with. */
export const EFFECT_ONSET_SHARE = 0.05;
/** Floor that stands in for digital silence in a level window. */
const SILENCE_DB = -90;

// Converts a level in dB to power so windows can be averaged.
function power(db: number): number {
  return 10 ** (db / 10);
}

// Returns the share of the track's energy that sits in the speech band, in dB (0 means all of it, more negative means less).
export function midrangeShareDb(broadbandDb: number[], speechBandDb: number[]): number {
  const count = Math.min(broadbandDb.length, speechBandDb.length);
  if (count === 0) throw new Error("midrangeShareDb needs at least one level window");
  let broadband = 0;
  let band = 0;
  for (let i = 0; i < count; i++) {
    broadband += power(broadbandDb[i]);
    band += power(speechBandDb[i]);
  }
  return Math.min(0, Math.round(10 * Math.log10(Math.max(band, 1e-12) / broadband) * 10) / 10);
}

// Finds the rises of at least SWELL_MIN_RISE_DB inside 8 s on the smoothed contour, earliest first and never overlapping.
export function findSwells(levelsDb: number[]): MusicSwell[] {
  const smooth: number[] = [];
  for (let i = 0; i + SMOOTH_WINDOWS <= levelsDb.length; i++) {
    let sum = 0;
    for (let j = 0; j < SMOOTH_WINDOWS; j++) sum += power(levelsDb[i + j]);
    smooth.push(10 * Math.log10(Math.max(sum / SMOOTH_WINDOWS, 1e-12)));
  }
  const last = smooth.length - 1 - EDGE_WINDOWS;
  const swells: MusicSwell[] = [];
  let k = EDGE_WINDOWS;
  while (k < last) {
    let peak = k;
    for (let u = k + 1; u <= Math.min(last, k + SWELL_HORIZON_WINDOWS); u++) if (smooth[u] > smooth[peak]) peak = u;
    if (smooth[peak] - smooth[k] < SWELL_MIN_RISE_DB) {
      k++;
      continue;
    }
    // The rise really starts at the last of the quietest windows before the peak.
    let start = k;
    for (let u = k; u <= peak; u++) if (smooth[u] <= smooth[start]) start = u;
    let top = start;
    for (let u = start + 1; u <= Math.min(last, start + SWELL_HORIZON_WINDOWS); u++) if (smooth[u] > smooth[top]) top = u;
    swells.push({
      startSec: Number((start * PROFILE_WINDOW_SEC).toFixed(1)),
      endSec: Number((top * PROFILE_WINDOW_SEC).toFixed(1)),
      riseDb: Number((smooth[top] - smooth[start]).toFixed(1)),
    });
    k = Math.max(top, k + 1);
  }
  return swells;
}

// Returns where a film may end the music: the track's last note plus a short stretch of its own ring-out.
export function musicEndSec(levelsDb: number[]): number {
  if (levelsDb.length === 0) throw new Error("musicEndSec needs at least one level window");
  const averageDb = 10 * Math.log10(levelsDb.reduce((sum, db) => sum + power(db), 0) / levelsDb.length);
  // The end of the last window that is at most this far under the average level.
  const lastWithin = (underDb: number) => (levelsDb.length - [...levelsDb].reverse().findIndex((db) => db >= averageDb - underDb)) * PROFILE_WINDOW_SEC;
  return Math.min(lastWithin(LAST_NOTE_UNDER_AVERAGE_DB) + RING_OUT_MAX_SEC, lastWithin(RING_OUT_UNDER_AVERAGE_DB));
}

// Builds the profile from the broadband and speech-band level windows of one track.
export function profileFromLevels(broadbandDb: number[], speechBandDb: number[]): MusicProfile {
  return { midrangeDb: midrangeShareDb(broadbandDb, speechBandDb), swells: findSwells(broadbandDb), endSec: musicEndSec(broadbandDb) };
}

// Decodes a file into 0.5 s RMS level windows after an optional ffmpeg filter (a band limit).
async function levels(file: string, filter: string): Promise<number[]> {
  const chain = `aresample=48000,${filter}asetnsamples=n=${WINDOW_SAMPLES}:p=0,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`;
  const { stdout } = await execute("ffmpeg", ["-v", "error", "-i", file, "-vn", "-af", chain, "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
  const values = [...stdout.matchAll(/lavfi\.astats\.Overall\.RMS_level=(\S+)/g)].map((match) => {
    const value = Number(match[1]);
    return Number.isFinite(value) ? Math.max(SILENCE_DB, value) : SILENCE_DB;
  });
  if (values.length === 0) throw new Error(`ffmpeg produced no level windows for ${file}`);
  return values;
}

// Measures one cached music file with two ffmpeg passes (broadband and speech band); deterministic for the same bytes and ffmpeg build.
export async function measureMusicProfile(file: string): Promise<MusicProfile> {
  const broadband = await levels(file, "");
  // Each edge is two cascaded 2-pole filters (24 dB per octave) so a bass or air-heavy bed is not counted as midrange.
  const edges = `highpass=f=${SPEECH_BAND_HZ.low},highpass=f=${SPEECH_BAND_HZ.low},lowpass=f=${SPEECH_BAND_HZ.high},lowpass=f=${SPEECH_BAND_HZ.high},`;
  const band = await levels(file, edges);
  return profileFromLevels(broadband, band);
}

// Returns where an effect becomes audible: just before the first sample that reaches EFFECT_ONSET_SHARE of its peak, in whole 10 ms steps so its attack is kept.
export function onsetSec(samples: Float32Array, sampleRate: number): number {
  const peak = samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
  if (peak === 0) throw new Error("onsetSec needs an effect that is not silent");
  const first = samples.findIndex((sample) => Math.abs(sample) >= peak * EFFECT_ONSET_SHARE);
  return Math.floor((first / sampleRate) * 100) / 100;
}

/** Decodes an audio file to mono samples at the given rate (ffmpeg, 32-bit float, little endian). */
export async function decodeMono(file: string, sampleRate: number): Promise<Float32Array> {
  const { stdout } = await execute("ffmpeg", ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(sampleRate), "-f", "f32le", "-"],
    { encoding: "buffer", maxBuffer: 256 * 1024 * 1024 });
  const samples = new Float32Array(Math.floor(stdout.length / 4));
  for (let i = 0; i < samples.length; i++) samples[i] = stdout.readFloatLE(i * 4);
  return samples;
}

// Measures where one cached effect file becomes audible.
export async function measureEffectOnset(file: string): Promise<number> {
  return onsetSec(await decodeMono(file, 48000), 48000);
}

// Measures the loudest 50 ms stereo RMS above 150 Hz (dBFS) of one cached effect file, matching the export gate's sound meter.
export async function measureEffectMaxRms50Db(file: string): Promise<number> {
  const chain = "highpass=f=150,aresample=48000,aformat=channel_layouts=stereo,asetnsamples=n=2400:p=0,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-";
  const { stdout } = await execute("ffmpeg", ["-v", "error", "-i", file, "-vn", "-af", chain, "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
  const values = [...stdout.matchAll(/lavfi\.astats\.Overall\.RMS_level=(\S+)/g)]
    .map((match) => Number(match[1]))
    .filter((value) => Number.isFinite(value));
  if (values.length === 0) throw new Error(`ffmpeg produced no 50 ms level windows for ${file}`);
  return Math.round(Math.max(...values) * 10) / 10;
}
