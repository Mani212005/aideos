/**
 * File Description: Resolves film audio file references on disk and pre-renders pitch-preserving
 * retimed copies via FFmpeg atempo so preview and native rendering read cached speed-adjusted files.
 * Inputs and outputs: audio source paths, playback speed, and Film objects -> resolved file paths and cached retimed WAV files.
 * Used by: backend/beatTiming/apply.ts, backend/defaultSoundtrack.ts, backend/exportGate/facts.ts, backend/preview/previewEngine.ts, backend/renderJob.ts, backend/server/routes/media.ts, backend/soundtrack.ts, scripts/farm.ts.
 */

import * as fsSync from "fs";
import * as path from "path";
import { buildAtempoFilter, getRetimedAudioFilename } from "../src/dl/audio/retime";
import type { Film } from "../src/dl/schema";
import { callerWorkingDirectory, REPO_ROOT } from "./paths";
import { execFileSyncBounded } from "./proc";
import { getVideosDir } from "./videoPackageLoader";

/** Resolve an audio source URL or file reference to an absolute path on disk. */
export function resolveAudioSourcePath(src: string): string {
  const cleanSrc = src.split("?")[0].split("#")[0];
  // The repo root comes from this module's own location, not process.cwd(): the editor dev server runs from editor/, so a cwd-only lookup found no footage asset.
  const bases = [callerWorkingDirectory(), REPO_ROOT];
  const candidates = [path.resolve(cleanSrc)];
  for (const base of bases) {
    candidates.push(
      path.resolve(base, cleanSrc.replace(/^\//, "")),
      path.resolve(base, "public", cleanSrc.replace(/^\//, "")),
      path.resolve(base, "videos", cleanSrc.replace(/^\/?videos\/?/, "")),
      path.resolve(getVideosDir(), cleanSrc.replace(/^\/?videos\/?/, "")),
      path.resolve(base, ".tmp_audio", cleanSrc.replace(/^\/?(\.tmp_audio|api\/audio)\/?/, "")),
    );
  }
  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  throw new Error(`Audio source file not found: ${src}`);
}

/** Synchronously retimes an audio file using FFmpeg WSOLA-based atempo filter and caches the result; returns the path of the file to play. */
export function retimeAudioSync(
  src: string,
  speed: number,
  options?: { cacheDir?: string; outPath?: string }
): string {
  if (speed <= 0 || !Number.isFinite(speed)) {
    throw new Error(`Invalid speed: ${speed}`);
  }

  const resolved = resolveAudioSourcePath(src);
  const cacheDir = options?.cacheDir || path.resolve(callerWorkingDirectory(), ".tmp_audio");
  if (!fsSync.existsSync(cacheDir)) {
    fsSync.mkdirSync(cacheDir, { recursive: true });
  }

  // At 1.0x speed the original file plays as it is
  if (Math.abs(speed - 1.0) < 0.001) return resolved;

  const outFilename = getRetimedAudioFilename(src, speed);
  const outPath = options?.outPath || path.join(cacheDir, outFilename);

  // Return cached result if already rendered and valid
  if (fsSync.existsSync(outPath) && fsSync.statSync(outPath).size > 44) return outPath;

  const filter = buildAtempoFilter(speed);
  execFileSyncBounded("ffmpeg", ["-y", "-i", resolved, "-filter:a", filter, "-vn", "-c:a", "pcm_s16le", outPath], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  return outPath;
}

/** Pre-renders all retimed audio tracks in a film (the voiceover, timeline clips and the sound of sped up or slowed imported video clips) so either renderer can read them statically; `cacheDir` writes them to that folder instead of the working directory's `.tmp_audio`. */
export function ensureRetimedAudio(film: Film, options: { cacheDir?: string } = {}): void {
  // The native mixer plays an imported clip's own sound track at its speed from this copy (backend/renderIr/emitClipLanes.ts).
  const tracks = [film.voiceover, ...(film.audioClips ?? []), ...(film.videoClips ?? []).filter((clip) => !clip.muted)];
  for (const track of tracks) {
    if (!track?.src || !track.speed || Math.abs(track.speed - 1.0) <= 0.001) continue;
    // A track that already names an existing retimed copy does not need a second copy in .tmp_audio.
    if ("retimedSrc" in track && track.retimedSrc) {
      try {
        resolveAudioSourcePath(track.retimedSrc);
        continue;
      } catch {
        // Fall through to build the retimed copy if the named file is absent.
      }
    }
    try {
      retimeAudioSync(track.src, track.speed, options);
    } catch {
      // Best-effort pre-render: a clip with no sound track has nothing to retime
    }
  }
}
