/**
 * File Description: Derives the local release channel from Git rather than a configurable label.
 * Inputs and outputs: checkout directory -> channel, release tag, commit, dirty state, default port and the channel banner text.
 * Used by: scripts/release.ts, scripts/channel.ts, backend/cli.ts (the channel banner of a backend command), editor/vite.config.ts and backend/server/studioServer.ts.
 */

import { DEFAULT_STUDIO_PORT } from "../src/dl/defaults";
import { environment } from "./env";

import { execFileSyncBounded } from "./proc";

/** Reads Git metadata without allowing inherited Git directory overrides. */
export function git(root: string, args: string[]): string {
  const env = { ...environment };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  return execFileSyncBounded("git", ["-C", root, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Reads optional Git metadata, returning an empty string when a ref does not exist. */
export function optionalGit(root: string, args: string[]): string {
  try { return git(root, args); } catch { return ""; }
}

/** Derives a channel only from the checked-out branch, exact release tag and clean tree. */
export function releaseChannel(root: string) {
  const commit = optionalGit(root, ["rev-parse", "--short=7", "HEAD"]) || "unknown";
  const branch = optionalGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]) || "detached";
  const dirty = Boolean(optionalGit(root, ["status", "--porcelain", "--untracked-files=normal"]));
  const tag = optionalGit(root, ["tag", "--points-at", "HEAD", "--sort=-version:refname"]).split("\n")
    .find((value) => /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) || "";
  const stable = branch === "stable" && Boolean(tag) && !dirty;
  const aheadText = optionalGit(root, ["rev-list", "--count", "stable..HEAD"]) || optionalGit(root, ["rev-list", "--count", "origin/stable..HEAD"]);
  const ahead = aheadText ? Number(aheadText) : null;
  const label = stable ? `STABLE ${tag}` : "DEV";
  const description = stable ? `AIDEOS ${label} (commit ${commit})`
    : `AIDEOS DEV ${branch}@${commit}${dirty ? " + UNCOMMITTED CHANGES" : ""}${ahead ? ` (${ahead} commits ahead of stable)` : ""}`;
  return { channel: stable ? "stable" : "dev", label, tag, commit, branch, dirty, ahead, description, root, port: stable ? 3002 : DEFAULT_STUDIO_PORT };
}

/** The channel banner bin/aideos prints first on every call: green for stable, orange for dev, uncoloured under NO_COLOR. */
export function channelBanner(info: ReturnType<typeof releaseChannel>, noColor: boolean): string {
  const color = noColor ? "" : info.channel === "stable" ? "\u001b[32m" : "\u001b[38;5;208m";
  return `${color}${info.description}${color ? "\u001b[0m" : ""}`;
}

/** Describes why a version is not an eligible next release of the highest existing tag, or returns an empty string. */
export function releaseVersionProblem(version: string, latestTag: string): string {
  const parse = (value: string) => value.split(".").map(Number);
  if (!latestTag) {
    const [major] = parse(version);
    return major === 0 || version === "1.0.0" ? "" : "First release must be any 0.x.y pre-release or 1.0.0.";
  }
  const [major, minor, patch] = parse(latestTag.slice(1));
  const next = [`${major}.${minor}.${patch + 1}`, `${major}.${minor + 1}.0`, `${major + 1}.0.0`];
  return next.includes(version) ? "" : `Next release must be one of ${next.join(", ")}; latest tag is ${latestTag}.`;
}
