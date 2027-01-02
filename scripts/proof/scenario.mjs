/**
 * File Description: Validates proof scenario headers (# Stand-in:), detects hidden stand-ins or fake model/work files, checks PR honesty lines (Shown for real / Stand-in / Not shown), and identifies model-changing PRs.
 * Inputs and outputs: Scenario shell script source, PR body markdown, or changed file list -> parsed Stand-in declaration or a refusal explaining what is missing or dishonest.
 * Used by: scripts/proof/record.sh, scripts/proof/pr.mjs, scripts/proof/pr.test.ts.
 */

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Runtime directories whose non-test changes require a proof film driven by a real model. */
export const MODEL_CHANGE_PREFIXES = [
  "backend/team/",
  "backend/agentRun/",
  "backend/agentBridge/",
  "backend/storyboard/",
  "backend/studioChat/",
];

const NON_RUNTIME_FILE = /\.(?:test|journey|live)\.[cm]?[jt]sx?$|\.md$/i;

/** True when a PR changes runtime code controlling how models run or coordinate. */
export function touchesModelCode(files) {
  return files.some(
    (file) => !NON_RUNTIME_FILE.test(file) && MODEL_CHANGE_PREFIXES.some((prefix) => file.startsWith(prefix)),
  );
}

/** Parses the mandatory `# Stand-in: <value>` declaration from the first 25 lines of a proof scenario. */
export function parseStandInHeader(source, file = "scenario") {
  const header = source.split(/\r?\n/).slice(0, 25);
  for (const line of header) {
    const match = /^\s*#\s*Stand-in:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const standIn = match[1].trim();
    if (!standIn) {
      throw Error(`${file}: "# Stand-in:" header cannot be empty. List every stand-in or prepared data, or write "# Stand-in: none".`);
    }
    return { standIn, isNone: /^none$/i.test(standIn) };
  }
  throw Error(`${file}: missing "# Stand-in:" header. Declare what is a stand-in or prepared data in the header (or "# Stand-in: none").`);
}

const MODEL_STAND_IN_PATTERNS = [
  { label: "fakeClaude helper", pattern: /\b(?:fakeClaude|installFakeClaude|installFakeOpencode|installFakeCodex|installFakeAgy|onlyFakeClaude)\b/ },
  { label: "FAKE_* maker env var", pattern: /\bFAKE_(?:CLAUDE|OPENCODE|CODEX|AGY)\b/ },
  { label: "testSupport fake helper", pattern: /backend\/testSupport\/fake/ },
  { label: "hand-written work.json", pattern: /work\.json/ },
  { label: "hand-written take.json", pattern: /take\.json/ },
  {
    label: "fake maker executable",
    pattern: /(?:writeFileSync|writeFile|cat\s+<<|>\s*["']?[^\s"']*\/|chmod\s+\+x[^\n]*)(?:claude|codex|opencode|agy)\b/,
  },
];

const OTHER_STAND_IN_PATTERNS = [
  { label: "testSupport stand-in helper", pattern: /\b(?:fakeGoogle|fakeVcd|fakeKokoro|farmStub|s3ObjectStoreDouble|soundtrackTones|fixtureProduction)\b/ },
  { label: "synthetic audio library override", pattern: /\bAIDEOS_AUDIO_LIBRARY\b/ },
  { label: "generated sine or silent audio", pattern: /\b(?:anullsrc|sine=frequency)\b/ },
];

/** Scans a scenario script for stand-in helpers, fake maker binaries, or hand-written state files. */
export function findStandInFindings(source) {
  // Ignore top-level shell comment lines (`# ...`), while still scanning inline Node/JS and shell code.
  const code = source
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  const findings = [];
  for (const rule of MODEL_STAND_IN_PATTERNS) {
    if (rule.pattern.test(code)) findings.push({ kind: "model", label: rule.label });
  }
  for (const rule of OTHER_STAND_IN_PATTERNS) {
    if (rule.pattern.test(code)) findings.push({ kind: "other", label: rule.label });
  }
  return findings;
}

const DECLARES_MODEL_STAND_IN = /\b(?:model|maker|agent|claude|codex|opencode|agy|work\.json|take\.json|fake|stub|mock|scripted|finished\s+work)\b/i;

/** Checks a scenario script's `# Stand-in:` header and body against honesty and real-model rules. */
export function checkScenarioSource(source, options = {}) {
  const file = options.file || "scenario";
  const requireRealModel = Boolean(options.requireRealModel);
  const { standIn, isNone } = parseStandInHeader(source, file);
  const findings = findStandInFindings(source);

  if (isNone && findings.length > 0) {
    const list = findings.map((f) => f.label).join(", ");
    throw Error(`${file}: declares "# Stand-in: none" but uses stand-in or prepared data (${list}). Declare it in "# Stand-in:" or remove it.`);
  }

  if (requireRealModel) {
    const modelFindings = findings.filter((f) => f.kind === "model");
    if (modelFindings.length > 0) {
      const list = modelFindings.map((f) => f.label).join(", ");
      throw Error(`${file}: changes to how models work require a real model in the recording, not a stand-in (${list}).`);
    }
    if (!isNone && DECLARES_MODEL_STAND_IN.test(standIn)) {
      throw Error(`${file}: changes to how models work require a real model in the recording (declared Stand-in: ${standIn}).`);
    }
  }

  return { standIn, isNone, findings };
}

/** Extracts one required honesty line from a PR body (e.g. `Shown for real: ...`). */
function readHonestyLine(body, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^\\s*(?:[-*]\\s*)?(?:\\*\\*)?${escaped}(?:\\*\\*)?\\s*:\\s*(?:\\*\\*)?\\s*(.+?)\\s*$`, "im");
  const match = pattern.exec(body);
  return match ? match[1].trim() : "";
}

/** Requires `Shown for real`, `Stand-in`, and `Not shown` lines beside a PR proof video. */
export function checkPrHonestyLines(body) {
  const shown = readHonestyLine(body, "Shown for real");
  const standIn = readHonestyLine(body, "Stand-in");
  const notShown = readHonestyLine(body, "Not shown");
  const missing = [];
  if (!shown) missing.push("Shown for real:");
  if (!standIn) missing.push("Stand-in:");
  if (!notShown) missing.push("Not shown:");
  if (missing.length > 0) {
    throw Error(`PR text with a proof video must include three short lines (${missing.join(" ")} missing).`);
  }
  return { shown, standIn, notShown };
}

/** Parses the `demo=<path>;stand-in=<value>` tag embedded by record.sh. */
export function parseRecordingMeta(description) {
  if (typeof description !== "string" || !description.trim()) return null;
  const demoMatch = /(?:^|;)demo=([^;]+)/.exec(description);
  const standInMatch = /(?:^|;)stand-in=([^;]+)/.exec(description);
  if (!demoMatch || !standInMatch) return null;
  return { demo: demoMatch[1].trim(), standIn: standInMatch[1].trim() };
}

// CLI mode used by scripts/proof/record.sh: validates the scenario and prints its Stand-in line.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) {
    console.error("Usage: node scripts/proof/scenario.mjs <scenario.sh>");
    process.exit(2);
  }
  try {
    const { standIn } = checkScenarioSource(readFileSync(file, "utf8"), { file });
    console.log(standIn);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
