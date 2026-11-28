/**
 * File Description: The one textured ground the test films stand on, so a test film is delivered the way every video
 * must be (the owner's 2026-11-28 decision: never a plain slate). It is a deterministic SVG of a dark brushed-slate
 * surface: the canvas colour as the base, then fine horizontal fibres and specks a few grey levels lighter or darker,
 * drawn as plain rectangles (no pattern, filter or turbulence, so the native renderer draws it exactly as Remotion does).
 * It covers the same box as the default canvas at the same scale, so it sits behind the whole stage square.
 * Inputs and outputs: a package directory (and its design.json) -> visuals/ground.svg written and the design's background pointed at it.
 * Used by: backend/testSupport/characterFilms.ts, backend/journeys/ionaFilm.ts, backend/geminiReview/render.test.ts.
 */

import fs from "node:fs";
import path from "node:path";

/** Where the ground is written in a package, relative to the package. */
export const TEXTURED_GROUND_FILE = "visuals/ground.svg";
/** The scale the ground is placed at (the default canvas's, so it covers the stage square). */
export const TEXTURED_GROUND_SCALE = 4.8;

/** The ground's base colour (the dark canvas) and its grain tones, a few grey levels either side. */
const BASE = "#0A0A0B";
const LIGHT = "#16161A";
const DARK = "#030304";
const FIBRE = "#121215";

/** Counts of each mark: enough to read as fine grain at low contrast, few enough to draw quickly. */
const FIBRES = 2200;
const SPECKS = 2400;

// A small seeded generator (mulberry32), so the ground is the same bytes on every run.
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Formats a coordinate with two decimals, so the text is stable.
const n = (value: number) => value.toFixed(2);

// One axis-aligned rectangle as a closed path segment.
const box = (x: number, y: number, w: number, h: number) => `M${n(x)} ${n(y)}h${n(w)}v${n(h)}h${n(-w)}z`;

/**
 * The ground's SVG text: one base rectangle, then the fibres and specks as one path per tone (plain filled rectangles,
 * which both renderers draw the same), all in the default canvas's -300..300 x -200..200 box.
 */
export function texturedGroundSvg(): string {
  const rand = seeded(0x5eed2026);
  const tones: Record<string, string[]> = { [LIGHT]: [], [FIBRE]: [], [DARK]: [] };
  for (let i = 0; i < FIBRES; i++) {
    const w = 10 + rand() * 30;
    const h = 0.3 + rand() * 0.35;
    const x = -300 + rand() * (600 - w);
    const y = -200 + rand() * (400 - h);
    tones[rand() < 0.5 ? FIBRE : DARK].push(box(x, y, w, h));
  }
  for (let i = 0; i < SPECKS; i++) {
    const s = 0.5 + rand() * 0.9;
    const x = -300 + rand() * (600 - s);
    const y = -200 + rand() * (400 - s);
    tones[rand() < 0.5 ? LIGHT : DARK].push(box(x, y, s, s));
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-300 -200 600 400" preserveAspectRatio="xMidYMid meet">`,
    `<rect id="ground" x="-300" y="-200" width="600" height="400" fill="${BASE}"/>`,
    ...Object.entries(tones).map(([fill, parts]) => `<path d="${parts.join("")}" fill="${fill}"/>`),
    `</svg>`,
    "",
  ].join("\n");
}

/** The design.json `background` that places the textured ground. */
export function texturedGroundBackground(): { file: string; scale: number } {
  return { file: TEXTURED_GROUND_FILE, scale: TEXTURED_GROUND_SCALE };
}

/** Writes the textured ground's SVG into a package's visuals folder. */
export function writeTexturedGround(packageDir: string): void {
  fs.mkdirSync(path.join(packageDir, "visuals"), { recursive: true });
  fs.writeFileSync(path.join(packageDir, TEXTURED_GROUND_FILE), texturedGroundSvg());
}

/** Writes the textured ground into a package and points its design.json background at it (the design's other fields are kept). */
export function giveTexturedGround(packageDir: string): void {
  writeTexturedGround(packageDir);
  const designFile = path.join(packageDir, "design", "design.json");
  if (!fs.existsSync(designFile)) return;
  const design = JSON.parse(fs.readFileSync(designFile, "utf8")) as Record<string, unknown>;
  design.background = texturedGroundBackground();
  fs.writeFileSync(designFile, JSON.stringify(design, null, 2));
}
