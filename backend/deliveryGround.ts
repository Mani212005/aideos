/**
 * File Description: The ground half of the delivery gate, and the whole list of what a delivery refuses. A film with settings of its own stands on any ground somebody chose (docs/decisions/2026-12-25-a-ground-is-chosen-not-textured.md); a film started before, or one that asks for texture, stands on a textured one. Node only, because it reads artwork and pixels.
 * Inputs and outputs: a film and its delivery format -> the gaps, or a thrown DeliveryRefusedError that names each gap and its fix.
 * Used by: backend/renderJob.ts, backend/exportGate/facts.ts, backend/cli.ts, backend/pipeline/run.ts, backend/geminiReview/render.ts, scripts/farm.ts
 */

import type { Film } from "../src/dl/schema";
import { filmDirection, flatGroundAllowed, plainGroundWanted } from "../src/dl/productionControls";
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
  const scene = film.scene;
  // A new film's own artwork is still measured: it may be flat, not empty.
  if (plainGroundWanted(film) && !(scene && flatGroundAllowed(film.production))) return [];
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

/** Everything one format of a film would be refused for at delivery. */
export function undeliverable(film: Film, format: DeliveryFormat): DeliveryGap[] {
  return [...deliveryGaps(film, format), ...groundGaps(film, format)];
}

// Throws a DeliveryRefusedError when any cut is missing music, sound effects, the end card or its own ground.
export function assertVideoDeliverable(cuts: Array<{ film: Film; format: DeliveryFormat }>): void {
  const gaps = cuts.flatMap(({ film, format }) => undeliverable(film, format));
  if (gaps.length > 0) throw new DeliveryRefusedError(cuts[0].film.id, gaps, cuts.some(({ film }) => Boolean(film.production)));
}
