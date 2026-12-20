/**
 * File Description: Adaptive voice cleanup, tonal shaping and measured broadcast mastering.
 * Inputs and outputs: Local audio or video and mode -> verified WAV or MP3 plus A/B metrics.
 * Used by: aideos voice-polish and Voice Booth previews.
 */
import fs from "node:fs";
import path from "node:path";
import { analyzeRoom, runAudio, type RoomAnalysis, type Strength } from "./analyzeRoom";

export type PolishMode = "adaptive" | "quiet" | "max-dry";
const profiles = {
  quiet: { reduction: 3, range: 0.85, ratio: 1.1, release: 320 },
  moderate: { reduction: 9, range: 0.4, ratio: 2, release: 155 },
  "noisy-room": { reduction: 18, range: 0.18, ratio: 2.4, release: 135 },
};

// Apply overrides without changing the measured room classification.
export function cleanupStrength(mode: PolishMode, room: RoomAnalysis): Strength {
  if (mode === "adaptive") return room.strength;
  if (mode === "quiet") return "quiet";
  if (mode === "max-dry") return "noisy-room";
  throw new Error("Unknown voice polish mode");
}

// Build stages 1 through 6. The downward expander shortens low-level room tails between syllables.
export function polishFilters(room: RoomAnalysis, mode: PolishMode): string {
  const profile = profiles[cleanupStrength(mode, room)];
  const floor = Math.max(-80, Math.min(-30, room.noiseFloorDb, room.integratedLufs - 16));
  const threshold = Math.max(0.0001, 10 ** ((floor + 6) / 20));
  return [
    "aresample=48000", "aformat=channel_layouts=mono|stereo", "highpass=f=80:p=2", "lowshelf=f=110:g=-1.5",
    // At 48 kHz afftdn delays the signal by 25 ms. Flush the tail and restore sync.
    "apad=pad_len=1200",
    `afftdn=nr=${profile.reduction}:nf=${floor}:gs=5`, "atrim=start_sample=1200", "asetpts=PTS-STARTPTS",
    `agate=threshold=${threshold}:range=${profile.range}:ratio=${profile.ratio}:attack=4:release=${profile.release}:knee=3`,
    "equalizer=f=170:t=q:w=1:g=2.5",
    "equalizer=f=360:t=q:w=1.4:g=-3", "equalizer=f=1250:t=q:w=2:g=-2",
    "equalizer=f=3500:t=q:w=1:g=2.25", "equalizer=f=6750:t=q:w=2:g=-2.5", "highshelf=f=10500:g=2.25",
    "acompressor=threshold=0.18:ratio=1.35:knee=3:attack=30:release=240:detection=rms",
  ].join(",");
}

// Use constant gain for natural dynamics and catch intersample peaks at four times output rate.
export function masterFilters(gainDb: number, ceilingDb: number): string {
  return [
    `volume=${gainDb}dB`, "aresample=192000",
    `alimiter=limit=${10 ** (ceilingDb / 20)}:attack=5:release=100:level=false:latency=true`,
    "aresample=48000",
  ].join(",");
}

// Verify the decoded delivery file, compensating for lossy overshoot before publishing it.
export function studioPolish(input: string, output: string, mode: PolishMode = "adaptive") {
  const source = fs.realpathSync(input);
  const target = path.resolve(output);
  if (fs.existsSync(target) && fs.realpathSync(target) === source) throw new Error("Choose a separate output file");
  const extension = path.extname(target).toLowerCase();
  if (![".wav", ".mp3"].includes(extension)) throw new Error("Output must be .wav or .mp3");
  const before = analyzeRoom(source);
  const strength = cleanupStrength(mode, before);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const work = fs.mkdtempSync(path.join(path.dirname(target), ".voice-booth-"));
  try {
    const clean = path.join(work, "clean.wav");
    const encoded = path.join(work, "master" + extension);
    const codec = extension === ".mp3" ? ["libmp3lame", "-b:a", "256k"] : ["pcm_s24le"];
    runAudio(["-v", "error", "-i", source, "-map", "0:a:0", "-map_metadata", "-1",
      "-af", polishFilters(before, mode), "-c:a", "pcm_f32le", clean]);
    let gain = -14 - analyzeRoom(clean).integratedLufs;
    let ceiling = extension === ".mp3" ? -1.5 : -1.1;
    for (let attempt = 0; attempt < 4; attempt++) {
      runAudio(["-v", "error", "-y", "-i", clean, "-af", masterFilters(gain, ceiling), "-c:a", ...codec, encoded]);
      const after = analyzeRoom(encoded);
      const correction = -14 - after.integratedLufs;
      if (after.truePeakDbtp <= -1 && Math.abs(correction) <= 0.3) {
        fs.renameSync(encoded, target);
        return { before, after, strength };
      }
      gain += correction;
      if (after.truePeakDbtp > -1) ceiling -= after.truePeakDbtp + 1.2;
    }
    throw new Error("Could not meet -14 LUFS and -1 dBTP without further limiting");
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
