/**
 * File Description: Reads real Unicode glyph coverage directly from the shipped font files (`native/fonts/*.ttf`) by parsing their OpenType `cmap` tables (Format 4 and Format 12), with no hand-made ASCII allowlist. Provides one single list of every drawn text run in a film (`filmDrawnTextEntries`) shared by both fallback-font bundling (`filmNeedsFallbackFont`) and unsupported-character refusal (`filmUnsupportedTextReasons`, `newUnsupportedTextReasons`) so the two can never drift apart. Normalizes decomposed Unicode (NFD) to NFC before checking coverage.
 * Inputs and outputs: a Film (and optional previous Film or SVG sources) -> supported Unicode code points, the first unsupported character of a run, plain refusal messages naming the character and location, and whether the shipped fallback font must be bundled.
 * Used by: backend/pipeline/filmStore.ts (save-time refusal of newly introduced unsupported characters), backend/renderIr/emitSupport.ts, backend/renderIr/emit.ts, backend/renderIr/emitCards.ts, backend/renderIr/emitSerifFlow.ts, backend/renderIr/emitDistribution.ts, backend/renderIr/emitMatrixGrid.ts, backend/renderIr/emitVectorSpace.ts.
 */

import fs from "node:fs";
import path from "node:path";
import type { Block, Film } from "../../src/dl/schema";
import { CONVERTED_LAYER_IDS, filmLaneState } from "../../src/dl/convertFilm";
import { filmCaptionsOff } from "../../src/dl/productionControls";
import { captionWordsForFilm } from "../../src/dl/captionsParser";
import { REPO_ROOT } from "../paths";
import { NATIVE_FONT_FILES } from "./emitTypes";

export type PrimaryFontKey = "sans" | "mono" | "serif";
export type ShippedFontKey = keyof typeof NATIVE_FONT_FILES;

const FALLBACK_FONT_KEY: ShippedFontKey = "devanagari";

/** Parses every Unicode code point mapped to a non-zero glyph id in an SFNT (`.ttf`) `cmap` table. */
function parseTtfCmap(bytes: Uint8Array): Set<number> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 12) throw new Error("font file is too short to be a valid TTF");
  const numTables = view.getUint16(4, false);
  let cmapOffset = -1;
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    if (off + 16 > bytes.byteLength) break;
    if (
      bytes[off] === 0x63 &&
      bytes[off + 1] === 0x6d &&
      bytes[off + 2] === 0x61 &&
      bytes[off + 3] === 0x70
    ) {
      cmapOffset = view.getUint32(off + 8, false);
      break;
    }
  }
  if (cmapOffset < 0 || cmapOffset + 4 > bytes.byteLength) {
    throw new Error("font file has no cmap table");
  }
  const numSubtables = view.getUint16(cmapOffset + 2, false);
  const covered = new Set<number>();
  for (let i = 0; i < numSubtables; i++) {
    const rec = cmapOffset + 4 + i * 8;
    if (rec + 8 > bytes.byteLength) break;
    const platformId = view.getUint16(rec, false);
    const encodingId = view.getUint16(rec + 2, false);
    const isUnicode = platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10));
    if (!isUnicode) continue;
    const t = cmapOffset + view.getUint32(rec + 4, false);
    if (t + 2 > bytes.byteLength) continue;
    const format = view.getUint16(t, false);
    if (format === 4 && t + 14 <= bytes.byteLength) {
      const segCount = view.getUint16(t + 6, false) >>> 1;
      const endCodesOff = t + 14;
      const startCodesOff = endCodesOff + segCount * 2 + 2;
      const idDeltaOff = startCodesOff + segCount * 2;
      const idRangeOffsetOff = idDeltaOff + segCount * 2;
      if (idRangeOffsetOff + segCount * 2 > bytes.byteLength) continue;
      for (let s = 0; s < segCount; s++) {
        const end = view.getUint16(endCodesOff + s * 2, false);
        const start = view.getUint16(startCodesOff + s * 2, false);
        if (start === 0xffff && end === 0xffff) continue;
        const idDelta = view.getInt16(idDeltaOff + s * 2, false);
        const idRangeOffset = view.getUint16(idRangeOffsetOff + s * 2, false);
        for (let cp = start; cp <= end; cp++) {
          let glyphId = 0;
          if (idRangeOffset === 0) {
            glyphId = (cp + idDelta) & 0xffff;
          } else {
            const addr = idRangeOffsetOff + s * 2 + idRangeOffset + (cp - start) * 2;
            if (addr + 2 <= bytes.byteLength) {
              const raw = view.getUint16(addr, false);
              glyphId = raw === 0 ? 0 : (raw + idDelta) & 0xffff;
            }
          }
          if (glyphId !== 0) covered.add(cp);
        }
      }
    } else if (format === 12 && t + 16 <= bytes.byteLength) {
      const numGroups = view.getUint32(t + 12, false);
      for (let g = 0; g < numGroups; g++) {
        const base = t + 16 + g * 12;
        if (base + 12 > bytes.byteLength) break;
        const start = view.getUint32(base, false);
        const end = view.getUint32(base + 4, false);
        const startGlyphId = view.getUint32(base + 8, false);
        for (let cp = start; cp <= end; cp++) {
          if (startGlyphId + (cp - start) !== 0) covered.add(cp);
        }
      }
    }
  }
  return covered;
}

const cachedCmaps = new Map<ShippedFontKey, ReadonlySet<number>>();

/** Returns the cached Unicode code points supported by one shipped font file. */
export function shippedFontCodePoints(key: ShippedFontKey): ReadonlySet<number> {
  const existing = cachedCmaps.get(key);
  if (existing) return existing;
  const bytes = fs.readFileSync(path.join(REPO_ROOT, NATIVE_FONT_FILES[key]));
  const parsed = parseTtfCmap(bytes);
  cachedCmaps.set(key, parsed);
  return parsed;
}

/** True when `cp` is layout whitespace handled by the text layouter (`space`, `tab`, `LF`, `CR`). */
function isLayoutSpace(cp: number): boolean {
  return cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d;
}

/** True when `cp` is a non-printable ASCII control character (excluding layout whitespace). */
function isControlChar(cp: number): boolean {
  return (cp < 0x20 && !isLayoutSpace(cp)) || cp === 0x7f;
}

/** Normalizes text to NFC (and uppercases when drawn uppercase), matching what the emitter measures and draws. */
function normalizeDrawn(text: string, uppercase = false): string {
  const nfc = text.normalize("NFC");
  return uppercase ? nfc.toUpperCase().normalize("NFC") : nfc;
}

/** Formats a character for plain error messages, e.g. `"😀" (U+1F600)`. */
function formatUnsupportedChar(ch: string): string {
  const cp = ch.codePointAt(0) ?? 0;
  const hex = cp.toString(16).toUpperCase().padStart(4, "0");
  return `${JSON.stringify(ch)} (U+${hex})`;
}

/**
 * Returns the first character of `text` that neither its primary shipped font nor the shipped fallback font can draw,
 * or `undefined` when every character is covered. Normalizes to NFC first (and uppercases when `uppercase` is true).
 */
export function firstUnsupportedChar(
  text: string,
  primary: PrimaryFontKey,
  options: { uppercase?: boolean } = {},
): string | undefined {
  const primarySet = shippedFontCodePoints(primary);
  const fallbackSet = shippedFontCodePoints(FALLBACK_FONT_KEY);
  for (const ch of normalizeDrawn(text, options.uppercase)) {
    const cp = ch.codePointAt(0)!;
    if (isLayoutSpace(cp)) continue;
    if (isControlChar(cp)) return ch;
    if (!primarySet.has(cp) && !fallbackSet.has(cp)) return ch;
  }
  return undefined;
}

/**
 * True when `text` contains any drawable character missing from `primary` that the shipped fallback font supplies.
 */
function textNeedsFallbackFont(
  text: string,
  primary: PrimaryFontKey,
  options: { uppercase?: boolean } = {},
): boolean {
  const primarySet = shippedFontCodePoints(primary);
  for (const ch of normalizeDrawn(text, options.uppercase)) {
    const cp = ch.codePointAt(0)!;
    if (isLayoutSpace(cp) || isControlChar(cp)) continue;
    if (!primarySet.has(cp)) return true;
  }
  return false;
}

/** One text field extracted from a block or film with the face that draws it. */
interface DrawnTextEntry {
  /** Human-readable place prefix (e.g. `shot kicker`, `chapter 1`, `node api`), or empty for top-level items. */
  where: string;
  what: string;
  text: string;
  font: PrimaryFontKey;
  uppercase?: boolean;
  /** `transcript` words come from spoken recordings and never block saving; they are named at export. */
  source: "authored" | "transcript";
  /** True when this entry reaches pixels in the current film configuration (false for blocks on `stage: "none"` shots). */
  drawn: boolean;
}

/** Lists every drawable text field of one block with the shipped primary font that draws it. */
function blockTextEntries(block: Block): Array<{ what: string; text: string; font: PrimaryFontKey; uppercase?: boolean }> {
  const out: Array<{ what: string; text: string; font: PrimaryFontKey; uppercase?: boolean }> = [];
  const push = (what: string, text: string | undefined, font: PrimaryFontKey, uppercase = false) => {
    if (text !== undefined && text.length > 0) out.push({ what, text, font, uppercase });
  };
  switch (block.c) {
    case "Kicker":
      push("Kicker text", block.text, "mono", true);
      break;
    case "IconLabel":
      push("IconLabel text", block.text, "mono");
      break;
    case "ProgressBar":
      push("ProgressBar label", block.label, "mono", true);
      break;
    case "CodeBlock":
      push("CodeBlock code", block.code, "mono");
      push("CodeBlock language", block.language, "mono", true);
      push("CodeBlock caption", block.caption, "mono");
      break;
    case "Card":
      push("Card title", block.title, "sans");
      push("Card body", block.body, "sans");
      push("Card tag", block.tag, "mono", true);
      break;
    case "Body":
      push("Body text", block.text, "sans");
      break;
    case "TextReveal":
      push("TextReveal text", block.text, "sans");
      push("TextReveal accentWord", block.accentWord, "sans");
      break;
    case "StatCounter":
      push("StatCounter label", block.label, "mono", true);
      push("StatCounter suffix", block.suffix, "sans");
      break;
    case "Math":
      push("Math text", block.text, "serif");
      break;
    case "Distribution":
      push("Distribution prompt", block.prompt, "serif");
      for (const item of block.items) {
        push("Distribution label", item.label, "mono");
        push("Distribution label", item.label, "serif");
      }
      push("Distribution note", block.note, "mono", true);
      break;
    case "MatrixGrid":
      push("MatrixGrid rowLabel", block.rowLabel, "mono", true);
      push("MatrixGrid colLabel", block.colLabel, "mono", true);
      push("MatrixGrid valueLabel", block.valueLabel, "mono", true);
      break;
    case "VectorSpace":
      push("VectorSpace xLabel", block.xLabel, "mono");
      push("VectorSpace yLabel", block.yLabel, "mono");
      push("VectorSpace arrow label", block.arrow?.label, "serif");
      for (const pt of block.points) push("VectorSpace point label", pt.label, "serif");
      break;
    case "TokenStrip":
      for (const token of block.tokens) push("TokenStrip token", token, "mono");
      push("TokenStrip caption", block.caption, "mono", true);
      break;
    case "AttentionArcs":
      for (const token of block.tokens) push("AttentionArcs token", token, "mono");
      push("AttentionArcs note", block.note, "mono", true);
      break;
    case "LayerStack":
      push("LayerStack bottomLabel", block.bottomLabel, "mono", true);
      push("LayerStack topLabel", block.topLabel, "mono", true);
      push("LayerStack prompt", block.prompt, "mono", true);
      for (const layer of block.layers ?? []) {
        if (typeof layer === "string") push("LayerStack layer", layer, "mono");
        else {
          push("LayerStack layer", layer.label, "mono");
          push("LayerStack dim", layer.dim, "mono");
        }
      }
      break;
    case "Plot":
      push("Plot xLabel", block.xLabel, "mono");
      push("Plot yLabel", block.yLabel, "mono");
      push("Plot endLabel", block.endLabel, "mono");
      break;
    case "ScaleBar":
      for (const tick of block.ticks) push("ScaleBar tick", tick, "mono");
      push("ScaleBar label", block.label, "mono", true);
      break;
    case "AnalogyInset":
      push("AnalogyInset caption", block.caption, "mono", true);
      break;
    case "Divider":
      break;
  }
  return out;
}

/**
 * Single authoritative inventory of every text run a film draws (blocks, overlays, titles, chapter rail,
 * node-graph canvas labels, and spoken captions). Shared by fallback-font detection and save/export checks
 * so the two cannot drift apart.
 */
function filmDrawnTextEntries(film: Film): DrawnTextEntry[] {
  const entries: DrawnTextEntry[] = [];
  for (const shot of film.shots) {
    const hero = shot.blocks.find((b) => b.c === "AnalogyInset" && b.fullScreenHero);
    const shotDrawn = shot.stage !== "none";
    for (const block of shot.blocks) {
      const drawn = shotDrawn && (!hero || block === hero);
      for (const item of blockTextEntries(block)) {
        entries.push({ ...item, where: `shot ${shot.id}`, source: "authored", drawn });
      }
    }
  }
  for (const clip of film.overlayClips ?? []) {
    if (clip.kind !== "text") continue;
    if (clip.payload.text) {
      entries.push({ where: "", what: `text overlay ${clip.id} text`, text: clip.payload.text, font: "sans", source: "authored", drawn: true });
    }
    if (clip.payload.subtitle) {
      entries.push({ where: "", what: `text overlay ${clip.id} subtitle`, text: clip.payload.subtitle, font: "sans", source: "authored", drawn: true });
    }
    if (clip.payload.accentWord) {
      entries.push({ where: "", what: `text overlay ${clip.id} accentWord`, text: clip.payload.accentWord, font: "sans", source: "authored", drawn: true });
    }
  }
  for (const [i, title] of (film.effects?.titles ?? []).entries()) {
    entries.push({ where: "", what: `effect title ${i + 1}`, text: title.text, font: "sans", source: "authored", drawn: true });
  }
  const railDrawn = film.production?.chapterRail !== "off";
  for (const [i, chapter] of film.chapters.entries()) {
    if (chapter) {
      entries.push({ where: "", what: `chapter ${i + 1} title`, text: chapter, font: "mono", uppercase: true, source: "authored", drawn: railDrawn });
    }
  }
  const graphDrawn = !film.scene;
  for (const node of film.canvas.nodes) {
    if (node.label) {
      entries.push({ where: "", what: `node ${node.id} label`, text: node.label, font: "sans", source: "authored", drawn: graphDrawn });
    }
    if (node.sub) {
      entries.push({ where: "", what: `node ${node.id} sub`, text: node.sub, font: "mono", uppercase: true, source: "authored", drawn: graphDrawn });
    }
  }
  for (const edge of film.canvas.edges) {
    if (edge.label) {
      entries.push({ where: "", what: `edge ${edge.from}->${edge.to} label`, text: edge.label, font: "mono", source: "authored", drawn: graphDrawn });
    }
  }
  const captionsDrawn = !filmCaptionsOff(film) && !filmLaneState(film).isHidden(CONVERTED_LAYER_IDS.subtitles);
  if (captionsDrawn) {
    for (const word of captionWordsForFilm(film)) {
      if (word.text) {
        entries.push({ where: "", what: `caption word ${JSON.stringify(word.text)}`, text: word.text, font: "sans", source: "transcript", drawn: true });
      }
    }
  }
  return entries;
}

/** Returns a plain error message when `text` has a character no shipped font can draw, or `undefined`. */
export function unsupportedTextMessage(
  what: string,
  text: string,
  primary: PrimaryFontKey,
  options: { uppercase?: boolean } = {},
): string | undefined {
  const bad = firstUnsupportedChar(text, primary, options);
  if (bad === undefined) return undefined;
  return `${what} contains unsupported character ${formatUnsupportedChar(bad)}, which no shipped font can draw`;
}

/** Lists every unsupported-character refusal across a film's drawn text runs (one deduplicated message per entry). */
export function filmUnsupportedTextReasons(
  film: Film,
  options: { includeTranscript?: boolean; drawnOnly?: boolean } = {},
): string[] {
  const { includeTranscript = false, drawnOnly = false } = options;
  const reasons: string[] = [];
  const seen = new Set<string>();
  for (const entry of filmDrawnTextEntries(film)) {
    if (!includeTranscript && entry.source === "transcript") continue;
    if (drawnOnly && !entry.drawn) continue;
    const msg = unsupportedTextMessage(entry.what, entry.text, entry.font, { uppercase: entry.uppercase });
    if (!msg) continue;
    const full = entry.where ? `${entry.where}: ${msg}` : msg;
    if (!seen.has(full)) {
      seen.add(full);
      reasons.push(full);
    }
  }
  return reasons;
}

/**
 * Returns only the authored unsupported-character refusals newly introduced by `nextFilm` compared to `previousFilm`.
 * This refuses new undrawable characters on save without locking an older saved film that already held one.
 */
export function newUnsupportedTextReasons(nextFilm: Film, previousFilm: Film | null): string[] {
  const nextReasons = filmUnsupportedTextReasons(nextFilm, { includeTranscript: false, drawnOnly: false });
  if (nextReasons.length === 0 || !previousFilm) return nextReasons;
  const existing = new Set(filmUnsupportedTextReasons(previousFilm, { includeTranscript: false, drawnOnly: false }));
  return nextReasons.filter((reason) => !existing.has(reason));
}

/**
 * True when any drawn text in the film (from the shared `filmDrawnTextEntries` list or SVG `<text>` sources)
 * contains a character outside its primary shipped face, so the Render IR must bundle the shipped fallback font.
 */
export function filmNeedsFallbackFont(film: Film, svgSources: Record<string, string> = {}): boolean {
  for (const entry of filmDrawnTextEntries(film)) {
    if (!entry.drawn) continue;
    if (textNeedsFallbackFont(entry.text, entry.font, { uppercase: entry.uppercase })) return true;
  }
  for (const svg of Object.values(svgSources)) {
    if (svg.includes("<text") && textNeedsFallbackFont(svg, "sans")) return true;
  }
  return false;
}
