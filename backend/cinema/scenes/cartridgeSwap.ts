/**
 * File Description: Reusable code-first Cinema scene program for the 11-second Adapter Cartridge Swap proof film.
 * Inputs and outputs: Atlas specs and per-frame cue-resolved FrameContext -> packed CinemaStageBuilder 3D/2D frames.
 * Used by: backend/cinema/runner.ts, backend/cinema/cinema.test.ts.
 */

import type { FrameContext, ResolvedCinemaTimeline } from "../cues";
import type { AtlasBuildSpec, AtlasCardSpec, AtlasTextSpec } from "../craft/atlas";
import {
  CinemaStageBuilder,
  IDENTITY_MAT3,
  ZERO_VEC3,
  mix,
  rotXYZ,
  scaleRgb,
  smoothstep,
  snap,
  type AtlasMeta,
  type Rgb,
  type ScreenRect,
} from "../craft/math3d";
import { portraitCaptionPlacement, portraitLayoutBands } from "../portraitLayout";
import { resolvePaletteColor } from "../schema";

import type { CinemaSceneProgram } from "../sceneProgram";
export type { CinemaSceneProgram } from "../sceneProgram";

const HEX_CREAM = "#fff2d7";
const HEX_INK = "#14151a";
const HEX_ORANGE = "#ff5214";
const HEX_COBALT = "#143bef";

// Builds the printed texture atlas specification (receipts, cartridge faceplates, stamps, eyebrows, and captions).
function buildCartridgeSwapAtlasSpec(timeline: ResolvedCinemaTimeline): AtlasBuildSpec {
  const cards: AtlasCardSpec[] = [
    // Crisp thermal support ticket receipt.
    {
      key: "paper",
      width: 840,
      height: 1080,
      background: HEX_CREAM,
      ops: [
        { kind: "text", text: "SUPPORT   /   INBOX", x: 48, y: 50, w: 744, h: 48, color: HEX_INK, role: "mono" },
        { kind: "rect", x: 48, y: 128, w: 744, h: 10, fill: HEX_INK },
        { kind: "text", text: "I WAS", x: 44, y: 182, w: 740, h: 174, color: HEX_INK, role: "heavy" },
        { kind: "text", text: "CHARGED", x: 44, y: 376, w: 748, h: 174, color: HEX_INK, role: "heavy" },
        { kind: "text", text: "TWICE.", x: 44, y: 568, w: 740, h: 176, color: HEX_INK, role: "heavy" },
        { kind: "line", x1: 52, y1: 804, x2: 788, y2: 804, color: HEX_INK, width: 7 },
        { kind: "barcode", x: 52, y: 846, w: 736, h: 108, color: HEX_INK, seed: 33 },
        { kind: "text", text: "ACCOUNT SERVICES", x: 52, y: 984, w: 690, h: 44, color: HEX_INK, role: "mono" },
      ],
    },
    // Orange BILLING adapter cartridge faceplate.
    {
      key: "cardBilling",
      width: 960,
      height: 620,
      background: HEX_ORANGE,
      ops: [
        { kind: "text", text: "ADAPTER  A", x: 40, y: 42, w: 560, h: 44, color: HEX_INK, role: "mono" },
        { kind: "polygon", points: [[742, 42], [770, 42], [750, 91], [722, 91]], fill: HEX_INK },
        { kind: "polygon", points: [[782, 42], [810, 42], [790, 91], [762, 91]], fill: HEX_INK },
        { kind: "polygon", points: [[822, 42], [850, 42], [830, 91], [802, 91]], fill: HEX_INK },
        { kind: "polygon", points: [[862, 42], [890, 42], [870, 91], [842, 91]], fill: HEX_INK },
        { kind: "rect", x: 40, y: 120, w: 880, h: 10, fill: HEX_INK },
        { kind: "text", text: "BILLING", x: 36, y: 162, w: 888, h: 274, color: HEX_INK, role: "heavy", align: 0.5 },
        { kind: "rect", x: 40, y: 470, w: 880, h: 10, fill: HEX_INK },
        { kind: "text", text: "LOW RANK   /   SLOT A", x: 40, y: 516, w: 880, h: 52, color: HEX_INK, role: "mono" },
      ],
    },
    // Cobalt SUMMARY adapter cartridge faceplate.
    {
      key: "cardSummary",
      width: 960,
      height: 620,
      background: HEX_COBALT,
      ops: [
        { kind: "text", text: "ADAPTER  B", x: 40, y: 42, w: 560, h: 44, color: HEX_CREAM, role: "mono" },
        { kind: "polygon", points: [[742, 42], [770, 42], [750, 91], [722, 91]], fill: HEX_CREAM },
        { kind: "polygon", points: [[782, 42], [810, 42], [790, 91], [762, 91]], fill: HEX_CREAM },
        { kind: "polygon", points: [[822, 42], [850, 42], [830, 91], [802, 91]], fill: HEX_CREAM },
        { kind: "polygon", points: [[862, 42], [890, 42], [870, 91], [842, 91]], fill: HEX_CREAM },
        { kind: "rect", x: 40, y: 120, w: 880, h: 10, fill: HEX_CREAM },
        { kind: "text", text: "SUMMARY", x: 36, y: 162, w: 888, h: 274, color: HEX_CREAM, role: "heavy", align: 0.5 },
        { kind: "rect", x: 40, y: 470, w: 880, h: 10, fill: HEX_CREAM },
        { kind: "text", text: "LOW RANK   /   SLOT A", x: 40, y: 516, w: 880, h: 52, color: HEX_CREAM, role: "mono" },
      ],
    },
    // Hardware dock nameplate.
    {
      key: "labelBase",
      width: 1024,
      height: 280,
      ops: [
        { kind: "text", text: "BASE MODEL", x: 36, y: 36, w: 952, h: 208, color: HEX_INK, role: "heavy", align: 0.5 },
      ],
    },
    // First output stamp card (BILLING).
    {
      key: "stampBilling",
      width: 900,
      height: 360,
      background: HEX_CREAM,
      ops: [
        { kind: "rect", x: 14, y: 14, w: 872, h: 332, outline: HEX_INK, strokeWidth: 14 },
        { kind: "text", text: "BILLING", x: 52, y: 54, w: 796, h: 252, color: HEX_INK, role: "heavy", align: 0.5 },
      ],
    },
    // Second output printed summary card.
    {
      key: "responseSummary",
      width: 960,
      height: 540,
      background: HEX_CREAM,
      ops: [
        { kind: "rect", x: 28, y: 28, w: 904, h: 484, outline: HEX_INK, strokeWidth: 12 },
        { kind: "text", text: "SUMMARY OUTPUT", x: 60, y: 60, w: 620, h: 44, color: HEX_COBALT, role: "mono" },
        { kind: "rect", x: 60, y: 120, w: 840, h: 8, fill: HEX_INK },
        { kind: "text", text: "CUSTOMER REPORTS", x: 60, y: 162, w: 840, h: 118, color: HEX_INK, role: "heavy" },
        { kind: "text", text: "A DUPLICATE CHARGE.", x: 60, y: 304, w: 840, h: 148, color: HEX_INK, role: "heavy" },
      ],
    },
  ];

  const eyebrows = [
    "SUPPORT TICKET",
    "BASE MODEL + ADAPTER",
    "OUTPUT 01 / TAG",
    "SWAP ADAPTERS",
    "SAME TICKET / NEW OUTPUT",
    "01 BILLING",
    "02 SUMMARY",
  ];

  const headlines = ["BILLING", "SUMMARY", "SWAP"];

  const texts: AtlasTextSpec[] = [
    ...eyebrows.map((label): AtlasTextSpec => ({
      key: `@${label}`,
      text: label,
      role: "mono",
      size: 64,
    })),
    ...headlines.map((label): AtlasTextSpec => ({
      key: label,
      text: label,
      role: "heavy",
      size: 240,
      maxWidth: 1200,
    })),
    ...timeline.captions.map((cap): AtlasTextSpec => ({
      key: `cap:${cap.id}`,
      text: cap.text,
      role: "caption",
      size: 76,
    })),
  ];

  return {
    atlasWidth: 4096,
    atlasHeight: 4096,
    texts,
    cards,
  };
}

// Draws the industrial analog thermal printer with moving receipt paper.
function drawThermalPrinter(
  stage: CinemaStageBuilder,
  feedProgress: number,
  colors: { silver: Rgb; ink: Rgb; orange: Rgb; cream: Rgb },
): void {
  stage.box([0, -2.05, -0.24], [4.1, 2.05, 0.88], colors.silver, { shine: 0.72 });
  stage.box([0, -1.16, 0.3], [3.4, 0.34, 0.22], colors.ink, { shine: 0.5 });
  stage.box([0, -1.12, 0.44], [3.05, 0.1, 0.1], scaleRgb(colors.ink, 2.0), { shine: 0.65 });
  for (let i = 0; i < 15; i++) {
    stage.box([-1.42 + i * 0.12, -1.68, 0.24], [0.054, 0.4, 0.048], colors.ink, { shine: 0.4 });
  }
  stage.box([1.28, -1.68, 0.28], [0.48, 0.24, 0.17], colors.orange, { shine: 1.25 });
  stage.box([0, 0.62 - 2.95 * (1 - feedProgress), 0.055], [2.65, 3.4, 0.028], colors.cream, {
    tex: "paper",
    shine: 0.08,
  });
}

// Draws the shared industrial BASE MODEL hardware dock with recessed slot, vents, and live status LED.
function drawBaseDock(
  stage: CinemaStageBuilder,
  ledColor: Rgb | null,
  colors: { silver: Rgb; ink: Rgb; slate: Rgb; cream: Rgb },
): void {
  stage.box([0, 2.55, 0], [4.85, 2.38, 1.04], colors.silver, { shine: 0.78 });
  stage.box([0, 1.38, 0], [3.12, 0.24, 0.76], colors.ink, { shine: 0.3 });
  stage.box([0, 1.34, 0.4], [3.3, 0.18, 0.18], colors.slate, { shine: 0.65 });
  stage.box([0, 2.0, 0.53], [2.14, 0.51, 0.05], colors.cream, { tex: "labelBase", shine: 0.15 });
  stage.box([1.54, 2.0, 0.54], [0.46, 0.135, 0.07], ledColor ?? colors.ink, {
    shine: ledColor ? 1.65 : 0.25,
  });
  for (let i = 0; i < 22; i++) {
    stage.box([(i - 10.5) * 0.17, 2.86, 0.52], [0.08, 0.52, 0.04], colors.ink, { shine: 0.35 });
  }
}

// Draws one interchangeable hardware adapter cartridge with housing, guide rails, screws, gold pins, and printed faceplate.
function drawCartridge(
  stage: CinemaStageBuilder,
  faceTex: "cardBilling" | "cardSummary",
  accentColor: Rgb,
  colors: { ink: Rgb; slate: Rgb; gold: Rgb; silver: Rgb },
): void {
  stage.box(ZERO_VEC3, [2.76, 3.24, 0.43], scaleRgb(colors.ink, 1.5), { shine: 0.95 });
  stage.box([0, -0.11, 0.21], [2.68, 2.9, 0.08], scaleRgb(colors.ink, 2.2), { shine: 0.7 });
  stage.box([0, -0.24, 0.262], [2.42, 1.56, 0.032], accentColor, { tex: faceTex, shine: 0.14 });
  for (let j = 0; j < 3; j++) {
    stage.box([0, -1.36 + 0.1 * j, 0.27], [1.78, 0.048, 0.035], scaleRgb(colors.ink, 0.64), { shine: 0.4 });
  }
  for (const sx of [-1, 1]) {
    stage.screw(sx * 1.12, -1.28, 0.285, 0.125, colors.silver, colors.ink);
    stage.screw(sx * 1.12, 1.08, 0.285, 0.125, colors.silver, colors.ink);
    stage.box([sx * 1.36, 0.25, 0.08], [0.11, 1.58, 0.23], colors.slate, { shine: 0.7 });
  }
  for (let i = 0; i < 12; i++) {
    const shimmer = 0.86 + 0.12 * Math.sin(5 * i);
    stage.box([(i - 5.5) * 0.152, 1.17, 0.26], [0.1, 0.75, 0.056], scaleRgb(colors.gold, shimmer), { shine: 0.95 });
  }
  stage.box([0, 0.68, 0.27], [2.38, 0.17, 0.135], colors.ink, { shine: 0.55 });
}

/** Workbench size in scene units: wide and deep enough to cover the portrait frame under every shot camera and pan, yet small enough
 *  that no corner rotates behind the camera plane (dist 9.9-10.4), where the projection would fold the slab into a false diagonal. */
const WORKBENCH = { width: 24, back: -6, front: 4.6, height: 3 } as const;

// Draws the workbench every portrait shot stands on: a dark ground-tinted slab whose top carries the subject and runs under the
// platform chrome to a lit front lip near the frame bottom, so the whole 9:16 frame is set while nothing key sits under the platform UI.
function drawWorkbench(stage: CinemaStageBuilder, topY: number, ground: Rgb, ink: Rgb, opts: { shadowW?: number } = {}): void {
  const { width, back, front, height } = WORKBENCH;
  const depth = front - back;
  stage.box([0, topY + height / 2, back + depth / 2], [width, height, depth], mixRgb(ground, ink, 0.58), { shine: 0 });
  // Front lip catches a thin highlight so the bench edge reads as a physical surface, not a colour band.
  stage.box([0, topY + 0.05, front], [width, 0.1, 0.1], mixRgb(ground, [1, 1, 1], 0.25), { shine: 0.9 });
  stage.box([0, topY + height / 2, front + 0.02], [width, height - 0.1, 0.04], mixRgb(ground, ink, 0.78), { shine: 0.2 });
  // Contact shadow under the subject so it sits on the bench instead of floating above it.
  const shadowW = opts.shadowW ?? 5.0;
  stage.box([0, topY - 0.012, 0.15], [shadowW, 0.012, 1.3], mixRgb(ground, ink, 0.86), { shine: 0.02 });
}

// Linearly mixes two RGB colours (t = 0 gives a, t = 1 gives b).
function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
}

// Draws a tactile mechanical keyboard bed whose central output keycap depresses on cue; extra rows below extend the bed to the frame bottom.
function drawOutputKeybed(
  stage: CinemaStageBuilder,
  pressAmount: number,
  colors: { ink: Rgb; orange: Rgb; cream: Rgb },
  extraRowsBelow = 0,
): void {
  const cols = 7;
  const rows = 9;
  const spacing = 1.24;
  for (let iy = 0; iy < rows + extraRowsBelow; iy++) {
    for (let ix = 0; ix < cols; ix++) {
      const xx = (ix - (cols - 1) / 2) * spacing;
      const yy = (iy - (rows - 1) / 2) * spacing;
      if (Math.abs(xx) <= 1.3 && yy === 0) continue;
      stage.box([xx, yy, -0.42], [1.18, 1.18, 0.72], scaleRgb(colors.ink, 1.6), { shine: 0.55 });
      stage.box([xx, yy, -0.05], [1.02, 1.02, 0.2], scaleRgb(colors.ink, 2.45), { shine: 0.65 });
    }
  }
  const z = 0.6 - 0.45 * pressAmount;
  stage.box([0, 0, z - 0.37], [3.62, 1.38, 0.7], scaleRgb(colors.orange, 0.68), { shine: 0.6 });
  stage.box([0, 0, z], [3.44, 1.22, 0.14], colors.cream, { tex: "stampBilling", shine: 0.25 });
}

// Renders a single deterministic frame of the Cartridge Swap film using cue-resolved shot timing.
function renderCartridgeSwapFrame(ctx: FrameContext, stage: CinemaStageBuilder, _atlas: AtlasMeta): void {
  const pal = ctx.shot.manifest.params?.paletteOverride as Record<string, [number, number, number]> | undefined;
  const manifestPal = ctx.palette;
  const palette = ctx.shot.manifest.ground;
  const t = ctx.timeSec;
  const u = ctx.shotLocalSec;

  const cream: Rgb = pal?.cream ?? manifestPal.cream ?? [0.99, 0.939, 0.813];
  const orange: Rgb = pal?.orange ?? manifestPal.orange ?? [1.0, 0.286, 0.048];
  const cobalt: Rgb = pal?.cobalt ?? manifestPal.cobalt ?? [0.082, 0.228, 0.991];
  const ink: Rgb = pal?.ink ?? manifestPal.ink ?? [0.052, 0.055, 0.068];
  const slate: Rgb = pal?.slate ?? manifestPal.slate ?? [0.38, 0.389, 0.398];
  const gold: Rgb = pal?.gold ?? manifestPal.gold ?? [1.0, 0.703, 0.16];
  const silver: Rgb = pal?.silver ?? manifestPal.silver ?? [0.65, 0.71, 0.78];

  const paletteMap: Record<string, Rgb> = { ...manifestPal, cream, orange, cobalt, ink, slate, gold, silver };
  const bg = paletteMap[palette] ?? resolvePaletteColor(paletteMap, palette);
  const colors = { cream, orange, cobalt, ink, slate, gold, silver };

  // Portrait: the subject fills the band from under the eyebrow (y=240) down to the caption card at the bottom of the reel caption
  // safe zone with a 12% longer lens than before 2026-12-25 (except the printer and keycap shots, which already span their band),
  // clear of the x=87% right rail; the workbench or extra keybed rows fill the frame below it.
  const wide = stage.refWidth > stage.refHeight;
  const center = wide ? stage.refWidth / 2 : 505;
  const lens = wide ? 0.45 : 1.12;
  const subjectBottom = wide ? 840 : portraitLayoutBands(stage.refWidth, stage.refHeight).subjectBottom;
  const defaultFocal: ScreenRect = wide ? { x: center - 370, y: 130, width: 740, height: 710 } : { x: 140, y: 240, width: 760, height: subjectBottom - 240 };
  stage.setFocalRect(defaultFocal);

  switch (ctx.shot.id) {
    case "ticket-in": {
      const feed = snap((u + 0.05) / 1.15);
      stage.cam({
        bg,
        // The printer and its receipt already span the eyebrow-to-caption band in portrait, so this shot keeps the unscaled lens.
        zoom: (wide ? lens : 1) * (0.68 - 0.03 * smoothstep(u / 1.8)),
        rx: 0.12,
        ry: 0.1 - 0.03 * u,
        rz: -0.09 + 0.03 * u,
        cx: center,
        cy: wide ? 516 : 695,
        dist: 10.3,
        dof: 1.5,
        focus: 0.1,
        cutFlash: ctx.cutFlash,
        timeSec: t,
      });
      if (!wide) drawWorkbench(stage, 2.4, bg, ink, { shadowW: 3.2 });
      drawThermalPrinter(stage, feed, colors);
      stage.text("@SUPPORT TICKET", { x: center, y: wide ? 105 : 198, h: 32, maxWidth: 720, color: cream, alpha: snap(u / 0.32) });
      break;
    }

    case "billing-dock": {
      const seatCue = ctx.contactsById["billing-seat"];
      const seatLocalSec = seatCue ? Math.max(0.65, seatCue.timeSec - ctx.shot.startSec) : 1.55;
      const dockEnter = snap(u / 0.9);
      const seatProgress = smoothstep((u - (seatLocalSec - 0.65)) / 0.65);
      const cartTilt = -1.05 * (1 - snap(u / 0.85));
      const cartY = mix(-0.48, 0.5, seatProgress);
      const seated = u >= seatLocalSec;

      stage.cam({
        bg,
        zoom: lens * (0.51 - 0.03 * smoothstep(u / 1.8)),
        rx: -0.22 - 0.12 * seatProgress,
        ry: 0.14 - 0.05 * u,
        rz: -0.14 + 0.04 * u,
        cx: center,
        cy: wide ? 435 : 600,
        dist: 10.4,
        dof: 1.9,
        focus: 0.15,
        cutFlash: ctx.cutFlash,
        timeSec: t,
      });
      // The dock rises into frame; in portrait its workbench rises with it so the dock never passes through the bench top.
      stage.withTransform([0, 2.8 * (1 - dockEnter), 0], IDENTITY_MAT3, () => {
        if (!wide) drawWorkbench(stage, 3.74, bg, ink);
        drawBaseDock(stage, seated ? orange : null, colors);
      });
      stage.withTransform([0, cartY, 0], rotXYZ(0, cartTilt, 0), () => {
        drawCartridge(stage, "cardBilling", orange, colors);
      });
      stage.text("@BASE MODEL + ADAPTER", { x: center, y: wide ? 105 : 188, h: 30, maxWidth: 740, color: ink, alpha: snap(u / 0.32) });
      break;
    }

    case "billing-output": {
      const stampCue = ctx.contactsById["billing-stamp"];
      const stampLocal = stampCue ? Math.max(0.25, stampCue.timeSec - ctx.shot.startSec) : 0.45;
      const press = smoothstep((u - (stampLocal - 0.1)) / 0.14) - smoothstep((u - (stampLocal + 0.22)) / 0.24);

      stage.cam({
        bg,
        // The output keycap already spans the frame width in portrait, so this shot keeps the unscaled lens; extra rows fill below.
        zoom: (wide ? lens : 1) * (0.98 - 0.08 * u),
        rx: -0.52,
        ry: 0.22,
        rz: -0.13 + 0.03 * u,
        cx: center,
        cy: wide ? 500 : 660,
        dist: 9.9,
        dof: 3.1,
        focus: 0.35,
        cutFlash: ctx.cutFlash,
        timeSec: t,
      });
      drawOutputKeybed(stage, press, colors, wide ? 0 : 6);
      stage.text("@OUTPUT 01 / TAG", { x: center, y: wide ? 105 : 205, h: 32, maxWidth: 720, color: orange, alpha: snap(u / 0.3) });
      break;
    }

    case "cartridge-swap": {
      const ejectCue = ctx.contactsById["swap-eject"];
      const seatCue = ctx.contactsById["swap-seat"];
      const ejectLocal = ejectCue ? Math.max(0, ejectCue.timeSec - ctx.shot.startSec) : 0.04;
      const seatLocal = seatCue ? Math.max(ejectLocal + 0.35, seatCue.timeSec - ctx.shot.startSec) : 0.68;
      const seatDur = Math.max(0.32, seatLocal - ejectLocal);

      const ejectV = smoothstep((u - ejectLocal) / (seatDur * 0.85));
      const ejectExit = smoothstep((u - (ejectLocal + seatDur * 0.55)) / (seatDur * 0.72));
      const enterX = smoothstep((u - (ejectLocal + seatDur * 0.28)) / (seatDur * 0.55));
      const seatW = smoothstep((u - (seatLocal - seatDur * 0.75)) / (seatDur * 0.75));
      const isSeated = u >= seatLocal;

      stage.cam({
        bg,
        zoom: lens * (0.49 + 0.025 * seatW),
        rx: -0.25,
        ry: -0.3 + 0.24 * smoothstep(u / Math.max(1.2, ctx.shot.durationSec)),
        rz: 0.12 - 0.09 * smoothstep(u / Math.max(1.2, ctx.shot.durationSec)),
        cx: center,
        cy: wide ? 435 : 590,
        dist: 10.4,
        dof: 1.9,
        focus: 0.1,
        cutFlash: ctx.cutFlash,
        timeSec: t,
      });
      if (!wide) drawWorkbench(stage, 3.74, bg, ink);
      drawBaseDock(stage, isSeated ? cobalt : null, colors);

      // Outgoing orange BILLING cartridge lifts out of the socket and clears cleanly to the left below the eyebrow.
      stage.withTransform([-(wide ? 14 : 7) * ejectExit, 0.5 - 1.15 * ejectV, 0], rotXYZ(0, -ejectV * 0.42, -ejectV * 0.32), () => {
        drawCartridge(stage, "cardBilling", orange, colors);
      });

      // Incoming cobalt SUMMARY cartridge arcs in from the right and locks into the exact same socket on swap-seat.
      stage.withTransform([(wide ? 14 : 7) * (1 - enterX), -1.15 + 1.65 * seatW, 0], rotXYZ(0, 0.58 * (1 - seatW), 0.16 * (1 - seatW)), () => {
        drawCartridge(stage, "cardSummary", cobalt, colors);
      });

      stage.text("@SWAP ADAPTERS", { x: center, y: wide ? 105 : 188, h: 30, maxWidth: 720, color: ink, alpha: snap(u / 0.28) });
      break;
    }

    case "summary-output":
    default: {
      const slideIn = snap(u / 0.68);
      stage.cam({
        bg,
        zoom: lens * (0.74 + 0.035 * smoothstep(u / Math.max(1, ctx.shot.durationSec))),
        rx: -0.09,
        ry: 0.11 - 0.03 * u,
        rz: -0.06 + 0.04 * u,
        cx: center,
        cy: wide ? 500 : 650,
        dist: 10.1,
        dof: 1.5,
        focus: 0.1,
        cutFlash: ctx.cutFlash,
        timeSec: t,
      });

      if (!wide) drawWorkbench(stage, 2.02, bg, ink, { shadowW: 3.8 });

      // Show the identical support ticket cleanly above-left with generous clearance below the eyebrow.
      stage.withTransform([-0.92, -0.96, -0.08], rotXYZ(0, 0.12, -0.05), () => {
        stage.box(ZERO_VEC3, [1.44, 1.84, 0.034], cream, { tex: "paper", shine: 0.12 });
      });

      // Primary printed summary answer slides cleanly into foreground below the ticket.
      stage.withTransform([0.1 + 1.3 * (1 - slideIn), 1.02, 0.14], rotXYZ(0, -0.05, 0.02), () => {
        stage.box(ZERO_VEC3, [3.55, 1.98, 0.06], cream, { tex: "responseSummary", shine: 0.15 });
      });

      stage.text("@SAME TICKET / NEW OUTPUT", { x: center, y: wide ? 105 : 198, h: 30, maxWidth: 760, color: cream, alpha: snap(u / 0.3) });
      break;
    }
  }

  // Burn in the timed phrase caption: portrait frames use the shared reel caption safe zone (bottom edge at most 60%, entrance rise
  // included, clear of the x=84% action rail); widescreen keeps its centred lower band.
  if (ctx.activeCaption) {
    const capAge = ctx.timeSec - ctx.activeCaption.startSec;
    const customCaptionY = typeof ctx.shot.manifest.params?.captionY === "number" ? ctx.shot.manifest.params.captionY : undefined;
    const placement = wide
      ? { x: center, y: 929, maxHeight: 42, maxWidth: 660, padX: 52, padY: 32 }
      : portraitCaptionPlacement(stage.refWidth, stage.refHeight);
    stage.caption(`cap:${ctx.activeCaption.id}`, {
      ...placement,
      y: customCaptionY ?? placement.y,
      bgColor: ink,
      textColor: cream,
      age: capAge,
    });
  }
}

/** Registered flagship 11-second Cartridge Swap Cinema scene program. */
export const cartridgeSwapScene: CinemaSceneProgram = {
  id: "cartridge-swap",
  buildAtlasSpec: buildCartridgeSwapAtlasSpec,
  renderFrame: renderCartridgeSwapFrame,
};
