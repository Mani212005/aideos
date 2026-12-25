/**
 * File Description: Gives every film-making prompt the one craft text of aideos, as text. An agent in the Studio or on MCP
 * cannot open repository files, so the guide is pasted into what it reads and never named as a file to go and read.
 * Inputs and outputs: docs/DIRECTOR_GUIDE.md -> its Markdown without the file header, as a section.
 * Used by: backend/pipeline/director.ts, backend/pipeline/cinema.ts, backend/lookPlan/brief.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./pipeline/filmStore";

export function filmGuide(): string {
  const text = fs.readFileSync(path.join(ROOT, "docs", "DIRECTOR_GUIDE.md"), "utf8");
  return text.replace(/^<!--[\s\S]*?-->\s*/, "").replace(/^# /, "## ").trim();
}
