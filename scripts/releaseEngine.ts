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

const SHA256_LINE = /^([0-9a-f]{64})\s+\*?(.+)$/i;

const ENGINE_BUILD_HINT =
  "Build both with `cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render -p aideos-encode`, " +
  "or download the `mac-engine-arm64` artifact from `gh workflow run mac-engine.yml` and pass `--engine-dir <dir>`.";

/** Verified paths and content hashes of the native renderer and encoder. */
export interface VerifiedEngine {
  dir: string;
  renderBin: string;
  encodeBin: string;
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

/** Verifies both native binaries in `dir`, checking SHA256SUMS when present. */
export function verifyEngineDir(dir: string): VerifiedEngine {
  const resolved = path.resolve(dir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Native engine directory not found: ${resolved}. ${ENGINE_BUILD_HINT}`);
  }
  const renderBin = path.join(resolved, ENGINE_BINARIES[0]);
  const encodeBin = path.join(resolved, ENGINE_BINARIES[1]);
  const renderHash = verifyBinary(renderBin, ENGINE_BINARIES[0]);
  const encodeHash = verifyBinary(encodeBin, ENGINE_BINARIES[1]);

  const sumsFile = path.join(resolved, "SHA256SUMS");
  if (fs.existsSync(sumsFile)) {
    const sums = parseSha256Sums(fs.readFileSync(sumsFile, "utf8"), sumsFile);
    const expected: Record<string, string> = {
      [ENGINE_BINARIES[0]]: renderHash,
      [ENGINE_BINARIES[1]]: encodeHash,
    };
    for (const name of ENGINE_BINARIES) {
      const recorded = sums.get(name);
      if (!recorded) throw new Error(`${sumsFile} does not list ${name}.`);
      if (recorded !== expected[name]) {
        throw new Error(`Checksum mismatch for ${name} in ${sumsFile}: expected ${recorded}, got ${expected[name]}.`);
      }
    }
  }

  return {
    dir: resolved,
    renderBin,
    encodeBin,
    hashes: { render: renderHash, encode: encodeHash },
  };
}

/** Atomically installs the verified native binaries into `<targetRoot>/native/target/release/`, refusing symlinks. */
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

  const copies: Array<[string, string, string]> = [
    [ENGINE_BINARIES[0], verified.renderBin, verified.hashes.render],
    [ENGINE_BINARIES[1], verified.encodeBin, verified.hashes.encode],
  ];
  for (const [name, source, expectedHash] of copies) {
    const dest = path.join(targetDir, name);
    if (fs.existsSync(dest) && fs.lstatSync(dest).isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlinked native binary: ${dest}`);
    }
    const temp = path.join(targetDir, `.${name}.tmp-${process.pid}`);
    try {
      fs.copyFileSync(source, temp);
      fs.chmodSync(temp, 0o755);
      fs.renameSync(temp, dest);
    } catch (error) {
      try { fs.rmSync(temp, { force: true }); } catch { /* best-effort cleanup */ }
      throw error;
    }
    const actual = hashFile(dest);
    if (actual !== expectedHash) {
      throw new Error(`Installed native binary ${dest} failed verification after copy.`);
    }
  }
}
