/**
 * File Description: Validates proof scenario headers (# Stand-in:), detects hidden stand-ins or fake model/work files, checks PR honesty lines ("How this film shows the change" with times, Shown for real, Stand-in, Not shown), identifies model-changing PRs, and enforces that proof-system changes come alone.
 * Inputs and outputs: Scenario shell script source, PR body markdown, video duration, or changed file list -> parsed declarations or a refusal explaining what is missing or dishonest.
 * Used by: scripts/proof/record.sh, scripts/proof/record-mac.mjs, scripts/proof/pr.mjs, scripts/proof/pr.test.ts.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Runtime directories whose non-test changes require a proof film driven by a real model. */
export const MODEL_CHANGE_PREFIXES = [
  "backend/team/",
  "backend/agentRun/",
  "backend/agentBridge/",
  "backend/storyboard/",
  "backend/studioChat/",
];

/** Files that belong to the proof check or recorder itself (must change alone, never mixed with product code). */
export const PROOF_SYSTEM_FILES = new Set([
  ".github/workflows/record-proof.yml",
  "scripts/proof/pr.mjs",
  "scripts/proof/scenario.mjs",
  "scripts/proof/scenario.d.mts",
  "scripts/proof/definitions.mjs",
  "scripts/proof/record.sh",
  "scripts/proof/record-mac.mjs",
  "scripts/proof/record-mac.ts",
  "scripts/proof/pr.test.ts",
]);

const NON_RUNTIME_FILE = /\.(?:test|journey|live)\.[cm]?[jt]sx?$|\.md$/i;
const MAX_STAND_IN_LENGTH = 120;

/** True when a PR changes runtime code controlling how models run or coordinate. */
export function touchesModelCode(files) {
  return files.some(
    (file) => !NON_RUNTIME_FILE.test(file) && MODEL_CHANGE_PREFIXES.some((prefix) => file.startsWith(prefix)),
  );
}

/** True when a file is part of the proof check or recorder itself (excluding individual feature demo scripts). */
export function isProofSystemFile(file, ciDiffTouchesProof = false) {
  if (PROOF_SYSTEM_FILES.has(file)) return true;
  if (file === ".github/workflows/ci.yml" && ciDiffTouchesProof) return true;
  return false;
}

/** True when a file is allowed alongside proof-system changes (other proof-system files, proof docs, or proof demo scripts). */
function isProofRelatedFile(file, ciDiffTouchesProof = false) {
  if (isProofSystemFile(file, ciDiffTouchesProof)) return true;
  if (file === "docs/PR_PROOF.md") return true;
  if (/^scripts\/proof\/[^/]+\.sh$/.test(file)) return true;
  return false;
}

/** Refuses any PR that mixes changes to the proof check/recorder with product code changes. */
export function assertProofChangesAlone(files, ciDiffTouchesProof = false) {
  const proofFiles = files.filter((file) => isProofSystemFile(file, ciDiffTouchesProof));
  if (proofFiles.length === 0) return;
  const productFiles = files.filter((file) => !isProofRelatedFile(file, ciDiffTouchesProof));
  if (productFiles.length > 0) {
    throw Error(
      `Changes to the proof check or recorder (${proofFiles.join(", ")}) must come in a pull request of their own, without product code changes (${productFiles.slice(0, 4).join(", ")}).`,
    );
  }
}

/** Parses the mandatory `# Stand-in: <value>` declaration from the first 25 lines of a proof scenario. */
export function parseStandInHeader(source, file = "scenario") {
  const header = source.split(/\r?\n/).slice(0, 25);
  for (const line of header) {
    const match = /^\s*#\s*Stand-in:[ \t]*(.*)$/i.exec(line);
    if (!match) continue;
    const standIn = match[1].trim();
    if (!standIn) {
      throw Error(`${file}: "# Stand-in:" header cannot be empty. List every stand-in or prepared data, or write "# Stand-in: none".`);
    }
    if (standIn.length > MAX_STAND_IN_LENGTH) {
      throw Error(`${file}: "# Stand-in:" header is too long (${standIn.length} chars; keep it at most ${MAX_STAND_IN_LENGTH} chars so the on-screen banner stays readable).`);
    }
    return { standIn, isNone: /^none\.?$/i.test(standIn) };
  }
  throw Error(`${file}: missing "# Stand-in:" header. Declare what is a stand-in or prepared data in the header (or "# Stand-in: none").`);
}

const MODEL_STAND_IN_PATTERNS = [
  { label: "fakeClaude helper", pattern: /\b(?:fakeClaude|installFakeClaude|installFakeOpencode|installFakeCodex|installFakeAgy|onlyFakeClaude)\b/ },
  { label: "FAKE_* maker env var", pattern: /\bFAKE_(?:CLAUDE|OPENCODE|CODEX|AGY)\b/ },
  { label: "testSupport fake helper", pattern: /backend\/testSupport\/fake/ },
  {
    label: "hand-written work.json",
    pattern: /(?:writeFile(?:Sync)?|appendFile(?:Sync)?|copyFile(?:Sync)?|\bcp\b|\btee\b|\bcat\b|\becho\b|>\s*)[^\n]*(?<![A-Za-z0-9_])work\.json(?![A-Za-z0-9_])/,
  },
  {
    label: "hand-written take.json",
    pattern: /(?:writeFile(?:Sync)?|appendFile(?:Sync)?|copyFile(?:Sync)?|\bcp\b|\btee\b|\bcat\b|\becho\b|>\s*)[^\n]*(?<![A-Za-z0-9_])take\.json(?![A-Za-z0-9_])/,
  },
  {
    label: "fake maker executable",
    pattern: /(?:writeFile(?:Sync)?\([^)\n]*|(?:\btee\b|\bcp\b|\bcat\b[^\n]*>|>\s*|chmod\s+\+x)[^\n]*)(?:['"`/\\])(?:claude|codex|opencode|agy)(?:['"`\s;)]|$)/,
  },
];

const AUDIO_STAND_IN_PATTERNS = [
  { label: "synthetic audio library override", pattern: /\bAIDEOS_AUDIO_LIBRARY\b/ },
  { label: "generated sine or silent audio", pattern: /\b(?:anullsrc|sine=(?:frequency=|f=|[0-9]))/ },
  { label: "generated WAV tone in code", pattern: /\bencodeWav\b[\s\S]*\bMath\.sin\b|\bMath\.sin\b[\s\S]*\bencodeWav\b/ },
];

const OTHER_STAND_IN_PATTERNS = [
  { label: "testSupport stand-in helper", pattern: /\b(?:fakeGoogle|fakeVcd|fakeKokoro|farmStub|s3ObjectStoreDouble|soundtrackTones|fixtureProduction)\b/ },
];

const HELPER_EXTENSIONS = ["", ".ts", ".mts", ".cts", ".mjs", ".js", ".cjs", ".sh"];

function stripCommentLines(source) {
  return source
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:#|\/\/)/.test(line))
    .join("\n");
}

function normalizeProofPath(candidate) {
  const cleaned = path.posix.normalize(candidate.replaceAll("\\", "/").replace(/^\/+/, ""));
  if (!cleaned.startsWith("scripts/proof/") || cleaned.includes("/../") || PROOF_SYSTEM_FILES.has(cleaned)) return null;
  return cleaned;
}

function resolveProofFile(baseFile, rawRef, readFile) {
  const trimmed = rawRef.trim().replace(/^['"`]|['"`]$/g, "");
  if (!trimmed || /^[a-z]+:\/\//i.test(trimmed)) return null;
  const baseDir = baseFile.includes("/") ? path.posix.dirname(baseFile) : "scripts/proof";
  const baseCandidate = trimmed.startsWith("scripts/proof/") ? trimmed : path.posix.join(baseDir, trimmed);
  for (const ext of HELPER_EXTENSIONS) {
    if (ext && /\.(?:[cm]?[jt]s|sh)$/.test(baseCandidate)) continue;
    const normalized = normalizeProofPath(baseCandidate + ext);
    if (!normalized) continue;
    const text = readFile(normalized);
    if (typeof text === "string") return { file: normalized, source: text };
  }
  return null;
}

/** Extracts candidate helper file references under scripts/proof from a scenario shell script. */
function extractScriptHelperRefs(source) {
  const code = stripCommentLines(source);
  const refs = new Set();
  const explicitPath = /(?:scripts\/proof\/|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?\/|\$\(dirname\s+[^)]+\)\/|\.\/)([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:[cm]?[jt]s|sh))\b/g;
  for (const match of code.matchAll(explicitPath)) {
    const full = match[0].startsWith("scripts/proof/") ? match[0] : match[1];
    refs.add(full);
  }
  return [...refs];
}

/** Extracts one level of local imports or sourced files from a helper under scripts/proof. */
function extractOneLevelImports(source) {
  const code = stripCommentLines(source);
  const refs = new Set();
  const jsImport = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["'](\.{1,2}\/[^"'\n]+|scripts\/proof\/[^"'\n]+)["']|(?:import|require)\(\s*["'](\.{1,2}\/[^"'\n]+|scripts\/proof\/[^"'\n]+)["']\s*\)/g;
  for (const match of code.matchAll(jsImport)) {
    refs.add(match[1] || match[2]);
  }
  const shSource = /(?:^|[;\n])\s*(?:source|\.)\s+["']?(\.{1,2}\/[^"'\s;]+|scripts\/proof\/[^"'\s;]+)["']?/gm;
  for (const match of code.matchAll(shSource)) {
    refs.add(match[1]);
  }
  return [...refs];
}

/** Scans a scenario script (or helper) for stand-in helpers, fake maker binaries, generated audio, or hand-written state files. */
export function findStandInFindings(source) {
  const code = stripCommentLines(source);
  const findings = [];
  for (const rule of MODEL_STAND_IN_PATTERNS) {
    if (rule.pattern.test(code)) findings.push({ kind: "model", label: rule.label });
  }
  for (const rule of AUDIO_STAND_IN_PATTERNS) {
    if (rule.pattern.test(code)) findings.push({ kind: "audio", label: rule.label });
  }
  for (const rule of OTHER_STAND_IN_PATTERNS) {
    if (rule.pattern.test(code)) findings.push({ kind: "other", label: rule.label });
  }
  return findings;
}

const DECLARES_MODEL_STAND_IN = /\b(?:model|maker|agent|claude|codex|opencode|agy|work\.json|take\.json|fake|stub|mock|scripted|canned|hardcoded|finished\s+work)\b/i;
const DECLARES_AUDIO_STAND_IN = /\b(?:sound|audio|voice|voiceover|music|sfx|sine|silent|tone|library)\b/i;

// Strips explicit negations like "real model" before checking whether `# Stand-in:` declares a model stand-in.
function withoutRealPhrases(text) {
  return text.replace(/\breal\s+(?:model|maker|agent|opencode|claude|codex|agy)\b/gi, "");
}

function defaultReadFile(rootDir) {
  if (!rootDir) return null;
  return (relPath) => {
    try {
      return readFileSync(path.join(rootDir, relPath), "utf8");
    } catch {
      return null;
    }
  };
}

/** Checks a scenario script (and any helper files it starts or imports one level deep under scripts/proof) against honesty and real-model rules. */
export function checkScenarioSource(source, options = {}) {
  const file = options.file || "scenario";
  const requireRealModel = Boolean(options.requireRealModel);
  const readFile = options.readFile ?? defaultReadFile(options.rootDir);
  const { standIn, isNone } = parseStandInHeader(source, file);
  const findings = [...findStandInFindings(source)];

  if (readFile) {
    const normalizedScenario = normalizeProofPath(file) || file;
    const seen = new Set([normalizedScenario]);
    const directHelpers = [];
    for (const ref of extractScriptHelperRefs(source)) {
      const resolved = resolveProofFile(normalizedScenario, ref, readFile);
      if (!resolved || seen.has(resolved.file)) continue;
      seen.add(resolved.file);
      directHelpers.push(resolved);
    }
    const allHelpers = [...directHelpers];
    for (const helper of directHelpers) {
      for (const ref of extractOneLevelImports(helper.source)) {
        const resolved = resolveProofFile(helper.file, ref, readFile);
        if (!resolved || seen.has(resolved.file)) continue;
        seen.add(resolved.file);
        allHelpers.push(resolved);
      }
    }
    for (const helper of allHelpers) {
      for (const finding of findStandInFindings(helper.source)) {
        findings.push({ kind: finding.kind, label: `${finding.label} in ${helper.file}` });
      }
    }
  }

  const modelFindings = findings.filter((f) => f.kind === "model");
  const audioFindings = findings.filter((f) => f.kind === "audio");
  const scrubbedStandIn = withoutRealPhrases(standIn);

  if (isNone && findings.length > 0) {
    const list = findings.map((f) => f.label).join(", ");
    throw Error(`${file}: declares "# Stand-in: none" but uses stand-in or prepared data (${list}). Declare it in "# Stand-in:" or remove it.`);
  }

  // Even when `# Stand-in:` is non-empty, every detected stand-in category must be honestly named.
  if (!isNone && modelFindings.length > 0 && !DECLARES_MODEL_STAND_IN.test(scrubbedStandIn)) {
    const list = modelFindings.map((f) => f.label).join(", ");
    throw Error(`${file}: "# Stand-in: ${standIn}" does not mention its model/work stand-in (${list}).`);
  }
  if (!isNone && audioFindings.length > 0 && !DECLARES_AUDIO_STAND_IN.test(scrubbedStandIn)) {
    const list = audioFindings.map((f) => f.label).join(", ");
    throw Error(`${file}: "# Stand-in: ${standIn}" does not mention its generated/stand-in audio (${list}).`);
  }

  if (requireRealModel) {
    if (modelFindings.length > 0) {
      const list = modelFindings.map((f) => f.label).join(", ");
      throw Error(`${file}: changes to how models work require a real model in the recording, not a stand-in (${list}).`);
    }
    if (!isNone && DECLARES_MODEL_STAND_IN.test(scrubbedStandIn)) {
      throw Error(`${file}: changes to how models work require a real model in the recording (declared Stand-in: ${standIn}).`);
    }
  }

  return { standIn, isNone, findings };
}

/** Strips HTML comments before parsing PR description lines. */
function stripHtmlComments(body) {
  return body.replace(/<!--[\s\S]*?-->/g, "");
}

/** Extracts one required honesty line from a PR body (ignoring HTML comments and rejecting blank values). */
function readHonestyLine(visible, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^[ \\t]*(?:[-*][ \\t]*)?(?:\\*\\*)?${escaped}(?:\\*\\*)?[ \\t]*:[ \\t]*(?:\\*\\*)?[ \\t]*([^\\r\\n]+?)[ \\t]*$`, "im");
  const match = pattern.exec(visible);
  return match ? match[1].trim() : "";
}

const STOP_SECTION_LINE = /^[ \t]*(?:#{1,6}[ \t]+|(?:[-*][ \t]*)?(?:\*\*)?(?:Shown for real|Stand-in|Not shown)(?:\*\*)?[ \t]*:|https:\/\/github\.com\/user-attachments\/assets\/)/i;

/**
 * Requires "How this film shows the change:" with 1 to 3 lines, each naming a timestamp (m:ss) inside the film's length.
 * Pass `durationSec` once the video is inspected to verify every timestamp falls inside [0, ceil(durationSec)].
 */
export function checkHowItShowsLines(body, durationSec) {
  const visible = stripHtmlComments(body);
  const lines = visible.split(/\r?\n/);
  const headingPattern = /^[ \t]*(?:#{1,6}[ \t]+)?(?:[-*][ \t]*)?(?:\*\*)?How this film shows the change(?:\*\*)?[ \t]*:[ \t]*(?:\*\*)?[ \t]*(.*)$/i;
  let headingIdx = -1;
  let inlineRest = "";
  for (let i = 0; i < lines.length; i++) {
    const match = headingPattern.exec(lines[i]);
    if (match) {
      headingIdx = i;
      inlineRest = match[1].trim();
      break;
    }
  }
  if (headingIdx === -1) {
    throw Error('PR text with a proof video must include "How this film shows the change:" with 1 to 3 timed lines (e.g. "0:14 ...").');
  }

  const entries = [];
  if (inlineRest) entries.push(inlineRest);
  for (let i = headingIdx + 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) {
      if (entries.length > 0) break;
      continue;
    }
    if (STOP_SECTION_LINE.test(raw)) break;
    entries.push(raw.trim().replace(/^(?:[-*]|\d+[.)])[ \t]+/, "").trim());
  }

  if (entries.length === 0) {
    throw Error('"How this film shows the change:" needs 1 to 3 lines, each with a time in the film (m:ss).');
  }
  if (entries.length > 3) {
    throw Error(`"How this film shows the change:" allows at most 3 lines (found ${entries.length}).`);
  }

  const maxSec = typeof durationSec === "number" && Number.isFinite(durationSec) ? Math.ceil(durationSec) : null;
  const parsed = [];
  for (const entry of entries) {
    const timestamps = [...entry.matchAll(/(?<![\d:])(\d+):([0-5]\d)(?!\d|:\d)/g)];
    if (timestamps.length === 0) {
      throw Error(`Each line under "How this film shows the change:" must name a time in m:ss (missing time in: "${entry}").`);
    }
    const textWithoutTimes = entry.replace(/(?<![\d:])\d+:[0-5]\d(?!\d|:\d)/g, "").replace(/[-\u2013\u2014:,.\s]/g, "");
    if (!textWithoutTimes) {
      throw Error(`Each line under "How this film shows the change:" must say what happens at that time ("${entry}").`);
    }
    const secondsList = [];
    for (const ts of timestamps) {
      const sec = Number(ts[1]) * 60 + Number(ts[2]);
      if (maxSec !== null && sec > maxSec) {
        throw Error(`Time ${ts[0]} in "How this film shows the change:" is outside the film's length (${durationSec.toFixed(1)}s).`);
      }
      secondsList.push(sec);
    }
    parsed.push({ text: entry, seconds: secondsList });
  }
  return parsed;
}

/** Requires "How this film shows the change:" (1-3 timed lines) plus `Shown for real:`, `Stand-in:`, and `Not shown:` beside a PR proof video. */
export function checkPrHonestyLines(body, durationSec) {
  const visible = stripHtmlComments(body);
  const shown = readHonestyLine(visible, "Shown for real");
  const standIn = readHonestyLine(visible, "Stand-in");
  const notShown = readHonestyLine(visible, "Not shown");
  const missing = [];
  if (!shown) missing.push("Shown for real:");
  if (!standIn) missing.push("Stand-in:");
  if (!notShown) missing.push("Not shown:");
  if (missing.length > 0) {
    throw Error(`PR text with a proof video must include three short lines (${missing.join(" ")} missing).`);
  }
  const howItShows = checkHowItShowsLines(body, durationSec);
  return { howItShows, shown, standIn, notShown };
}

/** Parses the JSON recording metadata embedded by record.sh (recorder) or record-mac.mjs (mac). */
export function parseRecordingMeta(description) {
  if (typeof description !== "string" || !description.trim()) return null;
  try {
    const parsed = JSON.parse(description);
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed.source === "mac" || parsed.source === "recorder") &&
      typeof parsed.demo === "string" &&
      parsed.demo.trim() &&
      typeof parsed.standIn === "string" &&
      parsed.standIn.trim()
    ) {
      return {
        source: parsed.source,
        demo: parsed.demo.trim(),
        standIn: parsed.standIn.trim(),
        ...(typeof parsed.speed === "string" ? { speed: parsed.speed } : {}),
      };
    }
  } catch {
    return null;
  }
  return null;
}

// CLI mode used by scripts/proof/record.sh: validates the scenario and prints its Stand-in line.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) {
    console.error("Usage: node scripts/proof/scenario.mjs <scenario.sh>");
    process.exit(2);
  }
  try {
    const rootDir = process.cwd();
    const rel = path.relative(rootDir, path.resolve(file)).replaceAll(path.sep, "/");
    const { standIn } = checkScenarioSource(readFileSync(file, "utf8"), { file: rel, rootDir });
    console.log(standIn);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
