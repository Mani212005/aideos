/**
 * File Description: Local release promotion, isolated stable clone setup and explicit film copying.
 * Inputs and outputs: release/setup/copy-film arguments -> checked renders, confirmed Git promotion or isolated clone/copy.
 * Used by: npm run release, npm run release:setup and bin/aideos-stable.
 */

import { DEFAULT_STUDIO_PORT } from "../src/dl/defaults";

import { environment as runtimeEnvironment } from "../backend/env";
import { REPO_ROOT as repositoryRoot } from "../backend/paths";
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
import { adoptProduction, ciInputs, loadGateEnvironment, productionInputs, reviewInputs, SOURCE_EXCLUDED, type GateEnvironment, type ProducedOutput } from "./releaseGateInputs";
import { defaultEngineDir, ENGINE_BINARIES, installEngineBinaries, verifyEngineDir, type VerifiedEngine } from "./releaseEngine";

const ROOT = repositoryRoot;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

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

/** Fetches every library music track (default scoring needs them) and each sound effect the package's film or design names into the private cache. */
async function fetchAudioForPackage(
  pkg: string,
  items: AudioItem[],
  fetchItem: (item: AudioItem, options?: { archiveCache?: Map<string, string> }) => Promise<unknown>,
): Promise<void> {
  const text = ["film.json", "reel/film.json", "design/design.json"]
    .map((name) => path.join(pkg, name)).filter((file) => fs.existsSync(file))
    .map((file) => fs.readFileSync(file, "utf8")).join("\n");
  const named = new Set([...text.matchAll(/"item"\s*:\s*"([^"]+)"/g)].map((match) => match[1]));
  const archiveCache = new Map<string, string>();
  try {
    for (const item of items) {
      if (item.url && (item.kind === "music" || named.has(item.id))) await fetchItem(item, { archiveCache });
    }
  } finally {
    for (const zipPath of archiveCache.values()) {
      try { fs.rmSync(zipPath, { force: true }); } catch { /* best-effort cleanup */ }
    }
  }
}

/** What the acceptance gates share with the release: the gate ledger, how to hash gate inputs, and the captain's approval step. */
interface AcceptanceContext {
  ledger: GateLedger;
  /** Thresholds and config the gates run against; an Error makes every gate run unkeyed, as before. */
  environment: GateEnvironment | Error;
  approve: () => Promise<void>;
}

/** Prints the complete MP4 paths the captain must watch. */
function printWatchLines(outputs: ProducedOutput[]): void {
  for (const output of outputs) console.log(`WATCH ${output.format}: ${output.path} (${output.durationSec.toFixed(2)} seconds)`);
}

/** Runs full CI and a complete, music-backed production on a private copy of the chosen film, then the reviews and the captain's approval, each gate through the ledger. */
async function acceptance(source: string, evidence: string, context: AcceptanceContext): Promise<void> {
  const videos = path.join(evidence, "videos");
  fs.mkdirSync(videos);
  runtimeEnvironment.AIDEOS_PROJECT_ROOT = ROOT;
  runtimeEnvironment.AIDEOS_VIDEOS_DIR = videos;
  runtimeEnvironment.AIDEOS_CI_ARTIFACTS = path.join(evidence, "ci");
  runtimeEnvironment.AIDEOS_DELIVERY_DIR = path.join(evidence, "delivery");
  runtimeEnvironment.AIDEOS_CHANNELS_DIR = path.join(evidence, "channels");
  runtimeEnvironment.AIDEOS_SECRETS_DIR = path.join(evidence, "secrets");
  runtimeEnvironment.AIDEOS_SETTINGS_DIR = path.join(evidence, "settings");
  const sourceHashBefore = hashTree(source);
  const environment = (): GateEnvironment => { if (context.environment instanceof Error) throw context.environment; return context.environment; };
  const tsx = path.join(ROOT, "node_modules/.bin/tsx");
  let pkg = "";
  let outputs: ProducedOutput[] = [];
  await runReleaseGates(context.ledger, {
    ci: {
      inputs: () => ciInputs(environment()),
      run: () => run("npm", ["run", "ci"]),
      evidence: () => (fs.existsSync(runtimeEnvironment.AIDEOS_CI_ARTIFACTS as string) ? [dirEvidence(runtimeEnvironment.AIDEOS_CI_ARTIFACTS as string)] : []),
    },
    production: {
      inputs: () => productionInputs(source, environment()),
      run: async () => {
        const { getVideosDir } = await import("../backend/videoPackageLoader");
        const { parseFilm } = await import("../src/dl/schema");
        const { runProduction } = await import("../backend/pipeline/run");
        const { readFilm } = await import("../backend/pipeline/filmStore");
        const { fetchAudioItem, loadAudioLibrary } = await import("../backend/audioLibrary/library");
        checkCopyTree(source);
        const film = parseFilm(JSON.parse(fs.readFileSync(path.join(source, "film.json"), "utf8")));
        pkg = path.join(getVideosDir(), film.id);
        fs.cpSync(source, pkg, { recursive: true, errorOnExist: true, force: false,
          filter: (file) => !SOURCE_EXCLUDED.includes(path.basename(file)) });
        await fetchAudioForPackage(pkg, loadAudioLibrary().items, fetchAudioItem);
        const script = fs.readFileSync(path.join(pkg, "script.md"), "utf8");
        const missingNarration = ["voiceover.wav", "voiceover_words.json", "captions.vtt", "narration.json"]
          .filter((file) => !fs.existsSync(path.join(pkg, file)));
        requireThat(
          missingNarration.length === 0,
          `Acceptance needs a real narrated package; missing: ${missingNarration.join(", ")}.`,
        );
        const result = await runProduction({
          slug: film.id, title: film.title, script, formats: ["long", "reel"],
          resume: true, keepRecordedNarration: true, force: ["render", "verify"], skipAgent: true,
          design: "inline", deviceCaller: null,
          ttsBackend: "vcd",
          // The acceptance film is a prepared release package re-rendered by this gate, not a film the owner authors.
          exemptFromOwnerApproval: true,
        }, (event) => console.log(`[acceptance] ${event.stage}: ${event.message}`));
        fs.writeFileSync(path.join(evidence, "production.json"), JSON.stringify(result, null, 2));
        requireThat(result.status === "completed", `Acceptance stopped at ${result.status}: ${result.nextSteps?.join("\n") || "see production.json"}. Prepare the film before retrying.`);
        requireThat(result.outputs.length === 2 && result.outputs.some((output) => output.format === "long") && result.outputs.some((output) => output.format === "reel"), "Both full formats are required.");
        const produced = readFilm(film.id);
        const reelPath = path.join(pkg, "reel/film.json");
        const reel = fs.existsSync(reelPath) ? parseFilm(JSON.parse(fs.readFileSync(reelPath, "utf8"))) : produced;
        for (const delivered of [produced, reel]) requireThat(delivered?.soundtrack?.sections.length || delivered?.music, "Both acceptance formats must have music. Prepare a scored package before release.");
        requireThat(result.warnings.length === 0, `Acceptance warnings block release:\n${result.warnings.join("\n")}`);
        outputs = result.outputs as ProducedOutput[];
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

/** Gates promotion on current main, full checks, complete renders and explicit captain watch approval. */
async function release(version: string, options: { acceptance: string; dryRun?: boolean; stablePath?: string; engineDir?: string; resumeGates?: string }): Promise<void> {
  const resumeDir = options.resumeGates ? path.resolve(options.resumeGates) : "";
  requireThat(!resumeDir || (fs.existsSync(resumeDir) && fs.statSync(resumeDir).isDirectory()), `--resume-gates needs an earlier release evidence directory: ${resumeDir}`);
  const head = preflightMain();
  const tag = validateVersion(version);
  const metadataProblems = releaseMetadataProblems(version, ROOT);
  requireThat(metadataProblems.length === 0, metadataProblems.join("\n"));
  const stableDir = path.resolve(options.stablePath || setting(ROOT, "stablePath") || path.join(os.homedir(), "aideos-stable"));
  const hasStable = fs.existsSync(stableDir);
  if (hasStable) checkStableClone(stableDir, head);
  else requireThat(!options.stablePath && !setting(ROOT, "stablePath"), "Configured stable clone is missing; restore it before promotion.");
  const engineDir = options.engineDir ? path.resolve(options.engineDir) : defaultEngineDir(ROOT);
  const engine = verifyEngineDir(engineDir, { expectedCommit: head });
  runtimeEnvironment.AIDEOS_RENDER_BIN = engine.renderBin;
  const evidence = fs.mkdtempSync(path.join(os.tmpdir(), `aideos-release-${version}-`));
  console.log(`Acceptance evidence (retained): ${evidence}`);
  const ledger = new GateLedger({
    version, commit: head, recordFile: path.join(evidence, RECORD_FILE), resume: Boolean(resumeDir),
    previous: resumeDir ? loadGateRecord(path.join(resumeDir, RECORD_FILE), version) : null,
    log: console.log, warn: (line) => console.error(`[release] ${line}`),
  });
  const environment = await loadGateEnvironment().catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
  await acceptance(path.resolve(options.acceptance), evidence, { ledger, environment, approve: () => confirm(`WATCHED AND APPROVE ${tag}`) });
  requireThat(preflightMain() === head, "main changed during acceptance; rerun the release.");
  validateVersion(version);
  if (hasStable) checkStableClone(stableDir, head);
  const verifiedEngine = verifyEngineDir(engineDir, { expectedCommit: head });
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
          `npm --prefix ${quote(stableDir)} ci`,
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
    run("npm", ["ci"], stableDir, isolatedEnv(stableDir, path.join(stableDir, "videos")));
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
  else console.log(`cargo build --locked --release --manifest-path ${quote(path.join(dir, "native/Cargo.toml"))} -p aideos-render -p aideos-encode`);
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
  const verifiedForStable = engine ? verifyEngineDir(engine.dir, { expectedCommit: stableHead }) : null;
  for (const name of ["videos", "data"]) fs.mkdirSync(path.join(dir, name), { recursive: true });
  run("npm", ["ci"], dir, isolatedEnv(dir, path.join(dir, "videos")));
  if (verifiedForStable) installEngineBinaries(verifiedForStable, dir);
  else run("cargo", ["build", "--locked", "--release", "--manifest-path", "native/Cargo.toml", "-p", "aideos-render", "-p", "aideos-encode"], dir);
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
  .option("--engine-dir <path>", "directory with verified aideos-render and aideos-encode (optional SHA256SUMS)")
  .option("--dry-run", "run all acceptance gates without promotion")
  .option("--resume-gates <evidence-dir>", "reuse gates that PASSED in an earlier attempt of this version (same commit, film bytes and gate configuration); later gates and the approval always run")
  .action(release);
program.command("setup").option("--path <path>", "new stable clone", path.join(os.homedir(), "aideos-stable"))
  .option("--bin-dir <path>", "launcher directory", path.join(os.homedir(), ".local/bin"))
  .option("--engine-dir <path>", "directory with verified aideos-render and aideos-encode (optional SHA256SUMS)")
  .option("--apply", "confirm and apply the printed plan").option("--dry-run", "print setup plan only").action(setup);
program.command("copy-film <slug>").option("--overwrite", "replace matching files in an existing package")
  .option("--dry-run", "print without copying").action(copyFilm);
program.parseAsync().catch((error: unknown) => {
  console.error(`[release] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
