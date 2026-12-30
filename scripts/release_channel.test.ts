/**
 * File Description: Integration tests for release channel derivation, stable launcher pinning, release setup, and film copying.
 * Inputs and outputs: isolated git repositories -> channel derivations, CLI outputs, and filesystem states.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { releaseChannel, releaseVersionProblem } from "../backend/releaseChannel";
import { END_CARD_HANDLE_ENV, endCardHandleForDir } from "../backend/channels/handle";
import { initChannelProfile, listChannelProfiles } from "../backend/channels/store";
import { environment } from "../backend/env";
import { AI_FORBIDDEN_ENV } from "../backend/noAiGuard";
import { reelSourceFingerprintForDir } from "../backend/reelCut/keptLook";
import { reelForRender } from "../backend/reelCut/store";
import { emitRenderIr } from "../backend/renderIr/emit";
import { fakeMeasurer, nativeSceneFilm, NATIVE_SVG_SOURCES } from "../backend/testSupport/nativeSceneFilm";
import { generationCaller, screenplayCaller } from "../backend/aideosConfig";
import { dispatchTask } from "../backend/agentBridge/dispatcher";
import { designFilm, planFilmLook } from "../backend/designSpec/designer";
import { judgeBuiltDesign } from "../backend/lookPlan/contract";
import { deliverReel } from "../backend/reelCut/writer";
import { defaultEngineDir, ENGINE_BINARIES, ENGINE_COMMIT_FILE, installEngineBinaries, stableDepsMatchLockfiles, verifyEngineDir } from "./releaseEngine";
import { hashFile, hashTree } from "./releaseGates";
import { isolateAcceptanceEnv, preflightAcceptancePackage, SOURCE_EXCLUDED } from "./releaseGateInputs";
import { fetchGitHubMacEngine, parseGitHubRepo, verifyGitHubCiGreen, type GhRunner } from "./releaseGithub";

const ROOT = path.resolve(__dirname, "..");

/** Runs a Git command inside a repository with an isolated environment and explicit test committer identity. */
function runGit(repo: string, args: string[]): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  env.GIT_AUTHOR_NAME = "Test User";
  env.GIT_AUTHOR_EMAIL = "test@example.com";
  env.GIT_COMMITTER_NAME = "Test User";
  env.GIT_COMMITTER_EMAIL = "test@example.com";
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Creates a temporary disposable directory and cleans it up after test execution. */
function withTempDir(fn: (dir: string) => void): void {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aideos-release-test-")));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Initializes a minimal Git repository with an initial commit. */
function initGitRepo(dir: string, branch = "main"): void {
  fs.mkdirSync(dir, { recursive: true });
  runGit(dir, ["init", "--initial-branch", branch]);
  runGit(dir, ["config", "user.name", "Test User"]);
  runGit(dir, ["config", "user.email", "test@example.com"]);
  runGit(dir, ["config", "receive.shallowUpdate", "true"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# Test Repo\n");
  runGit(dir, ["add", "README.md"]);
  runGit(dir, ["commit", "-m", "initial commit"]);
}

/** Sets up a mock Aideos project tree with launcher links and scripts. */
function makeAideosProject(dir: string, branch = "main"): void {
  initGitRepo(dir, branch);
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  fs.mkdirSync(path.join(dir, "editor"), { recursive: true });
  fs.mkdirSync(path.join(dir, "videos"), { recursive: true });
  fs.mkdirSync(path.join(dir, "backend"), { recursive: true });
  fs.writeFileSync(path.join(dir, "backend/cli.ts"), "");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "mock-aideos" }));
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
  fs.symlinkSync(path.join(ROOT, "scripts"), path.join(dir, "scripts"));
  for (const name of ["aideos", "aideos-dev", "aideos-stable"]) {
    fs.copyFileSync(path.join(ROOT, "bin", name), path.join(dir, "bin", name));
    fs.chmodSync(path.join(dir, "bin", name), 0o755);
  }
}

test("releaseChannel derives dev channel with ahead count and uncommitted changes", () => {
  withTempDir((tmp) => {
    initGitRepo(tmp, "main");
    const initial = releaseChannel(tmp);
    assert.equal(initial.channel, "dev");
    assert.equal(initial.label, "DEV");
    assert.equal(initial.port, 3001);
    assert.equal(initial.dirty, false);
    assert.equal(initial.ahead, null);
    assert.match(initial.description, /^AIDEOS DEV main@[0-9a-f]{7}$/);

    runGit(tmp, ["branch", "stable"]);
    const atStable = releaseChannel(tmp);
    assert.equal(atStable.ahead, 0);
    assert.doesNotMatch(atStable.description, /commits ahead of stable/);

    fs.writeFileSync(path.join(tmp, "commit2.txt"), "c2\n");
    runGit(tmp, ["add", "commit2.txt"]);
    runGit(tmp, ["commit", "-m", "second commit"]);
    const ahead = releaseChannel(tmp);
    assert.equal(ahead.ahead, 1);
    assert.match(ahead.description, /\(1 commits ahead of stable\)$/);

    fs.writeFileSync(path.join(tmp, "dirty.txt"), "dirty\n");
    const dirty = releaseChannel(tmp);
    assert.equal(dirty.dirty, true);
    assert.match(dirty.description, /\+ UNCOMMITTED CHANGES \(1 commits ahead of stable\)$/);
  });
});

test("releaseChannel derives stable channel only for clean tagged stable branch", () => {
  withTempDir((tmp) => {
    initGitRepo(tmp, "stable");
    const untagged = releaseChannel(tmp);
    assert.equal(untagged.channel, "dev");

    runGit(tmp, ["tag", "-a", "v1.0.0", "-m", "release 1.0.0"]);
    const tagged = releaseChannel(tmp);
    assert.equal(tagged.channel, "stable");
    assert.equal(tagged.label, "STABLE v1.0.0");
    assert.equal(tagged.tag, "v1.0.0");
    assert.equal(tagged.port, 3001);
    assert.match(tagged.description, /^AIDEOS STABLE v1\.0\.0 \(commit [0-9a-f]{7}\)$/);

    fs.writeFileSync(path.join(tmp, "dirty.txt"), "dirty\n");
    const dirtyStable = releaseChannel(tmp);
    assert.equal(dirtyStable.channel, "dev");
    assert.equal(dirtyStable.port, 3001);
  });
});

test("releaseChannel shows a v0.5.0 pre-release tag as STABLE through the channel script", () => {
  withTempDir((tmp) => {
    initGitRepo(tmp, "stable");
    runGit(tmp, ["tag", "-a", "v0.5.0", "-m", "release 0.5.0"]);
    const tagged = releaseChannel(tmp);
    assert.equal(tagged.channel, "stable");
    assert.equal(tagged.label, "STABLE v0.5.0");
    assert.equal(tagged.tag, "v0.5.0");
    assert.match(tagged.description, /^AIDEOS STABLE v0\.5\.0 \(commit [0-9a-f]{7}\)$/);

    const version = spawnSync(
      path.join(ROOT, "node_modules/.bin/tsx"),
      [path.join(ROOT, "scripts/channel.ts"), tmp, "version"],
      { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } }
    );
    assert.equal(version.status, 0);
    assert.match(version.stdout.trim(), /^AIDEOS STABLE v0\.5\.0 \(commit [0-9a-f]{7}\)$/);
  });
});

test("releaseVersionProblem accepts 0.5.0 or 1.0.0 as first release and next patch, minor or major after", () => {
  assert.equal(releaseVersionProblem("0.5.0", ""), "");
  assert.equal(releaseVersionProblem("1.0.0", ""), "");
  assert.match(releaseVersionProblem("1.2.0", ""), /First release must be any 0\.x\.y pre-release or 1\.0\.0/);
  assert.match(releaseVersionProblem("2.0.0", ""), /First release must be/);

  assert.equal(releaseVersionProblem("0.5.1", "v0.5.0"), "");
  assert.equal(releaseVersionProblem("0.6.0", "v0.5.0"), "");
  assert.equal(releaseVersionProblem("1.0.0", "v0.5.0"), "");
  assert.equal(releaseVersionProblem("1.0.0", "v0.5.3"), "");
  assert.match(releaseVersionProblem("0.7.0", "v0.5.0"), /Next release must be one of 0\.5\.1, 0\.6\.0, 1\.0\.0; latest tag is v0\.5\.0\./);
  assert.match(releaseVersionProblem("0.5.2", "v0.5.0"), /Next release must be one of/);
  assert.match(releaseVersionProblem("1.0.1", "v0.5.0"), /Next release must be one of/);
});

test("scripts/channel.ts outputs stderr banner and stdout port or requested field", () => {
  withTempDir((tmp) => {
    initGitRepo(tmp, "main");
    const channelScript = path.join(ROOT, "scripts/channel.ts");

    const defaultRun = spawnSync(
      path.join(ROOT, "node_modules/.bin/tsx"),
      [channelScript, tmp],
      { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } }
    );
    assert.equal(defaultRun.status, 0);
    assert.match(defaultRun.stderr, /^AIDEOS DEV main@[0-9a-f]{7}\n$/);
    assert.equal(defaultRun.stdout, "3001");

    const whichRun = spawnSync(
      path.join(ROOT, "node_modules/.bin/tsx"),
      [channelScript, tmp, "which"],
      { encoding: "utf8" }
    );
    assert.equal(whichRun.status, 0);
    assert.equal(whichRun.stdout.trim(), `DEV: ${tmp}`);
  });
});

test("bin/aideos version and which subcommands print channel and location", () => {
  const versionRun = spawnSync("bash", [path.join(ROOT, "bin/aideos"), "version"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" }
  });
  assert.equal(versionRun.status, 0);
  assert.match(versionRun.stdout, /^AIDEOS DEV/);

  const whichRun = spawnSync("bash", [path.join(ROOT, "bin/aideos"), "which"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" }
  });
  assert.equal(whichRun.status, 0);
  assert.match(whichRun.stdout, /^DEV: \//);
});

test("bin/aideos-dev and bin/aideos-stable enforce checkout pinning and reject crossover", () => {
  withTempDir((tmp) => {
    const devDir = path.join(tmp, "dev");
    const stableDir = path.join(tmp, "stable");
    makeAideosProject(devDir, "main");
    makeAideosProject(stableDir, "stable");
    runGit(devDir, ["config", "--local", "aideos.stablePath", stableDir]);

    const devLauncher = path.join(devDir, "bin/aideos-dev");
    const linkDev = path.join(tmp, "aideos-dev");
    fs.symlinkSync(devLauncher, linkDev);

    const checkDevWhich = spawnSync("bash", [linkDev, "which"], {
      cwd: stableDir,
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" }
    });
    assert.equal(checkDevWhich.status, 0, checkDevWhich.stderr);
    assert.ok(checkDevWhich.stdout.includes(devDir));

    const crossover = spawnSync("bash", [linkDev, "which"], {
      cwd: devDir,
      encoding: "utf8",
      env: { ...process.env, AIDEOS_VIDEOS_DIR: path.join(stableDir, "videos") }
    });
    assert.equal(crossover.status, 1);
    assert.match(crossover.stderr, /aideos-dev refuses AIDEOS_VIDEOS_DIR inside the stable checkout/);
  });
});

test("scripts/release.ts copy-film validates paths, slug, and preserves integrity", () => {
  withTempDir((tmp) => {
    const stableClone = path.join(tmp, "stable-clone");
    runGit(tmp, ["clone", "--no-hardlinks", ROOT, stableClone]);
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(stableClone, "node_modules"));

    const devVideos = path.join(tmp, "dev-videos");
    const stableVideos = path.join(stableClone, "videos");
    fs.mkdirSync(devVideos, { recursive: true });

    runGit(stableClone, ["config", "--local", "aideos.sourceVideos", devVideos]);
    runGit(stableClone, ["config", "--local", "aideos.updatingPath", ROOT]);

    const filmSlug = "test-explainer";
    const sourceFilmDir = path.join(devVideos, filmSlug);
    fs.mkdirSync(sourceFilmDir, { recursive: true });
    fs.writeFileSync(path.join(sourceFilmDir, "film.json"), JSON.stringify({ id: filmSlug }));
    fs.writeFileSync(path.join(sourceFilmDir, "script.md"), "Spoken script content");

    const stableLauncher = path.join(stableClone, "bin/aideos-stable");

    const badSlug = spawnSync("bash", [stableLauncher, "copy-film", "Bad_Slug"], {
      cwd: stableClone,
      encoding: "utf8"
    });
    assert.equal(badSlug.status, 1);
    assert.match(badSlug.stderr, /Film slug must contain lowercase letters, digits and single hyphens/);

    const dryRun = spawnSync("bash", [stableLauncher, "copy-film", filmSlug, "--dry-run"], {
      cwd: stableClone,
      encoding: "utf8"
    });
    assert.equal(dryRun.status, 0, dryRun.stderr);
    assert.match(dryRun.stdout, /DRY RUN - would copy/);
    assert.equal(fs.existsSync(path.join(stableVideos, filmSlug)), false);

    const copyRun = spawnSync("bash", [stableLauncher, "copy-film", filmSlug], {
      cwd: stableClone,
      encoding: "utf8"
    });
    assert.equal(copyRun.status, 0, copyRun.stderr);
    assert.equal(fs.existsSync(path.join(stableVideos, filmSlug, "film.json")), true);
    assert.equal(
      fs.readFileSync(path.join(stableVideos, filmSlug, "script.md"), "utf8"),
      "Spoken script content"
    );

    const duplicateRun = spawnSync("bash", [stableLauncher, "copy-film", filmSlug], {
      cwd: stableClone,
      encoding: "utf8"
    });
    assert.equal(duplicateRun.status, 1);
    assert.match(duplicateRun.stderr, /already exists; use --overwrite/);

    const overwriteRun = spawnSync("bash", [stableLauncher, "copy-film", filmSlug, "--overwrite"], {
      cwd: stableClone,
      encoding: "utf8"
    });
    assert.equal(overwriteRun.status, 0, overwriteRun.stderr);

    const symlinkFilmSlug = "symlink-film";
    const symlinkFilmDir = path.join(devVideos, symlinkFilmSlug);
    fs.mkdirSync(symlinkFilmDir, { recursive: true });
    fs.writeFileSync(path.join(symlinkFilmDir, "film.json"), JSON.stringify({ id: symlinkFilmSlug }));
    fs.symlinkSync(path.join(sourceFilmDir, "script.md"), path.join(symlinkFilmDir, "script.md"));

    const symlinkRun = spawnSync("bash", [stableLauncher, "copy-film", symlinkFilmSlug], {
      cwd: stableClone,
      encoding: "utf8"
    });
    assert.equal(symlinkRun.status, 1);
    assert.match(symlinkRun.stderr, /Symlinks are not self-contained/);
  });
});

function setupUpdatingClone(tmp: string, originDir: string) {
  const updatingDir = path.join(tmp, "updating");
  runGit(tmp, ["clone", "--no-hardlinks", "--no-tags", ROOT, updatingDir]);
  runGit(updatingDir, ["remote", "set-url", "origin", originDir]);
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(updatingDir, "node_modules"));
  return {
    updatingDir,
    releaseScript: path.join(updatingDir, "scripts/release.ts"),
    targetStable: path.join(tmp, "aideos-stable"),
    targetBin: path.join(tmp, "bin"),
  };
}

test("scripts/release.ts setup prints plan and checks origin prerequisites", () => {
  withTempDir((tmp) => {
    const originDir = path.join(tmp, "origin");
    initGitRepo(originDir, "main");
    runGit(originDir, ["config", "receive.denyCurrentBranch", "ignore"]);

    const { updatingDir, releaseScript, targetStable, targetBin } = setupUpdatingClone(tmp, originDir);

    const planRun = spawnSync(
      path.join(ROOT, "node_modules/.bin/tsx"),
      [releaseScript, "setup", "--path", targetStable, "--bin-dir", targetBin, "--dry-run"],
      { cwd: updatingDir, encoding: "utf8" }
    );
    assert.equal(planRun.status, 0, planRun.stderr);
    assert.match(planRun.stdout, /Setup plan:/);
    assert.match(planRun.stdout, /aideos-stable/);
    assert.match(planRun.stdout, /aideos-dev/);

    const applyWithoutRelease = spawnSync(
      path.join(ROOT, "node_modules/.bin/tsx"),
      [releaseScript, "setup", "--path", targetStable, "--bin-dir", targetBin, "--apply"],
      { cwd: updatingDir, encoding: "utf8" }
    );
    assert.equal(applyWithoutRelease.status, 1);
    assert.match(applyWithoutRelease.stderr, /Publish the first annotated release and stable branch before setup/);
  });
});

test("scripts/release.ts setup requires an interactive terminal when origin prerequisites pass", () => {
  withTempDir((tmp) => {
    const originDir = path.join(tmp, "origin");
    initGitRepo(originDir, "main");
    runGit(originDir, ["branch", "stable"]);
    runGit(originDir, ["tag", "-a", "v1.0.0", "-m", "release 1.0.0"]);
    runGit(originDir, ["config", "receive.denyCurrentBranch", "ignore"]);

    const { updatingDir, releaseScript, targetStable, targetBin } = setupUpdatingClone(tmp, originDir);

    const applyWithRelease = spawnSync(
      path.join(ROOT, "node_modules/.bin/tsx"),
      [releaseScript, "setup", "--path", targetStable, "--bin-dir", targetBin, "--apply"],
      { cwd: updatingDir, encoding: "utf8" }
    );
    assert.equal(applyWithRelease.status, 1);
    assert.match(applyWithRelease.stderr, /Approval requires an interactive terminal; piped approval is refused/);
  });
});

test("scripts/release.ts release enforces ancestry between stable and main", () => {
  withTempDir((tmp) => {
    const candidate = path.join(tmp, "candidate");
    runGit(tmp, ["clone", "--no-hardlinks", ROOT, candidate]);
    runGit(candidate, ["config", "user.name", "Test User"]);
    runGit(candidate, ["config", "user.email", "test@example.com"]);
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(candidate, "node_modules"));

    const bareOrigin = path.join(tmp, "origin.git");
    runGit(tmp, ["init", "--bare", bareOrigin]);
    runGit(bareOrigin, ["config", "receive.shallowUpdate", "true"]);
    runGit(candidate, ["remote", "set-url", "origin", bareOrigin]);

    runGit(candidate, ["checkout", "-B", "main"]);
    runGit(candidate, ["push", "origin", "main"]);

    runGit(candidate, ["checkout", "-B", "stable"]);
    fs.writeFileSync(path.join(candidate, "stable_exclusive.txt"), "exclusive\n");
    runGit(candidate, ["add", "stable_exclusive.txt"]);
    runGit(candidate, ["commit", "-m", "commit exclusive to stable"]);

    runGit(candidate, ["checkout", "main"]);

    const releaseRun = spawnSync(
      path.join(candidate, "node_modules/.bin/tsx"),
      [path.join(candidate, "scripts/release.ts"), "release", "1.0.0", "--acceptance", "/dev/null"],
      { cwd: candidate, encoding: "utf8" }
    );
    assert.equal(releaseRun.status, 1);
    assert.match(releaseRun.stderr, /main is missing commits from stable; update main before releasing\./);
  });
});

/** Writes an executable mock native binary that succeeds on --help. */
function writeMockEngineBin(dir: string, name: string, tag: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env bash\n# ${tag}\nexit 0\n`);
  fs.chmodSync(file, 0o755);
  return file;
}

test("verifyEngineDir validates binaries, COMMIT provenance and SHA256SUMS and refuses mismatches or symlinks", () => {
  withTempDir((tmp) => {
    const dir = path.join(tmp, "engine");
    const render = writeMockEngineBin(dir, ENGINE_BINARIES[0], "render-v1");
    const encode = writeMockEngineBin(dir, ENGINE_BINARIES[1], "encode-v1");
    const commitSha = "a".repeat(40);
    const otherSha = "b".repeat(40);
    const commitPath = path.join(dir, ENGINE_COMMIT_FILE);
    fs.writeFileSync(commitPath, `${commitSha}\n`);
    const renderHash = hashFile(render);
    const encodeHash = hashFile(encode);
    const commitHash = hashFile(commitPath);
    fs.writeFileSync(
      path.join(dir, "SHA256SUMS"),
      `${renderHash}  ${ENGINE_BINARIES[0]}\n${encodeHash}  ${ENGINE_BINARIES[1]}\n${commitHash}  ${ENGINE_COMMIT_FILE}\n`,
    );

    const verified = verifyEngineDir(dir, { expectedCommit: commitSha });
    assert.equal(verified.hashes.render, renderHash);
    assert.equal(verified.hashes.encode, encodeHash);
    assert.equal(verified.commit, commitSha);

    // Artifact built from a different commit is refused.
    assert.throws(
      () => verifyEngineDir(dir, { expectedCommit: otherSha }),
      new RegExp(`built from ${commitSha}, not release commit ${otherSha}`),
    );

    // Missing COMMIT when expectedCommit is required is refused.
    fs.rmSync(commitPath);
    assert.throws(
      () => verifyEngineDir(dir, { expectedCommit: commitSha }),
      /is missing COMMIT/,
    );

    // Tampered checksum is refused.
    fs.writeFileSync(commitPath, `${commitSha}\n`);
    fs.writeFileSync(
      path.join(dir, "SHA256SUMS"),
      `${"0".repeat(64)}  ${ENGINE_BINARIES[0]}\n${encodeHash}  ${ENGINE_BINARIES[1]}\n${commitHash}  ${ENGINE_COMMIT_FILE}\n`,
    );
    assert.throws(() => verifyEngineDir(dir, { expectedCommit: commitSha }), /Checksum mismatch for aideos-render/);

    // Missing COMMIT entry in SHA256SUMS is refused.
    fs.writeFileSync(
      path.join(dir, "SHA256SUMS"),
      `${renderHash}  ${ENGINE_BINARIES[0]}\n${encodeHash}  ${ENGINE_BINARIES[1]}\n`,
    );
    assert.throws(() => verifyEngineDir(dir, { expectedCommit: commitSha }), /does not list COMMIT/);

    fs.rmSync(path.join(dir, "SHA256SUMS"));
    fs.rmSync(encode);
    fs.symlinkSync(render, encode);
    assert.throws(() => verifyEngineDir(dir), /must be a regular file, not a symlink/);
  });
});

test("promoting a throwaway stable clone keeps port 3001, updates native binaries, and leaves videos/ and data/ byte-identical", () => {
  withTempDir((tmp) => {
    const origin = path.join(tmp, "origin.git");
    runGit(tmp, ["init", "--bare", origin]);

    const mainRepo = path.join(tmp, "main");
    initGitRepo(mainRepo, "main");
    fs.writeFileSync(path.join(mainRepo, ".gitignore"), "/videos/*\ndata/\n/native/target\n");
    runGit(mainRepo, ["add", ".gitignore"]);
    runGit(mainRepo, ["commit", "-m", "ignore local data"]);
    runGit(mainRepo, ["remote", "add", "origin", origin]);
    runGit(mainRepo, ["branch", "stable"]);
    runGit(mainRepo, ["tag", "-a", "v0.5.0", "-m", "release 0.5.0"]);
    runGit(mainRepo, ["push", "origin", "main", "stable", "v0.5.0"]);

    const stableClone = path.join(tmp, "aideos-stable");
    runGit(tmp, ["clone", "--no-hardlinks", "--branch", "stable", origin, stableClone]);
    runGit(stableClone, ["switch", "-c", "stable-next"]);

    // Seed private film and settings that promotion must never alter.
    const filmDir = path.join(stableClone, "videos", "made-up-film");
    const dataDir = path.join(stableClone, "data");
    fs.mkdirSync(filmDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(filmDir, "film.json"), JSON.stringify({ id: "made-up-film", title: "Made Up" }));
    fs.writeFileSync(path.join(filmDir, "script.md"), "Private test narration.\n");
    fs.writeFileSync(path.join(filmDir, "voiceover.wav"), Buffer.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]));
    fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ theme: "dark" }));
    writeMockEngineBin(defaultEngineDir(stableClone), ENGINE_BINARIES[0], "old-render");
    writeMockEngineBin(defaultEngineDir(stableClone), ENGINE_BINARIES[1], "old-encode");

    const videosBefore = hashTree(path.join(stableClone, "videos"));
    const dataBefore = hashTree(dataDir);

    // Advance main and publish v0.6.0 + stable on origin.
    fs.writeFileSync(path.join(mainRepo, "feature.txt"), "new in 0.6.0\n");
    runGit(mainRepo, ["add", "feature.txt"]);
    runGit(mainRepo, ["commit", "-m", "feat: new in 0.6.0"]);
    const head = runGit(mainRepo, ["rev-parse", "HEAD"]);
    runGit(mainRepo, ["tag", "-a", "v0.6.0", head, "-m", "release 0.6.0"]);
    runGit(mainRepo, ["fetch", ".", `${head}:refs/heads/stable`]);
    runGit(mainRepo, ["push", "--atomic", "origin", "main", "refs/tags/v0.6.0", "refs/heads/stable:refs/heads/stable"]);

    // Prepare new verified engine binaries built from `head` and run the exact stable promotion steps.
    const newEngineDir = path.join(tmp, "mac-engine-arm64");
    const newRender = writeMockEngineBin(newEngineDir, ENGINE_BINARIES[0], "new-render-060");
    const newEncode = writeMockEngineBin(newEngineDir, ENGINE_BINARIES[1], "new-encode-060");
    const commitPath = path.join(newEngineDir, ENGINE_COMMIT_FILE);
    fs.writeFileSync(commitPath, `${head}\n`);
    fs.writeFileSync(
      path.join(newEngineDir, "SHA256SUMS"),
      `${hashFile(newRender)}  ${ENGINE_BINARIES[0]}\n${hashFile(newEncode)}  ${ENGINE_BINARIES[1]}\n${hashFile(commitPath)}  ${ENGINE_COMMIT_FILE}\n`,
    );
    const verified = verifyEngineDir(newEngineDir, { expectedCommit: head });

    runGit(stableClone, ["switch", "stable"]);
    runGit(stableClone, ["fetch", "--tags", "origin"]);
    runGit(stableClone, ["merge", "--ff-only", "v0.6.0"]);
    installEngineBinaries(verified, stableClone);

    const channel = releaseChannel(stableClone);
    assert.equal(channel.channel, "stable");
    assert.equal(channel.tag, "v0.6.0");
    assert.equal(channel.port, 3001);
    assert.equal(hashFile(path.join(defaultEngineDir(stableClone), ENGINE_BINARIES[0])), verified.hashes.render);
    assert.equal(hashFile(path.join(defaultEngineDir(stableClone), ENGINE_BINARIES[1])), verified.hashes.encode);
    assert.equal(fs.readFileSync(path.join(defaultEngineDir(stableClone), ENGINE_COMMIT_FILE), "utf8").trim(), head);
    assert.equal(hashTree(path.join(stableClone, "videos")), videosBefore);
    assert.equal(hashTree(dataDir), dataBefore);

    // Proves copying an acceptance package into a private evidence dir leaves the source tree byte-identical.
    const sourceHashBefore = hashTree(filmDir);
    const evidencePkg = path.join(tmp, "evidence", "videos", "made-up-film");
    fs.cpSync(filmDir, evidencePkg, {
      recursive: true,
      errorOnExist: true,
      force: false,
      filter: (file) => !SOURCE_EXCLUDED.includes(path.basename(file)),
    });
    fs.writeFileSync(path.join(evidencePkg, "film.json"), JSON.stringify({ id: "made-up-film", title: "Mutated Copy" }));
    fs.writeFileSync(path.join(evidencePkg, "review.json"), "{\"passed\":true}\n");
    assert.equal(hashTree(filmDir), sourceHashBefore);

    // Symlinked native/target is refused.
    fs.rmSync(path.join(stableClone, "native"), { recursive: true, force: true });
    fs.mkdirSync(path.join(stableClone, "native"), { recursive: true });
    fs.symlinkSync(newEngineDir, path.join(stableClone, "native", "target"));
    assert.throws(() => installEngineBinaries(verified, stableClone), /must not be shared through a symlink/);
  });
});

test("parseGitHubRepo and verifyGitHubCiGreen accept only full non-skipped all-green runs on main", () => {
  assert.deepEqual(parseGitHubRepo("https://github.com/Mani212005/aideos.git"), { owner: "Mani212005", repo: "aideos" });
  assert.deepEqual(parseGitHubRepo("git@github.com:Mani212005/aideos.git"), { owner: "Mani212005", repo: "aideos" });
  assert.throws(() => parseGitHubRepo("/local/bare/repo.git"), /Could not parse GitHub owner\/repo/);

  const sha = "c".repeat(40);
  const fullJobs = [
    { name: "changes", status: "completed", conclusion: "success" },
    { name: "static", status: "completed", conclusion: "success" },
    { name: "rust", status: "completed", conclusion: "success" },
    { name: "lavapipe", status: "completed", conclusion: "success" },
    { name: "unit (shard 1/2)", status: "completed", conclusion: "success" },
    { name: "journeys (shard 1/4)", status: "completed", conclusion: "success" },
    { name: "all-green", status: "completed", conclusion: "success" },
  ];
  const makeGh = (jobs: typeof fullJobs, failApi = false): GhRunner => (args) => {
    if (failApi) return { status: 1, stdout: "", stderr: "network unreachable" };
    if (args[1]?.includes("/workflows/ci.yml/runs")) {
      return {
        status: 0,
        stderr: "",
        stdout: JSON.stringify({
          workflow_runs: [{ id: 4242, html_url: "https://github.com/o/r/actions/runs/4242", head_sha: sha, head_branch: "main", status: "completed", conclusion: "success" }],
        }),
      };
    }
    if (args[1]?.includes("/actions/runs/4242/jobs")) {
      return { status: 0, stderr: "", stdout: JSON.stringify({ jobs }) };
    }
    return { status: 1, stdout: "", stderr: `unexpected call: ${args.join(" ")}` };
  };

  const verified = verifyGitHubCiGreen({ owner: "o", repo: "r" }, sha, makeGh(fullJobs));
  assert.equal(verified.runId, 4242);
  assert.equal(verified.jobs.length, fullJobs.length);

  // Skipped job (for example docs-only run) is refused.
  const skippedJobs = fullJobs.map((job) => (job.name === "rust" ? { ...job, conclusion: "skipped" } : job));
  assert.throws(() => verifyGitHubCiGreen({ owner: "o", repo: "r" }, sha, makeGh(skippedJobs)), /skipped jobs are refused/);

  // Missing required job group is refused.
  const missingJourneys = fullJobs.filter((job) => !job.name.startsWith("journeys"));
  assert.throws(() => verifyGitHubCiGreen({ owner: "o", repo: "r" }, sha, makeGh(missingJourneys)), /missing required job "journeys"/);

  // Unreachable GitHub is refused.
  assert.throws(() => verifyGitHubCiGreen({ owner: "o", repo: "r" }, sha, makeGh(fullJobs, true)), /GitHub API request failed/);
});

test("fetchGitHubMacEngine downloads mac-engine-arm64 for the exact commit or refuses clearly", () => {
  withTempDir((tmp) => {
    const sha = "d".repeat(40);
    const dest = path.join(tmp, "engine");
    const gh: GhRunner = (args) => {
      if (args[1]?.includes("/workflows/mac-engine.yml/runs")) {
        return {
          status: 0,
          stderr: "",
          stdout: JSON.stringify({
            workflow_runs: [{ id: 777, html_url: "https://github.com/o/r/actions/runs/777", head_sha: sha, head_branch: "main", status: "completed", conclusion: "success" }],
          }),
        };
      }
      if (args[1]?.includes("/actions/runs/777/artifacts")) {
        return { status: 0, stderr: "", stdout: JSON.stringify({ artifacts: [{ name: "mac-engine-arm64", expired: false }] }) };
      }
      if (args[0] === "run" && args[1] === "download") {
        const outDir = args[args.indexOf("-D") + 1];
        fs.writeFileSync(path.join(outDir, "COMMIT"), `${sha}\n`);
        return { status: 0, stdout: "", stderr: "" };
      }
      return { status: 1, stdout: "", stderr: "unexpected" };
    };
    const downloaded = fetchGitHubMacEngine({ owner: "o", repo: "r" }, sha, dest, gh);
    assert.equal(downloaded.runId, 777);
    assert.equal(fs.readFileSync(path.join(dest, "COMMIT"), "utf8").trim(), sha);

    const emptyGh: GhRunner = () => ({ status: 0, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" });
    assert.throws(() => fetchGitHubMacEngine({ owner: "o", repo: "r" }, sha, dest, emptyGh), /gh workflow run mac-engine\.yml --ref main/);
  });
});

test("preflightAcceptancePackage lists all missing files plainly without hardcoding any film name", () => {
  withTempDir((tmp) => {
    const incomplete = path.join(tmp, "any-film");
    fs.mkdirSync(incomplete, { recursive: true });
    assert.throws(
      () => preflightAcceptancePackage(incomplete),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return (
          msg.includes("script (script.md)") &&
          msg.includes("voice file (voiceover.wav)") &&
          msg.includes("word timings (voiceover_words.json)") &&
          msg.includes("captions (captions.vtt)") &&
          msg.includes("narration record (narration.json)") &&
          msg.includes("long shape (film.json)")
        );
      },
    );
  });
});

test("release.ts runs no local test suite and no AI path, and AIDEOS_FORBID_AI=1 blocks all AI/agent/design/judge calls", async () => {
  const source = fs.readFileSync(path.join(ROOT, "scripts/release.ts"), "utf8");
  assert.doesNotMatch(source, /run\("npm",\s*\["run",\s*"ci"\]/);
  assert.doesNotMatch(source, /backend\/pipeline\/run/);
  assert.doesNotMatch(source, /backend\/designSpec\/designer/);
  assert.doesNotMatch(source, /backend\/reelCut\/writer/);
  assert.doesNotMatch(source, /backend\/agentRun/);
  assert.doesNotMatch(source, /backend\/agentBridge/);

  const previous = process.env[AI_FORBIDDEN_ENV];
  process.env[AI_FORBIDDEN_ENV] = "1";
  try {
    assert.throws(() => generationCaller(), /AI call refused \(AIDEOS_FORBID_AI=1\)/);
    assert.throws(() => screenplayCaller(), /AI call refused \(AIDEOS_FORBID_AI=1\)/);
    assert.throws(() => judgeBuiltDesign({ passed: true }), /AI call refused \(AIDEOS_FORBID_AI=1\)/);
    await assert.rejects(() => dispatchTask({ eventType: "design_film", filmId: "x" }), /AI call refused \(AIDEOS_FORBID_AI=1\)/);
    await assert.rejects(() => planFilmLook("x"), /AI call refused \(AIDEOS_FORBID_AI=1\)/);
    await assert.rejects(() => designFilm("x"), /AI call refused \(AIDEOS_FORBID_AI=1\)/);
    await assert.rejects(() => deliverReel("x"), /AI call refused \(AIDEOS_FORBID_AI=1\)/);
  } finally {
    if (previous === undefined) delete process.env[AI_FORBIDDEN_ENV];
    else process.env[AI_FORBIDDEN_ENV] = previous;
  }
});

test("stableDepsMatchLockfiles detects matching and mismatched workspace lockfiles", () => {
  withTempDir((tmp) => {
    const writeWorkspace = (dir: string, version: string, installedVersion: string) => {
      fs.mkdirSync(path.join(dir, "node_modules"), { recursive: true });
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ dependencies: { demo: version } }));
      fs.writeFileSync(
        path.join(dir, "package-lock.json"),
        JSON.stringify({ packages: { "": {}, "node_modules/demo": { version, integrity: "sha512-abc" } } }),
      );
      fs.writeFileSync(
        path.join(dir, "node_modules", ".package-lock.json"),
        JSON.stringify({ packages: { "node_modules/demo": { version: installedVersion, integrity: "sha512-abc" } } }),
      );
    };
    writeWorkspace(tmp, "1.0.0", "1.0.0");
    writeWorkspace(path.join(tmp, "editor"), "2.0.0", "2.0.0");
    assert.equal(stableDepsMatchLockfiles(tmp), true);

    writeWorkspace(path.join(tmp, "editor"), "2.1.0", "2.0.0");
    assert.equal(stableDepsMatchLockfiles(tmp), false);
  });
});

test("isolated acceptance carries the source film's end-card handle without copying private channel data and keeps own Short current", () => {
  withTempDir((tmp) => {
    const hostChannels = path.join(tmp, "host-channels");
    const hostVideos = path.join(tmp, "host-videos");
    const evidence = path.join(tmp, "evidence");
    const isoVideos = path.join(evidence, "videos");
    const savedEnv: Record<string, string | undefined> = {};
    const keys = [
      AI_FORBIDDEN_ENV,
      END_CARD_HANDLE_ENV,
      "AIDEOS_PROJECT_ROOT",
      "AIDEOS_VIDEOS_DIR",
      "AIDEOS_CI_ARTIFACTS",
      "AIDEOS_DELIVERY_DIR",
      "AIDEOS_CHANNELS_DIR",
      "AIDEOS_SECRETS_DIR",
      "AIDEOS_SETTINGS_DIR",
    ];
    for (const key of keys) savedEnv[key] = environment[key];

    try {
      environment.AIDEOS_CHANNELS_DIR = hostChannels;
      environment.AIDEOS_VIDEOS_DIR = hostVideos;
      delete environment[END_CARD_HANDLE_ENV];

      // Host has a private channel with a handle and private channel files.
      initChannelProfile("my-channel", "tech-explainer", { youtubeHandle: "@real_channel" });
      fs.writeFileSync(path.join(hostChannels, "my-channel", "visual-bible", "private-note.txt"), "secret");

      const slug = "own-short-film";
      const srcPkg = path.join(hostVideos, slug);
      fs.mkdirSync(path.join(srcPkg, "reel"), { recursive: true });
      const film = { ...nativeSceneFilm(), id: slug };
      fs.writeFileSync(path.join(srcPkg, "film.json"), JSON.stringify(film, null, 2));
      fs.writeFileSync(path.join(srcPkg, "approval.json"), JSON.stringify({ film: slug, channel: "my-channel" }));
      fs.writeFileSync(path.join(srcPkg, "reel", "script.md"), "Own short narration.\n");
      fs.writeFileSync(path.join(srcPkg, "reel", "film.json"), JSON.stringify(film, null, 2));
      const hostFp = reelSourceFingerprintForDir(srcPkg);
      fs.writeFileSync(
        path.join(srcPkg, "reel", "status.json"),
        JSON.stringify({ state: "passed", mode: "own-script", fingerprint: hostFp }),
      );
      const sourceHashBefore = hashTree(srcPkg);

      // Resolve ONLY the handle before isolating AIDEOS_CHANNELS_DIR, just as scripts/release.ts does.
      const carriedHandle = endCardHandleForDir(srcPkg);
      assert.equal(carriedHandle, "@real_channel");

      fs.mkdirSync(isoVideos, { recursive: true });
      const copiedPkg = path.join(isoVideos, slug);
      fs.cpSync(srcPkg, copiedPkg, { recursive: true });
      isolateAcceptanceEnv(environment, {
        root: ROOT,
        videos: isoVideos,
        evidence,
        endCardHandle: carriedHandle,
      });

      // Private channel data is never copied or visible inside the isolated run.
      assert.deepEqual(listChannelProfiles(), []);
      assert.equal(fs.existsSync(path.join(evidence, "channels", "my-channel")), false);

      // The copied package still resolves the real handle, renders the real end card, and keeps the own Short current.
      assert.equal(endCardHandleForDir(copiedPkg), "@real_channel");
      assert.equal(reelForRender(slug).id, slug);
      const { ir } = emitRenderIr({
        film,
        format: "long",
        svgSources: NATIVE_SVG_SOURCES,
        measure: fakeMeasurer(),
        resolvePath: (p) => `/repo/${p}`,
        endCardHandle: endCardHandleForDir(copiedPkg),
      });
      const endCard = ir.overlay.find((n) => n.kind === "endCard");
      assert.ok(endCard?.kind === "endCard");
      assert.equal(endCard.copy.handle.trim(), "@real_channel");

      // No gate weakened: genuinely editing the Short's script still marks it stale.
      fs.writeFileSync(path.join(copiedPkg, "reel", "script.md"), "Changed short script.\n");
      assert.throws(() => reelForRender(slug), /stale/);
      assert.equal(hashTree(srcPkg), sourceHashBefore, "source film stays untouched");
    } finally {
      for (const key of keys) {
        if (savedEnv[key] === undefined) delete environment[key];
        else environment[key] = savedEnv[key];
      }
    }
  });
});
