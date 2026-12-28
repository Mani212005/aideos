/**
 * File Description: Builds a schema-valid Film manifest from a narration timing spine, deriving
 * relationship-aware canvas nodes/edges, millisecond-grid shot durations, and fallback visual briefs.
 * Inputs and outputs: film title, FilmTimingSpine, and optional sfx -> validated Film object.
 * Used by: backend/cli.ts, backend/audio.test.ts, backend/sync.test.ts, backend/filmApproval/filmApproval.test.ts, backend/live/voiceover_stutter.live.ts.
 */

import { type Film, parseFilm } from "../src/dl/schema";
import type { ProduceAudioResult } from "./audio";
import { generateRelationshipAwareCanvas, type ConceptEntity } from "./ideation/graphLayout";
import { buildBriefFromSegmentFallback } from "./ideation/segmentSync";
import { shotDurationsOnMillisecondGrid } from "./pcm";
import { slugify } from "./scriptIntake";

/**
 * The part of a narration result a film is built from: the spoken segments and their
 * durations. Narrowed from ProduceAudioResult so callers (and tests) can construct a film
 * from a timing spine without also having to produce a wav on disk.
 */
export type FilmTimingSpine = Pick<
  ProduceAudioResult,
  "segments" | "shotDurations" | "totalAudioDuration"
>;

/** Construct a valid Film schema object from produce result. */
export function buildFilmFromAudioResult(
  title: string,
  audioResult: FilmTimingSpine,
  options?: {
    sfx?: Array<{ timeSec: number; src: string; volume?: number }>;
  },
): Film {
  const slug = slugify(title).slice(0, 48) || "produced-film";

  const numShots = audioResult.segments.length;
  const conceptEntities: ConceptEntity[] = audioResult.segments.slice(0, Math.min(8, Math.max(3, numShots))).map((seg, i) => {
    const words = seg.text.replace(/[^\p{L}\p{N}\p{M}\s-]/gu, "").split(/\s+/).filter(Boolean);
    const label = words.slice(0, 3).join(" ") || `Concept ${i + 1}`;
    const sub = words.slice(3, 7).join(" ");
    const isContrast = seg.text.toLowerCase().includes("contrast") || seg.text.toLowerCase().includes("versus") || seg.text.toLowerCase().includes("however");
    return {
      id: `concept-${i + 1}`,
      label: label.charAt(0).toUpperCase() + label.slice(1),
      sub: sub ? sub.charAt(0).toUpperCase() + sub.slice(1) : undefined,
      chapterIndex: Math.floor((i * 3) / numShots),
      relationship: isContrast ? ("contrast" as const) : ("sequential" as const),
      relatedTo: i > 0 ? `concept-${i}` : undefined,
    };
  });

  const { nodes, edges } = generateRelationshipAwareCanvas(conceptEntities);
  const chapters = Array.from(new Set(conceptEntities.map((c) => `chapter-${(c.chapterIndex ?? 0) + 1}`)));

  // Shot lengths on the millisecond grid of the narration's own offsets, so rounding never accumulates behind its words.
  const gridDurations = shotDurationsOnMillisecondGrid(audioResult.segments.map((seg) => seg.startOffset), audioResult.shotDurations);

  // Create shots with segment-scoped visual brief mapping
  const shots = audioResult.segments.map((seg, i) => {
    const chIndex = Math.floor((i * chapters.length) / numShots);
    const chName = chapters[chIndex] || "chapter-1";
    const isChapterStart = i === 0 || Math.floor(((i - 1) * chapters.length) / numShots) !== chIndex;
    const targetNodeId = nodes[Math.min(i, nodes.length - 1)].id;
    const brief = buildBriefFromSegmentFallback(seg.text, `shot-${i + 1}`);

    return {
      id: `shot-${i + 1}`,
      ch: chName,
      dur: gridDurations[i],
      stage: "frame" as const,
      look: targetNodeId,
      move: isChapterStart ? ("cut" as const) : ("pan" as const),
      scriptText: seg.text,
      visualDirection: brief.visualDirection,
      blocks: brief.blocks,
    };
  });

  const filmRaw = {
    id: slug,
    title,
    fps: 30 as const,
    chapters,
    canvas: { nodes, edges },
    shots,
    voiceover: { src: "voiceover.wav", volume: 1, durationSec: audioResult.totalAudioDuration },
    captions: "bottom",
    ...(options?.sfx ? { sfx: options.sfx } : {}),
  };

  return parseFilm(filmRaw);
}
