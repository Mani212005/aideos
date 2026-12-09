/**
 * File Description: Turns a studio task prompt into one the studio-run agent can carry out.
 * Studio prompts are written for an agent sitting in the aideos checkout (paths to write, CLI commands to run). The agent the
 * studio starts for a task has neither, only the aideos MCP tools, so it gets a short preamble mapping each of those
 * instructions onto a tool.
 * Inputs and outputs: task id and studio prompt -> the prompt the agent runs with.
 * Used by: backend/agentBridge/dispatcher.ts, backend/agentRun/agentRun.test.ts.
 */

import { RUBRIC_SUMMARY } from "../goodVideoRubric";
import { STORY_SCRIPT_RULES } from "../scriptIntake";

// Wraps a studio prompt for an agent that works only through the aideos MCP tools.
export function runTaskPrompt(taskId: string, prompt: string): string {
  return `You are the coding agent the Aideos studio started for task ${taskId}.
You have no shell and no checkout: use only the aideos MCP tools.
- Where the task says to read a file under videos/<film>/, call aideos_read_file (or aideos_design_brief for BRIEF.md).
- Where it says to write videos/<film>/design/design.json or videos/<film>/visuals/<name>.svg, call aideos_write_file.
- Where it says to run \`aideos design build <film>\`, call aideos_design_build with that filmId, and when the command carries \`--request <id>\`, pass that id as requestId; for \`aideos design check\`, call aideos_design_check (review stills are not available here).
- Report meaningful progress with aideos_report_step. When you are done, end with a one-line summary of what you changed; the task ends when you stop.

${STORY_SCRIPT_RULES}

${RUBRIC_SUMMARY}

${prompt}`;
}
