/**
 * File Description: Snapshots and restores a film's Short (reel manifest and companion files) under reel/undo-history/ so rebuilding or re-timing a Short can always be undone cleanly.
 * Inputs and outputs: a film package directory -> snapshot directory path on save, or the restored Film manifest on undo (null when no snapshot exists).
 * Used by: backend/filmRetime.ts, backend/audio/voiceBooth/attachTake.ts, and backend/server/routes/scripts.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseFilm, type Film } from "../../src/dl/schema";
import { copyFileAtomic } from "../fsAtomic";
import { reelFilmFilePath } from "../pipeline/filmStore";

const SNAPSHOT_MANIFEST = "short-manifest.json";
const SHORT_COMPANION_FILES = [
  "unedited-film.json",
  "status.json",
  "script.md",
  "voiceover.wav",
  "voiceover_words.json",
  "captions.vtt",
  "narration.json",
] as const;

const MAX_SHORT_SNAPSHOTS = 12;

function historyDirOf(pkgDir: string): string {
  return path.join(pkgDir, "reel", "undo-history");
}

function listSnapshotsNewestFirst(historyDir: string): string[] {
  if (!fs.existsSync(historyDir)) return [];
  return fs
    .readdirSync(historyDir)
    .filter((name) => fs.existsSync(path.join(historyDir, name, SNAPSHOT_MANIFEST)))
    .map((name) => ({ name, at: fs.statSync(path.join(historyDir, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at || b.name.localeCompare(a.name))
    .map((entry) => entry.name);
}

/** Keeps a snapshot of the Short's manifest and companion files before a Short change, returning the snapshot path or null when no Short exists yet. */
export function snapshotShort(pkgDir: string, options: { alsoBeforeRebuild?: boolean } = {}): string | null {
  const reelDir = path.join(pkgDir, "reel");
  const reelManifestPath = reelFilmFilePath(pkgDir);
  if (!fs.existsSync(reelManifestPath)) return null;

  if (options.alsoBeforeRebuild) {
    copyFileAtomic(reelManifestPath, path.join(reelDir, "before-rebuild.json"));
  }

  const historyDir = historyDirOf(pkgDir);
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const dest = path.join(historyDir, `${stamp}-${crypto.randomBytes(3).toString("hex")}`);
  fs.mkdirSync(dest, { recursive: true });

  copyFileAtomic(reelManifestPath, path.join(dest, SNAPSHOT_MANIFEST));
  for (const name of SHORT_COMPANION_FILES) {
    const src = path.join(reelDir, name);
    if (fs.existsSync(src)) copyFileAtomic(src, path.join(dest, name));
  }

  for (const old of listSnapshotsNewestFirst(historyDir).slice(MAX_SHORT_SNAPSHOTS)) {
    fs.rmSync(path.join(historyDir, old), { recursive: true, force: true });
  }
  return dest;
}

/** Restores the most recent Short snapshot from reel/undo-history/, removing that snapshot from the stack. Returns the restored Film or null if none exists. */
export function undoShortSnapshot(pkgDir: string): Film | null {
  const reelDir = path.join(pkgDir, "reel");
  const reelManifestPath = reelFilmFilePath(pkgDir);
  const historyDir = historyDirOf(pkgDir);
  const latest = listSnapshotsNewestFirst(historyDir)[0];
  if (!latest) return null;

  const snapDir = path.join(historyDir, latest);
  const snapManifestPath = path.join(snapDir, SNAPSHOT_MANIFEST);
  if (!fs.existsSync(snapManifestPath)) return null;

  copyFileAtomic(snapManifestPath, reelManifestPath);
  for (const name of SHORT_COMPANION_FILES) {
    const src = path.join(snapDir, name);
    const dst = path.join(reelDir, name);
    if (fs.existsSync(src)) {
      copyFileAtomic(src, dst);
    } else if (name !== "script.md" && fs.existsSync(dst)) {
      fs.rmSync(dst, { force: true });
    }
  }

  fs.rmSync(snapDir, { recursive: true, force: true });
  return parseFilm(JSON.parse(fs.readFileSync(reelManifestPath, "utf8")));
}
