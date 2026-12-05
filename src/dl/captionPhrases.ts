/**
 * File Description: Deterministic phrase splitting with placement fixed at the first spoken word.
 * Inputs and outputs: caption words, placement lookup and measured word widths -> timed two-line phrases.
 * Used by: KineticSubtitles and caption placement tests.
 */
export interface CaptionWord { text: string; startFrame: number; endFrame: number }
import type { CaptionPlacement } from "./schema";
import { resolveCaptionCardWidth, type CaptionFormat } from "./captionPlacement";
export type CaptionPhrase = {
  startIndex: number;
  endIndex: number;
  startFrame: number;
  endFrame: number;
  words: CaptionWord[];
  wordMaxWidths: Array<number | undefined>;
  placement: CaptionPlacement & { source?: "shot" | "film" | "default" };
  lineBreaks: number[];
  unfittableWords: CaptionWord[];
  // Hugging card width in px for a content-sized card whose text wraps; undefined when it fits one row or is not measured.
  hugWidth?: number;
};
// Produces a stable key for the shot mapping that phrase starts resolve against.
export function captionTimelineLayoutKey(
  timeline: Array<{ from: number; to: number; shot: { id: string } }>,
): string {
  return JSON.stringify(timeline.map(({ from, to, shot }) => [shot.id, from, to]));
}
// Finds the phrase displayed at a frame using the render's phrase boundaries.
export function captionPhraseAtFrame(
  phrases: CaptionPhrase[],
  frame: number,
): CaptionPhrase | undefined {
  return phrases.find((phrase) => frame >= phrase.startFrame && frame <= phrase.endFrame);
}
// Fits words into at most two rows without changing the font size.
export function captionWordRows(
  words: CaptionWord[],
  innerWidth: number,
  measure: (text: string) => number,
): number[] {
  const breaks: number[] = [];
  let used = 0;
  words.forEach((word, i) => {
    const size = fitCaptionWordToRow(word.text, innerWidth, measure).rowWidth;
    if (used > 0 && used + size > innerWidth) {
      breaks.push(i);
      used = 0;
    }
    used += size;
  });
  return breaks;
}

// Bounds an unbreakable word to the same content width the renderer can wrap inside.
export function fitCaptionWordToRow(
  text: string,
  innerWidth: number,
  measure: (text: string) => number,
):
  | { kind: "fits"; rowWidth: number; maxWidth?: number }
  | { kind: "unfittable"; rowWidth: number; maxWidth: number } {
  const measuredWidth = measure(text) + 12;
  return measuredWidth <= innerWidth
    ? { kind: "fits", rowWidth: measuredWidth }
    : measure(text) <= Math.max(0, innerWidth - 12) * 2
      ? {
          kind: "fits",
          rowWidth: innerWidth,
          maxWidth: Math.max(0, innerWidth - 12),
        }
      : {
          kind: "unfittable",
          rowWidth: innerWidth,
          maxWidth: Math.max(0, innerWidth - 12),
        };
}
// Horizontal padding (28 px each side) plus the 1 px border each side: the fixed inset between the text rows and the card edge.
export const CAPTION_CARD_INSET_X = 58;
// Splits word row widths into rows the way CSS `text-wrap: balance` does: one row when it fits, else the most even two rows, else greedy rows.
export function captionBalancedRows(widths: number[], inner: number): number[][] {
  const n = widths.length;
  const total = widths.reduce((sum, w) => sum + w, 0);
  let breaks: number[] = [];
  if (total > inner && n >= 2) {
    let best: { index: number; widest: number } | undefined;
    for (let i = 1; i < n; i++) {
      const a = widths.slice(0, i).reduce((sum, w) => sum + w, 0);
      const b = total - a;
      if (a <= inner && b <= inner && (!best || Math.max(a, b) < best.widest))
        best = { index: i, widest: Math.max(a, b) };
    }
    if (best) breaks = [best.index];
    else {
      let used = 0;
      widths.forEach((w, i) => {
        if (used > 0 && used + w > inner) {
          breaks.push(i);
          used = 0;
        }
        used += w;
      });
    }
  }
  const rows: number[][] = [];
  let from = 0;
  for (const to of [...breaks, n]) {
    if (to > from) rows.push(widths.slice(from, to));
    from = to;
  }
  return rows;
}
// Returns the width a content-sized card takes when its text wraps: the widest row plus the fixed horizontal inset, rounded up so the row still fits. Undefined when the text needs one row or a width is not measured.
export function captionHugWidth(widths: number[], inner: number): number | undefined {
  if (!widths.length || !widths.every(Number.isFinite)) return undefined;
  const rows = captionBalancedRows(widths, inner);
  if (rows.length < 2) return undefined;
  const widest = Math.max(...rows.map((row) => row.reduce((sum, w) => sum + w, 0)));
  return Math.ceil(widest + CAPTION_CARD_INSET_X);
}
// Keeps the legacy split for implicit widescreen defaults and enforces the two-line limit for saved cards and 9:16 reels.
export function buildCaptionPhrases({
  words,
  fps,
  width,
  format = "long",
  placementAt,
  measure,
}: {
  words: CaptionWord[];
  fps: number;
  fontSize: number;
  width: number;
  format?: CaptionFormat;
  placementAt: (frame: number) => CaptionPlacement & { source?: "shot" | "film" | "default" };
  measure: (text: string) => number;
}): CaptionPhrase[] {
  const phrases: CaptionPhrase[] = [];
  let start = 0;
  while (start < words.length) {
    const placement = placementAt(words[start].startFrame);
    const card = resolveCaptionCardWidth(placement, width, format);
    const customWidth = card.fixed;
    const enforceTwoLines = customWidth || format === "reel";
    const inner = card.innerWidth;
    let end = start;
    while (end + 1 < words.length && end - start < 6) {
      const word = words[end];
      if (
        customWidth &&
        (fitCaptionWordToRow(word.text, inner, measure).maxWidth !== undefined ||
          fitCaptionWordToRow(words[end + 1].text, inner, measure).maxWidth !== undefined)
      )
        break;
      if (
        /[.,!?;:]$/.test(word.text) ||
        words[end + 1].startFrame - word.endFrame > fps * 0.4
      )
        break;
      if (
        enforceTwoLines &&
        Number.isFinite(measure(word.text)) &&
        Number.isFinite(measure(words[end + 1].text)) &&
        captionWordRows(words.slice(start, end + 2), inner, measure).length > 1
      )
        break;
      end++;
    }
    const chunk = words.slice(start, end + 1);
    phrases.push({
      startIndex: start,
      endIndex: end,
      startFrame: chunk[0].startFrame,
      endFrame: chunk[chunk.length - 1].endFrame + Math.round(fps * 0.25),
      words: chunk,
      wordMaxWidths: customWidth
        ? chunk.map((word) => fitCaptionWordToRow(word.text, inner, measure).maxWidth)
        : [],
      placement,
      lineBreaks: customWidth ? captionWordRows(chunk, inner, measure) : [],
      unfittableWords: customWidth
        ? chunk.filter(
            (word) => fitCaptionWordToRow(word.text, inner, measure).kind === "unfittable",
          )
        : [],
      ...(customWidth
        ? {}
        : {
            hugWidth: chunk.every((word) => Number.isFinite(measure(word.text)))
              ? captionHugWidth(
                  chunk.map((word) => fitCaptionWordToRow(word.text, inner, measure).rowWidth),
                  inner,
                )
              : undefined,
          }),
    });
    start = end + 1;
  }
  for (let i = 0; i < phrases.length - 1; i++) {
    if (
      phrases[i].placement.source !== "default" ||
      phrases[i + 1].placement.source !== "default"
    ) {
      phrases[i].endFrame = Math.min(
        phrases[i].endFrame,
        phrases[i + 1].startFrame - 1,
      );
    }
  }
  return phrases;
}
