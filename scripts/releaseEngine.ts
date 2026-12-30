/**
 * File Description: Verifies and installs the native renderer and encoder binaries (aideos-render and aideos-encode) for local releases and stable clone setup.
 * Inputs and outputs: an engine directory (with optional SHA256SUMS from mac-engine.yml) and a target checkout -> verified binary paths/hashes and atomic installation into native/target/release/.
 * Used by: scripts/release.ts, scripts/releaseGateInputs.ts and scripts/release_channel.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSyncBounded } from "../backend/proc";
import { hashFile } from "./releaseGates";

/** The native binaries a checkout needs for preview, export and audio mixing. */
export const ENGINE_BINARIES = ["aideos-render", "aideos-encode"] as const;

/** File recording the exact 40-hex Git commit SHA the engine artifact was built from. */
export const ENGINE_COMMIT_FILE = "COMMIT";

const SHA256_LINE = /^([0-9a-f]{64})\s+\*?(.+)$/i;
const COMMIT_SHA = /^[0-9a-f]{40}$/i;

const ENGINE_BUILD_HINT =
  "Build both with `cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render -p aideos-encode` " +
  "(and record `git rev-parse HEAD > native/target/release/COMMIT`), " +
  "or download the `mac-engine-arm64` artifact from `gh workflow run mac-engine.yml` for the exact release commit and pass `--engine-dir <dir>`.";

/** Verified paths, commit provenance and content hashes of the native renderer and encoder. */
export interface VerifiedEngine {
  dir: string;
  renderBin: string;
  encodeBin: string;
  commit: string | null;
  hashes: {
    render: string;
    encode: string;
  };
}

/** Default folder where Cargo places the release native binaries in a checkout. */
export function defaultEngineDir(root: string): string {
  return path.join(root, "native", "target", "release");
}

/** Parses a `shasum -a 256` / `sha256sum` file into a filename -> lowercase sha256 map. */
function parseSha256Sums(text: string, file: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = SHA256_LINE.exec(line);
    if (!match) throw new Error(`Malformed checksum line in ${file}: ${line}`);
    const name = match[2].trim().replace(/^\.\//, "");
    sums.set(name, match[1].toLowerCase());
  }
  return sums;
}

/** Checks that a single native binary is an executable regular file (never a symlink) and runs `--help` cleanly. */
function verifyBinary(file: string, name: string): string {
  if (!fs.existsSync(file)) {
    throw new Error(`Missing native engine binary ${name} at ${file}. ${ENGINE_BUILD_HINT}`);
  }
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Native engine binary ${file} must be a regular file, not a symlink.`);
  }
  try {
    fs.accessSync(file, fs.constants.X_OK);
  } catch {
    throw new Error(`Native engine binary ${file} is not executable (run chmod +x ${file}).`);
  }
  const check = spawnSyncBounded(file, ["--help"], { stdio: "ignore", timeout: 10_000 });
  if (check.error || check.status !== 0) {
    const reason = check.error ? check.error.message : `exited ${check.status ?? "null"}`;
    throw new Error(`Native engine binary ${file} failed its self-check (--help ${reason}). ${ENGINE_BUILD_HINT}`);
  }
  return hashFile(file);
}

/** Verifies both native binaries in `dir`, checking COMMIT against expectedCommit and SHA256SUMS when present. */
export function verifyEngineDir(dir: string, options: { expectedCommit?: string } = {}): VerifiedEngine {
  const resolved = path.resolve(dir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Native engine directory not found: ${resolved}. ${ENGINE_BUILD_HINT}`);
  }
  const renderBin = path.join(resolved, ENGINE_BINARIES[0]);
  const encodeBin = path.join(resolved, ENGINE_BINARIES[1]);
  const renderHash = verifyBinary(renderBin, ENGINE_BINARIES[0]);
  const encodeHash = verifyBinary(encodeBin, ENGINE_BINARIES[1]);

  const commitFile = path.join(resolved, ENGINE_COMMIT_FILE);
  let commit: string | null = null;
  let commitHash: string | null = null;
  if (fs.existsSync(commitFile)) {
    const stat = fs.lstatSync(commitFile);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Native engine ${ENGINE_COMMIT_FILE} file ${commitFile} must be a regular file, not a symlink.`);
    }
    const rawCommit = fs.readFileSync(commitFile, "utf8").trim().toLowerCase();
    if (!COMMIT_SHA.test(rawCommit)) {
      throw new Error(`Malformed commit SHA in ${commitFile}: expected 40 hex characters.`);
    }
    commit = rawCommit;
    commitHash = hashFile(commitFile);
  }
  if (options.expectedCommit) {
    const wanted = options.expectedCommit.trim().toLowerCase();
    if (!commit) {
      throw new Error(`Native engine directory ${resolved} is missing ${ENGINE_COMMIT_FILE}; cannot verify it was built from ${wanted}. ${ENGINE_BUILD_HINT}`);
    }
    if (commit !== wanted) {
      throw new Error(`Native engine artifact in ${resolved} was built from ${commit}, not release commit ${wanted}. Rebuild or re-run mac-engine.yml on ${wanted}.`);
    }
  }

  const sumsFile = path.join(resolved, "SHA256SUMS");
  if (fs.existsSync(sumsFile)) {
    const sums = parseSha256Sums(fs.readFileSync(sumsFile, "utf8"), sumsFile);
    const expected: Record<string, string> = {
      [ENGINE_BINARIES[0]]: renderHash,
      [ENGINE_BINARIES[1]]: encodeHash,
      ...(commitHash ? { [ENGINE_COMMIT_FILE]: commitHash } : {}),
    };
    for (const [name, actualHash] of Object.entries(expected)) {
      const recorded = sums.get(name);
      if (!recorded) throw new Error(`${sumsFile} does not list ${name}.`);
      if (recorded !== actualHash) {
        throw new Error(`Checksum mismatch for ${name} in ${sumsFile}: expected ${recorded}, got ${actualHash}.`);
      }
    }
  }

  return {
    dir: resolved,
    renderBin,
    encodeBin,
    commit,
    hashes: { render: renderHash, encode: encodeHash },
  };
}

interface LockEntry {
  version?: string;
  integrity?: string;
  optional?: boolean;
}

/** True when one workspace's installed `node_modules/.package-lock.json` matches every required dependency in `package.json` and `package-lock.json`. */
function workspaceDepsMatchLockfile(dir: string): boolean {
  const pkgFile = path.join(dir, "package.json");
  const lockFile = path.join(dir, "package-lock.json");
  const installedFile = path.join(dir, "node_modules", ".package-lock.json");
  if (!fs.existsSync(pkgFile) || !fs.existsSync(lockFile) || !fs.existsSync(installedFile)) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const lock = (JSON.parse(fs.readFileSync(lockFile, "utf8")) as { packages?: Record<string, LockEntry> }).packages ?? {};
    const inst = (JSON.parse(fs.readFileSync(installedFile, "utf8")) as { packages?: Record<string, LockEntry> }).packages ?? {};
    for (const [key, entry] of Object.entries(inst)) {
      if (!key) continue;
      const expected = lock[key];
      if (!expected || expected.version !== entry.version || expected.integrity !== entry.integrity) return false;
    }
    for (const [key, entry] of Object.entries(lock)) {
      if (!key || entry.optional) continue;
      const actual = inst[key];
      if (!actual || actual.version !== entry.version || actual.integrity !== entry.integrity) return false;
    }
    const direct = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
    for (const dep of direct) {
      const key = `node_modules/${dep}`;
      const expected = lock[key];
      const actual = inst[key];
      if (!expected || !actual || actual.version !== expected.version || actual.integrity !== expected.integrity) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** True when both root and editor `node_modules` already match their lockfiles so promotion can skip a full `npm ci`. */
export function stableDepsMatchLockfiles(root: string): boolean {
  return workspaceDepsMatchLockfile(root) && workspaceDepsMatchLockfile(path.join(root, "editor"));
}

/** Atomically installs the verified native binaries (and COMMIT provenance file when present) into `<targetRoot>/native/target/release/`, refusing symlinks. */
export function installEngineBinaries(verified: VerifiedEngine, targetRoot: string): void {
  const parts = ["native", path.join("native", "target"), path.join("native", "target", "release")];
  for (const rel of parts) {
    const full = path.join(targetRoot, rel);
    if (fs.existsSync(full) && fs.lstatSync(full).isSymbolicLink()) {
      throw new Error(`Stable ${rel} must not be shared through a symlink.`);
    }
  }
  const targetDir = defaultEngineDir(targetRoot);
  fs.mkdirSync(targetDir, { recursive: true });
  if (fs.realpathSync(targetDir) === fs.realpathSync(verified.dir)) return;

  const commitFile = path.join(verified.dir, ENGINE_COMMIT_FILE);
  const copies: Array<[string, string, string, number]> = [
    [ENGINE_BINARIES[0], verified.renderBin, verified.hashes.render, 0o755],
    [ENGINE_BINARIES[1], verified.encodeBin, verified.hashes.encode, 0o755],
    ...(verified.commit && fs.existsSync(commitFile) ? [[ENGINE_COMMIT_FILE, commitFile, hashFile(commitFile), 0o644] as [string, string, string, number]] : []),
  ];
  for (const [name, source, expectedHash, mode] of copies) {
    const dest = path.join(targetDir, name);
    if (fs.existsSync(dest) && fs.lstatSync(dest).isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlinked native file: ${dest}`);
    }
    const temp = path.join(targetDir, `.${name}.tmp-${process.pid}`);
    try {
      fs.copyFileSync(source, temp);
      fs.chmodSync(temp, mode);
      fs.renameSync(temp, dest);
    } catch (error) {
      try { fs.rmSync(temp, { force: true }); } catch { /* best-effort cleanup */ }
      throw error;
    }
    const actual = hashFile(dest);
    if (actual !== expectedHash) {
      throw new Error(`Installed native file ${dest} failed verification after copy.`);
    }
  }
}
