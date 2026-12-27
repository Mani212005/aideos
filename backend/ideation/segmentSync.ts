/**
 * File Description: Implements Phase 3 segment-scoped visual brief generation using reasoned visual selection.
 * Inputs and outputs: one narration segment -> its shot's visual brief.
 * Used by: backend/audio.ts, backend/sync.test.ts.
 */
import type { Block } from "../../src/dl/schema";
import {
  selectVisualIntentFallback,
  extractConciseHeadline,
  type VisualDecisionInput,
} from "./visualSelector";

export interface SegmentShotMapping {
  shotId: string;
  segmentText: string;
  visualDirection: string;
  blocks: Block[];
  needsFootage?: boolean;
}

/**
 * Reasoned visual brief generator using the visual intent selector.
 * Strictly avoids lexical substring matching.
 */
export function buildBriefFromSegmentFallback(
  segmentText: string,
  shotId: string,
  context: Partial<VisualDecisionInput> = {}
): SegmentShotMapping {
  const decision = selectVisualIntentFallback({
    shotId,
    narration: segmentText,
    ...context,
  });

  const headline = decision.headline || extractConciseHeadline(segmentText);
  const words = headline.split(/\s+/).filter(Boolean);
  const accentCandidate = words.find((w) => w.length > 4);
  const accentWord = accentCandidate ? accentCandidate.replace(/[^a-zA-Z]/g, "") : undefined;

  const blocks: Block[] = [
    {
      c: "TextReveal",
      text: headline,
      size: "headline",
      ...(accentWord ? { accentWord } : {}),
    },
  ];

  const metric = decision.blockType === "StatCounter" ? segmentText.match(/\b(\d+(?:\.\d+)?%|\d+x|\d+\s*(?:ms|fps|flps))\b/i)?.[1] : undefined;
  if (metric) {
    // The counter shows a figure the narration says; with none, the beat keeps its text card.
    const num = parseFloat(metric.replace(/[^\d.]/g, ""));
    blocks.push({
      c: "StatCounter",
      to: num,
      format: "plain",
      label: headline.slice(0, 24),
      suffix: metric.includes("%") ? "%" : undefined,
    });
  }

  return {
    shotId,
    segmentText,
    visualDirection: decision.rationale,
    blocks,
    needsFootage: false,
  };
}
