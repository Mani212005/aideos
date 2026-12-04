/**
 * File Description: Refuses tracked personal film packages, generated film sources and literal long dashes.
 * Inputs and outputs: Git index -> policy violations and an exit status.
 * Used by: the static CI job and scripts/check_tracked_sources.test.ts.
 */

import path from "node:path";
import { REPO_ROOT } from "../backend/paths";
import { execFileSyncBounded, spawnSyncBounded } from "../backend/proc";

const packageFiles = [
  "videos/",
  "src/dl/films/",
  "src/dl/activeFilm.ts",
  "src/dl/scene/assets/svgSources.generated.ts",
  ":(exclude)videos/.gitkeep",
  ":(exclude)videos/README.md",
  ":(exclude)src/dl/films/README.md",
];

/** Returns every staged path reserved for local packages or generated output. */
function trackedPackageFiles(root: string): string[] {
  return execFileSyncBounded("git", ["ls-files", "--cached", "-z", "--", ...packageFiles], {
    cwd: root,
    encoding: "utf8",
  }).split("\0").filter(Boolean);
}

/** Lists tracked text with a raw en dash or em dash without printing the text itself. */
function trackedLongDashFiles(root: string): string[] {
  const result = spawnSyncBounded("git", ["grep", "--cached", "-Ilz", "-e", "\u2013", "-e", "\u2014", "--", "."], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status === 1) return [];
  if (result.status !== 0) throw new Error(result.stderr.trim() || "git grep could not check the index");
  return result.stdout.split("\0").filter(Boolean);
}

/** Inspects the index without opening local package files or following working-tree symlinks. */
export function checkTrackedSources(root: string): string[] {
  const packageViolations = trackedPackageFiles(root);
  if (packageViolations.length > 0) {
    return packageViolations.map((file) => `${JSON.stringify(file)}: personal and generated film files must stay untracked`);
  }
  return trackedLongDashFiles(root).map((file) => `${JSON.stringify(file)}: use a hyphen or a Unicode escape for a long dash`);
}

/** Reports repository policy violations and sets the static check's exit code. */
function main(): void {
  const violations = checkTrackedSources(REPO_ROOT);
  if (violations.length > 0) {
    console.error(`[tracked-sources] ${violations.join("\n[tracked-sources] ")}`);
    process.exitCode = 1;
    return;
  }
  console.log("[tracked-sources] The Git index contains no personal film files, generated film sources or raw long dashes.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) main();
