/**
 * File Description: Writes design/BRIEF.md, what a designer needs to build a planned look: the film guide, the words of each beat,
 * the space, the time grammar and the format of design.json, printed from its schema. It shows no sample design, because agents
 * copy the look of a sample.
 * Inputs and outputs: film and checked look plan -> Markdown brief.
 * Used by: backend/designSpec/designer.ts, backend/designSpec/shotTools.ts, backend/designSpec/motionRequests.ts, backend/mcp/designTools.ts, backend/cli.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { parseFilm, type Film } from "../../src/dl/schema";
import { CAPTION_SAFE_SQUARE, FORMAT_WINDOWS, SAFE_SQUARE, SCENE_SIZE } from "../sceneKit";
import { boundTheme, boundThemeName, filmAccent } from "../../src/projectTheme";
import { LOCKED_PALETTE, MAX_CAMERA_PAN_ACCEL_WIDTHS, MAX_CAMERA_PAN_WIDTHS, MAX_CAMERA_ZOOM_STEP } from "../designCheck/designCheck";
import { designDir, readCheckedLookPlan } from "./build";
import { filmGuide } from "../filmGuide";
import { resolvePackageDir } from "../videoPackageLoader";
import { TYPEFACES } from "../../src/dl/tokens";
import { formatDurationSec } from "../formatDurationSec";
import {
  getInsetRegion,
  INSET_FORMAT_FRAMES,
  REEL_STAGE_CENTER_Y_RATIO,
} from "../../src/dl/fullScreenHeroLayout";
import type { LookPlan } from "../lookPlan/schema";
import { tempoSection } from "../lookPlan/brief";
import { schemaText } from "../schemaText";
import { flatGroundAllowed, productionCaptionsOff } from "../../src/dl/productionControls";
import { stageDesignSchema, svgDesignSchema } from "./spec";
import { withFilmContext } from "../filmContext";


// Writes the inset region of each format in scene units, the coordinates artwork is placed in.
function insetRegionNote(): string {
  const wide = getInsetRegion("long", INSET_FORMAT_FRAMES.long.width, INSET_FORMAT_FRAMES.long.height);
  const reel = getInsetRegion("reel", INSET_FORMAT_FRAMES.reel.width, INSET_FORMAT_FRAMES.reel.height);
  const reelShiftY = (0.5 - REEL_STAGE_CENTER_Y_RATIO) * SCENE_SIZE.h;
  const span = (a: number, b: number) => `${Math.round(a)}-${Math.round(b)}`;
  return (
    `wide cut: scene x ${span(wide.x, wide.x + wide.w)}, y ${span(wide.y + FORMAT_WINDOWS.wide.y0, wide.y + wide.h + FORMAT_WINDOWS.wide.y0)}; ` +
    `reel: scene x ${span(reel.x + FORMAT_WINDOWS.reel.x0, reel.x + reel.w + FORMAT_WINDOWS.reel.x0)}, y ${span(reel.y + reelShiftY, reel.y + reel.h + reelShiftY)}`
  );
}

// The colours the build accepts for this film, so a designer hears of the limit before the build refuses it.
function colourLine(film: Film): string {
  const chosen = boundTheme(film);
  const greys = LOCKED_PALETTE.filter((hex) => hex !== "#635BFF").join(", ");
  if (!chosen) return `- Colours in SVG and cards: ${greys}, any other grey, and one accent (\`${filmAccent(film)}\` unless you set \`accent\`). Pictures may have any colour.`;
  return `- Colours in SVG and cards: ${greys}, any other grey, and the accent \`${chosen.accent}\` the owner chose with the theme "${boundThemeName(chosen.background)}": the build fails any other chromatic colour. Only the owner changes it, in the Look lens of the editor. Pictures may have any colour.`;
}

// What the export asks of the ground of this film.
function groundLine(film: Film): string {
  const rule = film.production?.background === "textured" ? "This film asks for texture you can see, so the export refuses a flat ground and the bare canvas."
    : film.production?.background === "plain" ? "The owner asked for a plain ground."
    : flatGroundAllowed(film.production) ? "Films have a texture you can see. A flat ground is fine too, with one line in `why`. An export without a chosen ground is refused."
    : "The export refuses a ground without texture you can see, unless it is the bare canvas with its reason.";
  return `- The ground is \`background\`: your own SVG, a picture, or \`{ "plain": "<why>" }\` for the bare near-black canvas. ${rule} The strip under the picture keeps the colour of \`film.theme.background\`, now \`${film.theme?.background ?? "paper-white"}\`.`;
}

// Where the owner put the captions, or the default band, so artwork stays clear of them.
function captionLine(film: Film): string {
  if (productionCaptionsOff(film.production)) return "- Captions: off.";
  const placed = { film: film.captionPlacement, shots: film.shots.filter((s) => s.captionPlacement).map((s) => ({ id: s.id, captionPlacement: s.captionPlacement })) };
  if (!placed.film && !placed.shots.length) return `- Captions: in the default band at the bottom. Keep the centre of every asset above y ${CAPTION_SAFE_SQUARE.y1}.`;
  return `- Captions sit where the owner put them (x is the centre, y the top, w the width, each a share of the frame): ${JSON.stringify(placed)}. Preserve these entries and keep art clear of them.`;
}

// Says how an SVG callout is tied to the picture it explains, only for a film that has pictures.
const CALLOUTS = `## Labels on a picture

To point at a part of a picture, wrap the callout in \`<g data-callout="<picture asset id>">\` and mark its one dot or arrow tip \`data-anchor="true"\`. Its leader is a stroked \`<line>\`, \`<polyline>\` or straight \`<path>\`. Give the callout asset the picture's position, layer it above the picture, and give both the same scale or move clip. The build fails an anchor beside the picture, a label the picture hides, and a leader or label that cannot be read on it.`;

/** The design brief of a film: the guide, the checked look, the space and time it is built in, and the format of design.json. */
export function renderDesignBrief(film: Film, lookPlan?: LookPlan): string {
  let t = 0;
  const beats = film.shots.map((s) => {
    const line = `- \`${s.id}\` (${formatDurationSec(t)}-${formatDurationSec(t + s.dur)}, ${s.dur.toFixed(1)}s, chapter "${s.ch}")\n  - says: ${s.scriptText?.trim() || "(nothing)"}${s.visualDirection ? `\n  - the script shows: ${s.visualDirection}` : ""}${s.blocks.length ? `\n  - cards on screen now: ${s.blocks.map((b) => b.c).join(", ")}` : ""}`;
    t += s.dur;
    return line;
  }).join("\n");
  const three = lookPlan?.schema === "aideos.look/2" ? lookPlan : undefined;
  const { wide, reel } = FORMAT_WINDOWS;

  return `# Design brief: ${film.title} (\`${film.id}\`)

${filmGuide()}

## This film

Build the look in \`videos/${film.id}/design/LOOK.md\`. If the medium suggests something better, change \`design/look.json\` first, so the two never disagree. Write \`videos/${film.id}/design/design.json\` and the SVG artwork it names in \`videos/${film.id}/visuals/\`.

${beats}

## The space

- The scene is ${SCENE_SIZE.w} x ${SCENE_SIZE.h} units. An asset sits by its centre.
- At zoom 1 the wide film sees y ${wide.y0} to ${wide.y1} and the tall one x ${reel.x0} to ${reel.x1}. At zoom z each sees that range divided by z, around the camera's centre.
- Seen in both: ${SAFE_SQUARE.x0} to ${SAFE_SQUARE.x1} on both axes.
${captionLine(film)}
- Headline cards are drawn across the middle, about y 860 to 1060 in the wide film.
- A shot staged \`"inset"\` shows one device beside the scene, in a fixed region (${insetRegionNote()}, with the camera at rest). Keep artwork out of it while that shot plays.
- The camera may travel ${Math.round(SCENE_SIZE.w * MAX_CAMERA_PAN_WIDTHS)} units a second, change zoom by ${(MAX_CAMERA_ZOOM_STEP * 100).toFixed(1)}% a frame and speed up by ${Math.round(SCENE_SIZE.w * MAX_CAMERA_PAN_ACCEL_WIDTHS)} units per second squared. Faster is hard to watch. Leave \`easing\` off a pose and the camera flows through it. Repeat a pose to hold it.

## Drawing

- An SVG asset has \`viewBox="-300 -200 600 400"\` and \`preserveAspectRatio="xMidYMid meet"\`, and is drawn around 0,0. Give an \`id\` to every part that will move. Each cast id of the look is an asset id or the id of a part.
- An SVG is still. Movement lives in clips, so there are no scripts, CSS animation, \`foreignObject\`, web links or images inside it.
- A picture is its own asset, at one unit per pixel, centred on its position. Its clips can move, scale, turn and fade it.
${groundLine(film)}
- Fonts that ship: ${TYPEFACES.join(", ")} (italic by itself, one weight). Leave \`font-style\` out. Other lettering is drawn as shapes.
${colourLine(film)}
- Every number on screen is said in the narration.

## Time

Never write frame numbers. A cue is a beat id, then a place in the beat (0.4 is 40 percent of the way through) or a phrase spoken in it, then an offset in frames if you need one:
\`<beat>\`, \`<beat>@0.4\`, \`<beat>@end\`, \`<beat>:"<spoken phrase>"\`, \`<beat>:"<spoken phrase>"@end+6\`, \`end\`.
A phrase must be spoken in that beat. A clip starts from the value the last clip left. To jump, hide the part first and set \`allowJump\`. A part keeps one \`origin\` for the whole film.

${tempoSection(film)}## The format of design.json

\`\`\`text
${schemaText(three ? stageDesignSchema : svgDesignSchema)}
\`\`\`

${three ? `${renderPerformanceSection(three)}\n\n` : ""}## Pictures

People, faces and photos from the internet or the owner are welcome. Never make a fake realistic picture of a real person doing something they did not do.
Declare a picture you want made under \`pictures\`, place it as an asset with \`picture\`, and store the file with \`aideos pictures add\`. \`aideos pictures status ${film.id}\` prints the exact prompt of each one still to make. Words in a picture are fine when you list them under \`words\`. A supplied photo or chart is an exhibit: \`aideos pictures exhibit\`.

${CALLOUTS}

## Sound

Choose music and sounds with \`aideos toolbox music\` and \`aideos toolbox sound\`, and place each on a cue, like a clip. Music may start late, stop or change wherever the story turns. A track is never looped, so a section is no longer than its track. Leave \`soundtrack\` out and the build adds a default score.

## Build

\`aideos design build ${film.id}\` compiles the film and names anything that is wrong and how to fix it. A failed build never touches the film. When your task names a request id, add \`--source agent --request <id>\` (over MCP: aideos_design_build with requestId). Then look at the stills with \`aideos design check ${film.id} --stills\`, in every format.
`;
}

// Says how each performance of the checked look is carried into the design.
function renderPerformanceSection(plan: Extract<LookPlan, { schema: "aideos.look/2" }>): string {
  const carried = plan.film.performances.map(({ id, action, actor, prop, start, decisive, afterState }) => ({ id, action, actor, prop, start, decisive, afterState }));
  return `## Three-stage performances (\`aideos.design/2\`)

Copy these performances of the checked look into \`performances\`. Keep \`id\`, \`action\`, \`actor\`, \`prop\`, \`start\`, \`decisive\` and \`afterState\` identical. Each \`actor\` and \`prop\` is also an asset with that id. Use \`targetOffset\` to fit the hand to the prop, and \`limits\` to refuse (\`fail\`) or bend (\`clamp\`) a reach the character cannot make.

\`\`\`json
${JSON.stringify(carried, null, 2)}
\`\`\``;
}

// Writes design/BRIEF.md for a film and returns its path.
export function writeDesignBrief(filmId: string): string {
  const film = parseFilm(JSON.parse(fs.readFileSync(path.join(resolvePackageDir(filmId), "film.json"), "utf8")));
  const dir = designDir(filmId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "BRIEF.md");
  fs.writeFileSync(file, withFilmContext(filmId, renderDesignBrief(film, readCheckedLookPlan(film).plan)));
  return file;
}
