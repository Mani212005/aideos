/**
 * File Description: Gives every film-making prompt the one craft text of aideos, as text. An agent in the Studio or on MCP
 * cannot open repository files, so the guide is pasted into what it reads and never named as a file to go and read.
 * Inputs and outputs: docs/DIRECTOR_GUIDE.md -> its Markdown without the file header, as a section.
 * Used by: backend/pipeline/director.ts, backend/pipeline/cinema.ts, backend/lookPlan/brief.ts, backend/designSpec/brief.ts, backend/agentBridge/contextBuilder.ts, backend/agentRun/prompt.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./pipeline/filmStore";

const GUIDE_FILE = path.join(ROOT, "docs", "DIRECTOR_GUIDE.md");

/** The guide as a section. Throws when the file is missing or empty, so no film is made without it unnoticed. */
export function filmGuide(file = GUIDE_FILE): string {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8").replace(/^<!--[\s\S]*?-->\s*/, "").replace(/^# /, "## ").trim() : "";
  if (!text) throw new Error(`the film guide is missing or empty: ${file}. Restore it from git; no film is made without it.`);
  return text;
}
