/**
 * File Description: Identifies documentation-only pull requests that can skip rust, unit, lavapipe and journeys. PR risk is reported separately in shadow mode.
 * Inputs and outputs: git diff or PR file list -> the shared test decision, risk rating, reasons, and Markdown summary.
 * Used by: .github/workflows/ci.yml (changes job) and scripts/ciChanges.test.ts.
 */

import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Maximum number of changed files before PR risk is classified as High (top quartile of last 37 PRs).
export const MAX_FILES_THRESHOLD = 25;

// Only these notes inside source and asset directories are known to be unused by the suites.
// In particular, lens PLAYBOOK.md files, examples and test fixtures must run the tests.
const STANDALONE_NOTES = new Set([
  "backend/review/fonts/README.md",
  "editor/front/README.md",
  "native/fonts/README.md",
  "src/dl/scene/rigs/NOTICE.md",
  "videos/README.md",
]);

// The journeys decision is shared by all four expensive jobs. Unknown paths require a full run.
export function isJourneysSkippable(file) {
  // backend/filmGuide.ts reads the guide and scripts/releaseChangelog.test.ts reads the changelog.
  if (file === "docs/DIRECTOR_GUIDE.md" || file === "docs/CHANGELOG.md") return false;
  if (file === "LICENSE" || STANDALONE_NOTES.has(file)) return true;
  if (file.endsWith(".md")) {
    return (
      !file.includes("/") ||
      file.startsWith("docs/") ||
      file.startsWith(".agents/skills/") ||
      file === ".github/PULL_REQUEST_TEMPLATE.md" ||
      file.startsWith(".github/PULL_REQUEST_TEMPLATE/") ||
      file.startsWith(".github/ISSUE_TEMPLATE/")
    );
  }
  if (/^\.github\/ISSUE_TEMPLATE\/[^/]+\.ya?ml$/.test(file)) return true;
  const media = file.startsWith("docs/media/");
  if (media || file.startsWith("docs/evidence/")) {
    if (/\.(png|jpe?g|gif|webp|avif|svg)$/i.test(file)) return true;
    return media && /\.(mp4|webm|mov|mp3|wav|ogg|m4a)$/i.test(file);
  }
  return false;
}

// Checks if a changed file is considered render code.
function isRenderFile(file) {
  if (file.startsWith("backend/pipeline/render")) return true;
  if (file.startsWith("backend/scene/renderStill")) return true;
  if (file.startsWith("backend/lookPlan/render")) return true;
  if (file.startsWith("backend/allCheck/render")) return true;
  if (file === "scripts/render_active.ts") return true;
  if (file === "render.yaml") return true;
  // The native renderer and encoder draw and encode every render journey, so a change there is render code.
  if (file.startsWith("native/")) return true;
  return false;
}

// Checks if a changed file is considered stage or scene code.
export function isStageFile(file) {
  if (file === "src/dl/scene" || file.startsWith("src/dl/scene/")) return true;
  if (file.startsWith("src/dl/Scene")) return true;
  if (file === "backend/testSupport/fixtures/stillTalking" || file.startsWith("backend/testSupport/fixtures/stillTalking/")) return true;
  return false;
}

// Checks if a changed file is considered golden code or baseline.
function isGoldenFile(file) {
  if (file.startsWith("backend/journeys/nativeGoldens")) return true;
  if (file.startsWith("backend/journeys/goldens/")) return true;
  return false;
}

// Checks if a changed file is a GitHub Actions workflow or configuration.
export function isWorkflowFile(file) {
  return file === ".github" || file.startsWith(".github/");
}

// Checks if a changed file is a project dependency or lockfile.
function isDependencyFile(file) {
  return (
    file === "package.json" ||
    file === "package-lock.json" ||
    file === "editor/package.json" ||
    file === "editor/package-lock.json"
  );
}

// Server route files of the Studio, where a mistake can expose the local server.
const SECURITY_SENSITIVE_FILES = [
  "editor/vite.config.ts",
  "backend/preview/previewRoutes.ts",
  "backend/preview/cinemaRoutes.ts",
  "backend/preview/voiceBoothRoutes.ts",
  "backend/youtube/routes.ts",
  "backend/studioChat/routes.ts",
  "backend/agentRun/mcpRoute.ts",
];

// Checks if a changed file touches security-sensitive server routes: the files above and everything under backend/server/.
function isSecuritySensitiveFile(file) {
  return SECURITY_SENSITIVE_FILES.includes(file) || file.startsWith("backend/server/");
}

// Checks if a changed file is documentation only.
export function isDocFile(file) {
  if (file === "docs" || file.startsWith("docs/")) {
    return true;
  }
  if (file.endsWith(".md")) {
    return true;
  }
  const basename = file.split("/").pop() ?? "";
  if (basename.startsWith("LICENSE")) {
    return true;
  }
  return false;
}

// A partial or malformed list cannot establish that every change is documentation.
function hasFileList(files) {
  return Array.isArray(files) && files.length > 0 && files.every((file) => typeof file === "string" && file.length > 0);
}

// Computes a rule-based PR risk label (High, Medium, Low) and reasons in shadow mode.
export function computeRisk({ event, files, error }) {
  if (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    return {
      risk: "High",
      reasons: [`git error: ${errorMsg}`],
    };
  }

  if (event !== "pull_request") {
    return {
      risk: "High",
      reasons: [`non-pull_request event: ${event || "unknown"}`],
    };
  }

  if (!hasFileList(files)) {
    return {
      risk: "High",
      reasons: ["empty or missing changed files list or invalid path"],
    };
  }

  const highReasons = [];

  if (files.length > MAX_FILES_THRESHOLD) {
    highReasons.push(`touches more than ${MAX_FILES_THRESHOLD} files (${files.length} changed)`);
  }

  const renderFiles = files.filter(isRenderFile);
  if (renderFiles.length > 0) {
    highReasons.push(`touches render code (${renderFiles.slice(0, 2).join(", ")}${renderFiles.length > 2 ? `, +${renderFiles.length - 2} more` : ""})`);
  }

  const stageFiles = files.filter(isStageFile);
  if (stageFiles.length > 0) {
    highReasons.push(`touches stage code (${stageFiles.slice(0, 2).join(", ")}${stageFiles.length > 2 ? `, +${stageFiles.length - 2} more` : ""})`);
  }

  const goldenFiles = files.filter(isGoldenFile);
  if (goldenFiles.length > 0) {
    highReasons.push(`touches golden code (${goldenFiles.slice(0, 2).join(", ")}${goldenFiles.length > 2 ? `, +${goldenFiles.length - 2} more` : ""})`);
  }

  const workflowFiles = files.filter(isWorkflowFile);
  if (workflowFiles.length > 0) {
    highReasons.push(`touches workflows (${workflowFiles.slice(0, 2).join(", ")}${workflowFiles.length > 2 ? `, +${workflowFiles.length - 2} more` : ""})`);
  }

  const depFiles = files.filter(isDependencyFile);
  if (depFiles.length > 0) {
    highReasons.push(`touches dependencies or lockfiles (${depFiles.join(", ")})`);
  }

  const securityFiles = files.filter(isSecuritySensitiveFile);
  if (securityFiles.length > 0) {
    highReasons.push(`touches security-sensitive server routes (${securityFiles.slice(0, 2).join(", ")}${securityFiles.length > 2 ? `, +${securityFiles.length - 2} more` : ""})`);
  }

  if (highReasons.length > 0) {
    return {
      risk: "High",
      reasons: highReasons,
    };
  }

  const nonDocFiles = files.filter((f) => !isDocFile(f));
  if (nonDocFiles.length === 0) {
    return {
      risk: "Low",
      reasons: ["all changed files are documentation"],
    };
  }

  return {
    risk: "Medium",
    reasons: [`modifies ${files.length} file(s) outside high-risk boundaries`],
  };
}

// Pure classifier that determines whether the journeys suite would run or skip, and computes risk rating.
export function classify({ event, files, error }) {
  // Fail-safe 1-3: git diff error, non-pull_request event, or empty/invalid file list.
  if (error || event !== "pull_request" || !hasFileList(files)) {
    const { risk, reasons } = computeRisk({ event, files, error });
    return {
      journeys: "true",
      risk,
      riskReasons: reasons,
      reasons,
    };
  }

  // Fail-safe 4: Diff over 300 files
  if (files.length > 300) {
    return {
      journeys: "true",
      risk: "High",
      riskReasons: [`more than 300 files changed (${files.length})`],
      reasons: [`more than 300 files changed (${files.length})`],
    };
  }

  const journeysTriggers = files.filter((f) => !isJourneysSkippable(f));

  const journeysRun = journeysTriggers.length > 0;

  const reasons = [];
  if (journeysRun) {
    const sample = journeysTriggers.slice(0, 3).join(", ");
    reasons.push(`journeys: triggered by ${journeysTriggers.length} file(s) (${sample}${journeysTriggers.length > 3 ? ", ..." : ""})`);
  } else {
    reasons.push("journeys: documentation only");
  }

  const risk = computeRisk({ event, files, error });

  return {
    journeys: journeysRun ? "true" : "false",
    risk: risk.risk,
    riskReasons: risk.reasons,
    reasons,
  };
}

// Groups a list of file paths by top-level area and returns counts and sorted file lists.
export function groupFilesByArea(files) {
  const groups = new Map();
  for (const file of files) {
    if (!file) continue;
    const parts = file.split("/");
    const area = parts.length > 1 ? parts[0] : "(root)";
    if (!groups.has(area)) {
      groups.set(area, []);
    }
    groups.get(area).push(file);
  }
  return groups;
}

// Formats a Markdown job summary with changed files by area and the job decisions.
export function formatJobSummary({ files, classification, event, error }) {
  const lines = [];
  lines.push("## Changed Files Analysis");
  lines.push("");

  if (error) {
    lines.push("> [!WARNING]");
    lines.push(`> Git diff encountered an error: ${error instanceof Error ? error.message : String(error)}`);
    lines.push("> All CI jobs will run as a fail-safe default.");
    lines.push("");
  } else if (event && event !== "pull_request") {
    lines.push(`**Event**: \`${event}\` (all CI jobs run on non-pull_request events)`);
    lines.push("");
  }

  if (files && files.length > 0) {
    lines.push(`### Changed files by area (${files.length} total)`);
    lines.push("");
    const groups = groupFilesByArea(files);
    const sortedAreas = [...groups.keys()].sort();
    for (const area of sortedAreas) {
      const areaFiles = groups.get(area);
      lines.push(`- **${area}** (${areaFiles.length} ${areaFiles.length === 1 ? "file" : "files"}):`);
      for (const f of areaFiles) {
        lines.push(`  - \`${f}\``);
      }
    }
    lines.push("");
  } else if (!error && event === "pull_request") {
    lines.push("No changed files detected.");
    lines.push("");
  }

  lines.push("### PR Risk Rating (Shadow Mode)");
  lines.push("");
  lines.push(`- **Risk Level**: **${classification.risk || "Medium"}**`);
  for (const reason of classification.riskReasons || []) {
    lines.push(`- **Reason**: ${reason}`);
  }
  lines.push("");
  lines.push("*Note: In shadow mode, this rating is for observation only and does not gate or block PRs.*");
  lines.push("");

  lines.push("### Job decisions");
  lines.push("");
  lines.push("| Job | Decision | Reason |");
  lines.push("| --- | --- | --- |");

  const decision = classification.journeys === "false" ? "skip" : "run";

  const reason = classification.reasons.find((r) => r.startsWith("journeys:")) ||
    classification.reasons[0] || "classifier decision";

  for (const job of ["rust", "unit", "lavapipe", "journeys"]) {
    lines.push(`| ${job} | ${decision} | ${reason.replace(/^journeys:\s*/, "")} |`);
  }
  lines.push("");
  lines.push("*Note: static always runs and all-green reports on every run.*");

  return lines.join("\n");
}

// Main entry point that reads git changes, executes classification, and writes CI outputs.
export async function run() {
  const event = process.env.EVENT_NAME || process.env.GITHUB_EVENT_NAME;
  const baseSha = process.env.BASE_SHA;
  const headSha = process.env.HEAD_SHA;

  let files = [];
  let error = null;

  if (event === "pull_request") {
    if (!baseSha || !headSha) {
      error = "Missing BASE_SHA or HEAD_SHA environment variable for pull_request diff";
    } else {
      try {
        const stdout = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", `${baseSha}...${headSha}`], {
          encoding: "utf8",
          maxBuffer: 10 * 1024 * 1024,
        });
        // Preserve both sides of renames and exact names, including trailing whitespace.
        files = stdout.split("\0").filter(Boolean);
      } catch (err) {
        error = err;
      }
    }
  }

  const classification = classify({ event, files, error });
  const summaryMarkdown = formatJobSummary({ files, classification, event, error });

  console.log(summaryMarkdown);

  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `journeys=${classification.journeys}\n`);
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summaryMarkdown}\n`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  run().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
