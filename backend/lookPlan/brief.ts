/**
 * File Description: Writes LOOK_BRIEF.md for an Aideos film, instructing the agent or designer on the 6 look questions, the criteria for shot treatments, and the measured script beats.
 * Inputs and outputs: Film ID and package data (film.json) -> LOOK_BRIEF.md markdown file in package design folder.
 * Used by: backend/cli.ts, backend/designSpec/designer.ts, backend/mcp/designTools.ts.
 */

import { withFilmContext } from "../filmContext";
import fs from "node:fs";
import path from "node:path";
import { parseFilm, type Film } from "../../src/dl/schema";
import { filmDirection } from "../../src/dl/productionControls";
import { boundTheme, boundThemeName, DEFAULT_PROJECT_ACCENT, filmAccent } from "../../src/projectTheme";
import { filmGuide } from "../filmGuide";
import { resolvePackageDir } from "../videoPackageLoader";
import { HOUSE_PACE } from "../../src/dl/pacingProfile";
import { formatDurationSec } from "../formatDurationSec";

// The worked look plan with the film's own accent in its palette.
function exampleLookPlanFor(accent: string): typeof EXAMPLE_LOOK_PLAN {
  return { ...EXAMPLE_LOOK_PLAN, film: { ...EXAMPLE_LOOK_PLAN.film, palette: { ...EXAMPLE_LOOK_PLAN.film.palette, accent } } };
}

/** Working example look plan structure shown in the brief. */
export const EXAMPLE_LOOK_PLAN = {
  schema: "aideos.look/1",
  decidedBy: {
    agent: "claude",
    model: "claude-sonnet-5-5",
    at: "2026-10-11T12:00:00Z",
    how: "designed from script beats",
  },
  film: {
    mode: "scene",
    stage: "One server rack seen from the front; data are tiles that move between shelves.",
    cast: [
      {
        id: "disk",
        what: "slow disk on the bottom shelf",
        enters: "beat-01",
        changes: [
          {
            at: "beat-03",
            how: "dims and slides left as the cache takes over",
            state: "disk dimmed on the left while cache serves requests",
            magnitude: "moderate",
          },
        ],
      },
      {
        id: "cache",
        what: "small fast box near the program",
        enters: "beat-02",
        changes: [
          {
            at: "beat-05",
            how: "becomes the cache card in the final flowchart",
            state: "cache card occupies the center of the final flow",
            magnitude: "major",
          },
        ],
      },
    ],
    camera: [
      { at: "beat-01", pose: "wide, establishing the server rack", why: "show the whole rack" },
      { at: "beat-02", pose: "push in to disk and memory bus", why: "focus on the slow read", focus: "disk" },
      { at: "beat-06", pose: "wide payoff showing the full data path", why: "payoff shows the whole path" },
    ],
    palette: {
      bg: "#0A0A0B",
      accent: DEFAULT_PROJECT_ACCENT,
    },
    captions: {
      position: "bottom",
      kineticColumn: false,
    },
    headlines: "none",
  },
  shots: [
    {
      id: "beat-01",
      treatment: "scene",
      carries: ["disk"],
      cue: "spinning",
      criterion: "1-mechanism",
      why: "the disk spinning is the claim",
    },
    {
      id: "beat-04",
      treatment: "device",
      device: "StatCounter",
      carries: ["disk", "cache"],
      cue: "faster",
      criterion: "3-precise-number",
      why: "the narrator says 100 times faster",
    },
  ],
  approval: {
    captain: null,
  },
};

/** Working cinema-direction example look plan structure shown in the cinema brief. */
export const EXAMPLE_CINEMA_LOOK_PLAN = {
  schema: "aideos.look/1",
  decidedBy: {
    agent: "claude",
    model: "claude-sonnet-5-5",
    at: "2026-12-19T12:00:00Z",
    how: "shot-directed cinema look plan",
  },
  film: {
    mode: "scene",
    direction: "cinema",
    stage: "Tactile studio tabletop and color-blocked worlds shifting cleanly per shot around one hero object.",
    chromaticRhythm: "Warm alabaster setup -> deep obsidian mechanism -> high-contrast accent payoff.",
    materiality: "Matte anodized metal, crisp printed labels, directional studio rim light and physical shadows.",
    opticalPolish: "Macro focus on hero action with shallow depth feel; titles and burned-in captions stay razor sharp outside optical blur.",
    cast: [
      {
        id: "adapter-cartridge",
        what: "printed orange adapter cartridge that docks into the base machine",
        enters: "beat-01",
        changes: [
          {
            at: "beat-02",
            how: "lifts out on the upward motion while a second cartridge snaps into the same socket",
            state: "second cartridge seated in the identical socket with updated output receipt",
            magnitude: "major",
          },
        ],
      },
    ],
    camera: [
      { at: "beat-01", pose: "tight hero macro on the cartridge socket", why: "open immediately on the tactile hook", focus: "adapter-cartridge" },
      { at: "beat-02", pose: "cut to low-angle three-quarter shot of the swap", why: "make the cartridge exchange unmistakable", focus: "adapter-cartridge" },
    ],
    palette: {
      bg: "#0A0A0B",
      accent: DEFAULT_PROJECT_ACCENT,
    },
    captions: {
      position: "bottom",
      kineticColumn: false,
    },
    headlines: "few",
  },
  shots: [
    {
      id: "beat-01",
      treatment: "scene",
      carries: ["adapter-cartridge"],
      cue: "swap",
      criterion: "1-mechanism",
      why: "the physical cartridge makes a small trainable weight update concrete",
      ground: "#F4F1EA warm matte paper",
      metaphor: "removable cartridge plugging into a fixed base machine",
      editorialBridge: "cut on the upward pull of the outgoing cartridge into the downward snap of the incoming one",
    },
  ],
  approval: {
    captain: null,
  },
};

// Renders the cinema-native LOOK_BRIEF.md markdown when a film opts into `direction: "cinema"`.
function renderCinemaLookBrief(
  film: Film,
  shotList: string,
  accent: string,
  accentLine: string,
): string {
  const example = {
    ...EXAMPLE_CINEMA_LOOK_PLAN,
    film: {
      ...EXAMPLE_CINEMA_LOOK_PLAN.film,
      palette: { ...EXAMPLE_CINEMA_LOOK_PLAN.film.palette, accent },
    },
  };
  return `# Cinema Look Brief: ${film.title} (\`${film.id}\`)

${filmGuide()}

## This film

This film opts into **\`direction: "cinema"\`** (shot-directed filmmaking).
Write \`videos/${film.id}/design/look.json\` with \`"direction": "cinema"\` inside \`film\` and run \`aideos look check ${film.id}\` until it reports PASS.

## The 6 Cinema Direction Pillars to Answer

1. **Visual metaphor per shot.**
   Decide what each shot reveals on screen and why it earns its cut. Favor concrete, unmistakable physical or geometric metaphors over generic boxes or slides. If you mute the audio and hide the captions, the viewer should still see what changed.
2. **Chromatic rhythm (palette and ground shifts).**
   Plan deliberate multi-ground color-blocking shifts across shots and story acts (\`film.chromaticRhythm\` and per-shot \`ground\`). Primary accent: ${accentLine}. Use deliberate high-contrast shifts to mark turns in the story rather than staying locked to one flat slate.
3. **Typography hierarchy.**
   Keep on-screen headlines, labels and numbers crisp, large and high contrast (>= 4.5:1). Every number on screen must be grounded in narration. Keep captions clear of platform HUD zones and artwork.
4. **Tactile materiality.**
   Describe the surface feel, light direction, shadows, weight and finish (\`film.materiality\`). Objects should look crafted and physical, not flat unlit wireframes.
5. **Optical polish.**
   Plan framing, focal depth, motion crispness and lens feel (\`film.opticalPolish\`). Camera poses do not need to open or close wide; choose the exact shot size that serves the moment. Keep titles and burned-in captions outside any optical blur.
6. **Shot-to-shot editorial bridges.**
   Explain what connects every cut (\`shots[].editorialBridge\`): a repeated silhouette, an action cut on motion, a question-and-answer visual turn, a sound bridge or a shared hero object across lenses and color worlds. Never cut randomly without a visual or causal bridge.

## Cinema Rules & Objective Quality Floor

- Declare \`"direction": "cinema"\` in \`film\`.
- Every shot id must match \`film.json\` and bind its \`cue\` to a spoken word or phrase in that shot.
- Keep burned-in captions readable (\`kineticColumn: false\`), keep every number grounded in narration, and avoid blank frames or cluttered overlaps.
- Closely timed authored sound effects (for example impact + latch + tick clusters) are allowed in \`cinema\` direction while keeping loudness (-18 to -14 LUFS, true peak <= -1 dBTP) and speech clarity strict.

## Cast ID Rule

Each \`film.cast[].id\` must be a lowercase id using letters, digits, and hyphens. In the design, every cast id must match a \`design.json\` asset id or an SVG element id.

## Cinema Look Plan Schema (look.json)

\`\`\`json
${JSON.stringify(example, null, 2)}
\`\`\`

## Script Beats

${shotList}

## Commands

- Check the look plan: \`aideos look check ${film.id}\`
- Render the human-readable plan: \`aideos look check ${film.id}\` automatically generates \`design/LOOK.md\` on PASS.
`;
}

// Renders the LOOK_BRIEF.md markdown for a film, choosing the cinema or canvas brief from film direction.
export function renderLookBrief(film: Film): string {
  let t = 0;
  const shotList = film.shots
    .map((s) => {
      const line = `- \`${s.id}\` (${formatDurationSec(t)}-${formatDurationSec(t + s.dur)}, ${s.dur.toFixed(1)}s, chapter "${s.ch}")\n  - says: ${s.scriptText?.trim() || "(no narration)"}${s.visualDirection ? `\n  - direction: ${s.visualDirection}` : ""}`;
      t += s.dur;
      return line;
    })
    .join("\n");

  const chosen = boundTheme(film);
  const accent = filmAccent(film);
  const accentLine = chosen
    ? `\`${chosen.accent}\`, fixed by the user with the theme they chose ("${boundThemeName(chosen.background)}"); \`palette.accent\` in look.json must be exactly this. Do not change it: if the user wants a different accent, tell them to change it in the Look lens of the editor`
    : `\`${accent}\``;
  if (filmDirection(film) === "cinema") {
    return renderCinemaLookBrief(film, shotList, accent, accentLine);
  }
  return `# Look Brief: ${film.title} (\`${film.id}\`)

${filmGuide()}

## This film

Write \`videos/${film.id}/design/look.json\` and run \`aideos look check ${film.id}\` until it reports PASS.

## The 6 Look Questions to Answer

1. **What is the stage?**
   One sentence naming the world the whole film lives in. Every new explainer is a scene film on one persistent 2D spatial canvas. Never clear or jump between disconnected stages.
2. **What carries over?**
   A cast list of named objects. For each: what it is, when it enters, and how it transforms across beats.
   *Important*: describe each change as a distinct resulting state. It must be large enough to recognize (magnitude "moderate" or "major"), finish while the camera holds on that object, and remain visible for at least about 2 seconds. Minor or imperceptible changes break continuity.
3. **The camera.**
   Must start wide (establishing view) and end wide (payoff view). Use move-then-hold: make each move a short, deliberate turn toward the object the narration is about to discuss, arrive about one beat before its cue word, then hold that subject for about ${HOUSE_PACE.cameraHoldSec[0]} to ${HOUSE_PACE.cameraHoldSec[1]} seconds. Name the focused cast object on each close pose. Do not let the camera drift continuously between subjects. Keep moves under 20% of frame width per second.
4. **The palette.**
   Background (e.g. \`#0A0A0B\`), ink/text, and the film's one primary accent: ${accentLine}. Use only the locked greys and this accent; do not declare extra colours, and do not default to purple.
5. **Captions.**
   Burned-in at the bottom band (\`position: "bottom"\`, \`kineticColumn: false\`). Never use kinetic text columns over the artwork.
6. **Headlines.**
   Headline cards over the stage (\`"none"\`, \`"few"\`, or \`"all"\`). Prefer \`"none"\` so the stage carries the story.

## Shot Treatment Decision Rules

For each shot, pick exactly one treatment:
- **\`scene\`** (Default): the stage moves; a carried object demonstrates what the narration says.
- **\`scene+card\`**: the stage stays visible with slow motion; a short text card sits over it.
- **\`device\`**: an inset template device (StatCounter, Plot, TokenStrip, MatrixGrid, CodeBlock) shown over the stage while the stage remains visible. Rules:
  - Allowed only for exact numbers, token streams, or code.
  - No two \`device\` shots in a row.
  - Limit: at most 1 \`device\` shot per 4 shots.
- **\`footage\`**: RESERVED. The checker will reject this.

## Cast ID Rule

Each \`film.cast[].id\` must be a lowercase id using letters, digits, and hyphens. In the design, every cast id must match a \`design.json\` asset id or an SVG element id. Multiple assets may use elements with the same cast id when one planned object is drawn across several SVG files.

## Look Plan Schema (look.json)

\`\`\`json
${JSON.stringify(exampleLookPlanFor(accent), null, 2)}
\`\`\`

## Script Beats

${shotList}

## Commands

- Check the look plan: \`aideos look check ${film.id}\`
- Render the human-readable plan: \`aideos look check ${film.id}\` automatically generates \`design/LOOK.md\` on PASS.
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
