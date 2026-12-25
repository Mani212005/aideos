/**
 * File Description: Loads the Cinema soundtrack's library assets: resolves the film's music decision and effect plan against the hash-verified audio cache, warns on the console about every planned sound the cache could not supply, then decodes only the part of each used item that plays to stereo PCM, through a size-bounded cache.
 * Inputs and outputs: ResolvedCinemaTimeline (and optional library override) -> CinemaSoundAssets (music decision, effect plan, missing-sound warnings, the music window from its offset, decoded effect heads keyed by item id), or the undecoded sound plan and its identity string for the render input hash.
 * Used by: backend/cinema/runner.ts, backend/preview/cinemaPreview.ts, backend/cinema/craft/audioSynth.ts, backend/pipeline/cinema.ts and backend/cinema/cameraSound.test.ts.
 */

import { loadAudioLibrary, getAudioItemCachePath, verifyAudioItem } from "../../audioLibrary/library";
import type { AudioItem, AudioLibrary } from "../../audioLibrary/schema";
import { spawnSyncBounded } from "../../proc";
import type { ResolvedCinemaTimeline } from "../cues";
import {
  CINEMA_EFFECT_PLAY_MAX_SEC,
  CINEMA_MUSIC_TAIL_HEADROOM_SEC,
  libraryItemsInPlan,
  planCinemaEffects,
  resolveCinemaMusic,
  type CinemaEffectEvent,
  type CinemaMusicDecision,
} from "../soundDesign";
import type { StereoTrack } from "./audioSynth";

/** Everything the soundtrack renderer needs from the audio library for one film. */
export interface CinemaSoundAssets {
  music: CinemaMusicDecision;
  effects: CinemaEffectEvent[];
  /** One line for every planned sound (music or effect) the audio cache could not supply. */
  warnings: string[];
  /** The library music decoded from its source offset through the film's end (null for the synth score). */
  musicClip: StereoTrack | null;
  /** Decoded heads of the effect items the plan uses, keyed by library item id, at the timeline sample rate. */
  clips: Map<string, StereoTrack>;
}

/** Most decoded audio the process keeps for reuse (the Studio dev server is long lived), in bytes. */
export const DECODE_CACHE_MAX_BYTES = 256 * 1024 * 1024;
/** Decoded windows shared across renders, keyed by content hash, sample rate and window; oldest use is evicted first. */
const decodeCache = new Map<string, StereoTrack>();

// Returns the memory a decoded stereo window holds, in bytes.
function trackBytes(track: StereoTrack): number {
  return track.left.byteLength + track.right.byteLength;
}

// Decodes an audio file, or the window [startSec, startSec + durationSec) of it, to stereo float PCM at the given sample rate with ffmpeg.
export function decodeAudioFileStereo(filePath: string, sampleRate: number, window?: { startSec: number; durationSec: number }): StereoTrack {
  const seek = window ? ["-ss", window.startSec.toFixed(4), "-t", window.durationSec.toFixed(4)] : [];
  const result = spawnSyncBounded(
    "ffmpeg",
    ["-v", "error", ...seek, "-i", filePath, "-vn", "-ac", "2", "-ar", String(sampleRate), "-f", "f32le", "-"],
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

// Decodes the playing window of a hash-verified library item, reusing an earlier decode of the same window and evicting the least recently used beyond the cache budget.
function decodeLibraryItem(item: AudioItem, sampleRate: number, window: { startSec: number; durationSec: number }): StereoTrack {
  const key = `${item.sha256}@${sampleRate}@${window.startSec.toFixed(4)}+${window.durationSec.toFixed(4)}`;
  const cached = decodeCache.get(key);
  if (cached) {
    decodeCache.delete(key);
    decodeCache.set(key, cached);
    return cached;
  }
  const status = verifyAudioItem(item).status;
  if (status !== "valid") {
    throw new Error(`Audio library item "${item.id}" is ${status} in the audio cache. Run "aideos audio fetch ${item.id}".`);
  }
  const decoded = decodeAudioFileStereo(getAudioItemCachePath(item), sampleRate, window);
  decodeCache.set(key, decoded);
  let total = 0;
  for (const track of decodeCache.values()) total += trackBytes(track);
  for (const [oldest, track] of decodeCache) {
    if (total <= DECODE_CACHE_MAX_BYTES || oldest === key) break;
    decodeCache.delete(oldest);
    total -= trackBytes(track);
  }
  return decoded;
}

// Returns the mean shot length of a timeline in seconds (null for an empty timeline).
function meanShotSec(timeline: ResolvedCinemaTimeline): number | null {
  return timeline.shots.length ? timeline.durationSec / timeline.shots.length : null;
}

/** The film's sound plan before any decode: the music decision, the effect plan and its missing-sound warnings. */
export type CinemaSoundPlanResolved = Pick<CinemaSoundAssets, "music" | "effects" | "warnings">;

// Resolves the music decision and effect plan from the cache-verified library without decoding or printing anything.
export function resolveCinemaSoundPlan(timeline: ResolvedCinemaTimeline, library: AudioLibrary = loadAudioLibrary()): CinemaSoundPlanResolved {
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
  const plan = planCinemaEffects(timeline, library.items.filter((item) => item.kind === "sfx" && isCached(item)));
  const effects = plan.events;
  const warnings = [...(music.source === "synth" ? [`Cinema music falls back to the synth score: ${music.reason}.`] : []), ...plan.warnings];
  return { music, effects, warnings };
}

// Returns the identity of the sound a render makes from the library: the music decision, the effect plan and the content hash of every item they use.
export function cinemaSoundPlanIdentity(timeline: ResolvedCinemaTimeline, library: AudioLibrary = loadAudioLibrary()): string {
  const { music, effects } = resolveCinemaSoundPlan(timeline, library);
  const sha256 = Object.fromEntries(libraryItemsInPlan(effects).map((id) => [id, library.items.find((item) => item.id === id)?.sha256 ?? null]));
  const musicIdentity = music.source === "library" ? { choice: music.choice, sha256: music.item.sha256 } : { source: music.source };
  return JSON.stringify({ music: musicIdentity, effects, sha256 });
}

// Resolves the music decision and effect plan from the cache-verified library, warns about every sound the cache could not supply and decodes every item they use.
export function loadCinemaSoundAssets(timeline: ResolvedCinemaTimeline, options: { library?: AudioLibrary } = {}): CinemaSoundAssets {
  const library = options.library ?? loadAudioLibrary();
  const { music, effects, warnings } = resolveCinemaSoundPlan(timeline, library);
  for (const warning of warnings) console.warn(warning);

  const musicClip =
    music.source === "library"
      ? decodeLibraryItem(music.item, timeline.sampleRate, {
          startSec: music.choice.offsetSec,
          durationSec: timeline.durationSec + CINEMA_MUSIC_TAIL_HEADROOM_SEC,
        })
      : null;
  const clips = new Map<string, StereoTrack>();
  for (const id of libraryItemsInPlan(effects)) {
    const item = library.items.find((candidate) => candidate.id === id);
    if (!item) throw new Error(`Effect plan names unknown library item "${id}".`);
    clips.set(id, decodeLibraryItem(item, timeline.sampleRate, { startSec: 0, durationSec: CINEMA_EFFECT_PLAY_MAX_SEC + 0.1 }));
  }
  return { music, effects, warnings, musicClip, clips };
}
