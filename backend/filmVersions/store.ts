/**
 * File Description: Saved Versions store for aideos Studio. Saves, lists, previews, renames, deletes, and restores complete film versions (Full film and Short together) under videos/<slug>/versions/.
 * Uses copy-on-write cloning on macOS/reflink filesystems and a per-film SHA-256 blobs/ dedup pool on Linux ext4, keeps the newest 15 automatic checkpoints while keeping named versions forever, never touches raw recordings (voice-booth/takes/) or renders/, writes an automatic safety checkpoint before every restore so going back can be undone, and recovers cleanly from halfway-interrupted restores via a write-ahead journal.
 * Inputs and outputs: film slug, version ids, options and optional busy/storage/thumbnail hooks -> FilmVersion records, VersionPreviewPayload, VersionRestoreReceipt, or FilmVersionError.
 * Used by: backend/server/routes/versions.ts, backend/pipeline/filmStore.ts, backend/audio/voiceBooth/attachTake.ts, backend/server/routes/voiceover.ts, backend/team/teamRunner.ts, backend/filmVersions/store.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";
import { buildTimeline, totalFrames } from "../../src/dl/camera";
import { dropLegacyFilmBlocks, parseFilm, type Film } from "../../src/dl/schema";
import { traceBus } from "../agentBridge/traceBus";
import { noteFilmWrite } from "../filmAcceptance/store";
import { filmRevision } from "../filmRevision";
import { writeFileAtomic, writeJsonAtomic } from "../fsAtomic";
import { putPicturesBack } from "../pictures/cache";
import {
  CorruptFilmError,
  FILM_ID,
  hasFilm,
  isHandEdited,
  packageDir,
  readStoredFilm,
  reelFilmFilePath,
  restoreFilmFile,
  StaleFilmError,
} from "../pipeline/filmStore";
import { sleepSync } from "../proc";
import { readStoredReel, writeReelFilm } from "../reelCut/store";
import { buildSvgSources } from "../scene/buildSvgSources";
import { describeChange } from "../studioChat/changes";
import { drawingsIn } from "../filmWatch/filmCopy";
import { resolveInside } from "../studioRequest";
import { resolvePackageDir } from "../videoPackageLoader";
import {
  assertDiskSpace,
  BLOBS_DIR_NAME,
  cleanupStaleStaging,
  computeRealDiskUsage,
  DiskFullError,
  garbageCollectBlobs,
  isDiskFullOsError,
  resolveStoredVersionFilePath,
  restoreFileFromVersion,
  sha256FileStream,
  storeFileInVersion,
  type StorageDeps,
  type StoredVersionFile,
} from "./storage";
import type {
  FilmVersion,
  FilmVersionKind,
  FilmVersionsListResponse,
  VersionPreviewPayload,
  VersionRestoreReceipt,
} from "./types";

/** Maximum number of automatic checkpoints kept per film; named versions are kept forever. */
export const MAX_AUTO_VERSIONS = 15;

/** Non-dot folder inside videos/<slug>/ so native preview can read versioned media directly. */
const VERSIONS_DIR_NAME = "versions";

const FULL_MANIFEST_FILE = "full-manifest.json";
const REEL_MANIFEST_FILE = "reel-manifest.json";
const META_FILE = "meta.json";
const INDEX_FILE = "index.json";
const THUMB_FILE = "thumb.jpg";
const THUMB_SHORT_FILE = "thumb-short.jpg";
const RESTORE_JOURNAL_FILE = ".restore-journal.json";
const VERSION_ID_RE = /^v-\d{8}T\d{6}Z-[a-f0-9]{6,12}$/;
const VERSION_LOCK_WAIT_MS = 15_000;

/** Root-level package files captured beside film.json. */
const ROOT_FILES = [
  "script.md",
  "narration_log.json",
  "vision.json",
  "voiceover.wav",
  "voiceover_words.json",
  "captions.vtt",
  "narration.json",
] as const;

// Paper Cut replaces these together. The original upload and raw.wav stay in the package.
const RAW_CLIP_FILES = ["raw-clip/cutlist.json", "raw-clip/master.wav"] as const;

/** Design files captured in every version. */
const DESIGN_FILES = [
  "design/design.json",
  "design/look.json",
  "design/LOOK.md",
  "design/base-film.json",
  "design/unedited-film.json",
  "design/status.json",
  "design/visual-choices.json",
] as const;

/** Companion Short files inside reel/ (reel/film.json is stored separately as reel-manifest.json). */
const REEL_FILES = [
  "reel/unedited-film.json",
  "reel/status.json",
  "reel/cut.json",
  "reel/script.md",
  "reel/narration_log.json",
  "reel/voiceover.wav",
  "reel/voiceover_words.json",
  "reel/captions.vtt",
  "reel/narration.json",
] as const;

/** Active generated picture name pattern: 32-hex fingerprint + .png or .json (excludes archived .<64-hex> takes). */
const ACTIVE_PICTURE_RE = /^[0-9a-f]{32}\.(?:png|json)$/;

export type FilmVersionErrorCode =
  | "invalid_id"
  | "not_found"
  | "busy"
  | "conflict"
  | "disk_full"
  | "corrupt"
  | "example_read_only";

/** Typed error for Saved Versions operations with plain-English messages and HTTP status codes. */
export class FilmVersionError extends Error {
  readonly status: 400 | 404 | 409 | 507;
  readonly code: FilmVersionErrorCode;

  constructor(status: 400 | 404 | 409 | 507, code: FilmVersionErrorCode, message: string) {
    super(message);
    this.name = "FilmVersionError";
    this.status = status;
    this.code = code;
  }
}

/** Internal persisted meta.json shape for one version folder. */
interface StoredVersionMeta {
  schema: "aideos.version/1";
  id: string;
  name: string;
  kind: FilmVersionKind;
  reason?: string;
  createdAt: string;
  filmRev: string;
  reelRev: string | null;
  handEdited: boolean;
  hasShort: boolean;
  durationSec: number;
  shortDurationSec: number | null;
  changeSummary: string;
  hasThumb: boolean;
  hasShortThumb: boolean;
  contentFingerprint: string;
  voiceLabel: string | null;
  musicLabel: string | null;
  sceneCount: number;
  files: StoredVersionFile[];
}

interface RestoreJournal {
  state: "in_progress";
  targetVersionId: string;
  safetyVersionId: string;
  startedAt: string;
}

export interface VersionStoreDeps {
  /** Returns a plain-English reason if restoring is blocked right now (export, recording, team, agent). */
  busyReason?: (slug: string, action: "save" | "restore") => string | null;
  storage?: StorageDeps;
  /** Optional thumbnail generator invoked when saving a version (returns JPEG bytes or null). */
  renderThumb?: (film: Film, rev: string, format: "long" | "reel") => Promise<Buffer | null> | Buffer | null;
  /** Optional SVG bundle rebuild hook (defaults to buildSvgSources; injectable in tests). */
  rebuildSvgSources?: () => void;
}

export interface SaveVersionOptions extends VersionStoreDeps {
  name?: string;
  kind?: FilmVersionKind;
  reason?: string;
  /** Skip creating a duplicate version when the newest version has the exact same content fingerprint. */
  skipIfUnchanged?: boolean;
  /** Skip busy check (used by internal auto-checkpoints taken inside voice/team flows). */
  allowDuringBusy?: boolean;
  /** Extra version ids protected from automatic pruning during this save. */
  protectedIds?: ReadonlySet<string>;
  /** Optional pre-rendered thumbnail buffers. */
  thumbBytes?: Buffer | null;
  shortThumbBytes?: Buffer | null;
}

export interface RestoreVersionOptions extends VersionStoreDeps {
  /** When supplied, refuses if film.json changed on disk since the caller read it. */
  baseRev?: string | null;
  /** True when this restore is undoing a prior restore, so the safety copy gets a flat "Before undo, HH:MM" name. */
  isUndo?: boolean;
  /** Internal only: skip creating a safety checkpoint when recovering an interrupted restore. */
  skipSafetyCheckpoint?: boolean;
  /** Test hook invoked halfway through restoring files (after companion files are written, before film.json swap). */
  onHalfwayBeforeSwap?: () => void;
  /** Test-only: when onHalfwayBeforeSwap throws, simulate a hard process kill (leave journal on disk without running catch rollback). */
  simulateCrashWithoutRollback?: boolean;
}

function versionsDirOf(pkgDir: string): string {
  return path.join(pkgDir, VERSIONS_DIR_NAME);
}

function blobsDirOf(pkgDir: string): string {
  return path.join(versionsDirOf(pkgDir), BLOBS_DIR_NAME);
}

function journalPathOf(pkgDir: string): string {
  return path.join(versionsDirOf(pkgDir), RESTORE_JOURNAL_FILE);
}

function assertWritablePersonalFilm(slug: string): string {
  if (!slug || !FILM_ID.test(slug)) {
    throw new FilmVersionError(400, "invalid_id", `"${slug}" is not a valid film id.`);
  }
  const personalDir = packageDir(slug);
  const resolved = resolvePackageDir(slug);
  if (resolved !== personalDir) {
    throw new FilmVersionError(
      409,
      "example_read_only",
      "Built-in example films cannot save versions. Start your own film to keep saved versions.",
    );
  }
  if (!hasFilm(slug)) {
    throw new FilmVersionError(404, "not_found", `Film "${slug}" was not found.`);
  }
  return personalDir;
}

function assertValidVersionId(pkgDir: string, versionId: string): string {
  if (!versionId || !VERSION_ID_RE.test(versionId)) {
    throw new FilmVersionError(400, "invalid_id", `"${versionId}" is not a valid saved version id.`);
  }
  const resolved = resolveInside(versionsDirOf(pkgDir), versionId);
  if (!resolved) {
    throw new FilmVersionError(400, "invalid_id", `"${versionId}" is not a valid saved version id.`);
  }
  return resolved;
}

function withVersionsLock<T>(pkgDir: string, body: () => T): T {
  const dir = versionsDirOf(pkgDir);
  fs.mkdirSync(dir, { recursive: true });
  const lockPath = path.join(dir, ".versions.lock");
  const deadline = Date.now() + VERSION_LOCK_WAIT_MS;
  let release: () => void;
  for (;;) {
    try {
      release = lockfile.lockSync(dir, {
        realpath: false,
        lockfilePath: lockPath,
        stale: 10_000,
        onCompromised: () => {},
      });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ELOCKED" || Date.now() > deadline) throw error;
      sleepSync(20);
    }
  }
  try {
    return body();
  } finally {
    release();
  }
}

function allocateVersionId(versionsDir: string, now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  for (let attempt = 0; attempt < 16; attempt++) {
    const id = `v-${stamp}-${crypto.randomBytes(3).toString("hex")}`;
    if (!fs.existsSync(path.join(versionsDir, id))) return id;
  }
  throw new Error("Could not allocate a unique saved version id.");
}

function measureDurationSec(film: Film): number {
  try {
    const timeline = buildTimeline(film, film.voiceover?.durationSec);
    return Number((totalFrames(timeline) / (film.fps || 30)).toFixed(1));
  } catch {
    const sum = (film.shots ?? []).reduce((acc, s) => acc + (s.dur || 0), 0);
    return Number(sum.toFixed(1));
  }
}

function describeVoiceLabel(pkgDir: string, film: Film): string | null {
  if (film.production?.voice === "off") return "No voice";
  try {
    const narr = JSON.parse(fs.readFileSync(path.join(pkgDir, "narration.json"), "utf8")) as { ttsBackend?: string; voice?: string };
    if (narr.ttsBackend === "own-recording") return "Your voice";
    if (narr.ttsBackend === "vcd") return "Cloned voice";
    if (narr.voice) return narr.voice;
  } catch {
    // Fall back to manifest field.
  }
  if (film.voiceover?.voice) return film.voiceover.voice;
  return film.voiceover?.src ? "Voice" : null;
}

function describeMusicLabel(film: Film): string | null {
  if (film.production?.music === "off") return "No music";
  const firstTrack = film.soundtrack?.sections?.[0]?.item;
  if (firstTrack) return firstTrack.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  const musicClip = film.audioClips?.find((clip) => clip.channel === "music");
  if (musicClip?.src) return path.basename(musicClip.src, path.extname(musicClip.src));
  if (film.music?.src) return path.basename(film.music.src, path.extname(film.music.src));
  return null;
}

/** Recursively lists POSIX relative paths under `subRel` inside `pkgDir`, ignoring dotfiles and excluded subdirs. */
function walkRelFiles(pkgDir: string, subRel: string, excludeDirNames: ReadonlySet<string> = new Set()): string[] {
  const root = path.join(pkgDir, ...subRel.split("/"));
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return [];
  const out: string[] = [];
  const visit = (absDir: string, relPrefix: string) => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const nextAbs = path.join(absDir, entry.name);
      const nextRel = `${relPrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        if (excludeDirNames.has(entry.name)) continue;
        visit(nextAbs, nextRel);
      } else if (entry.isFile()) {
        out.push(nextRel);
      }
    }
  };
  visit(root, subRel);
  return out.sort();
}

/** Finds any package-local footage/* files referenced by a film manifest. */
function referencedFootageFiles(slug: string, pkgDir: string, films: readonly (Film | null)[]): string[] {
  const prefix = `videos/${slug}/footage/`;
  const found = new Set<string>();
  const scan = (value: unknown) => {
    if (typeof value === "string") {
      if (value.startsWith(prefix)) {
        const rel = value.slice(`videos/${slug}/`.length);
        if (!rel.includes("..") && fs.existsSync(path.join(pkgDir, ...rel.split("/")))) {
          found.add(rel);
        }
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) scan(item);
    } else if (value && typeof value === "object") {
      for (const child of Object.values(value)) scan(child);
    }
  };
  for (const film of films) {
    if (film) scan(film);
  }
  return [...found].sort();
}

/** Collects every package-relative file that belongs in a version (excluding raw recordings, renders, caches, chat/team). */
function collectVersionFiles(slug: string, pkgDir: string, film: Film, reelFilm: Film | null): string[] {
  const rels = new Set<string>();
  const addIfFile = (rel: string) => {
    const abs = path.join(pkgDir, ...rel.split("/"));
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) rels.add(rel);
  };

  for (const rel of ROOT_FILES) addIfFile(rel);
  for (const rel of RAW_CLIP_FILES) addIfFile(rel);
  for (const rel of DESIGN_FILES) addIfFile(rel);
  for (const rel of REEL_FILES) addIfFile(rel);
  addIfFile("voice-booth/own-voice.json");

  // Spoken endcard cache (small WAV + line.json)
  for (const rel of walkRelFiles(pkgDir, "endcard")) rels.add(rel);

  // Hand-authored / built SVG illustrations in visuals/
  const visualsDir = path.join(pkgDir, "visuals");
  if (fs.existsSync(visualsDir)) {
    for (const entry of fs.readdirSync(visualsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".svg")) rels.add(`visuals/${entry.name}`);
    }
  }

  // Active pinned generated pictures only (archived .<sha256> takes stay untouched in the package).
  const genDir = path.join(pkgDir, "visuals", "generated");
  if (fs.existsSync(genDir)) {
    for (const entry of fs.readdirSync(genDir, { withFileTypes: true })) {
      if (entry.isFile() && ACTIVE_PICTURE_RE.test(entry.name)) {
        rels.add(`visuals/generated/${entry.name}`);
      }
    }
  }

  // Cinema assets (both wide and independent Short)
  for (const rel of walkRelFiles(pkgDir, "cinema")) rels.add(rel);
  for (const rel of walkRelFiles(pkgDir, "reel/cinema")) rels.add(rel);

  // Referenced B-roll footage
  for (const rel of referencedFootageFiles(slug, pkgDir, [film, reelFilm])) rels.add(rel);

  return [...rels].sort();
}

function readVersionMeta(versionDir: string): StoredVersionMeta | null {
  try {
    const raw = fs.readFileSync(path.join(versionDir, META_FILE), "utf8");
    const parsed = JSON.parse(raw) as StoredVersionMeta;
    if (parsed?.schema !== "aideos.version/1" || typeof parsed.id !== "string" || !Array.isArray(parsed.files)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function readAllMetas(pkgDir: string): StoredVersionMeta[] {
  const dir = versionsDirOf(pkgDir);
  if (!fs.existsSync(dir)) return [];
  const metas: StoredVersionMeta[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === BLOBS_DIR_NAME) continue;
    if (!VERSION_ID_RE.test(entry.name)) continue;
    const meta = readVersionMeta(path.join(dir, entry.name));
    if (meta && fs.existsSync(path.join(dir, entry.name, FULL_MANIFEST_FILE))) {
      metas.push(meta);
    }
  }
  return metas.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

function versionOverheadBytes(versionDir: string): number {
  let sum = 0;
  for (const name of [META_FILE, FULL_MANIFEST_FILE, REEL_MANIFEST_FILE, THUMB_FILE, THUMB_SHORT_FILE]) {
    const file = path.join(versionDir, name);
    try {
      sum += fs.statSync(file).size;
    } catch {
      // Optional file absent.
    }
  }
  return sum;
}

function toPublicVersions(
  pkgDir: string,
  metas: readonly StoredVersionMeta[],
  deps: StorageDeps = {},
): { versions: FilmVersion[]; disk: FilmVersionsListResponse["disk"] } {
  const vDir = versionsDirOf(pkgDir);
  const { perVersionRealBytes, perVersionLogicalBytes, disk } = computeRealDiskUsage(
    pkgDir,
    vDir,
    metas.map((meta) => ({
      id: meta.id,
      files: meta.files,
      overheadBytes: versionOverheadBytes(path.join(vDir, meta.id)),
    })),
    deps,
  );
  const versions: FilmVersion[] = metas.map((meta) => ({
    id: meta.id,
    name: meta.name,
    kind: meta.kind,
    ...(meta.reason ? { reason: meta.reason } : {}),
    createdAt: meta.createdAt,
    filmRev: meta.filmRev,
    reelRev: meta.reelRev,
    hasShort: meta.hasShort,
    durationSec: meta.durationSec,
    shortDurationSec: meta.shortDurationSec,
    changeSummary: meta.changeSummary,
    hasThumb: meta.hasThumb && fs.existsSync(path.join(vDir, meta.id, THUMB_FILE)),
    hasShortThumb: meta.hasShortThumb && fs.existsSync(path.join(vDir, meta.id, THUMB_SHORT_FILE)),
    realBytes: perVersionRealBytes.get(meta.id) ?? 0,
    logicalBytes: perVersionLogicalBytes.get(meta.id) ?? 0,
    voiceLabel: meta.voiceLabel,
    musicLabel: meta.musicLabel,
    sceneCount: meta.sceneCount,
  }));
  return { versions, disk };
}

function writeIndexFile(pkgDir: string, metas: readonly StoredVersionMeta[], deps: StorageDeps = {}): void {
  const { versions, disk } = toPublicVersions(pkgDir, metas, deps);
  writeJsonAtomic(path.join(versionsDirOf(pkgDir), INDEX_FILE), {
    schema: "aideos.versions-index/1",
    updatedAt: new Date().toISOString(),
    disk,
    versions,
  });
}

function readVersionManifests(versionDir: string): { filmText: string; film: Film; reelText: string | null; reelFilm: Film | null } {
  const fullPath = path.join(versionDir, FULL_MANIFEST_FILE);
  let filmText: string;
  try {
    filmText = fs.readFileSync(fullPath, "utf8");
  } catch {
    throw new FilmVersionError(404, "not_found", "Saved version manifest is missing.");
  }
  let film: Film;
  try {
    film = dropLegacyFilmBlocks(JSON.parse(filmText) as Film);
  } catch {
    throw new FilmVersionError(409, "corrupt", "This saved version could not be read.");
  }
  const reelPath = path.join(versionDir, REEL_MANIFEST_FILE);
  let reelText: string | null = null;
  let reelFilm: Film | null = null;
  if (fs.existsSync(reelPath)) {
    try {
      reelText = fs.readFileSync(reelPath, "utf8");
      reelFilm = dropLegacyFilmBlocks(JSON.parse(reelText) as Film);
    } catch {
      throw new FilmVersionError(409, "corrupt", "The Short inside this saved version could not be read.");
    }
  }
  return { filmText, film, reelText, reelFilm };
}

function computeContentFingerprint(
  pkgDir: string,
  filmText: string,
  reelText: string | null,
  rels: readonly string[],
): string {
  const hash = crypto.createHash("sha256");
  hash.update("full:");
  hash.update(filmText);
  hash.update("\nreel:");
  hash.update(reelText ?? "");
  for (const rel of rels) {
    const abs = path.join(pkgDir, ...rel.split("/"));
    hash.update(`\nfile:${rel}:`);
    hash.update(sha256FileStream(abs));
  }
  return hash.digest("hex");
}

function summarizeChangeFromPrevious(
  pkgDir: string,
  currentFilm: Film,
  currentReel: Film | null,
  previousMeta: StoredVersionMeta | null,
): string {
  if (!previousMeta) {
    return currentReel ? "First saved cut (Full film & Short)" : "First saved cut";
  }
  const prevDir = path.join(versionsDirOf(pkgDir), previousMeta.id);
  let prev: ReturnType<typeof readVersionManifests>;
  try {
    prev = readVersionManifests(prevDir);
  } catch {
    return "Saved current film";
  }
  const parts: string[] = [];
  try {
    const fullDiff = describeChange(prev.film, currentFilm, [
      drawingsIn(path.join(prevDir, "files")),
      drawingsIn(pkgDir),
    ]);
    if (fullDiff?.title) parts.push(fullDiff.title);
  } catch {
    // Older-format film that cannot be diffed cleanly falls back to generic summary.
    if (filmRevision(prev.filmText) !== filmRevision(JSON.stringify(currentFilm))) {
      parts.push("Full film");
    }
  }
  if (!prev.reelFilm && currentReel) {
    parts.push("Added Short");
  } else if (prev.reelFilm && !currentReel) {
    parts.push("Removed Short");
  } else if (prev.reelFilm && currentReel) {
    try {
      const reelDiff = describeChange(prev.reelFilm, currentReel);
      if (reelDiff?.title) parts.push(`Short: ${reelDiff.title.toLowerCase()}`);
    } catch {
      if (prev.reelText !== JSON.stringify(currentReel)) parts.push("Short");
    }
  }
  if (parts.length === 0) return "No changes since previous version";
  return parts.join("; ");
}

function formatClockHm(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Builds a friendly prefilled name for the Save version input (time + short hint). */
function suggestVersionName(slug: string, now: Date = new Date()): string {
  try {
    const pkgDir = assertWritablePersonalFilm(slug);
    const stored = readStoredFilm(slug);
    if (!stored) return "Saved version";
    const metas = readAllMetas(pkgDir);
    const hm = formatClockHm(now);
    if (metas.length === 0) return `First cut (${hm})`;
    const reel = readStoredReel(slug)?.film ?? null;
    const summary = summarizeChangeFromPrevious(pkgDir, stored.film, reel, metas[0]);
    if (summary && summary !== "No changes since previous version") {
      const shortSummary = summary.length > 34 ? `${summary.slice(0, 31).trimEnd()}...` : summary;
      return `${hm} - ${shortSummary}`;
    }
    return `Saved at ${hm}`;
  } catch {
    return "Saved version";
  }
}

/** Prunes oldest automatic versions beyond MAX_AUTO_VERSIONS, keeping all named versions forever, and cleans unused blobs. */
function pruneAndGarbageCollect(pkgDir: string, protectedIds: ReadonlySet<string> = new Set()): StoredVersionMeta[] {
  const vDir = versionsDirOf(pkgDir);
  const all = readAllMetas(pkgDir);
  let autoSeen = 0;
  const kept: StoredVersionMeta[] = [];
  for (const meta of all) {
    if (meta.kind === "auto") {
      autoSeen += 1;
      if (autoSeen > MAX_AUTO_VERSIONS && !protectedIds.has(meta.id)) {
        fs.rmSync(path.join(vDir, meta.id), { recursive: true, force: true });
        continue;
      }
    }
    kept.push(meta);
  }
  const referencedBlobs = new Set<string>();
  for (const meta of kept) {
    for (const file of meta.files) {
      if (file.storage === "blob" && file.blobName) referencedBlobs.add(file.blobName);
    }
  }
  garbageCollectBlobs(blobsDirOf(pkgDir), referencedBlobs);
  return kept;
}

/** Reads an in-progress restore journal if present, else null. */
function readRestoreJournal(pkgDir: string): RestoreJournal | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(journalPathOf(pkgDir), "utf8")) as RestoreJournal;
    if (parsed?.state === "in_progress" && VERSION_ID_RE.test(parsed.safetyVersionId)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Merges voice-booth/own-voice.json when restoring so the restored version's lines take precedence
 * while any lines recorded *after* that version stay remembered (raw takes are never touched).
 */
function mergeOwnVoiceJson(versionFilePath: string, liveFilePath: string): void {
  type OwnVoiceDoc = { lines?: Array<{ text: string; takeId: string; [k: string]: unknown }> };
  let restoredDoc: OwnVoiceDoc;
  try {
    restoredDoc = JSON.parse(fs.readFileSync(versionFilePath, "utf8")) as OwnVoiceDoc;
  } catch {
    return;
  }
  if (!Array.isArray(restoredDoc?.lines)) return;
  let liveLines: NonNullable<OwnVoiceDoc["lines"]> = [];
  try {
    const liveDoc = JSON.parse(fs.readFileSync(liveFilePath, "utf8")) as OwnVoiceDoc;
    if (Array.isArray(liveDoc?.lines)) liveLines = liveDoc.lines;
  } catch {
    liveLines = [];
  }
  const restoredTexts = new Set(restoredDoc.lines.map((line) => line.text));
  const keptNewer = liveLines.filter((line) => !restoredTexts.has(line.text));
  writeJsonAtomic(liveFilePath, { lines: [...restoredDoc.lines, ...keptNewer] });
}

/** Estimates only the new bytes that will actually consume space on disk before saving. */
function estimateSaveDeltaBytes(pkgDir: string, rels: readonly string[], previousMetas: readonly StoredVersionMeta[]): number {
  const knownBlobs = new Set<string>();
  const knownClones = new Set<string>();
  for (const meta of previousMetas) {
    for (const file of meta.files) {
      if (file.storage === "blob") knownBlobs.add(file.sha256);
      else if (file.storage === "clone") knownClones.add(file.sha256);
    }
  }
  // Manifests + metadata + thumbnails overhead (~256 KB conservative estimate)
  let delta = 256 * 1024;
  for (const rel of rels) {
    const abs = path.join(pkgDir, ...rel.split("/"));
    try {
      const stat = fs.statSync(abs);
      if (stat.size < 64 * 1024) {
        delta += stat.size;
      } else {
        const digest = sha256FileStream(abs);
        if (!knownBlobs.has(digest) && !knownClones.has(digest)) {
          // Conservative: on non-CoW Linux a new large file will be copied into blobs/.
          delta += stat.size;
        }
      }
    } catch {
      // Skip disappeared optional files.
    }
  }
  return delta;
}

/** Internal unlocked save implementation (must run under withVersionsLock). */
function saveVersionUnlocked(
  slug: string,
  pkgDir: string,
  options: SaveVersionOptions,
): FilmVersion {
  const stored = readStoredFilm(slug);
  if (!stored) {
    throw new FilmVersionError(404, "not_found", `Film "${slug}" was not found.`);
  }
  const storedReel = readStoredReel(slug);
  const reelFilm = storedReel?.film ?? null;
  const reelText = storedReel ? fs.readFileSync(reelFilmFilePath(pkgDir), "utf8") : null;
  const rels = collectVersionFiles(slug, pkgDir, stored.film, reelFilm);
  const fingerprint = computeContentFingerprint(pkgDir, stored.text, reelText, rels);

  const existing = readAllMetas(pkgDir);
  if (options.skipIfUnchanged && existing.length > 0 && existing[0].contentFingerprint === fingerprint) {
    const { versions } = toPublicVersions(pkgDir, existing, options.storage);
    return versions[0];
  }

  const estimatedBytes = estimateSaveDeltaBytes(pkgDir, rels, existing);
  try {
    assertDiskSpace(pkgDir, estimatedBytes, "save", options.storage);
  } catch (error) {
    if (error instanceof DiskFullError) {
      throw new FilmVersionError(507, "disk_full", error.message);
    }
    throw error;
  }

  const vDir = versionsDirOf(pkgDir);
  const blobsDir = blobsDirOf(pkgDir);
  cleanupStaleStaging(vDir);

  const now = new Date();
  const id = allocateVersionId(vDir, now);
  const kind: FilmVersionKind = options.kind ?? "named";
  const rawName = (options.name ?? "").trim();
  const name = rawName || (kind === "auto" ? options.reason || "Saved automatically" : suggestVersionName(slug, now));

  const stageDir = path.join(vDir, `.tmp-${id}-${process.pid}`);
  const stagedFilesDir = path.join(stageDir, "files");
  fs.mkdirSync(stagedFilesDir, { recursive: true });

  try {
    const storedFiles: StoredVersionFile[] = [];
    for (const rel of rels) {
      const srcPath = path.join(pkgDir, ...rel.split("/"));
      if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) continue;
      storedFiles.push(storeFileInVersion(srcPath, rel, stagedFilesDir, blobsDir, options.storage));
    }

    writeFileAtomic(path.join(stageDir, FULL_MANIFEST_FILE), stored.text);
    if (reelText !== null) {
      writeFileAtomic(path.join(stageDir, REEL_MANIFEST_FILE), reelText);
    }

    let hasThumb = false;
    if (options.thumbBytes && options.thumbBytes.length > 0) {
      writeFileAtomic(path.join(stageDir, THUMB_FILE), options.thumbBytes);
      hasThumb = true;
    }
    let hasShortThumb = false;
    if (options.shortThumbBytes && options.shortThumbBytes.length > 0) {
      writeFileAtomic(path.join(stageDir, THUMB_SHORT_FILE), options.shortThumbBytes);
      hasShortThumb = true;
    }

    const changeSummary = summarizeChangeFromPrevious(pkgDir, stored.film, reelFilm, existing[0] ?? null);
    const meta: StoredVersionMeta = {
      schema: "aideos.version/1",
      id,
      name,
      kind,
      ...(options.reason ? { reason: options.reason } : {}),
      createdAt: now.toISOString(),
      filmRev: stored.rev,
      reelRev: storedReel?.rev ?? null,
      handEdited: isHandEdited(slug),
      hasShort: reelFilm !== null,
      durationSec: measureDurationSec(stored.film),
      shortDurationSec: reelFilm ? measureDurationSec(reelFilm) : null,
      changeSummary,
      hasThumb,
      hasShortThumb,
      contentFingerprint: fingerprint,
      voiceLabel: describeVoiceLabel(pkgDir, stored.film),
      musicLabel: describeMusicLabel(stored.film),
      sceneCount: stored.film.shots?.length ?? 0,
      files: storedFiles,
    };
    writeJsonAtomic(path.join(stageDir, META_FILE), meta);

    const finalDir = path.join(vDir, id);
    fs.renameSync(stageDir, finalDir);
  } catch (error) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    if (error instanceof DiskFullError || isDiskFullOsError(error)) {
      throw new FilmVersionError(
        507,
        "disk_full",
        "Not enough space on this computer to save a version. Free up space and try again. Your current film was not changed.",
      );
    }
    throw error;
  }

  const journal = readRestoreJournal(pkgDir);
  const protectedIds = new Set<string>([
    id,
    ...(journal ? [journal.safetyVersionId, journal.targetVersionId] : []),
    ...(options.protectedIds ?? []),
  ]);
  const kept = pruneAndGarbageCollect(pkgDir, protectedIds);
  writeIndexFile(pkgDir, kept, options.storage);

  const { versions } = toPublicVersions(pkgDir, kept, options.storage);
  const saved = versions.find((v) => v.id === id);
  if (!saved) throw new Error("Saved version disappeared immediately after writing.");
  traceBus.notifyVersionsChanged(slug, "saved", id);
  return saved;
}

/**
 * Verifies every manifest and stored file's SHA-256 digest (bypassing the mtime hash cache)
 * BEFORE the first byte of the live film is touched. Throws FilmVersionError(409, "corrupt") on any mismatch.
 */
function verifyVersionIntegrity(
  versionDir: string,
  blobsDir: string,
  meta: StoredVersionMeta,
): ReturnType<typeof readVersionManifests> {
  const manifests = readVersionManifests(versionDir);
  if (filmRevision(manifests.filmText) !== meta.filmRev) {
    throw new FilmVersionError(
      409,
      "corrupt",
      "This saved version is damaged (its film file does not match its saved check) and cannot be restored. Your current film was not changed.",
    );
  }
  if (meta.hasShort) {
    if (manifests.reelText === null || (meta.reelRev && filmRevision(manifests.reelText) !== meta.reelRev)) {
      throw new FilmVersionError(
        409,
        "corrupt",
        "This saved version is damaged (its Short file does not match its saved check) and cannot be restored. Your current film was not changed.",
      );
    }
  }
  for (const file of meta.files) {
    const src = resolveStoredVersionFilePath(versionDir, blobsDir, file);
    if (!fs.existsSync(src)) {
      throw new FilmVersionError(
        409,
        "corrupt",
        `This saved version is damaged ("${file.rel}" is missing) and cannot be restored. Your current film was not changed.`,
      );
    }
    let actualHash: string;
    try {
      actualHash = sha256FileStream(src, { bypassCache: true });
    } catch {
      throw new FilmVersionError(
        409,
        "corrupt",
        `This saved version is damaged ("${file.rel}" could not be read) and cannot be restored. Your current film was not changed.`,
      );
    }
    if (actualHash !== file.sha256) {
      throw new FilmVersionError(
        409,
        "corrupt",
        `This saved version is damaged ("${file.rel}" does not match its saved check) and cannot be restored. Your current film was not changed.`,
      );
    }
  }
  return manifests;
}

/** True when the live film on disk holds changes that match NEITHER the safety version NOR the interrupted target version. */
function liveDiffersFromBoth(
  slug: string,
  pkgDir: string,
  safetyMeta: StoredVersionMeta,
  targetMeta: StoredVersionMeta | null,
): boolean {
  const stored = readStoredFilm(slug);
  if (stored) {
    const matchesSafety = stored.rev === safetyMeta.filmRev;
    const matchesTarget = targetMeta !== null && stored.rev === targetMeta.filmRev;
    if (!matchesSafety && !matchesTarget) return true;
  }
  const storedReel = readStoredReel(slug);
  const liveReelRev = storedReel?.rev ?? null;
  const reelMatchesSafety = liveReelRev === safetyMeta.reelRev;
  const reelMatchesTarget = targetMeta !== null && liveReelRev === targetMeta.reelRev;
  if (!reelMatchesSafety && !reelMatchesTarget) return true;

  const safetyByRel = new Map(safetyMeta.files.map((f) => [f.rel, f.sha256]));
  const targetByRel = new Map((targetMeta?.files ?? []).map((f) => [f.rel, f.sha256]));
  const liveRels = collectVersionFiles(slug, pkgDir, stored?.film ?? ({ id: slug, shots: [] } as unknown as Film), storedReel?.film ?? null);
  for (const rel of liveRels) {
    const livePath = path.join(pkgDir, ...rel.split("/"));
    let liveHash: string;
    try {
      liveHash = sha256FileStream(livePath, { bypassCache: true });
    } catch {
      continue;
    }
    const sHash = safetyByRel.get(rel);
    const tHash = targetByRel.get(rel);
    if (liveHash !== sHash && liveHash !== tHash) {
      return true;
    }
  }
  return false;
}

/** Internal unlocked restore body (must run under withVersionsLock). Rolls back immediately on any non-crash failure. */
function applyVersionToPackageUnlocked(
  slug: string,
  pkgDir: string,
  versionId: string,
  options: {
    baseRev?: string | null;
    safetyVersionId: string;
    storage?: StorageDeps;
    rebuildSvgSources?: () => void;
    onHalfwayBeforeSwap?: () => void;
    simulateCrashWithoutRollback?: boolean;
    isRollback?: boolean;
    preserveLiveFilmJson?: boolean;
  },
): { film: Film; reelFilm: Film | null; rev: string; order: number; meta: StoredVersionMeta } {
  const versionDir = assertValidVersionId(pkgDir, versionId);
  const blobsDir = blobsDirOf(pkgDir);
  const meta = readVersionMeta(versionDir);
  if (!meta) {
    throw new FilmVersionError(404, "not_found", `Saved version "${versionId}" was not found.`);
  }

  // Verify every manifest and stored file SHA-256 BEFORE touching a single byte of the live film.
  const manifests = verifyVersionIntegrity(versionDir, blobsDir, meta);

  const currentStored = readStoredFilm(slug);
  if (!currentStored) {
    throw new FilmVersionError(404, "not_found", `Film "${slug}" was not found.`);
  }
  if (!options.isRollback && options.baseRev !== undefined && options.baseRev !== null && currentStored.rev !== options.baseRev) {
    throw new FilmVersionError(
      409,
      "conflict",
      "This film changed while you were going back. Refresh and try again so nothing is lost.",
    );
  }

  // Write-ahead journal so an interrupted restore rolls back cleanly on next startup/read.
  if (!options.isRollback) {
    const journal: RestoreJournal = {
      state: "in_progress",
      targetVersionId: versionId,
      safetyVersionId: options.safetyVersionId,
      startedAt: new Date().toISOString(),
    };
    writeJsonAtomic(journalPathOf(pkgDir), journal);
  }

  const mutateLiveFiles = () => {
    const fileByRel = new Map(meta.files.map((entry) => [entry.rel, entry]));

    // 1. Restore active generated pictures via putPicturesBack() so any newer takes are archived, never deleted.
    const genFiles = meta.files.filter((entry) => entry.rel.startsWith("visuals/generated/"));
    if (genFiles.length > 0) {
      const genTemp = path.join(versionsDirOf(pkgDir), `.tmp-gen-${process.pid}-${Date.now().toString(36)}`);
      try {
        fs.mkdirSync(genTemp, { recursive: true });
        for (const entry of genFiles) {
          const dst = path.join(genTemp, path.basename(entry.rel));
          restoreFileFromVersion(versionDir, blobsDir, entry, dst, options.storage);
        }
        putPicturesBack(genTemp, pkgDir);
      } finally {
        fs.rmSync(genTemp, { recursive: true, force: true });
      }
    }

    // 2. Restore root, design, drawings, endcard, cinema, footage, and non-manifest Short files.
    const mirrorRel = (rel: string) => {
      const entry = fileByRel.get(rel);
      const livePath = path.join(pkgDir, ...rel.split("/"));
      if (entry) {
        restoreFileFromVersion(versionDir, blobsDir, entry, livePath, options.storage);
      } else if (fs.existsSync(livePath)) {
        fs.rmSync(livePath, { force: true });
      }
    };

    for (const rel of ROOT_FILES) mirrorRel(rel);
    // Older versions did not capture Paper Cut files. Leave those live files intact.
    for (const rel of RAW_CLIP_FILES) if (fileByRel.has(rel)) mirrorRel(rel);
    for (const rel of DESIGN_FILES) mirrorRel(rel);

    // Drawings in visuals/*.svg: replace/add target SVGs and remove SVGs not in the restored version.
    const visualsDir = path.join(pkgDir, "visuals");
    const liveSvgs = fs.existsSync(visualsDir)
      ? fs.readdirSync(visualsDir).filter((name) => name.endsWith(".svg")).map((name) => `visuals/${name}`)
      : [];
    const targetSvgs = meta.files.filter((entry) => /^visuals\/[^/]+\.svg$/.test(entry.rel)).map((entry) => entry.rel);
    for (const rel of new Set([...liveSvgs, ...targetSvgs])) mirrorRel(rel);

    // Endcard files
    const liveEndcard = walkRelFiles(pkgDir, "endcard");
    const targetEndcard = meta.files.filter((entry) => entry.rel.startsWith("endcard/")).map((entry) => entry.rel);
    for (const rel of new Set([...liveEndcard, ...targetEndcard])) mirrorRel(rel);

    // Cinema files
    const liveCinema = walkRelFiles(pkgDir, "cinema");
    const targetCinema = meta.files.filter((entry) => entry.rel.startsWith("cinema/")).map((entry) => entry.rel);
    for (const rel of new Set([...liveCinema, ...targetCinema])) mirrorRel(rel);

    // Footage files (restore missing/changed referenced footage; never delete extra footage clips).
    for (const entry of meta.files) {
      if (entry.rel.startsWith("footage/")) {
        restoreFileFromVersion(versionDir, blobsDir, entry, path.join(pkgDir, ...entry.rel.split("/")), options.storage);
      }
    }

    // Merge voice-booth/own-voice.json (never touching voice-booth/takes/ or replaced/).
    const ownVoiceEntry = fileByRel.get("voice-booth/own-voice.json");
    if (ownVoiceEntry) {
      const src = resolveStoredVersionFilePath(versionDir, blobsDir, ownVoiceEntry);
      mergeOwnVoiceJson(src, path.join(pkgDir, "voice-booth", "own-voice.json"));
    }

    // Test hook invoked after companion files are written and before film.json is swapped.
    options.onHalfwayBeforeSwap?.();

    // 3. Restore Short (reel/) together with Full film, leaving reel/undo-history/ untouched.
    for (const rel of REEL_FILES) mirrorRel(rel);
    const liveReelCinema = walkRelFiles(pkgDir, "reel/cinema");
    const targetReelCinema = meta.files.filter((entry) => entry.rel.startsWith("reel/cinema/")).map((entry) => entry.rel);
    for (const rel of new Set([...liveReelCinema, ...targetReelCinema])) mirrorRel(rel);

    const reelManifestPath = reelFilmFilePath(pkgDir);
    let restoredReelFilm: Film | null = null;
    if (manifests.reelFilm && manifests.reelText !== null) {
      try {
        restoredReelFilm = writeReelFilm(slug, manifests.reelFilm);
      } catch {
        // Older-format Short manifests that do not pass newer schema rules are written byte-for-byte.
        writeFileAtomic(reelManifestPath, manifests.reelText);
        restoredReelFilm = manifests.reelFilm;
      }
    } else if (fs.existsSync(reelManifestPath)) {
      fs.rmSync(reelManifestPath, { force: true });
    }

    // 4. Write film.json through backend/pipeline/filmStore.ts (atomic swap under .film.lock).
    if (!options.preserveLiveFilmJson) {
      const expectedRev = options.isRollback ? (readStoredFilm(slug)?.rev ?? null) : currentStored.rev;
      restoreFilmFile(slug, manifests.filmText, expectedRev);
      if (!meta.handEdited) {
        noteFilmWrite(pkgDir, manifests.filmText);
      }
    }

    // Rebuild SVG sources bundle if any SVGs changed.
    try {
      (options.rebuildSvgSources ?? buildSvgSources)();
    } catch (error) {
      console.warn(`[filmVersions] buildSvgSources failed after restore of ${slug}:`, error);
    }

    return restoredReelFilm;
  };

  let restoredReelFilm: Film | null;
  try {
    restoredReelFilm = mutateLiveFiles();
  } catch (error) {
    if (options.isRollback || options.simulateCrashWithoutRollback) {
      // Leave .restore-journal.json on disk when a crash occurred or rollback itself failed.
      throw error;
    }

    // Immediate rollback in the same call so a non-crash error never leaves the film half old, half new.
    const filmChangedConcurrently = error instanceof StaleFilmError;
    try {
      applyVersionToPackageUnlocked(slug, pkgDir, options.safetyVersionId, {
        safetyVersionId: options.safetyVersionId,
        // Rollback uses real OS copy (not a test-injected failing copyOutFile) unless the caller keeps a failing disk.
        storage: options.storage ? { ...options.storage, copyOutFile: undefined } : undefined,
        rebuildSvgSources: options.rebuildSvgSources,
        isRollback: true,
        // When film.json moved on concurrently, preserve the other writer's film.json while restoring companion files.
        preserveLiveFilmJson: filmChangedConcurrently,
      });
      // Rollback succeeded -> journal is clean and can be removed.
      fs.rmSync(journalPathOf(pkgDir), { force: true });
    } catch (rollbackError) {
      // Rollback itself failed -> keep .restore-journal.json on disk for startup recovery!
      console.error(`[filmVersions] Immediate rollback failed for "${slug}"; keeping journal for recovery:`, rollbackError);
    }

    if (error instanceof DiskFullError || isDiskFullOsError(error)) {
      throw new FilmVersionError(
        507,
        "disk_full",
        "Not enough space on this computer to finish going back. Your previous film was kept unchanged.",
      );
    }
    if (error instanceof StaleFilmError) {
      throw new FilmVersionError(
        409,
        "conflict",
        "This film was changed by someone else while you were going back. Nothing was lost; refresh and try again.",
      );
    }
    if (error instanceof FilmVersionError) throw error;
    throw new FilmVersionError(
      409,
      "corrupt",
      `Could not finish going back (${error instanceof Error ? error.message : String(error)}). Your previous film was put back.`,
    );
  }

  // 5. Commit journal (delete .restore-journal.json).
  if (!options.isRollback) {
    fs.rmSync(journalPathOf(pkgDir), { force: true });
  }

  const newRev = filmRevision(manifests.filmText);
  const parsedFilm = (() => {
    try {
      return parseFilm(manifests.film);
    } catch {
      return manifests.film;
    }
  })();
  const order = traceBus.notifyFilmUpdated(slug, parsedFilm, newRev);
  return { film: parsedFilm, reelFilm: restoredReelFilm, rev: newRev, order, meta };
}

/** Finds a working saved version whose manifests and files pass full SHA-256 verification without deleting anything. */
function findHealthySavedVersion(
  pkgDir: string,
  preferredId: string | null,
  excludeIds: ReadonlySet<string>,
): StoredVersionMeta | null {
  const vDir = versionsDirOf(pkgDir);
  const blobsDir = blobsDirOf(pkgDir);
  const candidates: StoredVersionMeta[] = [];
  if (preferredId && VERSION_ID_RE.test(preferredId) && !excludeIds.has(preferredId)) {
    const preferred = readVersionMeta(path.join(vDir, preferredId));
    if (preferred) candidates.push(preferred);
  }
  for (const meta of readAllMetas(pkgDir)) {
    if (excludeIds.has(meta.id) || meta.id === preferredId) continue;
    candidates.push(meta);
  }
  for (const meta of candidates) {
    try {
      verifyVersionIntegrity(path.join(vDir, meta.id), blobsDir, meta);
      return meta;
    } catch {
      // Skip damaged candidate without deleting it.
    }
  }
  return null;
}

function unrecoverableRestoreNotice(pkgDir: string, journal: RestoreJournal): string {
  const good = findHealthySavedVersion(pkgDir, journal.targetVersionId, new Set([journal.safetyVersionId]));
  if (good) {
    return `An earlier restore stopped halfway and its safety copy could not be used, so your film may be half changed. Nothing was deleted. Choose a working saved version such as "${good.name}" to put your film back cleanly.`;
  }
  return "An earlier restore stopped halfway and its safety copy could not be used, so your film may be half changed. Nothing was deleted.";
}

/**
 * Checks for an interrupted restore (.restore-journal.json) and rolls the film back cleanly
 * to the intact automatic safety checkpoint taken before that restore started.
 * If the owner or an agent edited the film between the crash and recovery, saves those changes
 * first as a protected automatic version so no work is lost.
 * If the safety copy is missing or damaged, never throws or deletes anything; returns a plain notice
 * explaining the film may be half changed and naming a working saved version.
 */
export function recoverInterruptedRestore(slug: string, deps: VersionStoreDeps = {}): string | null {
  if (!slug || !FILM_ID.test(slug)) return null;
  const personalDir = packageDir(slug);
  if (resolvePackageDir(slug) !== personalDir || !fs.existsSync(journalPathOf(personalDir))) {
    return null;
  }
  return withVersionsLock(personalDir, () => {
    cleanupStaleStaging(versionsDirOf(personalDir));
    const journal = readRestoreJournal(personalDir);
    if (!journal) {
      fs.rmSync(journalPathOf(personalDir), { force: true });
      return null;
    }
    const vDir = versionsDirOf(personalDir);
    const blobsDir = blobsDirOf(personalDir);
    const safetyDir = path.join(vDir, journal.safetyVersionId);
    const safetyMeta = readVersionMeta(safetyDir);
    let safetyHealthy = false;
    if (safetyMeta) {
      try {
        verifyVersionIntegrity(safetyDir, blobsDir, safetyMeta);
        safetyHealthy = true;
      } catch {
        safetyHealthy = false;
      }
    }
    if (!safetyMeta || !safetyHealthy) {
      // Keep the journal intact (never drop silently, never delete saved versions, never crash listFilmVersions).
      return unrecoverableRestoreNotice(personalDir, journal);
    }

    const targetMeta = VERSION_ID_RE.test(journal.targetVersionId)
      ? readVersionMeta(path.join(vDir, journal.targetVersionId))
      : null;

    let savedIntervening: FilmVersion | null = null;
    try {
      if (liveDiffersFromBoth(slug, personalDir, safetyMeta, targetMeta)) {
        savedIntervening = saveVersionUnlocked(slug, personalDir, {
          name: "Saved before recovery (edited while closed)",
          kind: "auto",
          reason: "Edits found after an unfinished restore",
          skipIfUnchanged: false,
          allowDuringBusy: true,
          protectedIds: new Set([journal.safetyVersionId, journal.targetVersionId]),
          storage: deps.storage,
        });
      }

      applyVersionToPackageUnlocked(slug, personalDir, journal.safetyVersionId, {
        safetyVersionId: journal.safetyVersionId,
        storage: deps.storage,
        rebuildSvgSources: deps.rebuildSvgSources,
        isRollback: true,
      });
    } catch {
      return unrecoverableRestoreNotice(personalDir, journal);
    }
    fs.rmSync(journalPathOf(personalDir), { force: true });
    traceBus.notifyVersionsChanged(slug, "recovered", journal.safetyVersionId);
    return savedIntervening
      ? `An earlier restore was interrupted halfway. The Studio saved the changes made while closed ("${savedIntervening.name}") and put your film back to how it was before the restore.`
      : "An earlier restore was interrupted halfway, so the Studio put your film back to how it was right before.";
  });
}

/** Lists all saved versions for a film, newest first, along with real disk usage and a prefilled name suggestion. */
export function listFilmVersions(slug: string, deps: VersionStoreDeps = {}): FilmVersionsListResponse {
  if (!slug || !FILM_ID.test(slug)) {
    throw new FilmVersionError(400, "invalid_id", `"${slug}" is not a valid film id.`);
  }
  const personalDir = packageDir(slug);
  const isExample = resolvePackageDir(slug) !== personalDir;
  if (isExample) {
    return {
      versions: [],
      disk: { totalRealBytes: 0, totalLogicalBytes: 0, freeBytes: null, storageMode: "clone" },
      suggestedName: "First cut",
      canSave: false,
      busyReason: "Built-in example films cannot save versions. Start your own film first.",
      recoveredNotice: null,
    };
  }
  if (!hasFilm(slug)) {
    throw new FilmVersionError(404, "not_found", `Film "${slug}" was not found.`);
  }

  const recoveredNotice = recoverInterruptedRestore(slug, deps);
  const metas = readAllMetas(personalDir);
  const { versions, disk } = toPublicVersions(personalDir, metas, deps.storage);
  const busyReason = deps.busyReason?.(slug, "restore") ?? null;
  const saveBusy = deps.busyReason?.(slug, "save") ?? null;

  return {
    versions,
    disk,
    suggestedName: suggestVersionName(slug),
    canSave: saveBusy === null,
    busyReason,
    recoveredNotice,
  };
}

/** Saves the current film (Full film and Short together) as a named or automatic version. */
export async function saveFilmVersion(slug: string, options: SaveVersionOptions = {}): Promise<FilmVersion> {
  const pkgDir = assertWritablePersonalFilm(slug);
  recoverInterruptedRestore(slug, options);

  if (!options.allowDuringBusy) {
    const busy = options.busyReason?.(slug, "save");
    if (busy) throw new FilmVersionError(409, "busy", busy);
  }

  // Render optional thumbnails outside the lock so drawing frames never blocks file writes.
  let thumbBytes = options.thumbBytes ?? null;
  let shortThumbBytes = options.shortThumbBytes ?? null;
  if (options.renderThumb && !thumbBytes) {
    try {
      const stored = readStoredFilm(slug);
      if (stored) thumbBytes = await options.renderThumb(stored.film, stored.rev, "long");
      const storedReel = readStoredReel(slug);
      if (storedReel && !shortThumbBytes) {
        shortThumbBytes = await options.renderThumb(storedReel.film, storedReel.rev, "reel");
      }
    } catch {
      // Missing thumbnail never blocks saving a version.
    }
  }

  return withVersionsLock(pkgDir, () =>
    saveVersionUnlocked(slug, pkgDir, { ...options, thumbBytes, shortThumbBytes }),
  );
}

/**
 * Restores a film (Full film and Short together) to a saved version.
 * Always saves an automatic safety checkpoint first so going back can itself be undone.
 * Refuses while an export, recording, or team is running.
 */
export async function restoreFilmVersion(
  slug: string,
  versionId: string,
  options: RestoreVersionOptions = {},
): Promise<VersionRestoreReceipt> {
  const pkgDir = assertWritablePersonalFilm(slug);
  recoverInterruptedRestore(slug, options);

  const busy = options.busyReason?.(slug, "restore");
  if (busy) {
    throw new FilmVersionError(409, "busy", busy);
  }

  // Capture a thumbnail of the live film before replacing it so the auto safety version looks crisp in the list.
  let safetyThumb: Buffer | null = null;
  let safetyShortThumb: Buffer | null = null;
  if (options.renderThumb && !options.skipSafetyCheckpoint) {
    try {
      const stored = readStoredFilm(slug);
      if (stored) safetyThumb = await options.renderThumb(stored.film, stored.rev, "long");
      const storedReel = readStoredReel(slug);
      if (storedReel) safetyShortThumb = await options.renderThumb(storedReel.film, storedReel.rev, "reel");
    } catch {
      // Thumbnail failure never blocks restore.
    }
  }

  return withVersionsLock(pkgDir, () => {
    const targetDir = assertValidVersionId(pkgDir, versionId);
    const targetMeta = readVersionMeta(targetDir);
    if (!targetMeta) {
      throw new FilmVersionError(404, "not_found", `Saved version "${versionId}" was not found.`);
    }

    // Verify target version's manifests and every stored file SHA-256 BEFORE creating a safety checkpoint or touching live files.
    verifyVersionIntegrity(targetDir, blobsDirOf(pkgDir), targetMeta);

    // Check baseRev BEFORE creating the safety checkpoint so a stale click writes nothing.
    const currentStored = readStoredFilm(slug);
    if (!currentStored) {
      throw new FilmVersionError(404, "not_found", `Film "${slug}" was not found.`);
    }
    if (options.baseRev !== undefined && options.baseRev !== null && currentStored.rev !== options.baseRev) {
      throw new FilmVersionError(
        409,
        "conflict",
        "This film changed while you were going back. Refresh and try again so nothing is lost.",
      );
    }

    // Save automatic safety checkpoint FIRST so going back can always be undone and crash-recovered.
    // Keep the name flat ("Before going back, HH:MM" / "Before undo, HH:MM") so repeated restores never nest quotes.
    const nowHm = formatClockHm(new Date());
    const safetyName = options.isUndo ? `Before undo, ${nowHm}` : `Before going back, ${nowHm}`;
    const safetyReason = options.isUndo ? "Before undoing going back" : `Before going back to ${targetMeta.name}`;
    let safetyVersion: FilmVersion;
    try {
      safetyVersion = saveVersionUnlocked(slug, pkgDir, {
        name: safetyName,
        kind: "auto",
        reason: safetyReason,
        skipIfUnchanged: false,
        allowDuringBusy: true,
        protectedIds: new Set([versionId]),
        storage: options.storage,
        thumbBytes: safetyThumb,
        shortThumbBytes: safetyShortThumb,
      });
    } catch (error) {
      if (error instanceof FilmVersionError && error.code === "disk_full") {
        throw new FilmVersionError(
          507,
          "disk_full",
          "Not enough space on this computer to go back safely. Free up space and try again. Your current film was not changed.",
        );
      }
      throw error;
    }

    const applied = applyVersionToPackageUnlocked(slug, pkgDir, versionId, {
      baseRev: options.baseRev,
      safetyVersionId: safetyVersion.id,
      storage: options.storage,
      rebuildSvgSources: options.rebuildSvgSources,
      onHalfwayBeforeSwap: options.onHalfwayBeforeSwap,
      simulateCrashWithoutRollback: options.simulateCrashWithoutRollback,
    });

    const metas = readAllMetas(pkgDir);
    writeIndexFile(pkgDir, metas, options.storage);
    const { versions } = toPublicVersions(pkgDir, metas, options.storage);
    const restoredVersion = versions.find((v) => v.id === versionId) ?? {
      id: applied.meta.id,
      name: applied.meta.name,
      kind: applied.meta.kind,
      createdAt: applied.meta.createdAt,
      filmRev: applied.meta.filmRev,
      reelRev: applied.meta.reelRev,
      hasShort: applied.meta.hasShort,
      durationSec: applied.meta.durationSec,
      shortDurationSec: applied.meta.shortDurationSec,
      changeSummary: applied.meta.changeSummary,
      hasThumb: applied.meta.hasThumb,
      hasShortThumb: applied.meta.hasShortThumb,
      realBytes: 0,
      logicalBytes: 0,
      voiceLabel: applied.meta.voiceLabel,
      musicLabel: applied.meta.musicLabel,
      sceneCount: applied.meta.sceneCount,
    };

    traceBus.notifyVersionsChanged(slug, "restored", versionId);

    return {
      restoredVersion,
      safetyVersion,
      film: applied.film,
      reelFilm: applied.reelFilm,
      rev: applied.rev,
      order: applied.order,
      undoVersionId: safetyVersion.id,
      undoLabel: `going back to ${targetMeta.name}`,
    };
  });
}

/** Renames a saved version (also promoting an automatic checkpoint to a named version kept forever). */
export function renameFilmVersion(slug: string, versionId: string, rawName: string, deps: VersionStoreDeps = {}): FilmVersion {
  const pkgDir = assertWritablePersonalFilm(slug);
  const name = rawName.trim();
  if (!name) {
    throw new FilmVersionError(400, "invalid_id", "Write a name for this version.");
  }
  return withVersionsLock(pkgDir, () => {
    const versionDir = assertValidVersionId(pkgDir, versionId);
    const meta = readVersionMeta(versionDir);
    if (!meta) throw new FilmVersionError(404, "not_found", `Saved version "${versionId}" was not found.`);
    const updated: StoredVersionMeta = { ...meta, name: name.slice(0, 120), kind: "named" };
    writeJsonAtomic(path.join(versionDir, META_FILE), updated);
    const metas = readAllMetas(pkgDir);
    writeIndexFile(pkgDir, metas, deps.storage);
    const { versions } = toPublicVersions(pkgDir, metas, deps.storage);
    const result = versions.find((v) => v.id === versionId)!;
    traceBus.notifyVersionsChanged(slug, "renamed", versionId);
    return result;
  });
}

/** Deletes one saved version and garbage-collects any unreferenced dedup blobs. Never touches live files or raw recordings. */
export function deleteFilmVersion(slug: string, versionId: string, deps: VersionStoreDeps = {}): void {
  const pkgDir = assertWritablePersonalFilm(slug);
  withVersionsLock(pkgDir, () => {
    const versionDir = assertValidVersionId(pkgDir, versionId);
    if (!fs.existsSync(versionDir)) {
      throw new FilmVersionError(404, "not_found", `Saved version "${versionId}" was not found.`);
    }
    fs.rmSync(versionDir, { recursive: true, force: true });
    const kept = pruneAndGarbageCollect(pkgDir);
    writeIndexFile(pkgDir, kept, deps.storage);
    traceBus.notifyVersionsChanged(slug, "deleted", versionId);
  });
}

/** Rewrites package-relative asset paths inside a Film so the native preview engine reads the version's files without touching live disk. */
function rewriteManifestForVersion(
  slug: string,
  versionId: string,
  film: Film,
  fileMap: ReadonlyMap<string, StoredVersionFile>,
): Film {
  const pkgPrefix = `videos/${slug}/`;
  const rewriteString = (value: string): string => {
    if (!value.startsWith(pkgPrefix)) return value;
    const rel = value.slice(pkgPrefix.length);
    const stored = fileMap.get(rel);
    if (!stored) return value;
    if (stored.storage === "blob" && stored.blobName) {
      return `videos/${slug}/${VERSIONS_DIR_NAME}/${BLOBS_DIR_NAME}/${stored.blobName}`;
    }
    return `videos/${slug}/${VERSIONS_DIR_NAME}/${versionId}/files/${rel}`;
  };
  const visit = (node: unknown): unknown => {
    if (typeof node === "string") return rewriteString(node);
    if (Array.isArray(node)) return node.map(visit);
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) out[k] = visit(v);
      return out;
    }
    return node;
  };
  return visit(film) as Film;
}

/**
 * Returns read-only Full film and Short manifests for an old version with asset paths rewritten
 * to the version's stored files/blobs so the native preview engine renders frames and audio
 * without modifying the live film folder.
 */
export function buildVersionPreview(slug: string, versionId: string, deps: VersionStoreDeps = {}): VersionPreviewPayload {
  const pkgDir = assertWritablePersonalFilm(slug);
  const versionDir = assertValidVersionId(pkgDir, versionId);
  const meta = readVersionMeta(versionDir);
  if (!meta) {
    throw new FilmVersionError(404, "not_found", `Saved version "${versionId}" was not found.`);
  }
  const manifests = readVersionManifests(versionDir);
  const fileMap = new Map(meta.files.map((entry) => [entry.rel, entry]));
  const previewFilm = rewriteManifestForVersion(slug, versionId, manifests.film, fileMap);
  const previewReel = manifests.reelFilm
    ? rewriteManifestForVersion(slug, versionId, manifests.reelFilm, fileMap)
    : null;

  const { versions } = toPublicVersions(pkgDir, [meta], deps.storage);
  return {
    version: versions[0],
    film: previewFilm,
    reelFilm: previewReel,
  };
}

/** Returns the JPEG thumbnail path on disk for a saved version, or null when not cached. */
export function versionThumbPath(slug: string, versionId: string, format: "long" | "reel" = "long"): string | null {
  const pkgDir = assertWritablePersonalFilm(slug);
  const versionDir = assertValidVersionId(pkgDir, versionId);
  const file = path.join(versionDir, format === "reel" ? THUMB_SHORT_FILE : THUMB_FILE);
  return fs.existsSync(file) ? file : null;
}

/** Stores a lazily rendered JPEG thumbnail inside a version folder. */
export function saveVersionThumb(slug: string, versionId: string, bytes: Buffer, format: "long" | "reel" = "long"): void {
  const pkgDir = assertWritablePersonalFilm(slug);
  const versionDir = assertValidVersionId(pkgDir, versionId);
  const meta = readVersionMeta(versionDir);
  if (!meta) return;
  const target = path.join(versionDir, format === "reel" ? THUMB_SHORT_FILE : THUMB_FILE);
  writeFileAtomic(target, bytes);
  const nextMeta: StoredVersionMeta = {
    ...meta,
    hasThumb: format === "long" ? true : meta.hasThumb,
    hasShortThumb: format === "reel" ? true : meta.hasShortThumb,
  };
  writeJsonAtomic(path.join(versionDir, META_FILE), nextMeta);
}

/**
 * Best-effort automatic checkpoint called by the Studio before big steps
 * (team rebuild/wish, new voice, pipeline remake). Never throws to break the caller.
 */
export function autoCheckpointFilm(slug: string, reason: string, deps: StorageDeps = {}): FilmVersion | null {
  try {
    if (!slug || !FILM_ID.test(slug)) return null;
    const personalDir = packageDir(slug);
    if (resolvePackageDir(slug) !== personalDir) return null;
    if (!hasFilm(slug)) return null;
    return withVersionsLock(personalDir, () =>
      saveVersionUnlocked(slug, personalDir, {
        name: reason,
        kind: "auto",
        reason,
        skipIfUnchanged: true,
        allowDuringBusy: true,
        storage: deps,
      }),
    );
  } catch (error) {
    if (!(error instanceof CorruptFilmError)) {
      console.warn(`[filmVersions] Could not save automatic checkpoint for "${slug}" (${reason}):`, error);
    }
    return null;
  }
}
