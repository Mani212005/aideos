/**
 * File Description: Browser-safe types and plain-English descriptions for the live work view: what each maker's official interface shares about thinking, plain titles and one-sentence explanations for hard commands, duration formatting, and honest silence notices.
 * Inputs and outputs: maker ids, tool names/arguments, durations and silence seconds -> structured live activity types and readable UI strings.
 * Used by: backend/agentBridge/liveActivity.ts, editor/src/state/useLiveActivity.ts, editor/src/components/team/LiveActivityFeed.tsx, editor/src/components/team/TeamCard.tsx, editor/src/components/chat/FilmChat.tsx.
 */

import type { AgentId, Job } from "../agentRun/connectionTypes";
import { JOB_LABEL } from "../team/types";

/** What a maker's official interface exposes for internal thinking. */
export type ThinkingAvailability = "summary" | "full" | "model_dependent" | "none";

/** Per-maker thinking kind exposed by each official interface. */
export const MAKER_THINKING_SUPPORT: Record<AgentId, ThinkingAvailability> = {
  claude: "summary",
  codex: "summary",
  agy: "summary",
  opencode: "model_dependent",
};

/** One command/tool step executed by a model, with its plain name and expandable real details. */
export interface LiveCommandStep {
  id: string;
  runId: string;
  wishId: string;
  job?: Job;
  /** Raw command or tool name (for example aideos_write_storyboard_frame or execute). */
  command: string;
  /** Short plain title shown in the live stream (for example "Drawing picture 9 of 16"). */
  label: string;
  /** One plain sentence beside hard-to-read commands explaining what they are for. */
  plainNote?: string;
  status: "running" | "done" | "failed" | "blocked";
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  /** Redacted, bounded JSON/text of the real command input, shown on click. */
  args?: string;
  /** Redacted, bounded excerpt of the real command answer or error, shown on click. */
  answer?: string;
}

/** One streamed thinking block (summary or full reasoning, depending on the maker). */
export interface LiveThoughtBlock {
  id: string;
  runId: string;
  wishId: string;
  job?: Job;
  kind: "summary" | "full";
  text: string;
  startedAt: string;
  updatedAt: string;
}

export type LiveFeedEntry =
  | { entryKind: "thought"; thought: LiveThoughtBlock }
  | { entryKind: "command"; step: LiveCommandStep };

/** Metadata for one active or recent model run inside a film. */
export interface LiveRunMeta {
  runId: string;
  wishId: string;
  filmId: string;
  agent: AgentId;
  model?: string;
  effort?: string;
  job?: Job;
  thinkingAvailability: ThinkingAvailability;
  startedAt: string;
  lastActivityAt: string;
  active: boolean;
}

/** Snapshot streamed over /api/events ("live_activity") and served by GET /api/films/:film/activity. */
export interface FilmLiveActivity {
  filmId: string;
  runs: LiveRunMeta[];
  entries: LiveFeedEntry[];
  lastActivityAt: string | null;
}

export interface CommandDescription {
  label: string;
  plainNote?: string;
}

// Reads a short non-empty string field from tool input if present.
function strField(input: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = input?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

// Reads a finite positive integer field from tool input if present.
function intField(input: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = input?.[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

// Extracts only the file's own name, never a folder path or "../" prefix.
function fileNameOnly(raw: string): string {
  const firstToken = raw.trim().split(/\s+/)[0] ?? "";
  const trimmed = firstToken.replace(/^['"`(]+|['"`),;:]+$/g, "");
  const parts = trimmed.split(/[/\\]+/).filter((part) => part && part !== "." && part !== "..");
  return parts.length > 0 ? parts[parts.length - 1]! : "";
}

// Replaces any relative or absolute path token in text with only the file's own name.
function stripFolderPaths(raw: string): string {
  return raw
    .replace(/(?:(?:\.\.?[/\\])+|[A-Za-z]:\\|[/\\])[^\s"'`,;]+|[^\s"'`,;/\\]+[/\\][^\s"'`,;]+/g, (token) => fileNameOnly(token))
    .replace(/\s+/g, " ")
    .trim();
}

const FILE_ACTION_RE =
  /^(?:(read|view|open|write|create|save|edit|update|change|patch|delete|remove|list|search|grep|find)(?:\s+(?:file|files|dir|directory))?|file)(?:\s*:\s*|\s+)(.+)$/i;

const BARE_FILE_RE = /^(?:(?:(?:\.\.?[/\\])+|[A-Za-z]:\\|[/\\])[^\s"'`]+|[^\s"'`/\\]+[/\\][^\s"'`]+|[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,8})$/;

function describeFileAction(rawVerb: string | undefined, rawTarget: string): CommandDescription {
  const verb = (rawVerb || "read").toLowerCase();
  const name = fileNameOnly(rawTarget);
  if (verb === "write" || verb === "create" || verb === "save") {
    return {
      label: name ? `Writing ${name}` : "Writing a file",
      plainNote: "Saves a file while working on this film.",
    };
  }
  if (verb === "edit" || verb === "update" || verb === "change" || verb === "patch") {
    return {
      label: name ? `Updating ${name}` : "Updating a file",
      plainNote: "Updates a file while working on this film.",
    };
  }
  if (verb === "delete" || verb === "remove") {
    return {
      label: name ? `Removing ${name}` : "Removing a file",
      plainNote: "Removes a file while working on this film.",
    };
  }
  if (verb === "list") {
    return {
      label: name ? `Checking ${name}` : "Checking files",
      plainNote: "Checks files while working on this film.",
    };
  }
  if (verb === "search" || verb === "grep" || verb === "find") {
    return {
      label: name ? `Searching ${name}` : "Searching files",
      plainNote: "Searches a file while working on this film.",
    };
  }
  return {
    label: name ? `Reading ${name}` : "Reading a file",
    plainNote: "Reads a file while working on this film.",
  };
}

// Normalizes ACP/MCP tool titles like "MCP Tool aideos_look_at_film", "mcp__aideos__aideos_look_at_film", or "MCP Tool aideos look at film" to known tool keys.
function normalizeToolKey(raw: string): string {
  const stripped = raw
    .replace(/^mcp__[^_]+__/i, "")
    .replace(/^(?:mcp\s+tool|mcp|tool)[:\s/-]+/i, "")
    .replace(/^aideos:(?=aideos_)/i, "")
    .trim();
  return stripped.toLowerCase().replace(/[\s-]+/g, "_");
}

/** Known aideos tools mapped to plain titles and plain one-sentence explanations for technical steps. */
const COMMAND_INFO: Record<string, CommandDescription> = {
  aideos_get_film: { label: "Reading the film" },
  aideos_get_pictures: { label: "Looking at your pictures" },
  aideos_get_storyboard: { label: "Looking at your storyboard" },
  aideos_storyboard_brief: {
    label: "Planning the storyboard",
    plainNote: "Reads your script and channel rules to plan the storyboard pictures.",
  },
  aideos_write_storyboard_frame: {
    label: "Drawing a storyboard picture",
    plainNote: "Draws and checks one storyboard picture.",
  },
  aideos_finish_storyboard: {
    label: "Finishing the storyboard",
    plainNote: "Marks the storyboard ready for you to review.",
  },
  aideos_look_at_film: {
    label: "Looking at the film",
    plainNote: "Renders stills from the film so the model can inspect how they look.",
  },
  aideos_read_file: { label: "Reading a film file" },
  aideos_find_in_file: {
    label: "Searching a film file",
    plainNote: "Looks up a specific part of a drawing or layout file.",
  },
  aideos_change_file: {
    label: "Updating a film file",
    plainNote: "Edits a small section of a drawing or design file.",
  },
  aideos_write_file: {
    label: "Writing a drawing",
    plainNote: "Saves a scene drawing or design file for this film.",
  },
  aideos_design_brief: {
    label: "Reading design rules",
    plainNote: "Loads the film's look, brand, and layout guidelines.",
  },
  aideos_look_brief: {
    label: "Reading visual direction",
    plainNote: "Loads the visual style guide for this film.",
  },
  aideos_design_build: {
    label: "Building the film design",
    plainNote: "Compiles the drawings into playable film shots.",
  },
  aideos_design_check: {
    label: "Checking layout and text",
    plainNote: "Checks scenes for clipped text, overlaps, and timing faults.",
  },
  aideos_look_check: {
    label: "Checking the look",
    plainNote: "Checks visual style and readability across the film.",
  },
  aideos_trace_picture: {
    label: "Drawing in Cinematic 3D",
    plainNote: "Renders a 3D picture using this Mac's GPU.",
  },
  aideos_add_picture: { label: "Adding a picture to the film" },
  aideos_list_takes: { label: "Checking earlier picture tries" },
  aideos_pin_take: { label: "Choosing the best picture" },
  aideos_edit_context: {
    label: "Listening to the timeline",
    plainNote: "Reads the current cuts, voice timing, and captions before editing.",
  },
  aideos_edit_film: {
    label: "Editing the film",
    plainNote: "Applies cuts, pauses, titles, or sound adjustments to the timeline.",
  },
  aideos_undo_step: {
    label: "Undoing its last step",
    plainNote: "Takes back the previous change it just made.",
  },
  aideos_ask_owner: { label: "Writing a question for you" },
  aideos_comments_done: { label: "Checking off your comments" },
  aideos_change_spoken_line: {
    label: "Preparing a spoken line change",
    plainNote: "Drafts a replacement spoken line for you to accept or leave.",
  },
  aideos_write_script: { label: "Writing the script" },
  aideos_offer_script: { label: "Drafting a script to review" },
  aideos_give_job: {
    label: "Handing off a job",
    plainNote: "Assigns the next piece of work to a role on the team.",
  },
  aideos_check_film: {
    label: "Running the full film check",
    plainNote: "Renders and checks the whole film for visual and audio faults.",
  },
  aideos_note_stills: {
    label: "Reviewing film stills",
    plainNote: "Records any visual faults spotted in the rendered frames.",
  },
  aideos_save_vision: { label: "Saving your film choices" },
  execute: {
    label: "Running a helper script",
    plainNote: "Runs a short sandboxed script to call aideos film tools.",
  },
};

/** Turns a raw command/tool name and its arguments into a plain label and optional plain sentence. */
export function describeLiveCommand(command: string, input?: Record<string, unknown>): CommandDescription {
  const clean = command.trim();
  // OpenCode Code Mode may combine multiple aideos tools as "aideos_a, aideos_b".
  const firstTool = clean.split(",")[0]?.trim() || clean;
  const toolKey = firstTool in COMMAND_INFO ? firstTool : normalizeToolKey(firstTool);

  if (toolKey === "aideos_write_storyboard_frame") {
    const order = intField(input, "order");
    const total = intField(input, "plannedCount");
    const label =
      order && total
        ? `Drawing picture ${order} of ${total}`
        : order
          ? `Drawing picture ${order}`
          : "Drawing a storyboard picture";
    return { label, plainNote: COMMAND_INFO[toolKey].plainNote };
  }

  if (toolKey === "aideos_give_job") {
    const rawJob = strField(input, "job") as Job | undefined;
    const jobName = rawJob && rawJob in JOB_LABEL ? JOB_LABEL[rawJob] : undefined;
    return {
      label: jobName ? `Starting ${jobName}` : "Handing off a job",
      plainNote: COMMAND_INFO[toolKey].plainNote,
    };
  }

  if (toolKey === "aideos_read_file" || toolKey === "aideos_find_in_file" || toolKey === "aideos_change_file" || toolKey === "aideos_write_file") {
    const file = strField(input, "path");
    const base = COMMAND_INFO[toolKey];
    const name = file ? fileNameOnly(file) : "";
    if (name) {
      const verb =
        toolKey === "aideos_read_file"
          ? "Reading"
          : toolKey === "aideos_find_in_file"
            ? "Searching"
            : toolKey === "aideos_change_file"
              ? "Updating"
              : "Writing";
      return { label: `${verb} ${name}`, plainNote: base.plainNote };
    }
    return base;
  }

  if (toolKey === "aideos_trace_picture") {
    const scene = strField(input, "scene");
    return {
      label: scene ? `Drawing 3D scene ${scene}` : "Drawing in Cinematic 3D",
      plainNote: COMMAND_INFO[toolKey].plainNote,
    };
  }

  const known = COMMAND_INFO[toolKey];
  if (known) return known;

  const fileAction = firstTool.match(FILE_ACTION_RE);
  if (fileAction && (/[\\/]/.test(fileAction[2]) || /\.[A-Za-z0-9]{1,8}$/.test(fileAction[2].trim()))) {
    return describeFileAction(fileAction[1], fileAction[2]);
  }
  if (BARE_FILE_RE.test(firstTool)) {
    return describeFileAction("read", firstTool);
  }

  // Fallback for an unfamiliar or raw shell/MCP command: strip folder paths and always give a plain sentence beside it.
  const withoutPaths = stripFolderPaths(firstTool);
  const readable = withoutPaths
    .replace(/^(?:mcp\s+tool|mcp|tool)[:\s/-]+/i, "")
    .replace(/^aideos_/, "")
    .split(/\s+/)
    .map((word) => (/\.[A-Za-z0-9]{1,8}$/.test(word) ? word : word.replace(/[_-]+/g, " ")))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const label = readable ? readable.charAt(0).toUpperCase() + readable.slice(1) : "Running command";
  return {
    label,
    plainNote: "Runs a tool command while working on this film.",
  };
}

/** Formats milliseconds into a compact plain duration ("4s", "1m 12s"). */
export function formatBriefDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
}

/** Formats an age in seconds since the last sign of life ("just now", "12s ago", "1m 20s ago"). */
export function formatSignOfLifeAge(ageSec: number): string {
  const secs = Math.max(0, Math.floor(ageSec));
  if (secs < 3) return "just now";
  return `${formatBriefDuration(secs * 1000)} ago`;
}

export interface SilenceNotice {
  tone: "soft" | "warn";
  text: string;
}

/** Thresholds (seconds) after which silence is called out honestly. */
const SILENCE_SOFT_SEC = 45;
const SILENCE_WARN_SEC = 120;

/** Returns an honest silence notice when a running model has emitted nothing for a while, else null. */
export function silenceNotice(silenceSec: number): SilenceNotice | null {
  const secs = Math.max(0, Math.floor(silenceSec));
  if (secs < SILENCE_SOFT_SEC) return null;
  const span = formatBriefDuration(secs * 1000);
  if (secs < SILENCE_WARN_SEC) {
    return {
      tone: "soft",
      text: `No sign of life for ${span} - still waiting on the model.`,
    };
  }
  return {
    tone: "warn",
    text: `Silent for ${span} - the model may be stuck. You can stop and try again.`,
  };
}

/** Returns the currently running command's plain label for a wish or chat message, or null when idle. */
export function activeCommandLabel(activity: FilmLiveActivity | null, wishId: string): string | null {
  if (!activity) return null;
  for (let i = activity.entries.length - 1; i >= 0; i -= 1) {
    const entry = activity.entries[i];
    if (entry.entryKind === "command" && entry.step.wishId === wishId && entry.step.status === "running") {
      return entry.step.label;
    }
  }
  return null;
}
