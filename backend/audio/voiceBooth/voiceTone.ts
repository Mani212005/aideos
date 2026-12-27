/**
 * File Description: Match a narration voice to a clear, warm broadcast balance: measure the spoken spectrum, plan gentle equalizer moves toward a reference voice, and soften harsh "s" sounds.
 * Inputs and outputs: Mono float PCM -> band levels, FFmpeg equalizer filters with their gains, and a de-essed copy of the samples. No I/O.
 * Used by: backend/audio/voiceBooth/studioPolish.ts.
 */
import { biquad, section } from "./speechPauses";

/** One equalizer region: the third-octave centres it is judged by and the FFmpeg filter that moves it. */
interface Region {
  name: string;
  centres: number[];
  /** Reference level in dB for each centre: long-term average speech (Byrne 1994) plus a light narration lift in warmth, presence and air. */
  target: number[];
  filter: (gain: string) => string;
  min: number;
  max: number;
}

const REGIONS: Region[] = [
  { name: "warmth", centres: [125, 160, 200, 250], target: [59, 59.5, 63, 62], min: -3, max: 6,
    filter: (g) => `equalizer=f=165:t=q:w=0.8:g=${g}` },
  { name: "mud", centres: [315, 400, 500], target: [59, 61, 60.5], min: -5, max: 2,
    filter: (g) => `equalizer=f=390:t=q:w=1.1:g=${g}` },
  { name: "box", centres: [630, 800, 1000], target: [58, 55, 53], min: -7, max: 2,
    filter: (g) => `equalizer=f=780:t=q:w=1.1:g=${g}` },
  { name: "middle", centres: [1250, 1600, 2000], target: [53, 52.5, 50.5], min: -4, max: 4,
    filter: (g) => `equalizer=f=1600:t=q:w=1:g=${g}` },
  { name: "presence", centres: [2500, 3150, 4000], target: [52.5, 52.5, 52], min: -3, max: 8,
    filter: (g) => `equalizer=f=3300:t=q:w=0.9:g=${g}` },
  { name: "clarity", centres: [5000, 6300, 8000], target: [49.5, 49, 48.5], min: -4, max: 3,
    filter: (g) => `equalizer=f=6200:t=q:w=0.9:g=${g}` },
  { name: "air", centres: [10000, 12500], target: [47, 44.5], min: -3, max: 4,
    filter: (g) => `highshelf=f=10500:t=q:w=0.7:g=${g}` },
];

/** What the tone stage did, for the report. */
export interface ToneReport {
  /** Equalizer gain per region in dB. */
  gainsDb: Record<string, number>;
  /** Largest reduction of an "s" sound in dB. */
  deEssDb: number;
}

// Mean level of each band in dB over the 20 ms frames where the voice is active, and how far it stands above the same band in the pauses.
function bandLevels(samples: Float32Array, rate: number, centres: number[]): { spoken: number; aboveNoise: number }[] {
  const size = Math.round(rate * 0.02);
  const count = Math.floor(samples.length / size);
  const energy = (signal: Float32Array) => Float64Array.from({ length: count }, (_, f) => {
    let sum = 0;
    for (let i = f * size; i < (f + 1) * size; i++) sum += signal[i] * signal[i];
    return sum / size;
  });
  const full = energy(samples);
  const sorted = Float64Array.from(full).sort();
  const loud = sorted[Math.floor(count * 0.95)] ?? 0;
  const quiet = sorted[Math.floor(count * 0.08)] ?? 0;
  return centres.map((hz) => {
    const band = energy(biquad(biquad(samples, section("band", hz, 4.3, rate)), section("band", hz, 4.3, rate)));
    let sum = 0;
    let n = 0;
    let noise = 0;
    let still = 0;
    for (let f = 0; f < count; f++) {
      if (full[f] > loud / 300) { sum += band[f]; n++; }
      if (full[f] <= quiet) { noise += band[f]; still++; }
    }
    const spoken = 10 * Math.log10(sum / Math.max(1, n) + 1e-14);
    return { spoken, aboveNoise: spoken - 10 * Math.log10(noise / Math.max(1, still) + 1e-14) };
  });
}

// The share of the measured difference from the reference that the equalizer corrects.
const TONE_STRENGTH = 0.8;

// Plans equalizer moves that bring the measured voice toward the reference balance. Overall loudness does not matter, only the shape.
export function planTone(samples: Float32Array, rate: number): { filters: string[]; gainsDb: Record<string, number> } {
  const measured = REGIONS.map((region) => bandLevels(samples, rate, region.centres));
  const difference = REGIONS.map((region, r) =>
    region.target.reduce((sum, target, i) => sum + target - measured[r][i].spoken, 0) / region.target.length);
  // The level match comes from the core of the voice (mud to presence), so a thin or dull edge does not shift everything.
  const core = difference.slice(1, 5).reduce((sum, x) => sum + x, 0) / 4;
  const gainsDb: Record<string, number> = {};
  const filters: string[] = [];
  REGIONS.forEach((region, i) => {
    // A band that barely rises above the room holds hiss, not voice: lifting it would only bring the noise back.
    const aboveNoise = measured[i].reduce((sum, band) => sum + band.aboveNoise, 0) / measured[i].length;
    const ceiling = Math.min(region.max, Math.max(0, (aboveNoise - 15) / 2));
    const gain = Math.max(region.min, Math.min(ceiling, TONE_STRENGTH * (difference[i] - core)));
    gainsDb[region.name] = Number(gain.toFixed(1));
    if (Math.abs(gain) >= 0.3) filters.push(region.filter(gain.toFixed(2)));
  });
  return { filters, gainsDb };
}

// Turns down only the 5 to 9 kHz band and only while an "s" sticks out of the voice, so consonants stay crisp without hissing.
export function deEss(samples: Float32Array, rate: number, speechDb: number): { samples: Float32Array; maxReductionDb: number } {
  const band = biquad(samples, section("band", 6900, 0.8, rate));
  const threshold = 10 ** ((speechDb - 10) / 20);
  const attack = Math.exp(-1 / (0.001 * rate));
  const release = Math.exp(-1 / (0.03 * rate));
  const out = new Float32Array(samples);
  let envelope = 0;
  let deepest = 1;
  for (let i = 0; i < samples.length; i++) {
    const power = band[i] * band[i];
    envelope = power > envelope ? attack * envelope + (1 - attack) * power : release * envelope + (1 - release) * power;
    const level = Math.sqrt(envelope);
    if (level <= threshold) continue;
    const gain = Math.max(0.5, (threshold / level) ** 0.6);
    deepest = Math.min(deepest, gain);
    out[i] -= (1 - gain) * band[i];
  }
  return { samples: out, maxReductionDb: Number((-20 * Math.log10(deepest)).toFixed(1)) };
}
