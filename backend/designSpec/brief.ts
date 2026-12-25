/**
 * File Description: Writes the design brief a designer (the connected agent or the server model)
 * works from: what the film says shot by shot, the standard layer every design must meet, the
 * design.json format with a worked example, Three-stage performance mapping when present, and the
 * commands that build and check it. The brief is the whole contract, so a designer needs nothing else.
 * Inputs and outputs: film, checked look plan and script -> structured DesignBrief with visual constraints.
 * Used by: backend/designSpec/designer.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { parseFilm, type Film } from "../../src/dl/schema";
import { FORMAT_WINDOWS, SAFE_SQUARE, SCENE_SIZE } from "../sceneKit";
import { boundTheme, boundThemeName, filmAccent } from "../../src/projectTheme";
import { LOCKED_PALETTE, MAX_CAMERA_PAN_ACCEL_WIDTHS, MAX_CAMERA_ZOOM_STEP } from "../designCheck/designCheck";
import { designDir, readCheckedLookPlan } from "./build";
import { filmGuide } from "../filmGuide";
import { RUBRIC_SUMMARY } from "../goodVideoRubric";
import { resolvePackageDir } from "../videoPackageLoader";
import { HOUSE_PACE } from "../../src/dl/pacingProfile";
import { TYPEFACES } from "../../src/dl/tokens";
import { formatDurationSec } from "../formatDurationSec";
import {
  getInsetRegion,
  INSET_FORMAT_FRAMES,
  REEL_STAGE_CENTER_Y_RATIO,
} from "../../src/dl/fullScreenHeroLayout";
import type { LookPlan } from "../lookPlan/schema";
import { loadAudioLibrary } from "../audioLibrary/library";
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

/** A small but complete design.json, shown to the designer as the shape to follow. */
export const EXAMPLE_SPEC = {
  brief: {
    concept: "One lamp in a dark room stands for the model's attention: where it points is what the model sees.",
    throughLine: "The lamp's beam, which sweeps across tokens on every beat.",
    motifs: ["beam", "tokens as tiles"],
  },
  accent: "ACCENT",
  assets: [
    { id: "lamp", file: "visuals/lamp.svg", position: [960, 1180], scale: 1.6, layer: 2 },
    { id: "tiles", file: "visuals/tiles.svg", position: [960, 820], scale: 2, layer: 1 },
  ],
  clips: [
    { id: "lamp-in", asset: "lamp", targets: ["lamp"], property: "opacity", from: 0, to: 1, start: "intro", end: "intro@0.2", easing: "expoOut" },
    { id: "beam-draw", asset: "lamp", targets: ["beam"], property: "drawOn", from: 0, to: 1, start: 'intro:"attention"', end: 'intro:"attention"@end+12', easing: "expoOut" },
    { id: "tiles-in", asset: "tiles", targets: ["tile-1", "tile-2", "tile-3"], property: "opacity", from: 0, to: 1, start: "how-it-works", end: "how-it-works@0.3", stagger: 6 },
    { id: "beam-swing", asset: "lamp", targets: ["beam"], property: "rotate", from: 0, to: 24, start: 'how-it-works:"next word"', end: "how-it-works@end", origin: [0, -40], easing: "expoInOut" },
  ],
  camera: [
    { id: "wide", at: "intro", center: [960, 960], zoom: 1 },
    { id: "lamp-close", at: 'intro:"attention"@end+30', center: [900, 1100], zoom: 1.25, focus: "lamp" },
    { id: "lamp-hold", at: "how-it-works", center: [900, 1100], zoom: 1.25, focus: "lamp" },
    { id: "payoff", at: "end", center: [960, 960], zoom: 1 },
  ],
  soundtrack: {
    sections: [
      { role: "hook", item: "mk-556", start: "intro", end: "how-it-works" },
      { role: "payoff", item: "mk-1023", start: "how-it-works", end: "end" },
    ],
    sfx: [
      { item: "whoosh-soft", at: "how-it-works" },
      { item: "shut-lock", at: "end" },
    ],
  },
};

// The locked greys, black and white; the film's accent is the only chromatic colour besides them.
const LOCKED_NEUTRALS = LOCKED_PALETTE.filter((hex) => hex !== "#635BFF");

// The worked example with the film's own accent in place of a placeholder.
function exampleSpecFor(accent: string): typeof EXAMPLE_SPEC {
  return { ...EXAMPLE_SPEC, accent };
}

// Renders the brief markdown for a film.
export function renderDesignBrief(film: Film, lookPlan?: LookPlan): string {
  let t = 0;
  const shots = film.shots
    .map((s) => {
      const line = `- \`${s.id}\` (${formatDurationSec(t)}-${formatDurationSec(t + s.dur)}, ${s.dur.toFixed(1)}s, chapter "${s.ch}")\n  - says: ${s.scriptText?.trim() || "(no narration)"}${s.visualDirection ? `\n  - direction: ${s.visualDirection}` : ""}${s.blocks.length ? `\n  - on screen now: ${s.blocks.map((b) => b.c).join(", ")}` : ""}`;
      t += s.dur;
      return line;
    })
    .join("\n");
  const chosen = boundTheme(film);
  const accent = filmAccent(film);
  const accentNote = chosen ? `, which is \`${chosen.accent}\`, fixed by the user with the theme they chose ("${boundThemeName(chosen.background)}"). Do not change it: if the user wants a different accent, tell them to change it in the Look lens of the editor` : ` (\`${accent}\`)`;
  const purpleClaim = chosen ? " Never reach for purple unless it is that accent: the build fails any other chromatic colour." : "";
  const accentField = chosen ? "omit it to keep the user's chosen accent; any other value fails the build" : "it replaces the film's accent";
  const performanceSection = lookPlan?.schema === "aideos.look/2" ? renderPerformanceSection(lookPlan) : "";

  return `# Design brief: ${film.title} (\`${film.id}\`)

${filmGuide()}

## This film

Design this film's picture from \`videos/${film.id}/design/look.json\`, as one continuous vector
scene unique to this film. Keep the planned stage and carried objects visible as the story builds.
Write \`videos/${film.id}/design/design.json\` and the SVG artwork it names in \`videos/${film.id}/visuals/\`,
then run \`aideos design build ${film.id}\` and fix whatever it reports until it prints PASS. A failing
build never touches the film, so iterate freely. The smallest worked example of a scene film is
\`examples/hello-scene/\`; a full-length one is \`test_fixtures/packages/still-talking/\` (built by
\`test_fixtures/stillTalking/scene.ts\` on the same kit).

## Video Quality Expectations
${RUBRIC_SUMMARY}

## The standard layer (enforced by the build)

- **Palette:** only ${LOCKED_NEUTRALS.join(", ")} (and their alpha versions) plus the film's one \`accent\`${accentNote}. Greys, black and white are fine. The accent is used sparingly: at most three accented things per frame.${purpleClaim}
- **Cast IDs:** every \`film.cast[].id\` from \`design/look.json\` must be lowercase letters, digits, or hyphens, and must match a \`design.json\` asset id or an SVG element id. Several assets may contain elements with the same cast id when the planned object spans multiple SVG files.
- **Type:** the typefaces that ship are ${TYPEFACES.join(", ")} (italic, one weight). Any other lettering is drawn as shapes.
- **Artwork:** each asset is a static SVG with \`viewBox="-300 -200 600 400"\` and \`preserveAspectRatio="xMidYMid meet"\`, drawn centred on 0,0. No \`<script>\`, \`<animate>\`, \`<foreignObject>\`, CSS animation, remote links or embedded raster images (\`<image>\`, \`data:image\`). Give an \`id\` to every element you will move. Motion lives only in clips.
- **Pictures (only when the look plan asks for the illustrated stage):** one textured plate of a physical material with fine, low-contrast texture and a few generated objects (assets with \`"picture": "<id>"\` instead of \`file\`), declared in \`pictures\` with one style paragraph for the whole film. Use \`background: { "picture": "<id>", "fit": "cover" }\` to fill Long and Reel throughout the camera track. For manual framing, use \`"scale": <n>\` in place of \`fit\`. The delivery gate refuses a plain slate. A picture carries no text, numbers, people, logos, brands or named artists: SVG keeps every word, label, line, arrow and motion. A picture is centred on its position at one scene unit per pixel; its clips target its asset id and may move, scale, rotate and fade it (no drawOn). Images are made outside aideos and stored with \`aideos pictures add\`; pin each approved one by its \`sha256\`. The build fails text found in a picture, strong colour off the accent, a plate far from the canvas tone and any label that loses contrast over a picture (measured on picture pixels only, at the middle of each shot, ignoring SVG scrims or cards: move or recolour the label, or quiet the plate).
- **Pictures with SVG (compose them, do not just place them):** make the picture the hero and let SVG explain it. Put labels beside the picture on calm plate and run a thin leader from each label to a dot on the part the narration names (a callout, shown on its spoken word), rather than a caption under the object; or draw an SVG plan of the object on exactly where the picture will sit, with the callouts already pointing at its parts, then fade the picture in above the plan as the plan fades out. Give the callout asset (and the plan) the picture's \`position\` and draw around 0,0 in scene units (the picture spans its pixels times its \`scale\`). Wrap each callout in \`<g data-callout="<picture asset id>">\` and mark its one dot or arrow tip \`data-anchor="true"\`; the leader is a stroked \`<line>\`, \`<polyline>\` or straight \`<path>\`. Layer the plan below the picture and the callouts above it, keep words out of the plan, and give the callouts the same scale or move clip as the picture (a picture's translate is in its own pixels). The build fails an anchor off the picture's alpha-trimmed box while it shows (\`callout-anchor\`), a picture drawn over a label or callout (\`picture-cover\`), and a leader under 3:1 contrast over the picture. Worked example: \`test_fixtures/packages/picture-callouts/\`.
- **Stage:** the scene is ${SCENE_SIZE.w} x ${SCENE_SIZE.h}; \`position\` is where an asset's centre sits. The wide cut sees y ${FORMAT_WINDOWS.wide.y0}-${FORMAT_WINDOWS.wide.y1}; the reel sees x ${FORMAT_WINDOWS.reel.x0}-${FORMAT_WINDOWS.reel.x1}. Everything essential lives in the safe square (${SAFE_SQUARE.x0}-${SAFE_SQUARE.x1} on both axes). Headlines (TextReveal cards) are drawn centred across the middle of the frame, roughly scene y 860-1060 in the wide cut, so keep that band free of artwork and labels. Keep the default bottom band clear of detail that fights the captions. Owner caption placements (normalized x centre, y top, w width, lock): ${JSON.stringify({ film: film.captionPlacement, shots: film.shots.filter((s) => s.captionPlacement).map((s) => ({ id: s.id, captionPlacement: s.captionPlacement })) })}. Preserve these entries and keep art clear of their rectangles in each format.
- **Stage shading:** in aideos.design/2, optional \`treatment: "dots-v1"\` selects surface dots; default \`cel-v1\` preserves cel. Match the look film treatment and shot \`stageTreatment\` in \`shots.<id>\` (leave \`blocks\` absent to preserve shot content). Captions and SVG planes stay outside the treatment.
- **Shots:** follow the treatment in \`design/look.json\`. A precise device such as StatCounter or
  TokenStrip must be an inset with the stage still visible, or be redrawn as SVG parts on the stage.
  Never use a full panel or card that covers the stage, and use \`shots\` to replace any chart whose
  numbers the narration does not say. To show one device beside the scene, stage the shot \`"inset"\`
  (one device or counter, never a card): it sits in a fixed region (${insetRegionNote()}, with the
  camera at rest; a camera move shifts what falls inside) and the build fails any artwork visible
  in that region while the shot plays, so keep it clear or fade it out first.
- **Continuity:** one scene for the whole film. Base elements stay on screen and evolve; new elements build on what is there (no disconnected frames). A clip must start from the value the previous clip on that element and property left (the build names the clip when it does not). To jump, hide the element first and set \`allowJump\`. One element keeps one transform \`origin\` for the whole film.
- **Camera:** \`camera\` lists poses (centre and zoom) in time order; the camera flows from each pose to the next, so repeat a pose to hold it. Start wide, end on a wide payoff, and use move-then-hold: make each move a short deliberate turn toward the object the narration is about to discuss, arrive about one beat before its cue word, then hold that subject for about ${HOUSE_PACE.cameraHoldSec[0]} to ${HOUSE_PACE.cameraHoldSec[1]} seconds. Set \`focus\` to the cast id for each close pose, and place the camera centre on that object's scene position. Do not drift continuously between subjects. Keep moves under 20% of scene width per second (${Math.round(SCENE_SIZE.w * 0.2)} px/s), zoom change under ${(MAX_CAMERA_ZOOM_STEP * 100).toFixed(1)}% a frame and pan acceleration under ${Math.round(SCENE_SIZE.w * MAX_CAMERA_PAN_ACCEL_WIDTHS)} px/s^2 (the build checks these).
- **Carry-over changes:** every planned change needs a distinct resulting state in \`look.json\`. Animate a substantial change, finish it while the camera is holding on that object, then keep the object framed and readable for at least about 2 seconds.
- **Camera framing:** a pose at centre (cx, cy) and zoom z shows scene x cx +/- 960/z by y cy +/- 960/z, then each format crops that view: the wide cut keeps the middle 1080 rows (y +/- 540/z) and the reel the middle 1080 columns (x +/- 540/z). So at zoom 1.25 the reel sees only 864 scene columns. Pose so everything a beat needs stays inside both crops, and do not push in so far that artwork at the edge of the safe square is cut off.
- **Length:** the film schema refuses a film shorter than ${HOUSE_PACE.minFilmSec} s at the house pace (10 s at narration rate 1, scaled by the narration rate), so narrate enough for the whole film to reach it.
- **Timing:** never write frames. Cue every clip to the narration: \`"shot"\`, \`"shot@0.4"\`, \`"shot@end"\`, \`'shot:"spoken phrase"'\`, \`'shot:"spoken phrase"@end'\`, \`"end"\`, each optionally \`+N\`/\`-N\` frames. Aim at the word being said: every visual depicts what is spoken at that moment. A cue naming a phrase that is not spoken in that shot fails the build.
- **Export gate:** the film is refused at export unless \`aideos gate ${film.id}\` calls it finished.${freeTempo(film) ? "" : " The picture needs two visual events in the first 3 seconds after the opening frame, and no stretch over about 5 seconds (3 in the reel) without a camera move, an object that enters, leaves, travels, grows or turns, or a card. A slow drift does not count."} Rules: docs/EXPORT_GATE.md.
- **Honest data:** any number, label or chart on screen must come from the narration. A counter must show a number that is actually said.
- **Quality review gate:** Every rendered video must pass the Gemini 3.8 Flash quality review (\`aideos all-check ${film.id}\` for the long cut and the reel, or \`aideos gemini-review\` for one rendered mp4). The model evaluates the real video and audio against the 12-criterion rubric. An agent may only claim done once Gemini rates the video 9.0 or higher with all 6 hard gates passing (verdict: ACCEPT).

## design.json

\`\`\`json
${JSON.stringify(exampleSpecFor(accent), null, 2)}
\`\`\`

- \`brief\` records the idea (shown in the studio). \`accent\` is optional (#rrggbb); ${accentField}.
- \`background\` (optional): \`{ "file": "visuals/<name>.svg", "scale": 4.8 }\` fills the stage; omit for the plain canvas.
- \`assets[]\`: \`id\`, \`file\`, \`position\` [x, y], \`scale\`, optional \`layer\` (higher draws on top), \`rotation\`, \`opacity\`.
- \`clips[]\`: \`property\` is one of translateX, translateY, scale, scaleX, scaleY, rotate, opacity, drawOn. \`stagger\` delays each further target by N frames. \`origin\` is [x, y] in the asset's own coordinates.
- \`camera\` (optional, at least two poses): \`at\` is a cue (same grammar as clips), \`center\` [x, y] in the scene, \`zoom\` (0.5 to 4), and optional \`focus\` naming the focused cast id from look.json. A cue on the film's end lands on its last frame. Poses must be in time order and at least one frame apart; an \`id\` names a pose in build errors.
- \`holdPush\` (optional, needs \`camera\`): 0.01 to 0.03. A slow push-in over every camera hold (a hold of 3 seconds or more gets the full amount, under 1 second none), so a held composition is not frozen. It zooms about the camera centre, stays inside the camera caps and still lands each pose, so frame the held pose a little wide of what must stay visible. Omit it for no push.
- \`shots\` (optional): \`{ "<shot id>": { "blocks": [...], "stage": "frame" } }\` replaces the cards drawn over the scene for that shot (film schema blocks, at most 4). Text-only blocks default to stage "frame" (scene stays visible), no blocks to "none". Use it to remove a chart the narration does not support or to write your own card.
- \`soundtrack\` (compulsory outcome): sections and sound effects chosen from the curated library and timed with cues. Every video needs music and sound effects: author them here, or \`aideos design build\` completes whichever you leave out with the default score and effects. Delivery is refused for a video without music or sound effects, unless this film switched them off. The end card is added by itself on a film that has one.

${performanceSection}

${renderSoundSection(film)}

## What the film says

${shots}

## Commands

- \`aideos design build ${film.id}\`: compile, check, and write the film when it passes. Result also in \`videos/${film.id}/design/status.json\`. When your task names a request id, add \`--source agent --request <id>\` (over MCP: aideos_design_build with requestId) so the build is recorded as its answer.
- \`aideos design check ${film.id} --stills\`: re-check and render review stills into \`.frames/${film.id}/\`. Look at them: fix anything that reads badly, collides with captions, or is off the safe square.
- \`aideos gemini-review videos/${film.id}/renders/long.mp4\`: run a single Gemini 3.8 Flash video review with timestamp evidence and prioritized feedback.
`;
}

// Explains and demonstrates how each checked look performance maps into the Three design spec.
function renderPerformanceSection(plan: Extract<LookPlan, { schema: "aideos.look/2" }>): string {
  const intended = plan.film.performances[0];
  const mark = String.fromCharCode(96);
  const fence = mark.repeat(3);
  const example = {
    schema: "aideos.design/2",
    renderer: "three",
    performances: [{
      id: intended.id,
      action: intended.action,
      actor: intended.actor,
      prop: intended.prop,
      start: intended.start,
      decisive: intended.decisive,
      targetOffset: [0, 0, 0],
      limits: "fail",
      afterState: intended.afterState,
    }],
  };
  return `## Three-stage performances (${mark}aideos.design/2${mark})

This look has ${plan.film.performances.length} checked performance(s). Copy every ${mark}film.performances[]${mark} intention from ${mark}design/look.json${mark} into the design's top-level ${mark}performances[]${mark} array. Keep ${mark}id${mark}, ${mark}action${mark}, ${mark}actor${mark}, ${mark}prop${mark}, ${mark}start${mark}, ${mark}decisive${mark} and ${mark}afterState${mark} identical to the look. ${mark}actor${mark} and ${mark}prop${mark} are cast ids and must name the corresponding Three assets in ${mark}assets[]${mark}; the actor asset's ${mark}character${mark} names the character spec. Do not invent another cue or move the decisive event. Add ${mark}targetOffset${mark} to fit the hand to the prop and choose ${mark}limits${mark} (${mark}fail${mark} or ${mark}clamp${mark}) for retargeting. The compiler resolves the decisive phrase against the narration and authors the receive action from this record.

Worked example from this look:

${fence}json
${JSON.stringify(example, null, 2)}
${fence}`;
}

// True for a film that sets its own pace, so the rules of a quick film do not hold it.
function freeTempo(film: Film): boolean {
  return film.production?.tempo === "free";
}

// Renders the Sound section of the design brief detailing curated audio library items and mixing rules.
function renderSoundSection(film: Film): string {
  const library = loadAudioLibrary();
  const musicRows = library.items
    .filter((item) => item.kind === "music")
    .map(
      (item) =>
        `| \`${item.id}\` | ${item.title} / ${item.artist} | ${item.roles.join(", ")} | ${item.moods.join(", ")} | ${item.energy}/5 | ${formatDurationSec(item.durationSec)} | ${item.loudness.integratedLufs.toFixed(1)} / ${item.loudness.truePeakDb > 0 ? "+" : ""}${item.loudness.truePeakDb.toFixed(1)} / ${item.loudness.lra.toFixed(1)} |`,
    )
    .join("\n");

  const sfxRows = library.items
    .filter((item) => item.kind === "sfx")
    .map(
      (item) =>
        `| \`${item.id}\` | ${item.title} (${item.source}) | ${item.foley === true ? "yes" : "no"} | ${item.roles.join(", ")} | ${item.durationSec.toFixed(2)}s | ${item.loudness.truePeakDb > 0 ? "+" : ""}${item.loudness.truePeakDb.toFixed(1)} |`,
    )
    .join("\n");

  return `## Sound (Soundtrack & Audio Library)

Choose music tracks and sound effects ONLY from the curated library tables below. Never search the web or name external audio assets. All items are pre-cleared for monetized use without attribution (Decision D2).

### Soundtrack Rules

- **Compulsory**: A video without music or without sound effects is not delivered. Run \`aideos audio fetch\` first so the default score and effects have verified library items to use.
- **Tracks per story act**: One track per story act (3 to 4 tracks for a long cut, changing only at chapter cuts; 1 track, at most 2, for a reel) (Decision D3).
- **Cue grammar**: Author sections and effects with cues (e.g. \`"intro"\`, \`"intro@end"\`, \`'intro:"word"'\`, \`"end"\`).
- **Every effect has a picture**: Every sound effect must land within +/- 2 frames of a real visual event (shot boundary, chapter cut, scene clip start, camera pose arrival, counter start or end, text card appearing, end card).
${freeTempo(film) ? `- **Effects follow the story**: put a sound where it helps a moment, and leave the others silent.` : `- **Effects are a floor, not a cap** (docs/EXPORT_GATE.md): every scene change, camera move and reveal has an effect that can be heard beside the voice and music. A small change that shares the sound before it, or that should not pull the ear, may stay quiet: list it in \`soundtrack.quiet\` as \`{ "at": <cue>, "why": "<reason>" }\`. The first 3 seconds, scene cuts and the end card always need a sound, and at most two changes in three may be quiet. The first event of the opening gets a recorded impact (\`safe-lock\` or \`stapler\`). A film without authored effects gets this by default.`}
  - **Recorded foley only**: choose effects marked "yes" in the Foley column (paper, latch, click, soft whoosh). Never pick a synthesized, tech or sci-fi sound (Foley "no"); the default scorer never does either.
  - Defaults by event: \`shut-lock\` on the end card, \`arrow-whoosh\`, \`page-turn\`, \`paper-move\` or \`whoosh-soft\` on a scene change, \`paper-slide\` on a card, element or camera move and \`switch-click\` on a counter end.
  - Transition sounds (\`whoosh-soft\`, \`arrow-whoosh\`, \`page-turn\`, \`paper-move\`) are ducked under speech: use them in a gap, and a card sound (\`paper-slide\`) under a spoken line.
  - Never two effects within 0.5 seconds, except a tick run (\`"tick"\` on consecutive frames/steps).
  - At most 4 effect families per film.
- **Section limits & back-timing**: A section must not exceed its track length (no silent looping). The final section (outro) is automatically back-timed so its musical ending lands on the last frame of the end card.
- **High-LRA tracks**: Tracks with LRA above 10 (e.g. \`mk-543\`) are allowed only in payoff or outro sections, never under dense explanation.
- **Crossfades**: Equal-power crossfades of 3 seconds on the long cut and 1.5 seconds on the reel, centered on chapter cuts.

### Curated Music Tracks

| ID | Title / Artist | Roles | Moods | Energy | Length | LUFS / TP / LRA |
|---|---|---|---|---|---|---|
${musicRows}

### Curated Sound Effects

| ID | Title / Source | Foley | Roles | Length | Peak dBTP |
|---|---|---|---|---|---|
${sfxRows}
`;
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
