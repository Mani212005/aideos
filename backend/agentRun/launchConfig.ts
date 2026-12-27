/**
 * File Description: Writes the permission file of an ACP launch row (OpenCode has one) into a folder and names the environment
 * variables that point the agent at it and move its config folder there. A run and a sign-in check both use it, so the check
 * sees the agent under the same rules the run does.
 * Inputs and outputs: a launch row and an empty folder -> the file written and the variables to start the agent with.
 * Used by: backend/agentRun/acpDriver.ts, backend/agentRun/connectionProbes.ts.
 */

import fs from "node:fs";
import path from "node:path";
import type { AcpLaunch } from "./launchTable";

/** Writes the row's permission file into `dir` and returns the variables the agent needs, or an empty record when the row has none. */
export function writeLaunchConfig(launch: AcpLaunch, dir: string): Record<string, string> {
  if (!launch.config) return {};
  const file = path.join(dir, launch.config.fileName);
  fs.writeFileSync(file, JSON.stringify(launch.config.content), { mode: 0o600 });
  return { [launch.config.fileVariable]: file, ...Object.fromEntries(launch.config.folderVariables.map((name) => [name, dir])) };
}
