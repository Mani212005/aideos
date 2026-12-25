/**
 * File Description: Drives the real production pipeline on a small non-character drawn scene film (aideos.look/1 + aideos.design/1 + animated SVG packet on a textured ground) with the owner voice (through the fake voice service) and no GPU engine, so a journey test gets a finished film without any model, key or login.
 * Inputs and outputs: render options (frame window, formats, stop stage) -> a ProductionResult plus the frame the decisive cue lands on.
 * Used by: backend/journeys/*.journey.ts and scripts/nightly_budget.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import { buildDesign } from "../designSpec/build";
import { readFilm } from "../pipeline/filmStore";
import { writeFixtureFilm as writeFilm } from "../testSupport/writeFixtureFilm";
import { buildNewProjectFilm } from "../newProjectFilm";
import { newProjectFilmTheme } from "../../src/projectTheme";
import { getVideosDir } from "../videoPackageLoader";
import type { ProductionRequest, ProductionResult } from "../pipeline/types";
import { installVoiceOfChoiceForTests } from "../testSupport/fakeVcd";
import { texturedGroundBackground, writeTexturedGround } from "../testSupport/texturedGround";

// Narrate in the voice of choice (the owner voice) through the deterministic fake voice service, even when this file runs alone.
installVoiceOfChoiceForTests();

/** A design or look plan edited as loose JSON, so a test can break any field at any depth. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the point of this type is to be indexable at any depth
export type Loose = Record<string, any>;

/** Shot id map used by retargetShotIds when mapping named beats onto intake beat ids. */
const BEAT_IDS: Record<string, string> = { approach: "beat-01", arrival: "beat-02", receipt: "beat-03" };

/**
 * Three narration beats padded so the fake owner voice (~0.4 s/word) clears the film minimum
 * the schema asks for (10 s at narration rate 1, 8.3 s at the house pace). "travels", "arrives"
 * and "acknowledgment" are the cue words the look and design bind to.
 */
export const SCENE_BEATS = [
  "A packet travels across the network. It drifts steadily across the quiet bus toward the waiting receiver.",
  "It arrives at the listening port. The latch closes cleanly around the payload and holds it in place.",
  "Receipt still needs an acknowledgment. The payload is held, but nobody has confirmed that anyone read it.",
];

/** Screenplay text for the three beats, in the tagged format the intake stage parses. */
export function sceneScript(beats: string[] = SCENE_BEATS): string {
  return beats
    .map((text, i) => `## 0:0${i} - beat ${i + 1}\n[NARRATION] ${text}\n[VISUAL] A continuous drawn stage showing a packet moving into a receiver dock.`)
    .join("\n\n");
}

/** Replaces every named beat id, as a whole string or as a cue's shot prefix ('arrival:"arrives"+15'), with the matching intake beat id, at any depth. */
export function retargetShotIds<T>(value: T): T {
  if (typeof value === "string") return value.replace(/^([a-z0-9-]+)(?=$|[:@+-])/, (shot) => BEAT_IDS[shot] ?? shot) as T;
  if (Array.isArray(value)) return value.map(retargetShotIds) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, retargetShotIds(v)])) as T;
  return value;
}

/** Static SVG artwork for the animated packet and receiver dock (on-palette neutrals + film accent). */
export const PACKET_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-300 -200 600 400" preserveAspectRatio="xMidYMid meet">
  <g id="dock">
    <rect id="dock-frame" x="70" y="-70" width="140" height="140" rx="16" fill="#101013" stroke="#F5F5F5" stroke-width="5"/>
    <circle id="dock-led" cx="140" cy="-42" r="10" fill="#635BFF"/>
  </g>
  <g id="packet">
    <rect id="packet-body" x="-170" y="-44" width="110" height="88" rx="12" fill="#635BFF" stroke="#F5F5F5" stroke-width="4"/>
    <line id="packet-bar" x1="-145" y1="0" x2="-85" y2="0" stroke="#F5F5F5" stroke-width="6" stroke-linecap="round"/>
  </g>
</svg>
`;

/** Builds the default look plan (aideos.look/1) for the three-beat scene film. */
function defaultLook(): Loose {
  return {
    schema: "aideos.look/1",
    decidedBy: { agent: "journey", model: "deterministic", at: "2026-12-26T00:00:00Z" },
    film: {
      mode: "scene",
      stage: "One dark tabletop circuit where a packet glides into a receiver dock and locks in place.",
      cast: [
        {
          id: "packet",
          what: "a luminous packet travelling along the bus into the receiver dock",
          enters: "beat-01",
          changes: [
            {
              at: "beat-02",
              how: "glides right by 255 pixels into the receiver dock and settles there",
              state: "docked inside receiver",
              magnitude: "major",
            },
          ],
        },
        {
          id: "dock",
          what: "the stationary receiver dock on the right of the stage",
          enters: "beat-01",
          changes: [],
        },
      ],
      camera: [
        { at: "beat-01", pose: "wide establishing view of bus and dock", why: "show the whole path" },
        { at: "beat-02", pose: "close focus on the packet arriving at the dock", why: "highlight the arrival", focus: "packet" },
        { at: "beat-03", pose: "wide payoff holding the docked packet", why: "confirm the packet stays held" },
      ],
      palette: { bg: "#0A0A0B", accent: "#635BFF" },
      captions: { position: "bottom", kineticColumn: false },
      headlines: "none",
    },
    shots: [
      { id: "beat-01", treatment: "scene", carries: ["packet", "dock"], cue: "travels", criterion: "1-mechanism", why: "shows the packet travelling" },
      { id: "beat-02", treatment: "scene", carries: ["packet", "dock"], cue: "arrives", criterion: "1-mechanism", why: "shows the arrival on the cue word" },
      { id: "beat-03", treatment: "scene", carries: ["packet", "dock"], cue: "acknowledgment", criterion: "1-mechanism", why: "shows the held state waiting for acknowledgment" },
    ],
  };
}

/** Builds the default design spec (aideos.design/1) for the three-beat scene film. */
function defaultDesign(): Loose {
  return {
    schema: "aideos.design/1",
    brief: {
      concept: "One packet travels along a bus into a waiting dock.",
      throughLine: "The packet stays visible from transit through docking and hold.",
      motifs: ["packet", "dock"],
    },
    accent: "#635BFF",
    background: texturedGroundBackground(),
    assets: [
      { id: "packet-stage", file: "visuals/packet.svg", position: [960, 860], scale: 1.4, layer: 2 },
    ],
    clips: [
      { id: "packet-travel", asset: "packet-stage", targets: ["packet"], property: "translateX", from: 0, to: 110, start: 'beat-01:"travels"', end: "beat-01@end", easing: "expoOut" },
      { id: "packet-arrive", asset: "packet-stage", targets: ["packet"], property: "translateX", from: 110, to: 255, start: 'beat-02:"arrives"', end: 'beat-02:"arrives"+20', easing: "expoOut" },
      { id: "dock-latch", asset: "packet-stage", targets: ["dock-led"], property: "scale", from: 1, to: 1.15, start: 'beat-02:"arrives"+20', end: 'beat-03:"acknowledgment"', origin: [140, -42], easing: "linear" },
      { id: "dock-pulse", asset: "packet-stage", targets: ["dock-led"], property: "scale", from: 1.15, to: 1.4, start: 'beat-03:"acknowledgment"', end: 'beat-03:"acknowledgment"+18', origin: [140, -42], easing: "expoOut" },
      { id: "dock-settle", asset: "packet-stage", targets: ["dock-led"], property: "scale", from: 1.4, to: 1, start: 'beat-03:"acknowledgment"+18', end: "end", origin: [140, -42], easing: "expoOut" },
    ],
    camera: [
      { id: "wide-open", at: "beat-01", center: [960, 960], zoom: 1 },
      { id: "arrive-focus", at: "beat-02", center: [1100, 860], zoom: 1.08, focus: "packet" },
      { id: "arrive-hold", at: "beat-03", center: [1100, 860], zoom: 1.08, focus: "packet" },
      { id: "wide-end", at: "end", center: [960, 960], zoom: 1 },
    ],
    shots: {
      "beat-01": { blocks: [], stage: "none" },
      "beat-02": { blocks: [], stage: "none" },
      "beat-03": { blocks: [], stage: "none" },
    },
  };
}

/** Writes the look plan, design, packet SVG and textured ground into the package. */
export function writeSceneDesign(slug: string, edit: (design: Loose) => void = () => undefined, editLook: (look: Loose) => void = () => undefined): void {
  const pkg = path.join(getVideosDir(), slug);
  fs.mkdirSync(path.join(pkg, "design"), { recursive: true });
  fs.mkdirSync(path.join(pkg, "visuals"), { recursive: true });
  const design = defaultDesign();
  edit(design);
  const look = defaultLook();
  editLook(look);
  fs.writeFileSync(path.join(pkg, "design/look.json"), JSON.stringify(look, null, 2));
  fs.writeFileSync(path.join(pkg, "design/design.json"), JSON.stringify(design, null, 2));
  fs.writeFileSync(path.join(pkg, "visuals/packet.svg"), PACKET_SVG);
  writeTexturedGround(pkg);
}

/**
 * Creates a project the way the studio's New project dialog does, bound to the chosen theme (`theme.accentChosen`), so a
 * film without a scene stands on that theme's texture. A delivered video never stands on a plain slate, so a node-graph
 * journey film picks a theme that draws one (blueprint).
 */
export function createThemedProject(slug: string, title: string, themeId = "blueprint"): void {
  const theme = newProjectFilmTheme(themeId, undefined);
  writeFilm(slug, buildNewProjectFilm({ id: slug, title, accent: theme.accent, theme, storyScript: "", autoCompile: false }));
}

/** The request every journey shares (the scene screenplay unless overridden): owner voice (fake service), no engine, no live agent, no server model. */
export function journeyRequest(slug: string, overrides: Partial<ProductionRequest> = {}): ProductionRequest {
  return {
    script: sceneScript(),
    title: "Packet arrives at dock",
    slug,
    ttsBackend: "vcd",
    brollEngine: "null",
    broll: false,
    skipAgent: true,
    deviceCaller: null,
    designLlmCaller: async () => {
      throw new Error("a journey must never call a server model");
    },
    ...overrides,
  };
}

/** What a scene production leaves behind, plus the frame the decisive arrival clip starts on. */
export interface SceneProduction {
  result: ProductionResult;
  /** Film frame of the decisive "arrives" clip start, read from the compiled film. */
  cueFrame: number;
}

/**
 * Runs the real author-then-resume flow: the first run stops at the look brief, the scene look
 * and design are written and checked with `buildDesign`, and the same request then continues. A
 * `windowFrames` of N renders only the cue frame plus and minus N, so a journey costs seconds.
 */
export async function produceSceneFilm(
  slug: string,
  options: { request?: Partial<ProductionRequest>; windowFrames?: number; design?: (d: Loose) => void; look?: (l: Loose) => void } = {},
): Promise<SceneProduction> {
  const request = journeyRequest(slug, options.request);
  const first = await runProduction({ ...request, stopAfter: "look" });
  if (first.status !== "needs_look") throw new Error(`expected the first run to stop at needs_look, got ${first.status}`);
  writeSceneDesign(slug, options.design, options.look);
  const built = buildDesign(slug, "hand-built");
  if (built.state !== "passed") throw new Error(`the fixture design did not pass its own checks: ${JSON.stringify(built)}`);
  const arriveClip = readFilm(slug)!.scene!.props.flatMap((p) => p.animation?.clips ?? []).find((c) => c.clipId === "packet-arrive");
  if (!arriveClip) throw new Error("expected packet-arrive clip on compiled scene");
  const cueFrame = arriveClip.startFrame;
  const renderFrames: [number, number] | undefined = options.windowFrames === undefined ? request.renderFrames : [cueFrame - options.windowFrames, cueFrame + options.windowFrames];
  return { result: await runProduction({ ...request, renderFrames }), cueFrame };
}
