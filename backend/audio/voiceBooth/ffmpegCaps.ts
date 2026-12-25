/**
 * File Description: Ask the installed FFmpeg which options a filter takes, once per filter, so the voice chain runs on older FFmpeg builds (for example 4.4 on Ubuntu 22.04) instead of failing.
 * Inputs and outputs: Filter and option names -> whether this FFmpeg accepts that option (cached per process).
 * Used by: backend/audio/voiceBooth/studioPolish.ts.
 */

import { spawnSyncBounded } from "../../proc";

const cache = new Map<string, Set<string>>();

// Lists the option names one FFmpeg filter accepts, from `ffmpeg -h filter=<name>`; an unknown filter gives an empty set.
// Option lines are indented and carry a <type>; FFmpeg 4.4 indents them by 2 spaces and FFmpeg 9 by 3. Named
// constants sit deeper and have no <type>, so they never count as options.
export function filterOptions(filter: string): Set<string> {
  if (!/^[a-z0-9_]+$/.test(filter)) throw new Error(`Invalid FFmpeg filter name: ${filter}`);
  const known = cache.get(filter);
  if (known) return known;
  const result = spawnSyncBounded("ffmpeg", ["-hide_banner", "-h", `filter=${filter}`], { encoding: "utf8", timeout: 10_000 });
  const options = new Set<string>();
  if (!result.error && result.status === 0) {
    for (const match of String(result.stdout ?? "").matchAll(/^ +([a-z_][a-z0-9_]*) +<\w+>/gm)) options.add(match[1]);
  }
  cache.set(filter, options);
  return options;
}

// True when this FFmpeg's filter accepts the option.
export function filterHasOption(filter: string, option: string): boolean {
  return filterOptions(filter).has(option);
}
