/**
 * File Description: Lowers the simple structure primitives of src/dl/primitives.tsx (Kicker, Divider, IconLabel, ProgressBar, CodeBlock and Card, native Phase 2 P2.2) for the Render IR overlay: each block's size in the stage's centred column as Chrome lays it out (a block-level flex item shrinks to its content and is centred) and its entering group of rect, text and svg nodes. A Kicker and an IconLabel are a flex row of a small box and a mono label; a Divider is a horizontal rule centred in the column that draws itself from left to right; a ProgressBar is a label row, a 4 px track whose accent fill grows over 900 ms (clipped to the track's pill, its percentage counting up) and optional chapter ticks; a CodeBlock is a bordered surface of mono lines (Remotion paints the code in the ink colour alone, so there are no token colours to draw); a Card is a bordered surface with a mono tag chip, a title, an optional body and its CSS box shadows as an svg of the P2.1 shadow filters. Pure: no I/O, no Node imports.
 * Inputs and outputs: a block, the frame context and the room the column gives it -> the block's size (or the reason it does not fit) and its entering group.
 * Used by: backend/renderIr/emitSupport.ts (nativeSupport refusals), backend/renderIr/emitTextCards.ts (the block column and the text cards); its `line` text node also by emitDistribution.ts, emitMath.ts and emitMatrixGrid.ts, and its `entering` group by emitDistribution.ts and emitMatrixGrid.ts; `chromeMonoAdvanceSize` also by emitCard.ts (wrapCaption) and emitLayerStack.ts.
 */

import { EXPO, MS, frames } from "../../src/dl/motion";
import { accentAt } from "../../src/dl/tokens";
import { cssColor, hexAlpha, motionTrack, snapBox, type Box } from "./irValues";
import { blinkNormalLineHeight, type FlowCtx } from "./emitSerifFlow";
import { outerShadowFilter } from "./emitNodeGraph";
import type { Asset, Node } from "./schema";
import type { Block } from "../../src/dl/schema";

/** The film schema's blocks this module lowers. */
export type KickerBlock = Extract<Block, { c: "Kicker" }>;
export type DividerBlock = Extract<Block, { c: "Divider" }>;
export type IconLabelBlock = Extract<Block, { c: "IconLabel" }>;
export type ProgressBarBlock = Extract<Block, { c: "ProgressBar" }>;
export type CodeBlockBlock = Extract<Block, { c: "CodeBlock" }>;
export type CardBlock = Extract<Block, { c: "Card" }>;

/** Any block this module lowers. */
export type SimpleBlock = KickerBlock | DividerBlock | IconLabelBlock | ProgressBarBlock | CodeBlockBlock | CardBlock;

/** The block kinds this module lowers. */
export const SIMPLE_BLOCK_KINDS: ReadonlySet<string> = new Set(["Kicker", "Divider", "IconLabel", "ProgressBar", "CodeBlock", "Card"]);

/** Whether a block is one this module lowers. */
export function isSimpleBlock(block: { c: string }): block is SimpleBlock {
  return SIMPLE_BLOCK_KINDS.has(block.c);
}

/** What these blocks need of the emitter's frame context: the serif devices' subset, the theme surface and a place to register the Card's shadow asset. */
export interface CardsCtx extends FlowCtx {
  tokens: FlowCtx["tokens"] & { surface: string };
  extras: { assets: Asset[]; files: { push(file: { path: string; text: string }): number } };
}

/** The timing a block's nodes need from the emitter. */
export interface SimpleTiming {
  start: number;
  index: number;
  span: { from: number; to: number };
}

const MONO = "mono-400";
const MONO_BOLD = "mono-700";

/**
 * The size to measure a mono run at so its width is Chrome's: Remotion's Chrome (`--font-render-hinting=none`) advances 12 px
 * mono as 12 px but 16.8 px (the long frame's label size) as 16.7813 px, 0.09% narrower. An unlisted size is measured as itself.
 */
const CHROME_MONO_ADVANCE_SIZE = new Map<number, number>([[12, 12], [16.799999999999997, 16.7813]]);

/** The size to measure a mono run at so its width is Chrome's (see `CHROME_MONO_ADVANCE_SIZE`). */
export function chromeMonoAdvanceSize(size: number): number {
  return CHROME_MONO_ADVANCE_SIZE.get(size) ?? size;
}

/** Collapses runs of white space into one space and trims the ends, as CSS `white-space: normal` shows a text. */
function collapse(text: string): string {
  return text.trim().split(/\s+/).filter(Boolean).join(" ");
}

/** Whether a text is printable ASCII (the vendored latin subsets draw it without glyph fallback, which the native renderer has off). */
function isAscii(text: string): boolean {
  return /^[\x20-\x7e]*$/.test(text);
}

/**
 * Why a block cannot be drawn natively, or undefined when it can: text outside printable ASCII (Chrome would fall back to another
 * face for it), a Card with no tag (its default tag opens with a symbol glyph, not in the vendored fonts) and a CodeBlock with a
 * tab or a trailing newline (neither measured against Chrome).
 */
export function simpleBlockProblem(block: SimpleBlock): string | undefined {
  if (block.c === "CodeBlock" && /[\t\r]/.test(block.code)) return "a CodeBlock with a tab or a carriage return in its code is not measured against Chrome";
  const texts: Array<[string, string | undefined]> = [];
  if (block.c === "Kicker" || block.c === "IconLabel") texts.push([`${block.c} text`, block.text]);
  if (block.c === "ProgressBar") texts.push(["ProgressBar label", block.label]);
  if (block.c === "CodeBlock") texts.push(["CodeBlock code", block.code], ["CodeBlock caption", block.caption], ["CodeBlock language", block.language]);
  if (block.c === "Card") texts.push(["Card title", block.title], ["Card body", block.body], ["Card tag", block.tag]);
  for (const [what, text] of texts) {
    if (text !== undefined && !(block.c === "CodeBlock" && what === "CodeBlock code" ? /^[\x20-\x7e\n]*$/.test(text) : isAscii(text))) return `${what} holds a character outside printable ASCII, which is not measured against Chrome (the vendored fonts are the latin subsets and font fallback is off)`;
  }
  for (const [what, text] of texts) {
    if (what !== "CodeBlock code" && text !== undefined && text !== "" && text.trim() === "") return `${what} is only white space, which Chrome lays out as an empty box that is not measured against it`;
  }
  if (block.c === "Card" && !block.tag) return "a Card with no tag shows the default tag, which opens with a symbol glyph that Chrome takes from a fallback font the native renderer does not carry";
  if (block.c === "CodeBlock") {
    if (block.code.endsWith("\n")) return "a CodeBlock whose code ends with a newline is not measured against Chrome";
    if (block.code.trim() === "") return "a CodeBlock with blank code is not measured against Chrome";
  }
  if (block.c === "ProgressBar" && block.chapters !== undefined && block.chapters > 12) return "a ProgressBar with more than 12 chapters is not measured against Chrome";
  return undefined;
}

/** A group that shows only over `[from, to)`. */
function shown(id: string, from: number, to: number, children: Node[]): Node {
  return { kind: "group", id, visible: { fromFrame: from, toFrame: to }, x: 0, y: 0, scale: 1, rotation: 0, tracks: [], children };
}

/** A group that enters from `from`: a rise of 12 px and a fade in, ease-out-expo over the enter time, as `useEntrance` makes it. */
export function enteringGroup(ctx: Pick<FlowCtx, "fps" | "layout">, id: string, from: number, children: Node[]): Node {
  const enterFrames = frames(MS.enter, ctx.fps);
  const enter = (f: number) => EXPO(Math.max(0, Math.min(1, (f - from) / enterFrames)));
  return {
    kind: "group", id, x: 0, y: 0, scale: 1, rotation: 0,
    tracks: [motionTrack("opacity", enter, from, from + enterFrames), motionTrack("y", (f) => (1 - enter(f)) * ctx.layout.px(12), from, from + enterFrames)],
    children,
  };
}

/** A block's entering group (a rise of 12 px and a fade in, ease-out-expo, staggered by its index), as `useEntrance` makes it. */
export function entering(ctx: Pick<FlowCtx, "fps" | "layout">, id: string, timing: Pick<SimpleTiming, "start" | "index">, children: Node[]): Node {
  return enteringGroup(ctx, id, timing.start + frames(MS.stagger * timing.index, ctx.fps), children);
}

/** One left-aligned text node on a line box `h` tall whose top left is (`x`, `y`), as wide as its text run plus one size. */
export function line(ctx: Pick<FlowCtx, "format">, id: string, text: string, font: string, size: number, color: string, x: number, y: number, h: number, width: number, letterSpacing = 0): Node {
  return {
    kind: "text", id, text, font, color, align: "left", lineHeight: h / size, letterSpacing, tracks: [],
    placement: { [ctx.format]: { x, y, w: width + size, h, fontSize: size } },
  };
}

/** The mono label style's size (`layout.label()`), its normal line height and the width of an uppercase run in Chrome's advances. */
function labelStyle(ctx: CardsCtx) {
  const size = ctx.layout.label();
  const lineH = blinkNormalLineHeight(ctx.metrics(MONO, size));
  const width = (text: string) => (text ? ctx.width_({ text, font: MONO, size: chromeMonoAdvanceSize(size), letterSpacing: 0.14 * size }) : 0);
  return { size, lineH, width };
}

/** The size of a block in the column and what its nodes need: `tooWide` names why it does not fit `availableW` (Chrome would wrap or clip it). */
export interface SimpleLayout {
  width: number;
  height: number;
  tooWide?: string;
}

/** A Kicker's or an IconLabel's row: its mark, the gap and its label. */
function rowLayout(ctx: CardsCtx, block: KickerBlock | IconLabelBlock) {
  const g = ctx.layout.grid;
  const px = ctx.layout.px;
  const text = collapse(block.text);
  if (block.c === "Kicker") {
    const label = labelStyle(ctx);
    const upper = text.toUpperCase();
    const mark = px(9);
    const textW = label.width(upper);
    return { text: upper, size: label.size, lineH: label.lineH, markW: mark, markH: mark, gap: g, textW, width: mark + g + textW, height: Math.max(mark, label.lineH) };
  }
  const size = ctx.layout.type("caption").fontSize;
  const lineH = blinkNormalLineHeight(ctx.metrics(MONO, size));
  const mark = px(22);
  const textW = ctx.width_({ text, font: MONO, size, letterSpacing: 0 });
  return { text, size, lineH, markW: mark, markH: mark, gap: g * 1.5, textW, width: mark + g * 1.5 + textW, height: Math.max(mark, lineH) };
}

/** A ProgressBar's metrics: the label row, the track and the chapter ticks, with the block's width at a percentage. */
function progressLayout(ctx: CardsCtx, block: ProgressBarBlock) {
  const g = ctx.layout.grid;
  const px = ctx.layout.px;
  const label = labelStyle(ctx);
  const text = block.label ? collapse(block.label).toUpperCase() : "";
  const labelW = label.width(text);
  // The label row is as wide as its two ends (space-between with no room to spare); with no label the block has no width at all.
  const widthAt = (pct: number) => (text ? labelW + label.width(`${pct}%`) : 0);
  const trackH = px(4);
  const tickH = px(2);
  const height = (text ? label.lineH + g * 1.5 : 0) + trackH + (block.chapters ? g * 1.5 + tickH : 0);
  return { g, px, label, text, labelW, widthAt, trackH, tickH, height };
}

/** A CodeBlock's metrics: its lines, optional header row and the box around them. */
function codeLayout(ctx: CardsCtx, block: CodeBlockBlock) {
  const g = ctx.layout.grid;
  const size = ctx.layout.type("caption").fontSize;
  const lineN = blinkNormalLineHeight(ctx.metrics(MONO, size));
  const lines = block.code.split("\n");
  const codeW = Math.max(...lines.map((l) => (l ? ctx.width_({ text: l, font: MONO, size, letterSpacing: 0 }) : 0)));
  const captionText = block.caption ? collapse(block.caption) : "";
  const caption = captionText ? { text: captionText, width: ctx.width_({ text: captionText, font: MONO, size, letterSpacing: 0 }), lineN } : undefined;
  const langSize = 10;
  const languageText = block.language ? collapse(block.language).toUpperCase() : "";
  const language = languageText ? { text: languageText, width: ctx.width_({ text: languageText, font: MONO, size: langSize, letterSpacing: 0 }), lineN: blinkNormalLineHeight(ctx.metrics(MONO, langSize)), size: langSize } : undefined;
  const headerH = caption || language ? Math.max(caption?.lineN ?? 0, language?.lineN ?? 0) : 0;
  const headerW = (caption?.width ?? 0) + (language?.width ?? 0);
  const padX = g * 2;
  const padY = g * 1.5;
  const contentW = Math.max(headerW, codeW);
  const width = contentW + 2 * padX + 2;
  const height = 2 + 2 * padY + (headerH ? headerH + g : 0) + lines.length * lineN;
  return { g, size, lineN, lines, caption, language, headerH, padX, padY, contentW, width, height };
}

/** A Card's metrics: the tag chip, the title, the optional body and the box around them. */
function cardLayout(ctx: CardsCtx, block: CardBlock) {
  const g = ctx.layout.grid;
  const tagSize = 9;
  const tagN = blinkNormalLineHeight(ctx.metrics(MONO_BOLD, tagSize));
  const tag = collapse(block.tag ?? "").toUpperCase();
  const tagW = ctx.width_({ text: tag, font: MONO_BOLD, size: tagSize, letterSpacing: 0.12 * tagSize });
  const chipW = tagW + 2 * 8 + 2;
  const chipH = tagN + 2 * 2 + 2;
  const type = ctx.layout.type("body");
  const title = collapse(block.title);
  const titleFont = "geist-600";
  const titleLineH = Math.floor(type.lineHeight * type.fontSize * 64) / 64;
  const titleW = ctx.width_({ text: title, font: titleFont, size: type.fontSize, letterSpacing: 0 });
  const cap = ctx.layout.type("caption");
  const body = block.body ? collapse(block.body) : "";
  const bodyLineH = Math.floor(1.45 * cap.fontSize * 64) / 64;
  const bodyW = body ? ctx.width_({ text: body, font: "geist-400", size: cap.fontSize, letterSpacing: 0 }) : 0;
  const padX = g * 2.5;
  const padY = g * 2;
  const gap = g * 1.2;
  const contentW = Math.max(chipW, titleW, bodyW);
  const width = contentW + 2 * padX + 2;
  const height = 2 + 2 * padY + chipH + gap + titleLineH + (body ? gap + bodyLineH : 0);
  return { g, tag, tagSize, tagN, tagW, chipW, chipH, type, title, titleFont, titleLineH, titleW, cap, body, bodyLineH, bodyW, padX, padY, gap, contentW, width, height };
}

/** Widest horizontal rule a Divider draws inside its column, in reference pixels. */
const DIVIDER_MAX_WIDTH = 560;

/**
 * A block's size in the stage's centred column. A block-level flex item shrinks to its max-content width (centred in the column)
 * and has its natural height; `tooWide` is set when that width exceeds `availableW`, where Chrome would wrap or clip its text
 * (not drawn natively). A ProgressBar's width follows its percentage, so its widest (100%) is the one checked.
 */
export function simpleBlockLayout(ctx: CardsCtx, block: SimpleBlock, availableW: number): SimpleLayout {
  const g = ctx.layout.grid;
  let width = 0;
  let height = 0;
  if (block.c === "Kicker" || block.c === "IconLabel") ({ width, height } = rowLayout(ctx, block));
  else if (block.c === "Divider") {
    width = Math.min(availableW, ctx.layout.px(DIVIDER_MAX_WIDTH));
    height = 1 + 2 * g;
  } else if (block.c === "ProgressBar") {
    const L = progressLayout(ctx, block);
    width = L.widthAt(100);
    height = L.height;
  } else if (block.c === "CodeBlock") ({ width, height } = codeLayout(ctx, block));
  else ({ width, height } = cardLayout(ctx, block));
  return width > availableW ? { width, height, tooWide: `a ${block.c} ${Math.round(width)} px wide does not fit its ${Math.round(availableW)} px column, so Chrome wraps or clips its text, which is not measured against Chrome` } : { width, height };
}

/** The SVG of a Card's CSS box shadows (the list's last first, as CSS paints it) around its border box, in its own units with the box at (`m`, `m`). */
function cardShadowSvg(box: Box, radius: number, shadows: Array<{ dy: number; blur: number; color: string }>): { svg: string; margin: number } {
  const margin = Math.ceil(Math.max(...shadows.map((s) => 4 * (s.blur / 2) + 2 + Math.abs(s.dy))));
  const local = { x: margin, y: margin, w: box.w, h: box.h };
  const defs = shadows.map((s, i) => outerShadowFilter(`shadow-f${i}`, local, 0, s.dy, s.blur, s.color));
  const rects = shadows.map((_, i) => `<rect id="shadow-${i}" x="${margin}" y="${margin}" width="${box.w}" height="${box.h}" rx="${radius}" fill="#000000" filter="url(#shadow-f${i})"/>`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box.w + 2 * margin} ${box.h + 2 * margin}"><defs>${defs.join("")}</defs>${[...rects].reverse().join("")}</svg>\n`;
  return { svg, margin };
}

/** The group of a Card: its shadows (an svg), surface, border, tag chip, title and body. */
function cardNodes(ctx: CardsCtx, id: string, block: CardBlock, x0: number, top: number): Node[] {
  const L = cardLayout(ctx, block);
  const fmt = ctx.format;
  const active = block.state === "active";
  const accent = ctx.accent;
  const radius = ctx.layout.radius.inner + 4;
  const box = snapBox(x0, top, L.width, L.height);
  const shadows = active
    ? [{ dy: 16, blur: 36, color: "rgba(0, 0, 0, 0.25)" }, { dy: 0, blur: 24, color: accentAt(accent, 0.25) }]
    : [{ dy: 8, blur: 24, color: "rgba(0, 0, 0, 0.15)" }];
  const shadow = cardShadowSvg(box, radius, shadows);
  const assetId = `svg-${id}-shadow`;
  const path = `visuals/${id}-shadow.svg`;
  ctx.extras.assets.push({ kind: "svg", id: assetId, path, elementIds: [] });
  ctx.extras.files.push({ path, text: shadow.svg });
  const nodes: Node[] = [
    { kind: "svg", id: `${id}-shadow`, asset: assetId, x: box.x - shadow.margin, y: box.y - shadow.margin, scale: 1, rotation: 0, layer: 0, tracks: [], elementTracks: [] },
    { kind: "rect", id: `${id}-fill`, fill: active ? hexAlpha(accent, 0.12) : cssColor(ctx.tokens.surface), radius, tracks: [], placement: { [fmt]: box } },
    // Chrome draws the `1.5px` border at 1 px, so the box keeps its 1 px band.
    { kind: "rect", id: `${id}-border`, radius: radius - 0.5, tracks: [], stroke: { color: active ? accent : cssColor(ctx.tokens.rule(1.5)), width: 1 }, placement: { [fmt]: { x: box.x + 0.5, y: box.y + 0.5, w: box.w - 1, h: box.h - 1 } } },
  ];
  const innerX = x0 + 1 + L.padX;
  const chipY = top + 1 + L.padY;
  const chip = snapBox(innerX, chipY, L.chipW, L.chipH);
  nodes.push(
    { kind: "rect", id: `${id}-chip-fill`, fill: active ? hexAlpha(accent, 0.16) : cssColor(ctx.tokens.sunken), radius: 6, tracks: [], placement: { [fmt]: chip } },
    { kind: "rect", id: `${id}-chip-border`, radius: 5.5, tracks: [], stroke: { color: active ? hexAlpha(accent, 0.3) : cssColor(ctx.tokens.rule()), width: 1 }, placement: { [fmt]: { x: chip.x + 0.5, y: chip.y + 0.5, w: chip.w - 1, h: chip.h - 1 } } },
    line(ctx, `${id}-chip-text`, L.tag, MONO_BOLD, L.tagSize, active ? accent : ctx.tokens.muted, innerX + 1 + 8, chipY + 1 + 2, L.tagN, L.tagW, 0.12),
  );
  const titleY = chipY + L.chipH + L.gap;
  nodes.push(line(ctx, `${id}-title`, L.title, L.titleFont, L.type.fontSize, ctx.tokens.ink, innerX, titleY, L.titleLineH, L.titleW));
  if (L.body) nodes.push(line(ctx, `${id}-body`, L.body, "geist-400", L.cap.fontSize, ctx.tokens.muted, innerX, titleY + L.titleLineH + L.gap, L.bodyLineH, L.bodyW));
  return nodes;
}

/** The nodes of a CodeBlock: its surface, border, optional header and mono lines. */
function codeNodes(ctx: CardsCtx, id: string, block: CodeBlockBlock, x0: number, top: number): Node[] {
  const L = codeLayout(ctx, block);
  const fmt = ctx.format;
  const radius = ctx.layout.radius.inner + 4;
  const box = snapBox(x0, top, L.width, L.height);
  const nodes: Node[] = [
    { kind: "rect", id: `${id}-fill`, fill: cssColor(ctx.tokens.surface), radius, tracks: [], placement: { [fmt]: box } },
    { kind: "rect", id: `${id}-border`, radius: radius - 0.5, tracks: [], stroke: { color: cssColor("rgba(245, 245, 245, 0.10)"), width: 1 }, placement: { [fmt]: { x: box.x + 0.5, y: box.y + 0.5, w: box.w - 1, h: box.h - 1 } } },
  ];
  const innerX = x0 + 1 + L.padX;
  const innerW = L.width - 2 - 2 * L.padX;
  let y = top + 1 + L.padY;
  if (L.headerH) {
    if (L.caption) nodes.push(line(ctx, `${id}-caption`, L.caption.text, MONO, L.size, ctx.tokens.muted, innerX, y + (L.headerH - L.caption.lineN) / 2, L.caption.lineN, L.caption.width));
    if (L.language) {
      // With one child the row's `space-between` leaves it at the start; with two the language sits at the end.
      const langX = L.caption ? innerX + innerW - L.language.width : innerX;
      nodes.push(line(ctx, `${id}-language`, L.language.text, MONO, L.language.size, ctx.accent, langX, y + (L.headerH - L.language.lineN) / 2, L.language.lineN, L.language.width));
    }
    y += L.headerH + L.g;
  }
  L.lines.forEach((text, i) => {
    if (text) nodes.push(line(ctx, `${id}-l${i}`, text, MONO, L.size, ctx.tokens.ink, innerX, y + i * L.lineN, L.lineN, ctx.width_({ text, font: MONO, size: L.size, letterSpacing: 0 })));
  });
  return nodes;
}

/** The nodes of a Kicker or an IconLabel: its mark and label centred on the row. */
function rowNodes(ctx: CardsCtx, id: string, block: KickerBlock | IconLabelBlock, x0: number, top: number): Node[] {
  const L = rowLayout(ctx, block);
  const fmt = ctx.format;
  const px = ctx.layout.px;
  const accent = ctx.accent;
  const markY = top + (L.height - L.markH) / 2;
  const textX = x0 + L.markW + L.gap;
  const textY = top + (L.height - L.lineH) / 2;
  if (block.c === "Kicker") {
    return [
      { kind: "rect", id: `${id}-mark`, fill: accent, radius: px(2), tracks: [], placement: { [fmt]: snapBox(x0, markY, L.markW, L.markH) } },
      line(ctx, `${id}-text`, L.text, MONO, L.size, accent, textX, textY, L.lineH, L.textW, 0.14),
    ];
  }
  const outer = snapBox(x0, markY, L.markW, L.markH);
  const inner = snapBox(x0 + 1 + (L.markW - 2 - px(8)) / 2, markY + 1 + (L.markH - 2 - px(8)) / 2, px(8), px(8));
  return [
    { kind: "rect", id: `${id}-icon-border`, radius: ctx.layout.radius.chip * 0.7 - 0.5, tracks: [], stroke: { color: cssColor(ctx.tokens.rule(2)), width: 1 }, placement: { [fmt]: { x: outer.x + 0.5, y: outer.y + 0.5, w: outer.w - 1, h: outer.h - 1 } } },
    { kind: "rect", id: `${id}-icon-dot`, fill: accent, radius: px(1), tracks: [], placement: { [fmt]: inner } },
    line(ctx, `${id}-text`, L.text, MONO, L.size, ctx.tokens.muted, textX, textY, L.lineH, L.textW),
  ];
}

/**
 * A ProgressBar over the frames of its shot. The fill's width and the percentage change with the progress (ease-out-expo over
 * 900 ms from the block's start), and the block's width with the percentage's digits, so one group is drawn per state, over the
 * frames that state holds. The fill is the track's pill clipped at its pixel-snapped right edge: a rounded left cap and, short of
 * the full width, a square right end.
 */
function progressNodes(ctx: CardsCtx, id: string, block: ProgressBarBlock, timing: SimpleTiming, rect: { x: number; w: number }, top: number): Node[] {
  const L = progressLayout(ctx, block);
  const fmt = ctx.format;
  const accent = ctx.accent;
  const from = timing.start + frames(MS.stagger * timing.index, ctx.fps);
  const duration = frames(900, ctx.fps);
  const progress = (f: number) => EXPO(Math.max(0, Math.min(1, (f - from) / duration))) * block.value;
  const pctAt = (f: number) => Math.round(progress(f) * 100);
  const trackTop = top + (L.text ? L.label.lineH + L.g * 1.5 : 0);
  const tickTop = trackTop + L.trackH + L.g * 1.5;
  const radius = L.px(2);
  // The state of a frame: the percentage, and the fill's snapped right edge (which depends on the block's width and so on the percentage).
  const stateAt = (f: number) => {
    const pct = pctAt(f);
    const width = L.widthAt(pct);
    const x0 = rect.x + (rect.w - width) / 2;
    const track = snapBox(x0, trackTop, width, L.trackH);
    const right = Math.min(track.x + track.w, Math.round(x0 + width * progress(f)));
    return { pct, width, x0, track, fillW: Math.max(0, right - track.x) };
  };
  const groups: Node[] = [];
  let f = timing.span.from;
  while (f < timing.span.to) {
    const s = stateAt(f);
    let end = f + 1;
    while (end < timing.span.to) {
      const next = stateAt(end);
      if (next.pct !== s.pct || next.fillW !== s.fillW) break;
      end++;
    }
    const key = `${id}-f${f}`;
    const children: Node[] = [];
    if (L.text) {
      const pctText = `${s.pct}%`;
      const pctW = L.label.width(pctText);
      children.push(line(ctx, `${key}-label`, L.text, MONO, L.label.size, ctx.tokens.muted, s.x0, top, L.label.lineH, L.labelW, 0.14));
      children.push(line(ctx, `${key}-pct`, pctText, MONO, L.label.size, accent, s.x0 + s.width - pctW, top, L.label.lineH, pctW, 0.14));
    }
    if (s.width > 0) {
      children.push({ kind: "rect", id: `${key}-track`, fill: cssColor(ctx.tokens.rule()), radius, tracks: [], placement: { [fmt]: s.track } });
      if (s.fillW > 0) {
        const fill = { x: s.track.x, y: s.track.y, w: s.fillW, h: s.track.h };
        children.push({ kind: "rect", id: `${key}-fill`, fill: accent, radius: Math.min(radius, s.fillW / 2), tracks: [], placement: { [fmt]: fill } });
        // Short of the full width the fill's right end is square (the track's overflow clip only rounds its own ends).
        if (s.fillW < s.track.w && s.fillW > 2 * radius) children.push({ kind: "rect", id: `${key}-fill-end`, fill: accent, radius: 0, tracks: [], placement: { [fmt]: { x: fill.x + radius, y: fill.y, w: s.fillW - radius, h: fill.h } } });
      }
      if (block.chapters) {
        const n = block.chapters;
        const w = (s.width - L.g * (n - 1)) / n;
        for (let i = 0; i < n; i++) {
          children.push({ kind: "rect", id: `${key}-tick${i}`, fill: i / n < block.value ? accent : cssColor(ctx.tokens.rule()), radius: 0, tracks: [], placement: { [fmt]: snapBox(s.x0 + i * (w + L.g), tickTop, w, L.tickH) } });
        }
      }
    }
    groups.push(shown(key, f, end, children));
    f = end;
  }
  return groups;
}

/** A Divider's rule: a horizontal line centred in the column, drawn from left to right as it enters. */
function dividerNode(ctx: CardsCtx, id: string, timing: Pick<SimpleTiming, "start" | "index">, rect: { x: number; w: number }, top: number): Node | undefined {
  const w = Math.min(rect.w, ctx.layout.px(DIVIDER_MAX_WIDTH));
  const h = Math.max(1, ctx.layout.px(2));
  const x0 = rect.x + (rect.w - w) / 2;
  const box = snapBox(x0, top + ctx.layout.grid, w, h);
  if (box.w <= 0) return undefined;
  const from = timing.start + frames(MS.stagger * timing.index, ctx.fps);
  const enterFrames = frames(MS.enter, ctx.fps);
  const draw = (f: number) => EXPO(Math.max(0, Math.min(1, (f - from) / enterFrames)));
  return {
    kind: "rect",
    id: `${id}-rule`,
    fill: cssColor(ctx.tokens.rule(2.5)),
    radius: h / 2,
    tracks: [
      motionTrack("opacity", draw, from, from + enterFrames),
      motionTrack("scaleX", draw, from, from + enterFrames),
      motionTrack("x", (f) => ((draw(f) - 1) * box.w) / 2, from, from + enterFrames),
    ],
    placement: { [ctx.format]: box },
  };
}

/**
 * A block's entering group with its top at `top` in a column whose content box is `rect` (it is centred in it by its own width).
 */
export function simpleBlockNode(ctx: CardsCtx, id: string, block: SimpleBlock, timing: SimpleTiming, rect: { x: number; w: number }, top: number): Node | undefined {
  if (block.c === "Divider") return dividerNode(ctx, id, timing, rect, top);
  if (block.c === "ProgressBar") return entering(ctx, id, timing, progressNodes(ctx, id, block, timing, rect, top));
  const { width } = simpleBlockLayout(ctx, block, Number.POSITIVE_INFINITY);
  const x0 = rect.x + (rect.w - width) / 2;
  if (block.c === "Card") return entering(ctx, id, timing, cardNodes(ctx, id, block, x0, top));
  if (block.c === "CodeBlock") return entering(ctx, id, timing, codeNodes(ctx, id, block, x0, top));
  return entering(ctx, id, timing, rowNodes(ctx, id, block, x0, top));
}
