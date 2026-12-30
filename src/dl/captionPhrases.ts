/**
 * File Description: Deterministic phrase splitting with placement fixed at the first spoken word.
 * Inputs and outputs: caption words, placement lookup and measured word widths -> timed two-line phrases.
 * Used by: KineticSubtitles, caption placement tests, and src/dl/delivery.ts, src/dl/endCardLayout.ts and backend/renderIr/emitCaptions.ts (the CaptionWord type of the end card line).
 */
export interface CaptionWord { text: string; startFrame: number; endFrame: number }
import type { CaptionPlacement, CaptionSize } from "./schema";
import { resolveCaptionCardWidth, type CaptionFormat } from "./captionPlacement";
export type CaptionPhrase = {
  startIndex: number;
  endIndex: number;
  startFrame: number;
  endFrame: number;
  words: CaptionWord[];
  placement: CaptionPlacement & { source?: "shot" | "film" | "default" };
  unfittableWords: CaptionWord[];
};
// Finds the phrase displayed at a frame using the render's phrase boundaries.
export function captionPhraseAtFrame(
  phrases: CaptionPhrase[],
  frame: number,
): CaptionPhrase | undefined {
  return phrases.find((phrase) => frame >= phrase.startFrame && frame <= phrase.endFrame);
}
const WORD_MARGIN_X = 12;
const CARD_PAD_X = 28;
const ACTIVE_WORD_SCALE = 1.12;

const activeWordExpand = (wordWidth: number): number =>
  (wordWidth * (ACTIVE_WORD_SCALE - 1)) / 2;

const rowEdgeMargin = (wordWidth: number): number =>
  WORD_MARGIN_X / 2 + Math.max(0, activeWordExpand(wordWidth) - CARD_PAD_X);

const captionWordGap = (leftWidth: number, rightWidth: number): number =>
  WORD_MARGIN_X + Math.max(activeWordExpand(leftWidth), activeWordExpand(rightWidth));

const maxCaptionWordWidth = (innerWidth: number): number =>
  Math.max(
    0,
    Math.min(
      innerWidth - WORD_MARGIN_X,
      (innerWidth + 2 * CARD_PAD_X - WORD_MARGIN_X) / ACTIVE_WORD_SCALE,
    ),
  );

const captionRowWidth = (widths: number[]): number => {
  if (widths.length === 0) return 0;
  let total = rowEdgeMargin(widths[0]) + widths[0];
  for (let i = 1; i < widths.length; i++) {
    total += captionWordGap(widths[i - 1], widths[i]) + widths[i];
  }
  return total + rowEdgeMargin(widths[widths.length - 1]);
};

// Fits words into at most two rows without changing the font size.
export function captionWordRows(
  words: CaptionWord[],
  innerWidth: number,
  measure: (text: string) => number,
): number[] {
  const maxWidth = maxCaptionWordWidth(innerWidth);
  const widths = words.map((word) => Math.min(measure(word.text), maxWidth));
  const breaks: number[] = [];
  let rowStart = 0;
  for (let i = 1; i < widths.length; i++) {
    if (captionRowWidth(widths.slice(rowStart, i + 1)) > innerWidth) {
      breaks.push(i);
      rowStart = i;
    }
  }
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
  const maxWidth = maxCaptionWordWidth(innerWidth);
  const measured = measure(text);
  return measured <= maxWidth
    ? { kind: "fits", rowWidth: measured + 2 * rowEdgeMargin(measured) }
    : measured <= maxWidth * 2
      ? {
          kind: "fits",
          rowWidth: innerWidth,
          maxWidth,
        }
      : {
          kind: "unfittable",
          rowWidth: innerWidth,
          maxWidth,
        };
}
// Keeps the legacy split for implicit widescreen defaults and enforces the two-line limit for saved cards and 9:16 reels.
export function buildCaptionPhrases({
  words,
  fps,
  width,
  format = "long",
  size = "usual",
  placementAt,
  measure,
}: {
  words: CaptionWord[];
  fps: number;
  width: number;
  format?: CaptionFormat;
  size?: CaptionSize;
  placementAt: (frame: number) => CaptionPlacement & { source?: "shot" | "film" | "default" };
  measure: (text: string) => number;
}): CaptionPhrase[] {
  const resized = size !== "usual";
  const phrases: CaptionPhrase[] = [];
  let start = 0;
  while (start < words.length) {
    const placement = placementAt(words[start].startFrame);
    const card = resolveCaptionCardWidth(placement, width, format);
    const customWidth = card.fixed;
    const enforceTwoLines = resized || customWidth || format === "reel";
    const inner = card.innerWidth;
    let end = start;
    while (end + 1 < words.length && end - start < 6) {
      const word = words[end];
      const measured = Number.isFinite(measure(word.text)) && Number.isFinite(measure(words[end + 1].text));
      if (
        (resized || customWidth) &&
        measured &&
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
        measured &&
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
      placement,
      unfittableWords: customWidth && !resized
        ? chunk.filter(
            (word) => fitCaptionWordToRow(word.text, inner, measure).kind === "unfittable",
          )
        : [],
    });
    start = end + 1;
  }
  for (let i = 0; i < phrases.length - 1; i++) {
    if (
      resized || phrases[i].placement.source !== "default" ||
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
