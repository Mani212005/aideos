/**
 * File Description: Set a new film's closing card in its saved type and colours.
 * Inputs and outputs: Film facts and measured text to card paint, fitted type and artwork.
 * Used by: renderIr/emit.ts for both Studio and export.
 */
import { brandPillInk, type BrandFacts } from "../../src/dl/brand";
import { BRAND_COLOURS } from "../../src/dl/tokens";
import { type EndCardLayout } from "../../src/dl/endCardLayout";
import { MONO, SANS, SERIF } from "../../src/dl/tokens";
import { type LayoutCtx, monoId, sansId } from "./emitCard";
import { SERIF_FONT_ID } from "./emitSerifFlow";
import { imageFacts } from "./imageFacts";
import { hexAlpha, rgbHex } from "./irValues";
import type { Node } from "./schema";

function face(name: string | undefined, weight: number, fallback: string) {
  if (name === SERIF) return SERIF_FONT_ID;
  if (name === SANS) return sansId(weight);
  if (name === MONO) return monoId(weight);
  return fallback;
}

// Only books with a backdrop use this layout. Earlier films retain their original card.
export function brandCard(ctx: LayoutCtx, brand: BrandFacts, geo: EndCardLayout, label: string, headline: string, handle: string) {
  const { paper, ink } = { ...BRAND_COLOURS, ...brand.colours };
  const sansFont = face(brand.fonts?.[0], 500, sansId(500));
  const monoFont = face(brand.fonts?.[1], 400, monoId(400));
  const chipFont = face(brand.fonts?.[1], 700, monoId(700));
  const available = geo.card.w - 2 * geo.padX;
  function fit(text: string, size: number, font: string, spacing: number) {
    const width = ctx.width_({ text, size, font, letterSpacing: spacing * size });
    return size * Math.min(1, available / Math.max(1, width));
  }
  geo.type.label = fit(label.toUpperCase(), geo.type.label, monoFont, 0.14);
  geo.type.headline = fit(headline, geo.type.headline, sansFont, -0.025);
  if (handle) geo.type.handle = fit(handle, geo.type.handle, monoFont, 0.04);
  // The native pill chooses between the dim colour and ink. The backdrop below supplies the actual ground.
  const pill = brandPillInk(ctx.accent, paper, ink);
  return { sansFont, monoFont, chipFont, surface: rgbHex(paper), ink: rgbHex(ink), muted: rgbHex(ink), hairline: hexAlpha(ink, 0.12), dim: hexAlpha(pill, 0) };
}

// Put the mark above the panel, clear of its type. All sampled layers precede the sharp card and captions.
export function brandBackdrop(ctx: LayoutCtx, primary: string, geo: EndCardLayout, bytes: Uint8Array | undefined, fromFrame: number, toFrame: number): Node {
  const { width, height, format } = ctx;
  const children: Node[] = [{
    kind: "rect", id: "brand-ground", radius: 0, tracks: [], fill: rgbHex(primary),
    placement: { [format]: { x: 0, y: 0, w: width, h: height } },
  }];
  if (bytes) {
    const facts = imageFacts(bytes);
    if (!facts.ok) throw new Error("Cannot draw the saved logo: " + facts.reason);
    const path = "images/brand.png";
    ctx.extras.files.push({ path, bytes });
    ctx.extras.assets.push({ kind: "image", id: "brand-logo", path, width: facts.width, height: facts.height });
    const size = Math.min(width, height) * 0.12;
    const scale = Math.min(size * 2 / facts.width, size / facts.height);
    children.push({
      kind: "image", id: "brand-mark", asset: "brand-logo", element: "image",
      x: geo.card.x + geo.card.w / 2, y: Math.max(size / 2, geo.card.y - size * 0.8),
      width: facts.width * scale, height: facts.height * scale, scale: 1, rotation: 0, layer: 0, tracks: [], elementTracks: [],
    });
  }
  const end = Math.min(toFrame - 1, fromFrame + Math.round(ctx.fps * 0.4));
  return {
    kind: "group", id: "brand-backdrop", x: 0, y: 0, rotation: 0, scale: 1, children, visible: { fromFrame, toFrame },
    tracks: end > fromFrame ? [{ property: "opacity", keyframes: [{ frame: fromFrame, value: 0, ease: "linear" }, { frame: end, value: 1 }] }] : [],
  };
}
