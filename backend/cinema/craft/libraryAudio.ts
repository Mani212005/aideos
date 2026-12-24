/**
 * File Description: Loads the Cinema soundtrack's library assets: resolves the film's music decision and effect plan against the hash-verified audio cache, then decodes each used item to stereo PCM.
 * Inputs and outputs: ResolvedCinemaTimeline (and optional library override) -> CinemaSoundAssets (music decision, effect plan, decoded stereo clips keyed by item id).
 * Used by: backend/cinema/runner.ts, backend/preview/cinemaPreview.ts and backend/pipeline/cinema.ts.
 */

import { loadAudioLibrary, getAudioItemCachePath, verifyAudioItem } from "../../audioLibrary/library";
import type { AudioItem, AudioLibrary } from "../../audioLibrary/schema";
import { spawnSyncBounded } from "../../proc";
import type { ResolvedCinemaTimeline } from "../cues";
import { libraryItemsInPlan, planCinemaEffects, resolveCinemaMusic, type CinemaEffectEvent, type CinemaMusicDecision } from "../soundDesign";
import type { StereoTrack } from "./audioSynth";

/** Everything the soundtrack renderer needs from the audio library for one film. */
export interface CinemaSoundAssets {
  music: CinemaMusicDecision;
  effects: CinemaEffectEvent[];
  /** Decoded stereo clips at the timeline sample rate, keyed by library item id (music and effects). */
  clips: Map<string, StereoTrack>;
}

/** Decoded clips shared across renders in one process, keyed by content hash and sample rate. */
const decodeCache = new Map<string, StereoTrack>();

// Decodes one audio file to interleaved-free stereo float PCM at the given sample rate with ffmpeg.
export function decodeAudioFileStereo(filePath: string, sampleRate: number): StereoTrack {
  const result = spawnSyncBounded(
    "ffmpeg",
    ["-v", "error", "-i", filePath, "-vn", "-ac", "2", "-ar", String(sampleRate), "-f", "f32le", "-"],
    { maxBuffer: 2 * 1024 * 1024 * 1024 },
  );
  if (result.error) throw new Error(`ffmpeg could not decode ${filePath}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`ffmpeg could not decode ${filePath}: ${String(result.stderr ?? "").trim() || `exit ${result.status}`}`);
  const bytes = result.stdout as Buffer;
  const frames = Math.floor(bytes.length / 8);
  if (frames === 0) throw new Error(`ffmpeg decoded no audio from ${filePath}`);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    left[i] = bytes.readFloatLE(i * 8);
    right[i] = bytes.readFloatLE(i * 8 + 4);
  }
  return { left, right };
}

// Decodes a hash-verified library item, reusing an earlier decode of the same bytes.
function decodeLibraryItem(item: AudioItem, sampleRate: number): StereoTrack {
  const key = `${item.sha256}@${sampleRate}`;
  const cached = decodeCache.get(key);
  if (cached) return cached;
  const status = verifyAudioItem(item).status;
  if (status !== "valid") {
    throw new Error(`Audio library item "${item.id}" is ${status} in the audio cache. Run "aideos audio fetch ${item.id}".`);
  }
  const decoded = decodeAudioFileStereo(getAudioItemCachePath(item), sampleRate);
  decodeCache.set(key, decoded);
  return decoded;
}

// Returns the mean shot length of a timeline in seconds (null for an empty timeline).
function meanShotSec(timeline: ResolvedCinemaTimeline): number | null {
  return timeline.shots.length ? timeline.durationSec / timeline.shots.length : null;
}

// Resolves the music decision and effect plan from the cache-verified library and decodes every item they use.
export function loadCinemaSoundAssets(timeline: ResolvedCinemaTimeline, options: { library?: AudioLibrary } = {}): CinemaSoundAssets {
  const library = options.library ?? loadAudioLibrary();
  const verified = new Map<string, boolean>();
  const isCached = (item: AudioItem): boolean => {
    let ok = verified.get(item.id);
    if (ok === undefined) {
      ok = verifyAudioItem(item).status === "valid";
      verified.set(item.id, ok);
    }
    return ok;
  };
  const music = resolveCinemaMusic({
    manifest: timeline.manifest,
    durationSec: timeline.durationSec,
    meanShotSec: meanShotSec(timeline),
    library: library.items,
    isCached,
  });
  const effects = planCinemaEffects(timeline, library.items.filter((item) => item.kind === "sfx" && isCached(item)));

  const clips = new Map<string, StereoTrack>();
  if (music.source === "library") clips.set(music.item.id, decodeLibraryItem(music.item, timeline.sampleRate));
  for (const id of libraryItemsInPlan(effects)) {
    const item = library.items.find((candidate) => candidate.id === id);
    if (!item) throw new Error(`Effect plan names unknown library item "${id}".`);
    clips.set(id, decodeLibraryItem(item, timeline.sampleRate));
  }
  return { music, effects, clips };
}
