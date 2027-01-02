/**
 * File Description: Apply the same evidence rule before opening a PR and inside the required static job: require honest source stamping (mac or verified recorder), Stand-in banners, "How this film shows the change" timed lines, Shown for real / Stand-in / Not shown lines, real-model scenarios for model changes, and proof-check changes in their own PR.
 * Inputs and outputs: Base, head, author and Markdown -> a checked claim or a playable, verified video.
 * Used by: ci.yml, record-proof.yml, record-mac.mjs and contributors.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { publicChanges } from "./definitions.mjs";
import {
  assertProofChangesAlone,
  checkPrHonestyLines,
  checkScenarioSource,
  parseRecordingMeta,
  touchesModelCode,
} from "./scenario.mjs";
import { isJourneysSkippable } from "../ciChanges.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
const repo = () => process.env.GITHUB_REPOSITORY || gh("repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner");
const sha = (ref) => git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}");

const changed = (range) => git("diff", "--no-renames", "--name-only", "-z", range).split("\0").filter(Boolean);

// True when the PR's diff to .github/workflows/ci.yml edits the PR proof verification step.
function ciDiffTouchesProof(range, files) {
  if (!files.includes(".github/workflows/ci.yml")) return false;
  const diff = git("diff", "-U3", range, "--", ".github/workflows/ci.yml");
  return /(?:scripts\/proof\/pr\.mjs|Verify PR proof|Install the video inspector|attestations:)/.test(diff);
}

// Compare both PR file sets so deleting or adding a feature file after recording also invalidates the proof.
function currentRecording(recorded, head, base) {
  if (recorded === head) return true;
  if (typeof recorded !== "string" || !/^[a-f0-9]{40}$/.test(recorded) || git("merge-base", recorded, head) !== recorded) return false;
  const upstream = sha(base);
  const paths = new Set([...changed(upstream + "..." + recorded), ...changed(upstream + "..." + head)]);
  return !changed(recorded + ".." + head).some((file) => paths.has(file) && !isJourneysSkippable(file));
}

function inspectVideoBytes(bytes, head, base = "origin/main") {
  const info = JSON.parse(execFileSync("ffprobe", [
    "-v", "error", "-protocol_whitelist", "pipe", "-f", "mov", "-select_streams", "v:0",
    "-count_packets", "-show_entries", "stream=duration,codec_name,pix_fmt,nb_read_packets:format_tags=comment,description", "-of", "json", "pipe:0",
  ], { input: bytes, encoding: "utf8", timeout: 15000 }));
  const video = info.streams?.[0];
  if (!Number(video?.nb_read_packets) || video.codec_name !== "h264" || video.pix_fmt !== "yuv420p" || !(video.duration >= 10 && video.duration <= 600)) {
    throw Error("Expected a 10-600 second H.264 recording (yuv420p).");
  }
  const recorded = info.format?.tags?.comment;
  if (!currentRecording(recorded, head, base)) throw Error("Record again from the current head " + head);
  const meta = parseRecordingMeta(info.format?.tags?.description);
  if (!meta) {
    throw Error("Video is missing truthful recording metadata (source: mac or recorder, demo script, and Stand-in). Record with scripts/proof/record-mac.mjs or record-proof.yml.");
  }
  return { duration: video.duration, recorded, meta };
}

// Verifies with GitHub's Sigstore provenance attestation that a video claiming `source: "recorder"` really came from record-proof.yml (refuses Mac films stamped as recorder).
function verifyRecorderAttestation(bytes, recorded) {
  const targetRepo = repo();
  const signerWorkflow = `${targetRepo}/.github/workflows/record-proof.yml`;
  const dir = mkdtempSync(path.join(tmpdir(), "aideos-proof-attest-"));
  const file = path.join(dir, "proof.mp4");
  try {
    writeFileSync(file, bytes);
    try {
      gh(
        "attestation", "verify", file,
        "--repo", targetRepo,
        "--signer-workflow", signerWorkflow,
        "--source-digest", recorded,
        "--deny-self-hosted-runners",
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
      throw Error(
        `Video claims to be made by the GitHub recorder (${signerWorkflow} at ${recorded}), but has no valid provenance attestation. A film made on a Mac must be recorded with scripts/proof/record-mac.mjs and stamped as mac (${detail}).`,
        { cause: error },
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function readAtRef(ref) {
  return (relPath) => {
    try {
      return git("show", `${ref}:${relPath}`);
    } catch {
      return null;
    }
  };
}

function verifyScenarioMatchesRecording(recorded, meta, requireRealModel) {
  let source;
  try {
    source = git("show", `${recorded}:${meta.demo}`);
  } catch (error) {
    throw Error(`Scenario script "${meta.demo}" does not exist at commit ${recorded}. Commit the demo script before recording.`, { cause: error });
  }
  const checked = checkScenarioSource(source, { file: meta.demo, requireRealModel, readFile: readAtRef(recorded) });
  if (checked.standIn !== meta.standIn) {
    throw Error(`Video Stand-in metadata ("${meta.standIn}") does not match ${meta.demo} ("${checked.standIn}").`);
  }
  return checked;
}

function inspect(bytes, head, base = "origin/main") {
  const { duration, recorded, meta } = inspectVideoBytes(bytes, head, base);
  verifyScenarioMatchesRecording(recorded, meta, false);
  console.log(`Verified ${duration}s ${meta.source} recording at ${recorded} (${meta.demo}, Stand-in: ${meta.standIn})\nSHA256 ${digest(bytes)}`);
}

// Retry transient transfer failures only. The local recording is always read-only.
async function transfer(url, options, read) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(120_000) });
      if (response.ok) return await read(response);
      if (![408, 429].includes(response.status) && response.status < 500) throw Error("GitHub rejected the transfer (" + response.status + ")");
    } catch (error) {
      if (!(error instanceof TypeError) && error.name !== "TimeoutError") throw error;
    }
    if (attempt === 3) throw Error("Transfer failed three times. Reuse the saved MP4 or the printed attachment block.");
    console.warn("Transfer interrupted. Retrying in " + attempt * 2 + " seconds.");
    await wait(attempt * 2000);
  }
}

async function upload(bytes, head) {
  const { recorded, meta } = inspectVideoBytes(bytes, head);
  if (meta.source === "recorder") verifyRecorderAttestation(bytes, recorded);
  inspect(bytes, head);
  const id = gh("api", "repos/" + repo(), "--jq", ".id");
  const url = new URL("https://uploads.github.com/user-attachments/assets");
  url.search = new URLSearchParams({ name: "proof-" + head + ".mp4", content_type: "video/mp4", repository_id: id });
  const asset = await transfer(url, {
    method: "POST", body: bytes,
    headers: { "Content-Type": "video/mp4", Authorization: "Bearer " + gh("auth", "token"), Accept: "application/json" },
  }, (response) => response.json());
  const block = "\n\n## Video proof\n\n" + asset.url + "\n\nSHA256 " + digest(bytes) + "\n";
  console.log(block);
  return block;
}

async function verifyVideo(body, head, base, files) {
  // Check the PR text structure before fetching the video so missing sections fail fast.
  checkPrHonestyLines(body);
  const id = body.match(/^https:\/\/github\.com\/user-attachments\/assets\/([a-f0-9-]{36})\r?$/m)?.[1];
  const hash = body.match(/^SHA256 ([a-f0-9]{64})\r?$/m)?.[1];
  if (!id) throw Error("Put the bare GitHub attachment URL on its own line.");
  if (!hash) throw Error("Missing SHA256. Run node scripts/proof/pr.mjs inspect out/proof.mp4 on the original MP4 and paste its SHA256 <digest> line below the URL. If the file is unavailable, unstamped or stale, record again using docs/PR_PROOF.md and replace the video block with the output of node scripts/proof/pr.mjs attach out/proof.mp4.");
  const html = execFileSync("gh", ["api", "/markdown", "--input", "-"], {
    input: JSON.stringify({ text: body, mode: "gfm", context: repo() }), encoding: "utf8",
  });
  const source = [...html.matchAll(/<video\b[^>]*?\ssrc="([^"]+)"/g)]
    .map((match) => new URL(match[1].replaceAll("&amp;", "&")))
    .find((url) => url.origin === "https://private-user-images.githubusercontent.com" && url.pathname.endsWith("-" + id + ".mp4"));
  if (!source) throw Error("The attachment does not play inline in the rendered PR description.");
  const bytes = await transfer(source, {}, async (response) => {
    if (response.headers.get("content-type") !== "video/mp4") throw Error("GitHub did not serve an MP4.");
    return Buffer.from(await response.arrayBuffer());
  });
  if (digest(bytes) !== hash) throw Error("Video digest differs from the PR.");
  const { duration, recorded, meta } = inspectVideoBytes(bytes, head, base);
  // Now verify every timestamp in "How this film shows the change:" sits inside the actual video length.
  const honesty = checkPrHonestyLines(body, duration);
  if (meta.source === "recorder") verifyRecorderAttestation(bytes, recorded);
  const requireRealModel = touchesModelCode(files);
  const checked = verifyScenarioMatchesRecording(recorded, meta, requireRealModel);
  if (!checked.isNone && /^none\.?$/i.test(honesty.standIn)) {
    throw Error(`PR text says "Stand-in: ${honesty.standIn}", but the recorded video declares "Stand-in: ${meta.standIn}".`);
  }
  console.log(`Verified ${meta.source} ${duration}s recording at ${recorded} (${meta.demo}, Stand-in: ${meta.standIn})\nSHA256 ${hash}`);
}

function checkChangedScenarios(files, head, requireRealModel) {
  const readFile = readAtRef(head);
  for (const file of files) {
    if (!/^scripts\/proof\/[^/]+\.sh$/.test(file) || file === "scripts/proof/record.sh") continue;
    const source = readFile(file);
    if (source === null) continue; // Deleted scenario file.
    checkScenarioSource(source, { file, requireRealModel, readFile });
  }
}

function automatic(files, author) {
  const bot = ["dependabot[bot]", "renovate[bot]"].includes(author);
  return files.every((file) => isJourneysSkippable(file) || /^\.github\/(workflows|actions)\//.test(file)
    || /^scripts\/ci(?:Changes)?(?:\.test)?\.(?:ts|mjs|d\.mts)$/.test(file)
    || (bot && /^(?:editor\/)?package(?:-lock)?\.json$|^native\/(?:[^/]+\/)?Cargo\.(toml|lock)$/.test(file)));
}

async function check(body, base, head, author) {
  const range = sha(base) + "..." + head;
  const files = changed(range);
  if (!files.length) throw Error("No changed files to verify.");
  assertProofChangesAlone(files, ciDiffTouchesProof(range, files));
  const requireRealModel = touchesModelCode(files);
  checkChangedScenarios(files, head, requireRealModel);
  if (/^https:\/\/github\.com\/user-attachments\/assets\//m.test(body)) {
    return verifyVideo(body, head, base, files);
  }
  if (automatic(files, author)) return console.log("Documentation, CI or dependency bot change verified from git.");
  if (requireRealModel) {
    throw Error("Video required: changes to how models work (backend/team, backend/agentRun, backend/agentBridge, backend/storyboard, backend/studioChat) need a recording where a real model works.");
  }
  const { added, removed } = publicChanges(git, range);
  if (added.length) throw Error("Video required for new or changed " + added.slice(0, 4).join(", "));
  if (removed.length) {
    console.log("Removed: " + removed.join(", "));
    const claim = body.match(/^Proof: removal - (.+)$/m)?.[1]?.toLowerCase();
    const named = (name) => {
      const label = name.slice(name.indexOf(" ") + 1).split(".").pop().toLowerCase();
      return new RegExp("(?<![\\w-])" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\w-])").test(claim);
    };
    if (!claim || !removed.every(named)) {
      throw Error("Video required unless a Proof: removal - ... line names each removed definition.");
    }
    return;
  }
  if (/^Proof: speed - .+\d+(?:\.\d+)?\s*(?:ms|s|fps) to \d+(?:\.\d+)?\s*(?:ms|s|fps)\b/m.test(body)
    || /^Proof: bug - before .+ after .+/m.test(body)
    || /^Proof: invisible - .+/m.test(body) && /^Evidence: \S.+/m.test(body)) return console.log("Checked evidence category against changed definitions.");
  throw Error("Video or supported proof required. See docs/PR_PROOF.md.");
}

async function main([action, file, base = "origin/main", ref = "HEAD"]) {
  if (action === "ci") {
    const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
    return check(pr.body ?? "", pr.base.sha, pr.head.sha, pr.user.login);
  }
  const head = sha("HEAD");
  if (action === "inspect") return inspect(readFileSync(file), head, base);
  if (action === "verify-file") {
    const bytes = readFileSync(file);
    const { duration, recorded, meta } = inspectVideoBytes(bytes, sha(ref), base);
    if (meta.source === "recorder") verifyRecorderAttestation(bytes, recorded);
    const files = changed(sha(base) + "..." + sha(ref));
    verifyScenarioMatchesRecording(recorded, meta, touchesModelCode(files));
    return console.log(`Verified ${meta.source} ${duration}s recording ${meta.demo} at ${recorded} (Stand-in: ${meta.standIn})`);
  }
  if (action === "attach") return upload(readFileSync(file), head);
  if (action === "check") return check(readFileSync(file, "utf8"), base, sha(ref));
  if (action !== "open") throw Error("Use check, inspect, verify-file, attach, ci or open. See docs/PR_PROOF.md.");
  const [title, bodyFile, video] = process.argv.slice(3);
  if (!title || !bodyFile) throw Error("Usage: open TITLE BODY_FILE [VIDEO]");
  const branch = git("branch", "--show-current");
  git("fetch", "-q", "origin", "main", branch);
  if (sha("origin/" + branch) !== head) throw Error("Push the current commit first.");
  let body = readFileSync(bodyFile, "utf8");
  if (video) {
    if (body.includes("github.com/user-attachments/assets/")) throw Error("Use the existing attachment or pass an MP4, not both.");
    body += await upload(readFileSync(video), head);
  }
  await check(body, "origin/main", head);
  execFileSync("gh", ["pr", "create", "--base", "main", "--head", branch, "--title", title, "--body-file", "-"],
    { input: body, stdio: ["pipe", "inherit", "inherit"] });
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
