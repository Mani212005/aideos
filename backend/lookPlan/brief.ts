/**
 * File Description: Writes LOOK_BRIEF.md, what a designer needs to plan a film's look: the film guide, the film's facts and words, every tool there is, the format of look.json and the characters that exist. It shows no sample plan, because agents copy the look of a sample.
 * Inputs and outputs: Film ID and package data (film.json, package and library characters) -> LOOK_BRIEF.md markdown file in package design folder.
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
import { GATE_RULES } from "../exportGate/rules";
import { lookPerformanceSchema, lookSchema } from "./schema";
import { resolvePackageDir } from "../videoPackageLoader";
import { availableCharacters, type AvailableCharacter } from "../characters/library";
import { formatDurationSec } from "../formatDurationSec";

// What the export check holds a quick film to, so nobody hears of it only at the end. A film without a tempo is from before the choice and is held to the same.
export function tempoSection(film: Film): string {
  if (film.production?.tempo === "free") return "";
  const { opening, pace } = GATE_RULES;
  const sound = film.production?.sfx !== "off";
  return `## The pace of this film

This film is set to a quick pace. The export check refuses it without:

- ${opening.minEvents} visible changes in the first ${opening.windowSec} seconds, after the opening frame${sound ? ", the first with a strong recorded hit" : ""}.
- a visible change at least every ${pace.maxGapSec.long} seconds in the wide film and every ${pace.maxGapSec.reel} seconds in the tall one: a cut, a camera move, a card, or something that enters, leaves, travels, grows or turns. A slow drift does not count.${sound ? `
- a sound on each of these changes. A small change may stay quiet when \`soundtrack.quiet\` in design.json names it and says why.` : ""}

`;
}

// Renders the character section: what a performance is, which characters exist and how to make a new one.
export function renderCharacterSection(characters: AvailableCharacter[]): string {
  const rows = characters.length
    ? characters.map((c) => `| \`${c.id}\` | ${c.version} | \`${c.hash}\` | ${c.source} | ${c.name}: ${c.description.split(/(?<=\.)\s/)[0] ?? ""} |`).join("\n")
    : "| (none found) | | | | |";
  return `## Character films

Only when a character acts on the 3D stage. The one action today is \`receive-v1\`: a character catches a paper glider, and the hand meets the glider exactly on the decisive word. Use \`schema: "aideos.look/2"\` and add to \`film\`: \`renderer: "three"\`, an optional \`treatment\` (\`"cel-v1"\` or \`"dots-v1"\`) and \`performances\`:

\`\`\`text
${schemaText(lookPerformanceSchema)}
\`\`\`

- The actor and the prop are cast items with \`renderer: "three"\`. The actor names its \`character\`, the prop has \`asset: "paper-glider-v1"\`. Each plays in one performance only.
- \`start\` is the cue where the character begins to move, before the decisive word. The decisive phrase is spoken once in its shot. \`carries\` lists the shots that keep both on stage.
- Every shot that shows the performance lists its id in \`performances\` and both cast ids in \`carries\`.
- Face appeal, finger contact and final on-screen occlusion are not measured. Look at them yourself.

| id | version | hash | from | who |
|---|---|---|---|---|
${rows}

A new character is made before the film: copy the closest spec to \`videos/<slug>/characters/<id>.character.json\`, change it, run \`aideos character check <file> --stamp\` until it passes, then look at every image from \`aideos character sheet <file>\`.`;
}

// Says which colours are already decided. Only a theme the owner chose fixes one.
function colourLine(film: Film): string {
  const chosen = boundTheme(film);
  if (!chosen) return "- Colours: open.";
  return `- Colours: the owner chose the "${boundThemeName(chosen.background)}" theme with the accent \`${chosen.accent}\`. Use exactly that as \`palette.accent\`. Only the owner changes it, in the Look lens of the editor.`;
}

/** The look brief of a film: the guide, the film's facts and words, every tool there is, and the format of the plan. */
export function renderLookBrief(film: Film, characters: AvailableCharacter[] = availableCharacters()): string {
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

${tempoSection(film)}## Every tool there is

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

${renderCharacterSection(characters)}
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
  fs.writeFileSync(briefFile, withFilmContext(filmId, renderLookBrief(film, availableCharacters(pkgDir))), "utf8");
  return briefFile;
}
