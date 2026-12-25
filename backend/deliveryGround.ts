/**
 * File Description: The ground half of the delivery gate (Node only: it reads the ground's artwork and pixels). Every
 * delivered video stands on its own textured ground, kept behind every shot (the owner's 2026-11-28 decision,
 * docs/decisions/2026-11-28-every-film-has-a-textured-ground.md). A scene film is held to the design check's ground rule
 * (`checkGround`: no ground, the flat default canvas, a flat plate, or a shot where the bare canvas shows); a node-graph
 * film's ground is its theme's texture, so a theme that draws none fails; a film built on imported footage has the footage
 * as its ground. `assertVideoDeliverable` is the whole gate: music, sound effects and the end card (backend/deliveryGate.ts,
 * which stays browser-safe for the studio) plus the ground. The only exit is a plain ground the design declares with a
 * written one-line reason (`film.plainGround`, recorded in the render sidecar). Every render goes through it.
 * Inputs and outputs: films and their delivery formats -> ground gaps, or a thrown DeliveryRefusedError naming each gap and how to fix it.
 * Used by: backend/renderJob.ts (every render: aideos render and reel, studio export, the farm, runProduction and the gemini review render), backend/pipeline/run.ts, backend/geminiReview/render.ts, scripts/farm.ts, backend/deliveryGround.test.ts.
 */

import type { Film } from "../src/dl/schema";
import { filmDirection, flatGroundAllowed } from "../src/dl/productionControls";
import { themeWasChosen } from "../src/projectTheme";
import type { DeliveryFormat } from "../src/dl/delivery";
import { compileScene } from "../src/dl/scene/compile";
import { BACKGROUND_THEMES } from "../src/dl/tokens";
import { checkGround } from "./designCheck/pictures";
import { deliveryGaps, DeliveryRefusedError, type DeliveryGap } from "./deliveryGate";

/** The theme textures that draw a visible texture under a node-graph film (`paper-fibers` renders as one flat darkening, docs/NATIVE_RENDERER.md P2.4b). */
const TEXTURED_THEME_GRIDS = new Set(["blueprint-grid", "subtle-dots"]);

// The written reason of a plain ground declared on purpose, or null when the film declares none (or an empty one).
export function declaredPlainGround(film: Film): string | null {
  const reason = film.plainGround?.reason?.trim();
  return reason ? reason : null;
}

// Lists why one format of a film would be delivered without its own textured ground (skipped for cinema multi-ground direction).
export function groundGaps(film: Film, format: DeliveryFormat): DeliveryGap[] {
  const label = `"${film.id}" (${format})`;
  const gap = (message: string): DeliveryGap => ({ requirement: "ground", format, message: `${label} ${message}` });
  if (film.videoClips?.length) return [];
  // A plain ground declared on purpose with its written reason is accepted (the reason is recorded beside the render).
  if (film.production?.background === "textured" && declaredPlainGround(film)) {
    return [gap("declares textured ground but the design declares a plain ground.")];
  }
  if (typeof film.production?.background === "object" && declaredPlainGround(film) !== film.production.background.plain) {
    return [gap("must carry the plain ground reason from its production controls.")];
  }
  if (filmDirection(film) === "cinema") {
    // Cinema direction permits multi-ground color-blocking shifts across shots instead of a single textured stage ground.
    return [];
  }
  if (film.production?.background === "multi-ground") {
    return [gap('declares multi-ground background without opting into direction: "cinema".')];
  }
  if (declaredPlainGround(film)) return [];
  const scene = film.scene;
  if (!scene) {
    if (flatGroundAllowed(film.production)) {
      return themeWasChosen(film) ? [] : [gap("stands on the default theme, and nobody chose it. Let the owner approve a style (aideos approval), pick another theme in the Studio Look lens, or design a scene with a ground of its own.")];
    }
    const themeId = film.theme?.background ?? "paper-white";
    const theme = BACKGROUND_THEMES[themeId];
    if (theme && TEXTURED_THEME_GRIDS.has(theme.gridType)) return [];
    return [gap(`stands on the "${themeId}" theme, which draws no texture, so the video is a plain slate. Make it a scene film with its own textured ground (a plate picture or a textured SVG ground as design/design.json \`background\`, then \`aideos design build\`), or choose a theme that draws a texture (blueprint or dot-grid); this is the delivery gate's ground check (backend/deliveryGround.ts).`)];
  }
  let compiled;
  try {
    compiled = compileScene(scene, { clockMs: 0, skipContinuityVerification: true });
  } catch (err) {
    return [gap(`has a scene that does not compile, so its ground cannot be checked (${err instanceof Error ? err.message.slice(0, 200) : String(err)}); run "aideos design check ${film.id}".`)];
  }
  return checkGround(film, scene, compiled, [format]).filter((f) => f.severity === "error").map((f) => gap(`has no ${flatGroundAllowed(film.production) ? "" : "textured "}ground (${f.where}): ${f.message}`));
}

// Throws a DeliveryRefusedError when any cut is missing music, sound effects, the end card or its own textured ground.
export function assertVideoDeliverable(cuts: Array<{ film: Film; format: DeliveryFormat }>): void {
  const gaps = cuts.flatMap(({ film, format }) => [...deliveryGaps(film, format), ...groundGaps(film, format)]);
  if (gaps.length > 0) throw new DeliveryRefusedError(cuts[0].film.id, gaps, cuts.some(({ film }) => Boolean(film.production)));
}
