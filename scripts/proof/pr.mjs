/**
 * File Description: Apply the same evidence rule before opening a PR and inside the required changes job.
 * Inputs and outputs: Base, head, author and Markdown -> a checked claim or a playable, commit-bound video.
 * Used by: ci.yml, record-proof.yml and contributors.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isJourneysSkippable } from "../ciChanges.mjs";

const maxBytes = 10_000_000;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
const repo = () => process.env.GITHUB_REPOSITORY || gh("repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner");
const sha = ref => git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}");

function inspect(bytes, head) {
  if (bytes.length >= maxBytes) throw Error("Keep the recording under 10 MB.");
  const info = JSON.parse(execFileSync("ffprobe", [
    "-v", "error", "-protocol_whitelist", "pipe", "-f", "mov", "-select_streams", "v:0",
    "-show_entries", "stream=duration,codec_name,pix_fmt:format_tags=comment", "-of", "json", "pipe:0",
  ], { input: bytes, encoding: "utf8", timeout: 15000 }));
  const video = info.streams?.[0];
  if (video?.codec_name !== "h264" || video.pix_fmt !== "yuv420p" || !(video.duration >= 10 && video.duration <= 60)) {
    throw Error("Expected a 10-60 second H.264 recording (yuv420p).");
  }
  if (info.format?.tags?.comment !== head) throw Error("Record again from the current head " + head);
  console.log("Verified " + video.duration + "s at " + head + " SHA256 " + digest(bytes));
}

async function upload(bytes, head) {
  inspect(bytes, head);
  const id = gh("api", "repos/" + repo(), "--jq", ".id");
  const url = new URL("https://uploads.github.com/user-attachments/assets");
  url.search = new URLSearchParams({ name: "proof-" + head + ".mp4", content_type: "video/mp4", repository_id: id });
  const response = await fetch(url, { method: "POST", body: bytes, redirect: "error",
    headers: { Authorization: "Bearer " + gh("auth", "token"), Accept: "application/json" } });
  if (response.status !== 201) throw Error("GitHub attachment upload failed (" + response.status + ")");
  return "\n\n## Video proof\n\n" + (await response.json()).url + "\n\nSHA256 " + digest(bytes) + "\n";
}

async function verifyVideo(body, head) {
  const id = body.match(/^https:\/\/github\.com\/user-attachments\/assets\/([a-f0-9-]{36})\r?$/m)?.[1];
  const hash = body.match(/^SHA256 ([a-f0-9]{64})\r?$/m)?.[1];
  if (!id || !hash) throw Error("Include the bare GitHub video URL and SHA256 from the PR opener.");
  const html = execFileSync("gh", ["api", "/markdown", "--input", "-"], {
    input: JSON.stringify({ text: body, mode: "gfm", context: repo() }), encoding: "utf8",
  });
  const source = [...html.matchAll(/<video\b[^>]*?\ssrc="([^"]+)"/g)]
    .map(match => new URL(match[1].replaceAll("&amp;", "&")))
    .find(url => url.origin === "https://private-user-images.githubusercontent.com" && url.pathname.endsWith("-" + id + ".mp4"));
  if (!source) throw Error("The attachment does not play inline in the rendered PR description.");
  const response = await fetch(source, { redirect: "error", signal: AbortSignal.timeout(30000) });
  const size = Number(response.headers.get("content-length"));
  if (!response.ok || response.headers.get("content-type") !== "video/mp4" || !(size > 0 && size < maxBytes)) {
    throw Error("GitHub did not serve a playable MP4 under 10 MB.");
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (digest(bytes) !== hash) throw Error("Video digest differs from the PR.");
  inspect(bytes, head);
}

function automatic(files, author) {
  const bot = ["dependabot[bot]", "renovate[bot]"].includes(author);
  return files.every(file => isJourneysSkippable(file) || /^\.github\/(workflows|actions)\//.test(file)
    || (bot && /^(?:editor\/)?package(?:-lock)?\.json$|^native\/(?:[^/]+\/)?Cargo\.(toml|lock)$/.test(file)));
}

// Treat unknown changes to a public definition as visible, including removals and both sides of renames.
function publicDefinition(file, range) {
  if (/\.(test|journey|live)\.tsx?$/.test(file)) return false;
  if (/^(bin\/|editor\/(src|front)\/|backend\/mcp\/|src\/dl\/|backend\/(designSpec\/spec|renderArgs|aideosConfig|editPlanner\/schema|channels\/rules)\.|aideos\.config\.json)/.test(file)
    || /\/(schema|cli|commands)\.ts$|\.cards\.ts$/.test(file)) return true;
  if (!/\.[cm]?[jt]sx?$/.test(file)) return false;
  const patch = git("diff", "--no-renames", "-U0", range, "--", file);
  return /^[+-].*(?:\.(?:command|option|requiredOption|addOption|registerTool|tool|choices|default)\s*\(|\bz\.(?:enum|object|strictObject|literal)\s*\(|\binputSchema\s*:|\bon(?:Click|Change|Submit)=)/m.test(patch);
}

async function check(body, base, head, author) {
  const range = sha(base) + "..." + head;
  const files = git("diff", "--no-renames", "--name-only", "-z", range).split("\0").filter(Boolean);
  if (!files.length) throw Error("No changed files to verify.");
  if (automatic(files, author)) return console.log("Documentation, CI or dependency bot change verified from git.");
  if (/^https:\/\/github\.com\/user-attachments\/assets\//m.test(body)) return verifyVideo(body, head);
  const visible = files.find(file => publicDefinition(file, range));
  if (visible) throw Error("Video required for public changes in " + visible);
  if (/^Proof: speed - .+\d+(?:\.\d+)?\s*(?:ms|s|fps) to \d+(?:\.\d+)?\s*(?:ms|s|fps)\b/m.test(body)
    || /^Proof: bug - before .+ after .+/m.test(body)
    || /^Proof: invisible - .+/.test(body) && /^Evidence: \S.+/m.test(body)) return console.log("Checked evidence category against changed definitions.");
  throw Error("Video or supported proof required. See docs/PR_PROOF.md.");
}

async function main([action, file, base = "origin/main", ref = "HEAD"]) {
  if (action === "ci") {
    const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
    return check(pr.body ?? "", pr.base.sha, pr.head.sha, pr.user.login);
  }
  const head = sha("HEAD");
  if (action === "inspect") return inspect(readFileSync(file), head);
  if (action === "check") return check(readFileSync(file, "utf8"), base, sha(ref));
  if (action !== "open") throw Error("Use check, inspect, ci or open. See docs/PR_PROOF.md.");
  const [, title, bodyFile, video] = process.argv.slice(2);
  const branch = git("branch", "--show-current");
  git("fetch", "-q", "origin", "main", branch);
  if (sha("origin/" + branch) !== head) throw Error("Push the current commit first.");
  let body = readFileSync(bodyFile, "utf8");
  if (video) body += await upload(readFileSync(video), head);
  await check(body, "origin/main", head);
  execFileSync("gh", ["pr", "create", "--base", "main", "--head", branch, "--title", title, "--body-file", "-"],
    { input: body, stdio: ["pipe", "inherit", "inherit"] });
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
