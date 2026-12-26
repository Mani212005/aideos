/**
 * File Description: Writes LOOK_BRIEF.md, what a designer needs to plan a film's look: the film guide, the film's facts and words, every tool there is, and the format of look.json. It shows no sample plan, because agents copy the look of a sample.
 * Inputs and outputs: Film ID and package data (film.json) -> LOOK_BRIEF.md markdown file in package design folder.
 * Used by: backend/cli.ts, backend/designSpec/designer.ts, backend/mcp/designTools.ts.
 */

import { withFilmContext } from "../filmContext";
import fs from "node:fs";
import path from "node:path";
import { parseFilm, type Film } from "../../src/dl/schema";
import { filmDirection, productionCaptionsOff } from "../../src/dl/productionControls";
import { boundTheme, boundThemeName } from "../../src/projectTheme";
import { filmGuide } from "../filmGuide";
import { schemaText } from "../schemaText";
import { shortToolList } from "../toolbox/catalog";
import { lookSchema } from "./schema";
import { resolvePackageDir } from "../videoPackageLoader";
import { formatDurationSec } from "../formatDurationSec";

// Says which colours are already decided. Only a theme the owner chose fixes one.
function colourLine(film: Film): string {
  const chosen = boundTheme(film);
  if (!chosen) return "- Colours: open.";
  return `- Colours: the owner chose the "${boundThemeName(chosen.background)}" theme with the accent \`${chosen.accent}\`. Use exactly that as \`palette.accent\`. Only the owner changes it, in the Look lens of the editor.`;
}

/** The look brief of a film: the guide, the film's facts and words, every tool there is, and the format of the plan. */
export function renderLookBrief(film: Film): string {
  let t = 0;
  const beats = film.shots.map((s) => {
    const line = `- \`${s.id}\` (${formatDurationSec(t)}-${formatDurationSec(t + s.dur)}, ${s.dur.toFixed(1)}s, chapter "${s.ch}")\n  - says: ${s.scriptText?.trim() || "(nothing)"}${s.visualDirection ? `\n  - the script shows: ${s.visualDirection}` : ""}`;
    t += s.dur;
    return line;
  }).join("\n");
  const cinema = filmDirection(film) === "cinema";

  return `# Look Brief: ${film.title} (\`${film.id}\`)

${filmGuide()}

## This film

- Length: ${formatDurationSec(t)}${film.production?.formats ? `, for ${film.production.formats.join(" and ")}` : ""}.
${colourLine(film)}
- Captions: ${productionCaptionsOff(film.production) ? "off" : "on, in the bottom band"}.
${cinema ? "- It is cut from shots: set `film.direction` to `\"cinema\"`.\n" : ""}
## What is said, and when

${beats}

## Every tool there is

${shortToolList()}

For how a tool works and where it stops: \`aideos toolbox <area, tool or word>\`.

## What to hand over

Plan this film beat by beat in \`videos/${film.id}/design/look.json\`. First write the feeling, the one idea and the film's line of energy. Then say for every beat:

- what we see happen, clearly enough that a stranger could draw it
- why this picture, for this moment
- which world it is in, and how we arrive from the beat before
- what stays, changes or leaves
- the spoken word or the time it lands on
- what we hear, and where it is quiet

Mark the turn, the longest rest and the last image in \`film.energy\`.

\`\`\`text
${schemaText(lookSchema)}
\`\`\`

Check it with \`aideos look check ${film.id}\` until it reports PASS. It reports only what cannot be built or read, and writes the readable plan to \`design/LOOK.md\`.
`;
}

// Writes design/LOOK_BRIEF.md for a film package and returns the written file path.
export function writeLookBrief(filmId: string): string {
  const pkgDir = resolvePackageDir(filmId);
  const filmFile = path.join(pkgDir, "film.json");
  if (!fs.existsSync(filmFile)) {
    throw new Error(`cannot write LOOK_BRIEF.md: film.json not found in package ${filmId} (${pkgDir})`);
  }
  const film = parseFilm(JSON.parse(fs.readFileSync(filmFile, "utf8")));
  const dir = path.join(pkgDir, "design");
  fs.mkdirSync(dir, { recursive: true });
  const briefFile = path.join(dir, "LOOK_BRIEF.md");
  fs.writeFileSync(briefFile, withFilmContext(filmId, renderLookBrief(film)), "utf8");
  return briefFile;
}
