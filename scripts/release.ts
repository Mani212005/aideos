/**
 * File Description: Local release promotion, isolated stable clone setup and explicit film copying.
 * Inputs and outputs: release/setup/copy-film arguments -> GitHub CI verification, native engine verification, AI-free acceptance renders and review, confirmed Git promotion or isolated clone/copy.
 * Used by: npm run release, npm run release:setup and bin/aideos-stable.
 */

import { DEFAULT_STUDIO_PORT } from "../src/dl/defaults";

import { endCardHandleForDir } from "../backend/channels/handle";
import { environment as runtimeEnvironment } from "../backend/env";
import { REPO_ROOT as repositoryRoot } from "../backend/paths";
import { estimateOutputBytes } from "../backend/nativeRenderer";
import { RENDER_RESERVE_BYTES } from "../backend/renderProcess";
import { generateChangelog, releaseMetadataProblems, setPackageVersion } from "./releaseChangelog";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { Command } from "commander";
import { git, optionalGit, releaseChannel, releaseVersionProblem } from "../backend/releaseChannel";
import type { AudioItem } from "../backend/audioLibrary/schema";
import { dirEvidence, fileEvidence, GateLedger, hashTree, loadGateRecord, RECORD_FILE, runReleaseGates } from "./releaseGates";
import {
  adoptProduction,
  ciInputs,
  isolateAcceptanceEnv,
  loadGateEnvironment,
  preflightAcceptancePackage,
  productionInputs,
  reviewInputs,
  SOURCE_EXCLUDED,
  type GateEnvironment,
  type PreflightFilm,
  type ProducedOutput,
} from "./releaseGateInputs";
import {
  defaultEngineDir,
  ENGINE_BINARIES,
  installEngineBinaries,
  stableDepsMatchLockfiles,
  verifyEngineDir,
  type VerifiedEngine,
} from "./releaseEngine";
import { fetchGitHubMacEngine, parseGitHubRepo, verifyGitHubCiGreen, type VerifiedGitHubCi } from "./releaseGithub";

const ROOT = repositoryRoot;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
/** Extra headroom above RENDER_RESERVE_BYTES + largest render estimate for package copy, audio items and review frames. */
const ACCEPTANCE_EXTRA_BYTES = 128 * 1024 ** 2;

/** Stops on a failed precondition before any promotion side effect. */
function requireThat(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** Runs an existing tool directly, preserving its output and failure status. */
function run(command: string, args: string[], cwd = ROOT, env = runtimeEnvironment): void {
  console.log(`> ${command} ${args.map(quote).join(" ")}`);
  execFileSync(command, args, { cwd, env, stdio: "inherit" });
}

/** Quotes a path for the exact shell commands printed in setup plans. */
function quote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Requires an exact typed response from a terminal, with no automatic approval flag. */
async function confirm(phrase: string): Promise<void> {
  requireThat(process.stdin.isTTY && process.stdout.isTTY, "Approval requires an interactive terminal; piped approval is refused.");
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try { requireThat(await input.question(`Type ${quote(phrase)} to continue: `) === phrase, "Confirmation did not match; nothing promoted."); }
  finally { input.close(); }
}

/** Reads a local channel setting without importing or sharing another checkout's data. */
function setting(root: string, name: string): string {
  return optionalGit(root, ["config", "--local", "--get", `aideos.${name}`]);
}

/** Checks whether a commit or ref is an ancestor of the target commit. */
function isAncestor(root: string, ancestor: string, descendant: string): boolean {
  try {
    git(root, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

/** Validates the next patch, minor or major release; the first release may be any 0.x.y pre-release or 1.0.0. */
function validateVersion(version: string): string {
  requireThat(VERSION.test(version), "Version must be X.Y.Z with no prefix, leading zeros or prerelease suffix.");
  const releases = git(ROOT, ["tag", "--list", "v*", "--sort=-version:refname"]).split("\n").filter((tag) => VERSION.test(tag.slice(1)));
  const problem = releaseVersionProblem(version, releases[0] || "");
  requireThat(!problem, problem);
  requireThat(!optionalGit(ROOT, ["rev-parse", "--verify", `refs/tags/v${version}`]), `Tag v${version} already exists.`);
  return `v${version}`;
}

/** Checks clean, exact origin/main state and fetches remote refs without moving any local branch. */
function preflightMain(): string {
  requireThat(git(ROOT, ["symbolic-ref", "--short", "HEAD"]) === "main", "Release requires the main branch.");
  requireThat(!git(ROOT, ["status", "--porcelain", "--untracked-files=all"]), "Release requires a clean checkout, including untracked files.");
  run("git", ["fetch", "--prune", "--tags", "origin"]);
  const head = git(ROOT, ["rev-parse", "HEAD"]);
  requireThat(head === git(ROOT, ["rev-parse", "refs/remotes/origin/main"]), "main must exactly match fetched origin/main; update it before releasing.");
  const stable = optionalGit(ROOT, ["rev-parse", "--verify", "refs/remotes/origin/stable"]);
  const localStable = optionalGit(ROOT, ["rev-parse", "--verify", "refs/heads/stable"]);
  for (const ref of [stable, localStable].filter(Boolean)) {
    requireThat(isAncestor(ROOT, ref, head), "main is missing commits from stable; update main before releasing.");
  }
  return head;
}

/** Refuses links anywhere in a package so copies cannot retain a shared data dependency. */
function checkCopyTree(dir: string): void {
  const stat = fs.lstatSync(dir);
  requireThat(!stat.isSymbolicLink(), `Symlinks are not self-contained: ${dir}`);
  requireThat(stat.isDirectory() || stat.isFile(), `Unsupported file type: ${dir}`);
  if (stat.isDirectory()) for (const name of fs.readdirSync(dir)) checkCopyTree(path.join(dir, name));
}

/** Builds an isolated environment for a channel's own videos and runtime data. */
function isolatedEnv(root: string, videos: string): NodeJS.ProcessEnv {
  return { ...runtimeEnvironment, AIDEOS_PROJECT_ROOT: root, AIDEOS_VIDEOS_DIR: videos };
}

/** Checks a configured stable clone before promotion can touch refs or its dependencies. */
function checkStableClone(dir: string, head: string): void {
  requireThat(fs.realpathSync(dir) !== fs.realpathSync(ROOT), "Stable must be a separate clone.");
  requireThat(fs.lstatSync(path.join(dir, ".git")).isDirectory(), "Stable must be a separate clone, not a linked worktree.");
  requireThat(git(dir, ["rev-parse", "--show-toplevel"]) === fs.realpathSync(dir), "Stable path must be a clone root.");
  requireThat(fs.realpathSync(git(dir, ["rev-parse", "--absolute-git-dir"])) !== fs.realpathSync(git(ROOT, ["rev-parse", "--absolute-git-dir"])), "Stable cannot share the updating repository's Git directory.");
  requireThat(git(dir, ["symbolic-ref", "--short", "HEAD"]) === "stable", "Stable checkout must be on stable.");
  requireThat(!git(dir, ["status", "--porcelain", "--untracked-files=all"]), "Stable checkout has uncommitted changes.");
  requireThat(git(dir, ["remote", "get-url", "origin"]) === git(ROOT, ["remote", "get-url", "origin"]), "Stable and updating origins differ.");
  const stableHead = git(dir, ["rev-parse", "HEAD"]);
  requireThat(isAncestor(ROOT, stableHead, head), "Stable checkout is ahead of candidate main; merge or rebase it first.");
  for (const name of ["videos", "data", "node_modules", path.join("native", "target")]) {
    const target = path.join(dir, name);
    if (fs.existsSync(target)) requireThat(!fs.lstatSync(target).isSymbolicLink(), `Stable ${name} must not be shared through a symlink.`);
  }
}

/** Checks in the first seconds that the temporary volume has enough free disk for the native render reserve and outputs. */
function preflightDisk(maxFrames: number, fps: number, targetDir: string): void {
  const stat = fs.statfsSync(targetDir);
  const free = Number(stat.bavail) * Number(stat.bsize);
  const need = estimateOutputBytes(maxFrames, fps) + RENDER_RESERVE_BYTES + ACCEPTANCE_EXTRA_BYTES;
  requireThat(
    free >= need,
    `Insufficient free disk under ${targetDir}: rendering up to ${maxFrames} frames needs at least ${Math.ceil(need / 1024 ** 2)} MiB free (including the 3 GiB render reserve), but only ${Math.floor(free / 1024 ** 2)} MiB is free.`,
  );
}

/** Fetches only the library audio items referenced by the acceptance film's long or short soundtracks into the private cache. */
async function fetchAudioForPackage(
  libraryItems: Set<string>,
  items: AudioItem[],
  fetchItem: (item: AudioItem, options?: { archiveCache?: Map<string, string> }) => Promise<unknown>,
): Promise<void> {
  const archiveCache = new Map<string, string>();
  try {
    for (const item of items) {
      if (item.url && libraryItems.has(item.id)) await fetchItem(item, { archiveCache });
    }
  } finally {
    for (const zipPath of archiveCache.values()) {
      try { fs.rmSync(zipPath, { force: true }); } catch { /* best-effort cleanup */ }
    }
  }
}

/** Resolves and verifies the native engine for `head`: explicit --engine-dir, local release dir matching `head`, or `mac-engine.yml` artifact from GitHub. */
function resolveVerifiedEngine(
  head: string,
  originUrl: string,
  evidence: string,
  explicitEngineDir?: string,
): VerifiedEngine {
  if (explicitEngineDir) {
    return verifyEngineDir(explicitEngineDir, { expectedCommit: head });
  }
  const localDir = defaultEngineDir(ROOT);
  if (ENGINE_BINARIES.every((name) => fs.existsSync(path.join(localDir, name)))) {
    try {
      return verifyEngineDir(localDir, { expectedCommit: head });
    } catch {
      // Fall through to GitHub mac-engine.yml for `head` when local binaries are from another commit.
    }
  }
  const repo = parseGitHubRepo(originUrl);
  const downloaded = fetchGitHubMacEngine(repo, head, path.join(evidence, "engine"));
  console.log(`[release] Downloaded mac-engine-arm64 from run ${downloaded.runId} (${downloaded.runUrl})`);
  return verifyEngineDir(downloaded.dir, { expectedCommit: head });
}

/** What the acceptance gates share with the release: the gate ledger, verified GitHub CI, preflight film, end-card handle, gate inputs and approval step. */
interface AcceptanceContext {
  ledger: GateLedger;
  githubCi: VerifiedGitHubCi;
  preflight: PreflightFilm;
  /** Handle resolved from the source film's channel before isolating AIDEOS_CHANNELS_DIR (empty when none). */
  endCardHandle: string;
  /** Thresholds and config the gates run against; an Error makes every gate run unkeyed, as before. */
  environment: GateEnvironment | Error;
  approve: () => Promise<void>;
}

/** Prints the complete MP4 paths the captain must watch. */
function printWatchLines(outputs: ProducedOutput[]): void {
  for (const output of outputs) console.log(`WATCH ${output.format}: ${output.path} (${output.durationSec.toFixed(2)} seconds)`);
}

/** Records GitHub CI, draws wide and tall on a private copy of the chosen film with zero AI calls, measures both with `review`, and waits for typed approval. */
async function acceptance(source: string, evidence: string, context: AcceptanceContext): Promise<void> {
  const videos = path.join(evidence, "videos");
  fs.mkdirSync(videos);
  isolateAcceptanceEnv(runtimeEnvironment, {
    root: ROOT,
    videos,
    evidence,
    endCardHandle: context.endCardHandle,
  });
  const sourceHashBefore = hashTree(source);
  const environment = (): GateEnvironment => { if (context.environment instanceof Error) throw context.environment; return context.environment; };
  const tsx = path.join(ROOT, "node_modules/.bin/tsx");
  const ciEvidenceFile = path.join(evidence, "ci-github.json");
  let pkg = "";
  let outputs: ProducedOutput[] = [];
  await runReleaseGates(context.ledger, {
    ci: {
      inputs: () => ciInputs(environment()),
      run: () => {
        fs.writeFileSync(ciEvidenceFile, `${JSON.stringify(context.githubCi, null, 2)}\n`);
        console.log(`[acceptance] GitHub CI verified: run ${context.githubCi.runId} (${context.githubCi.runUrl}), ${context.githubCi.jobs.length} green jobs.`);
      },
      evidence: () => [fileEvidence(ciEvidenceFile)],
    },
    production: {
      inputs: () => productionInputs(source, environment()),
      run: async () => {
        const { getVideosDir } = await import("../backend/videoPackageLoader");
        const { fetchAudioItem, loadAudioLibrary } = await import("../backend/audioLibrary/library");
        const { renderFilmOutputs } = await import("../backend/pipeline/renderStage");
        const { verifyOutputs } = await import("../backend/pipeline/verifyStage");
        const { longFilm, reelFilm, libraryItems } = context.preflight;
        pkg = path.join(getVideosDir(), longFilm.id);
        fs.cpSync(source, pkg, {
          recursive: true,
          errorOnExist: true,
          force: false,
          filter: (file) => !SOURCE_EXCLUDED.includes(path.basename(file)),
        });
        await fetchAudioForPackage(libraryItems, loadAudioLibrary().items, fetchAudioItem);
        const rendered = await renderFilmOutputs({
          slug: longFilm.id,
          pkgDir: pkg,
          assembled: longFilm,
          reelFilm,
          formats: ["long", "reel"],
          outDir: path.join(pkg, "renders"),
          customOutDir: false,
          deliver: false,
          previousOutputs: [],
          onProgress: (message) => console.log(`[acceptance] render: ${message}`),
        });
        const verifyWarnings = await verifyOutputs({
          outputs: rendered.outputs.map((output) => {
            const film = output.format === "reel" && reelFilm ? reelFilm : longFilm;
            const storySec = film.voiceover?.durationSec ?? film.shots.reduce((sum, shot) => sum + shot.dur, 0);
            return { output, film, gated: rendered.gated.includes(output.format), storySec };
          }),
          pkgDir: pkg,
          onProgress: (message) => console.log(`[acceptance] verify: ${message}`),
        });
        const warnings = [...rendered.warnings, ...verifyWarnings];
        const record = {
          status: "completed" as const,
          slug: longFilm.id,
          title: longFilm.title,
          outputs: rendered.outputs,
          warnings,
        };
        fs.writeFileSync(path.join(evidence, "production.json"), `${JSON.stringify(record, null, 2)}\n`);
        requireThat(
          rendered.outputs.length === 2 &&
          rendered.outputs.some((output) => output.format === "long") &&
          rendered.outputs.some((output) => output.format === "reel"),
          "Both full formats are required.",
        );
        requireThat(warnings.length === 0, `Acceptance warnings block release:\n${warnings.join("\n")}`);
        requireThat(hashTree(source) === sourceHashBefore, `Acceptance source package changed during production: ${source}`);
        outputs = rendered.outputs as ProducedOutput[];
        printWatchLines(outputs);
      },
      evidence: () => [dirEvidence(pkg), fileEvidence(path.join(evidence, "production.json")), ...outputs.map((output) => fileEvidence(output.path))],
      adopt: (entry) => { ({ pkg, outputs } = adoptProduction(entry)); runtimeEnvironment.AIDEOS_VIDEOS_DIR = path.dirname(pkg); printWatchLines(outputs); },
    },
    review: {
      inputs: () => reviewInputs(pkg, environment()),
      run: () => run(tsx, ["backend/cli.ts", "review", path.basename(pkg)]),
      evidence: () => ["review.json", "review.reel.json"].map((name) => fileEvidence(path.join(pkg, name))),
    },
    approve: async () => {
      requireThat(hashTree(source) === sourceHashBefore, `Acceptance source package changed during the run: ${source}`);
      await context.approve();
    },
  });
  requireThat(hashTree(source) === sourceHashBefore, `Acceptance source package changed during the run: ${source}`);
}

/** Updates stable checkout dependencies: runs `npm ci` only when lockfiles changed, otherwise refreshes generated files. */
function syncStableDependencies(stableDir: string, env: NodeJS.ProcessEnv): void {
  if (stableDepsMatchLockfiles(stableDir)) {
    console.log(`[release] Stable node_modules already match lockfiles; skipping npm ci and refreshing generated files.`);
    run(path.join(stableDir, "node_modules/.bin/tsx"), ["scripts/ensure_generated.ts"], stableDir, env);
    return;
  }
  run("npm", ["ci"], stableDir, env);
}

/** Gates promotion on current main, GitHub all-green CI, verified engine, AI-free renders + review and explicit captain watch approval. */
async function release(version: string, options: { acceptance: string; dryRun?: boolean; stablePath?: string; engineDir?: string; resumeGates?: string }): Promise<void> {
  const resumeDir = options.resumeGates ? path.resolve(options.resumeGates) : "";
  requireThat(!resumeDir || (fs.existsSync(resumeDir) && fs.statSync(resumeDir).isDirectory()), `--resume-gates needs an earlier release evidence directory: ${resumeDir}`);

  // Fail-fast preflight: everything cheap is checked in the first seconds, before drawing a single frame.
  const head = preflightMain();
  const tag = validateVersion(version);
  const metadataProblems = releaseMetadataProblems(version, ROOT);
  requireThat(metadataProblems.length === 0, metadataProblems.join("\n"));
  const stableDir = path.resolve(options.stablePath || setting(ROOT, "stablePath") || path.join(os.homedir(), "aideos-stable"));
  const hasStable = fs.existsSync(stableDir);
  if (hasStable) checkStableClone(stableDir, head);
  else requireThat(!options.stablePath && !setting(ROOT, "stablePath"), "Configured stable clone is missing; restore it before promotion.");

  const sourceDir = path.resolve(options.acceptance);
  const preflight = preflightAcceptancePackage(sourceDir);
  preflightDisk(preflight.maxFrames, preflight.fps, os.tmpdir());

  const originUrl = git(ROOT, ["remote", "get-url", "origin"]);
  const repo = parseGitHubRepo(originUrl);
  const githubCi = verifyGitHubCiGreen(repo, head);

  const evidence = fs.mkdtempSync(path.join(os.tmpdir(), `aideos-release-${version}-`));
  console.log(`Acceptance evidence (retained): ${evidence}`);
  const engine = resolveVerifiedEngine(head, originUrl, evidence, options.engineDir);
  runtimeEnvironment.AIDEOS_RENDER_BIN = engine.renderBin;

  const ledger = new GateLedger({
    version, commit: head, recordFile: path.join(evidence, RECORD_FILE), resume: Boolean(resumeDir),
    previous: resumeDir ? loadGateRecord(path.join(resumeDir, RECORD_FILE), version) : null,
    log: console.log, warn: (line) => console.error(`[release] ${line}`),
  });
  // Resolve only the public end-card handle from the host channel before acceptance isolates AIDEOS_CHANNELS_DIR.
  const acceptanceHandle = endCardHandleForDir(sourceDir);
  const environment = await loadGateEnvironment(githubCi.runId, runtimeEnvironment, acceptanceHandle)
    .catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
  await acceptance(sourceDir, evidence, {
    ledger,
    githubCi,
    preflight,
    endCardHandle: acceptanceHandle,
    environment,
    approve: () => confirm(`WATCHED AND APPROVE ${tag}`),
  });

  requireThat(preflightMain() === head, "main changed during acceptance; rerun the release.");
  validateVersion(version);
  if (hasStable) checkStableClone(stableDir, head);
  const verifiedEngine = verifyEngineDir(engine.dir, { expectedCommit: head });
  requireThat(
    verifiedEngine.hashes.render === engine.hashes.render && verifiedEngine.hashes.encode === engine.hashes.encode,
    "Native engine binaries changed during acceptance; rerun the release.",
  );
  const actions = [
    `git tag -a ${tag} ${head} -m ${quote(`Aideos ${tag}: full acceptance watched and approved`)}`,
    optionalGit(ROOT, ["rev-parse", "--verify", "refs/heads/stable"]) ? `git fetch . ${head}:refs/heads/stable` : `git branch stable ${head}`,
    `git push --atomic origin refs/tags/${tag} refs/heads/stable:refs/heads/stable`,
    ...(hasStable
      ? [
          `git -C ${quote(stableDir)} fetch --tags origin`,
          `git -C ${quote(stableDir)} merge --ff-only ${tag}`,
          `sync dependencies in ${quote(stableDir)} (npm ci only if lockfiles changed, else ensure_generated.ts)`,
          `install native engine (${ENGINE_BINARIES.join(", ")}) from ${quote(verifiedEngine.dir)} to ${quote(defaultEngineDir(stableDir))}`,
        ]
      : ["First release: run npm run release:setup, inspect its plan, then repeat with --apply."]),
  ];
  console.log(`${options.dryRun ? "DRY RUN - would run" : "Promotion plan"}:\n${actions.join("\n")}`);
  if (options.dryRun) return;
  run("git", ["tag", "-a", tag, head, "-m", `Aideos ${tag}: full acceptance watched and approved`]);
  if (optionalGit(ROOT, ["rev-parse", "--verify", "refs/heads/stable"])) run("git", ["fetch", ".", `${head}:refs/heads/stable`]);
  else run("git", ["branch", "stable", head]);
  run("git", ["push", "--atomic", "origin", `refs/tags/${tag}`, "refs/heads/stable:refs/heads/stable"]);
  if (hasStable) {
    run("git", ["fetch", "--tags", "origin"], stableDir);
    run("git", ["merge", "--ff-only", tag], stableDir);
    syncStableDependencies(stableDir, isolatedEnv(stableDir, path.join(stableDir, "videos")));
    installEngineBinaries(verifiedEngine, stableDir);
  }
}

/** Prints setup's exact commands and applies them only after explicit typed confirmation. */
async function setup(options: { path: string; binDir: string; engineDir?: string; apply?: boolean; dryRun?: boolean }): Promise<void> {
  requireThat(!(options.apply && options.dryRun), "Choose --apply or --dry-run.");
  const dir = path.resolve(options.path);
  const binDir = path.resolve(options.binDir);
  requireThat(!fs.existsSync(dir) || (!fs.lstatSync(dir).isSymbolicLink() && fs.statSync(dir).isDirectory() && fs.readdirSync(dir).length === 0), `Refusing non-empty or linked destination: ${dir}`);
  const origin = git(ROOT, ["remote", "get-url", "origin"]);
  const links = [["aideos", path.join(dir, "bin/aideos-stable")], ["aideos-stable", path.join(dir, "bin/aideos-stable")], ["aideos-dev", path.join(ROOT, "bin/aideos-dev")]];
  let engine: VerifiedEngine | null = null;
  if (options.engineDir) {
    engine = verifyEngineDir(options.engineDir);
  } else if (ENGINE_BINARIES.every((name) => fs.existsSync(path.join(defaultEngineDir(ROOT), name)))) {
    engine = verifyEngineDir(defaultEngineDir(ROOT));
  }
  console.log(`Setup plan:\ngit clone --no-hardlinks --branch stable ${quote(origin)} ${quote(dir)}\nnpm --prefix ${quote(dir)} ci`);
  if (engine) console.log(`install native engine (${ENGINE_BINARIES.join(", ")}) from ${quote(engine.dir)} to ${quote(defaultEngineDir(dir))}`);
  else console.log(`download mac-engine-arm64 from GitHub mac-engine.yml for stable (or build with cargo)`);
  console.log(`mkdir -p ${quote(binDir)}`);
  for (const [name, target] of links) console.log(`ln -sfn ${quote(target)} ${quote(path.join(binDir, name))}`);
  console.log(`Private videos: ${path.join(dir, "videos")}\nPrivate data: ${path.join(dir, "data")}\nAdd ${quote(binDir)} to PATH. Studio port ${DEFAULT_STUDIO_PORT} (override with PORT).`);
  if (!options.apply) return;
  for (const [name] of links) {
    const link = path.join(binDir, name);
    if (fs.existsSync(link)) requireThat(fs.lstatSync(link).isSymbolicLink(), `Refusing to replace a regular file: ${link}`);
  }
  const refs = git(ROOT, ["ls-remote", "--heads", "--tags", "origin"]);
  const stable = refs.split("\n").find((line) => line.endsWith("\trefs/heads/stable"))?.split("\t")[0];
  requireThat(stable && refs.split("\n").some((line) => line.startsWith(`${stable}\trefs/tags/v`) && line.endsWith("^{}")), "Publish the first annotated release and stable branch before setup.");
  await confirm("SET UP STABLE AND SWITCH AIDEOS");
  run("git", ["clone", "--no-hardlinks", "--branch", "stable", origin, dir]);
  requireThat(releaseChannel(dir).channel === "stable", "Remote stable is not exactly a release tag.");
  const stableHead = git(dir, ["rev-parse", "HEAD"]);
  let verifiedForStable: VerifiedEngine;
  if (engine) {
    verifiedForStable = verifyEngineDir(engine.dir, { expectedCommit: stableHead });
  } else {
    const tempEngine = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-setup-engine-"));
    try {
      const downloaded = fetchGitHubMacEngine(parseGitHubRepo(origin), stableHead, tempEngine);
      verifiedForStable = verifyEngineDir(downloaded.dir, { expectedCommit: stableHead });
      installEngineBinaries(verifiedForStable, dir);
    } finally {
      fs.rmSync(tempEngine, { recursive: true, force: true });
    }
  }
  for (const name of ["videos", "data"]) fs.mkdirSync(path.join(dir, name), { recursive: true });
  run("npm", ["ci"], dir, isolatedEnv(dir, path.join(dir, "videos")));
  if (engine) installEngineBinaries(verifiedForStable, dir);
  git(dir, ["config", "--local", "aideos.updatingPath", ROOT]);
  const { getVideosDir } = await import("../backend/videoPackageLoader");
  git(dir, ["config", "--local", "aideos.sourceVideos", getVideosDir()]);
  git(ROOT, ["config", "--local", "aideos.stablePath", dir]);
  fs.mkdirSync(binDir, { recursive: true });
  for (const [name, target] of links) run("ln", ["-sfn", target, path.join(binDir, name)]);
}

/** Copies one package without removing source files or deleting existing destination files. */
async function copyFilm(slug: string, options: { overwrite?: boolean; dryRun?: boolean }): Promise<void> {
  requireThat(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug), "Film slug must contain lowercase letters, digits and single hyphens.");
  const sourceVideos = setting(ROOT, "sourceVideos");
  requireThat(sourceVideos && setting(ROOT, "updatingPath"), "Run copy-film from a clone created by release:setup.");
  const { getVideosDir } = await import("../backend/videoPackageLoader");
  const source = path.join(sourceVideos, slug);
  const target = path.join(getVideosDir(), slug);
  requireThat(fs.realpathSync(sourceVideos) !== fs.realpathSync(getVideosDir()), "Source and stable videos must differ.");
  requireThat(fs.existsSync(path.join(source, "film.json")), `Film package not found: ${source}`);
  checkCopyTree(source);
  requireThat(!fs.existsSync(target) || options.overwrite, `Film ${slug} already exists; use --overwrite to replace matching files.`);
  if (fs.existsSync(target)) checkCopyTree(target);
  console.log(`${options.dryRun ? "DRY RUN - would copy" : "Copy"}: ${source} -> ${target}`);
  if (!options.dryRun) fs.cpSync(source, target, { recursive: true, force: Boolean(options.overwrite), errorOnExist: !options.overwrite });
}

/** Regenerates docs/CHANGELOG.md from v0.5.0 onward using the pinned git-cliff tool. */
function changelog(options: { tag?: string }): void {
  const tag = options.tag ? (options.tag.startsWith("v") ? options.tag : `v${options.tag}`) : undefined;
  const output = generateChangelog({ root: ROOT, tag });
  console.log(`Generated ${output}${tag ? ` for ${tag}` : ""}.`);
}

/** Updates package.json, package-lock.json and docs/CHANGELOG.md for the next release commit. */
function prepare(version: string): void {
  const tag = validateVersion(version);
  setPackageVersion(version, ROOT);
  const output = generateChangelog({ root: ROOT, tag });
  console.log(`Prepared release ${tag}: updated package.json, package-lock.json and ${output}.`);
  console.log("Review the diff, commit on a branch and merge through the normal PR process before running `bun run release`.");
}

const program = new Command().description("Local stable release tools");
program.command("prepare <version>").description("update package.json version and generate docs/CHANGELOG.md for a release PR").action(prepare);
program.command("changelog").description("regenerate docs/CHANGELOG.md from v0.5.0 onward using git-cliff")
  .option("--tag <tag>", "label unreleased commits under this tag (for example v0.6.0)").action(changelog);
program.command("release <version>").requiredOption("--acceptance <package-dir>", "prepared full narrated and scored film package")
  .option("--stable-path <path>", "existing stable clone override")
  .option("--engine-dir <path>", "directory with verified aideos-render, aideos-encode, COMMIT and optional SHA256SUMS")
  .option("--dry-run", "run all acceptance gates without promotion")
  .option("--resume-gates <evidence-dir>", "reuse gates that PASSED in an earlier attempt of this version (same commit, film bytes and gate configuration); later gates and the approval always run")
  .action(release);
program.command("setup").option("--path <path>", "new stable clone", path.join(os.homedir(), "aideos-stable"))
  .option("--bin-dir <path>", "launcher directory", path.join(os.homedir(), ".local/bin"))
  .option("--engine-dir <path>", "directory with verified aideos-render, aideos-encode, COMMIT and optional SHA256SUMS")
  .option("--apply", "confirm and apply the printed plan").option("--dry-run", "print setup plan only").action(setup);
program.command("copy-film <slug>").option("--overwrite", "replace matching files in an existing package")
  .option("--dry-run", "print without copying").action(copyFilm);
program.parseAsync().catch((error: unknown) => {
  console.error(`[release] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
