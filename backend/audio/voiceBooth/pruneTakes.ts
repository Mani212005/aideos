/**
 * File Description: Safely removes unused Voice Booth takes of one shape (Full film or Short) ONLY after a finished export of that shape succeeds.
 * Fail-closed on every ambiguity: removes only takes marked cleanableAfterExport: true, never touches the chosen take, lines in own-voice.json, takes needed by any saved version, takes recorded after the yes, active recordings/saves/polishes/attaches, other shapes, symlinks, or anything outside voice-booth/takes.
 * Inputs and outputs: film package folder, exported shape ("long" | "short"), optional activity/fs deps -> PruneTakesResult describing removed and kept takes or the safety refusal reason.
 * Used by: backend/server/routes/export.ts, backend/pipeline/renderStage.ts, and backend/audio/voiceBooth/pruneTakes.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { sha256File } from "../../sha256";
import { isAttachingTake } from "./attachTake";
import { sameBytes, voiceBoothTakesDir } from "./attachedTake";
import { TAKE_ID } from "./boothTypes";
import { isProcessingTake, isSavingTake } from "./cleanTake";

export interface PruneTakesDeps {
  filmId?: string;
  /** True while the owner is actively recording in the Voice Booth for this film. */
  isRecording?: (filmId: string) => boolean;
  /** True while a take is being saved for this film. */
  isSaving?: (filmId: string) => boolean;
  /** True while a take is being polished for this film. */
  isProcessing?: (filmId: string) => boolean;
  /** True while a take is being attached for this film. */
  isAttaching?: (filmId: string) => boolean;
  /** Directory removal hook (injectable to test crash-in-the-middle safety). */
  removeDir?: (takeDir: string) => void;
}

export interface PruneTakesResult {
  removed: string[];
  kept: string[];
  skippedReason?: string;
}

interface StoredTakeRecord {
  source?: unknown;
  createdAt?: unknown;
  cleanableAfterExport?: unknown;
  cleanedFrom?: unknown;
}

interface StoredVersionFileRef {
  rel?: unknown;
  storage?: unknown;
  sha256?: unknown;
}

interface StoredVersionMetaRef {
  files?: unknown;
}

// Strict JSON reader: returns { ok: false } on any read or parse error so callers fail closed.
function readJsonStrict<T>(filePath: string): { ok: true; value: T } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(filePath, "utf8")) as T };
  } catch {
    return { ok: false };
  }
}

// Verifies that `target` is a real (non-symlink) directory strictly inside `rootReal`.
function assertRealDirInside(rootReal: string, target: string): string | null {
  try {
    const lst = fs.lstatSync(target);
    if (lst.isSymbolicLink() || !lst.isDirectory()) return null;
    const real = fs.realpathSync(target);
    const prefix = rootReal.endsWith(path.sep) ? rootReal : `${rootReal}${path.sep}`;
    if (real !== rootReal && !real.startsWith(prefix)) return null;
    return real;
  } catch {
    return null;
  }
}

// Resolves a stored version file entry back to its file on disk (cloned under files/ or deduplicated under blobs/).
function storedVersionFilePath(versionsDir: string, versionId: string, entry: StoredVersionFileRef): string | null {
  if (typeof entry.rel !== "string" || !entry.rel) return null;
  if (entry.storage === "blob") {
    if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) return null;
    return path.join(versionsDir, "blobs", entry.sha256);
  }
  if (entry.storage === "clone") {
    const resolved = path.resolve(versionsDir, versionId, "files", entry.rel);
    const base = path.resolve(versionsDir, versionId, "files");
    if (!resolved.startsWith(`${base}${path.sep}`)) return null;
    return resolved;
  }
  return null;
}

// Collects every takeId and voiceover SHA-256 referenced by saved versions so restoring any version stays intact.
function collectSavedVersionProtections(
  pkgDir: string,
): { ok: true; takeIds: Set<string>; voiceShas: Set<string> } | { ok: false; reason: string } {
  const takeIds = new Set<string>();
  const voiceShas = new Set<string>();
  const versionsDir = path.join(pkgDir, "versions");
  if (!fs.existsSync(versionsDir)) return { ok: true, takeIds, voiceShas };

  // Never prune while a version restore journal is present.
  if (fs.existsSync(path.join(versionsDir, ".restore-journal.json"))) {
    return { ok: false, reason: "restore_in_progress" };
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(versionsDir, { withFileTypes: true });
  } catch {
    return { ok: false, reason: "unreadable_versions_dir" };
  }

  for (const entry of entries) {
    if (!entry.name.startsWith("v-")) continue;
    if (entry.isSymbolicLink() || !entry.isDirectory()) return { ok: false, reason: "unexpected_version_entry" };
    const metaPath = path.join(versionsDir, entry.name, "meta.json");
    const parsed = readJsonStrict<StoredVersionMetaRef>(metaPath);
    if (!parsed.ok || !Array.isArray(parsed.value?.files)) {
      return { ok: false, reason: `unreadable_version_meta:${entry.name}` };
    }
    for (const fileEntry of parsed.value.files as StoredVersionFileRef[]) {
      if (fileEntry.rel === "voiceover.wav" || fileEntry.rel === "reel/voiceover.wav") {
        if (typeof fileEntry.sha256 === "string" && /^[0-9a-f]{64}$/.test(fileEntry.sha256)) {
          voiceShas.add(fileEntry.sha256);
        } else {
          return { ok: false, reason: `unclear_version_voice_sha:${entry.name}` };
        }
      }
      if (fileEntry.rel === "voice-booth/own-voice.json") {
        const ownPath = storedVersionFilePath(versionsDir, entry.name, fileEntry);
        if (!ownPath || !fs.existsSync(ownPath)) {
          return { ok: false, reason: `missing_version_own_voice:${entry.name}` };
        }
        const ownParsed = readJsonStrict<{ lines?: Array<{ takeId?: unknown }> }>(ownPath);
        if (!ownParsed.ok || !Array.isArray(ownParsed.value?.lines)) {
          return { ok: false, reason: `unreadable_version_own_voice:${entry.name}` };
        }
        for (const line of ownParsed.value.lines) {
          if (typeof line.takeId === "string" && line.takeId) takeIds.add(line.takeId);
        }
      }
    }
  }
  return { ok: true, takeIds, voiceShas };
}

// Reads attach-log.jsonl strictly and returns the latest attach record for `shape`.
function readLatestAttachStrict(
  pkgDir: string,
  shape: "long" | "short",
): { ok: true; takeId: string; yesAtMs: number } | { ok: false; reason: string } {
  const logPath = path.join(pkgDir, "voice-booth", "attach-log.jsonl");
  if (!fs.existsSync(logPath)) return { ok: false, reason: "no_attach_log" };
  let raw: string;
  try {
    raw = fs.readFileSync(logPath, "utf8");
  } catch {
    return { ok: false, reason: "unreadable_attach_log" };
  }
  let latest: { takeId: string; yesAtMs: number } | null = null;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed: { takeId?: unknown; takeKind?: unknown; at?: unknown };
    try {
      parsed = JSON.parse(line) as { takeId?: unknown; takeKind?: unknown; at?: unknown };
    } catch {
      return { ok: false, reason: "corrupt_attach_log" };
    }
    if (parsed.takeKind !== shape) continue;
    if (typeof parsed.takeId !== "string" || !TAKE_ID.test(parsed.takeId)) {
      return { ok: false, reason: "invalid_attach_take_id" };
    }
    const ts = typeof parsed.at === "string" ? Date.parse(parsed.at) : Number.NaN;
    if (!Number.isFinite(ts)) return { ok: false, reason: "invalid_attach_timestamp" };
    latest = { takeId: parsed.takeId, yesAtMs: ts };
  }
  if (!latest) return { ok: false, reason: "no_chosen_take_for_shape" };
  return { ok: true, ...latest };
}

// Safely finds any takes whose master.wav matches either voiceover.wav or any saved version's voiceover SHA-256.
function matchingMasterTakes(takesDir: string, targetShas: Set<string>): { ok: true; ids: Set<string> } | { ok: false; reason: string } {
  const ids = new Set<string>();
  if (targetShas.size === 0) return { ok: true, ids };
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(takesDir, { withFileTypes: true });
  } catch {
    return { ok: false, reason: "unreadable_takes_dir" };
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    const master = path.join(takesDir, entry.name, "master.wav");
    if (!fs.existsSync(master)) continue;
    try {
      if (targetShas.has(sha256File(master))) ids.add(entry.name);
    } catch {
      return { ok: false, reason: `unreadable_master:${entry.name}` };
    }
  }
  return { ok: true, ids };
}

/**
 * Removes unused takes of `shape` that were recorded before the owner's yes and carry the `cleanableAfterExport` marker.
 * Never throws on normal refusal paths; returns `{ removed: [], kept, skippedReason }` whenever any safety check fails.
 */
export function pruneUnusedTakesAfterExport(
  pkgDir: string,
  shape: "long" | "short",
  deps: PruneTakesDeps = {},
): PruneTakesResult {
  const filmId = deps.filmId ?? path.basename(pkgDir);

  // 1. Never prune while any recording, save, polish, or attach is active for this film.
  if (
    deps.isRecording?.(filmId) ||
    (deps.isSaving ?? isSavingTake)(filmId) ||
    (deps.isProcessing ?? isProcessingTake)(filmId) ||
    (deps.isAttaching ?? isAttachingTake)(filmId)
  ) {
    return { removed: [], kept: [], skippedReason: "activity_in_progress" };
  }

  // 2. Verify package, voice-booth, and voice-booth/takes are real directories without symlinks.
  let pkgReal: string;
  try {
    const pkgStat = fs.lstatSync(pkgDir);
    if (pkgStat.isSymbolicLink() || !pkgStat.isDirectory()) {
      return { removed: [], kept: [], skippedReason: "invalid_pkg_dir" };
    }
    pkgReal = fs.realpathSync(pkgDir);
  } catch {
    return { removed: [], kept: [], skippedReason: "missing_pkg_dir" };
  }

  const boothDir = path.join(pkgDir, "voice-booth");
  const takesDir = voiceBoothTakesDir(pkgDir);
  if (!fs.existsSync(boothDir) || !fs.existsSync(takesDir)) {
    return { removed: [], kept: [], skippedReason: "no_takes_dir" };
  }
  if (!assertRealDirInside(pkgReal, boothDir)) {
    return { removed: [], kept: [], skippedReason: "symlink_booth_dir" };
  }
  const takesReal = assertRealDirInside(pkgReal, takesDir);
  if (!takesReal) {
    return { removed: [], kept: [], skippedReason: "symlink_takes_dir" };
  }

  // 3. Identify the chosen take and exact yes timestamp for this shape; abort if unclear.
  const attach = readLatestAttachStrict(pkgDir, shape);
  if (!attach.ok) return { removed: [], kept: [], skippedReason: attach.reason };
  const { takeId: chosenTakeId, yesAtMs } = attach;

  const chosenDir = path.join(takesDir, chosenTakeId);
  const chosenMaster = path.join(chosenDir, "master.wav");
  const chosenRaw = path.join(chosenDir, "raw.wav");
  if (!assertRealDirInside(takesReal, chosenDir) || !fs.existsSync(chosenMaster) || !fs.existsSync(chosenRaw)) {
    return { removed: [], kept: [], skippedReason: "chosen_take_incomplete" };
  }

  // 4. Read own-voice.json strictly (if present) and protect every takeId it references.
  const protectedIds = new Set<string>([chosenTakeId]);
  const ownVoicePath = path.join(boothDir, "own-voice.json");
  if (fs.existsSync(ownVoicePath)) {
    const parsedOwn = readJsonStrict<{ lines?: Array<{ takeId?: unknown }> }>(ownVoicePath);
    if (!parsedOwn.ok || !Array.isArray(parsedOwn.value?.lines)) {
      return { removed: [], kept: [], skippedReason: "unreadable_own_voice" };
    }
    for (const line of parsedOwn.value.lines) {
      if (typeof line.takeId === "string" && line.takeId) protectedIds.add(line.takeId);
    }
  }

  // 5. Verify the exported shape's narration actually matches the chosen take or own-voice lines.
  const shapeVoice = shape === "short" ? path.join(pkgDir, "reel", "voiceover.wav") : path.join(pkgDir, "voiceover.wav");
  if (!fs.existsSync(shapeVoice)) {
    return { removed: [], kept: [], skippedReason: "missing_shape_voiceover" };
  }
  let voiceMatchesChosen: boolean;
  try {
    voiceMatchesChosen = sameBytes(shapeVoice, chosenMaster) || (shape === "long" && protectedIds.has(chosenTakeId) && fs.existsSync(ownVoicePath));
  } catch {
    return { removed: [], kept: [], skippedReason: "unreadable_shape_voiceover" };
  }
  if (!voiceMatchesChosen) {
    return { removed: [], kept: [], skippedReason: "shape_voiceover_mismatch" };
  }

  // 6. Protect every take needed by any saved version (via own-voice.json or voiceover SHA-256).
  const versionProtections = collectSavedVersionProtections(pkgDir);
  if (!versionProtections.ok) {
    return { removed: [], kept: [], skippedReason: versionProtections.reason };
  }
  for (const id of versionProtections.takeIds) protectedIds.add(id);

  // Also protect whichever take's master.wav matches either live voiceover.wav or any saved version's voiceover.
  const voiceShas = new Set<string>(versionProtections.voiceShas);
  for (const liveVoice of [path.join(pkgDir, "voiceover.wav"), path.join(pkgDir, "reel", "voiceover.wav")]) {
    if (!fs.existsSync(liveVoice)) continue;
    try {
      voiceShas.add(sha256File(liveVoice));
    } catch {
      return { removed: [], kept: [], skippedReason: "unreadable_live_voiceover" };
    }
  }
  const byMaster = matchingMasterTakes(takesDir, voiceShas);
  if (!byMaster.ok) return { removed: [], kept: [], skippedReason: byMaster.reason };
  for (const id of byMaster.ids) protectedIds.add(id);

  // 7. Inspect all candidate take directories of this shape before deleting anything (fail-closed on any unreadable take.json).
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(takesDir, { withFileTypes: true });
  } catch {
    return { removed: [], kept: [], skippedReason: "unreadable_takes_dir" };
  }

  const shapePrefix = `${shape}-`;
  const parsedByTake = new Map<string, StoredTakeRecord>();
  const eligible: Array<{ id: string; dir: string }> = [];
  const kept: string[] = [];

  for (const entry of entries) {
    const id = entry.name;
    const entryPath = path.join(takesDir, id);
    if (!id.startsWith(shapePrefix) || !TAKE_ID.test(id)) {
      kept.push(id);
      continue;
    }
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      kept.push(id);
      continue;
    }
    if (!assertRealDirInside(takesReal, entryPath) || path.dirname(entryPath) !== takesDir) {
      kept.push(id);
      continue;
    }
    const meta = readJsonStrict<StoredTakeRecord>(path.join(entryPath, "take.json"));
    if (!meta.ok || !meta.value || typeof meta.value !== "object") {
      return { removed: [], kept: [], skippedReason: `unreadable_take_json:${id}` };
    }
    parsedByTake.set(id, meta.value);
  }

  // Protect cleanedFrom parents of any protected take as well.
  for (const id of [...protectedIds]) {
    const meta = parsedByTake.get(id);
    if (typeof meta?.cleanedFrom === "string" && meta.cleanedFrom) {
      protectedIds.add(meta.cleanedFrom);
    }
  }

  for (const [id, meta] of parsedByTake) {
    const entryPath = path.join(takesDir, id);
    if (protectedIds.has(id)) {
      kept.push(id);
      continue;
    }
    // Only takes explicitly marked by this version may ever be removed.
    if (meta.cleanableAfterExport !== true) {
      kept.push(id);
      continue;
    }
    if (meta.source !== "recording") {
      kept.push(id);
      continue;
    }
    const createdMs = typeof meta.createdAt === "string" ? Date.parse(meta.createdAt) : Number.NaN;
    if (!Number.isFinite(createdMs)) {
      return { removed: [], kept: [], skippedReason: `invalid_created_at:${id}` };
    }
    // Never remove a take recorded at or after the owner's yes.
    if (createdMs >= yesAtMs) {
      kept.push(id);
      continue;
    }
    eligible.push({ id, dir: entryPath });
  }

  // 8. Remove eligible take folders one by one. Film files and chosen take are never touched.
  const removeDir = deps.removeDir ?? ((dir: string) => fs.rmSync(dir, { recursive: true, force: false }));
  const removed: string[] = [];
  for (const { id, dir } of eligible) {
    removeDir(dir);
    removed.push(id);
  }

  return { removed, kept };
}
