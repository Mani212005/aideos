/**
 * File Description: Apply the same evidence rule before opening a PR and inside the required static job.
 * Inputs and outputs: Base, head, author and Markdown -> a checked claim or a playable, commit-bound video.
 * Used by: ci.yml, record-proof.yml and contributors.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { publicChanges } from "./definitions.mjs";
import { isJourneysSkippable } from "../ciChanges.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
const repo = () => process.env.GITHUB_REPOSITORY || gh("repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner");
const sha = ref => git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}");

const changed = range => git("diff", "--no-renames", "--name-only", "-z", range).split("\0").filter(Boolean);

// Compare both PR file sets so deleting or adding a feature file after recording also invalidates the proof.
function currentRecording(recorded, head, base) {
  if (recorded === head) return true;
  if (typeof recorded !== "string" || !/^[a-f0-9]{40}$/.test(recorded) || git("merge-base", recorded, head) !== recorded) return false;
  const upstream = sha(base);
  const paths = new Set([...changed(upstream + "..." + recorded), ...changed(upstream + "..." + head)]);
  return !changed(recorded + ".." + head).some(file => paths.has(file) && !isJourneysSkippable(file));
}

function inspect(bytes, head, base = "origin/main") {
  const info = JSON.parse(execFileSync("ffprobe", [
    "-v", "error", "-protocol_whitelist", "pipe", "-f", "mov", "-select_streams", "v:0",
    "-count_packets", "-show_entries", "stream=duration,codec_name,pix_fmt,nb_read_packets:format_tags=comment", "-of", "json", "pipe:0",
  ], { input: bytes, encoding: "utf8", timeout: 15000 }));
  const video = info.streams?.[0];
  if (!Number(video?.nb_read_packets) || video.codec_name !== "h264" || video.pix_fmt !== "yuv420p" || !(video.duration >= 10 && video.duration <= 60)) {
    throw Error("Expected a 10-60 second H.264 recording (yuv420p).");
  }
  const recorded = info.format?.tags?.comment;
  if (!currentRecording(recorded, head, base)) throw Error("Record again from the current head " + head);
  console.log("Verified " + video.duration + "s recorded at " + recorded + "\nSHA256 " + digest(bytes));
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
  inspect(bytes, head);
  const id = gh("api", "repos/" + repo(), "--jq", ".id");
  const url = new URL("https://uploads.github.com/user-attachments/assets");
  url.search = new URLSearchParams({ name: "proof-" + head + ".mp4", content_type: "video/mp4", repository_id: id });
  const asset = await transfer(url, {
    method: "POST", body: bytes,
    headers: { "Content-Type": "video/mp4", Authorization: "Bearer " + gh("auth", "token"), Accept: "application/json" },
  }, response => response.json());
  const block = "\n\n## Video proof\n\n" + asset.url + "\n\nSHA256 " + digest(bytes) + "\n";
  console.log(block);
  return block;
}

async function verifyVideo(body, head, base) {
  const id = body.match(/^https:\/\/github\.com\/user-attachments\/assets\/([a-f0-9-]{36})\r?$/m)?.[1];
  const hash = body.match(/^SHA256 ([a-f0-9]{64})\r?$/m)?.[1];
  if (!id) throw Error("Put the bare GitHub attachment URL on its own line.");
  if (!hash) throw Error("Missing SHA256. Run node scripts/proof/pr.mjs inspect out/proof.mp4 on the original MP4 and paste its SHA256 <digest> line below the URL. If the file is unavailable, unstamped or stale, record again using docs/PR_PROOF.md and replace the video block with the output of node scripts/proof/pr.mjs attach out/proof.mp4.");
  const html = execFileSync("gh", ["api", "/markdown", "--input", "-"], {
    input: JSON.stringify({ text: body, mode: "gfm", context: repo() }), encoding: "utf8",
  });
  const source = [...html.matchAll(/<video\b[^>]*?\ssrc="([^"]+)"/g)]
    .map(match => new URL(match[1].replaceAll("&amp;", "&")))
    .find(url => url.origin === "https://private-user-images.githubusercontent.com" && url.pathname.endsWith("-" + id + ".mp4"));
  if (!source) throw Error("The attachment does not play inline in the rendered PR description.");
  const bytes = await transfer(source, {}, async response => {
    if (response.headers.get("content-type") !== "video/mp4") throw Error("GitHub did not serve an MP4.");
    return Buffer.from(await response.arrayBuffer());
  });
  if (digest(bytes) !== hash) throw Error("Video digest differs from the PR.");
  inspect(bytes, head, base);
}

function automatic(files, author) {
  const bot = ["dependabot[bot]", "renovate[bot]"].includes(author);
  return files.every(file => isJourneysSkippable(file) || /^\.github\/(workflows|actions)\//.test(file)
    || /^scripts\/ci(?:Changes)?(?:\.test)?\.(?:ts|mjs|d\.mts)$/.test(file)
    || (bot && /^(?:editor\/)?package(?:-lock)?\.json$|^native\/(?:[^/]+\/)?Cargo\.(toml|lock)$/.test(file)));
}

async function check(body, base, head, author) {
  const range = sha(base) + "..." + head;
  const files = changed(range);
  if (!files.length) throw Error("No changed files to verify.");
  if (automatic(files, author)) return console.log("Documentation, CI or dependency bot change verified from git.");
  if (/^https:\/\/github\.com\/user-attachments\/assets\//m.test(body)) return verifyVideo(body, head, base);
  const { added, removed } = publicChanges(git, range);
  if (added.length) throw Error("Video required for new or changed " + added.slice(0, 4).join(", "));
  if (removed.length) {
    console.log("Removed: " + removed.join(", "));
    const claim = body.match(/^Proof: removal - (.+)$/m)?.[1]?.toLowerCase();
    const named = name => {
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
  if (action === "attach") return upload(readFileSync(file), head);
  if (action === "check") return check(readFileSync(file, "utf8"), base, sha(ref));
  if (action !== "open") throw Error("Use check, inspect, attach, ci or open. See docs/PR_PROOF.md.");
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

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
