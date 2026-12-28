/**
 * File Description: Isomorphic screenplay-to-film scene builder shared by the browser Studio editor and
 * the backend. Turns parsed script segments into animated primitive blocks, sub-shots, canvas nodes and
 * edges, and applies built scenes to a Film while detecting whether a film already carries a design.
 * Inputs and outputs: raw or parsed screenplay text and Film objects -> GeneratedShot/CanvasNode/CanvasEdge sets and updated Film objects.
 * Used by: backend/newProjectFilm.ts, backend/pipeline/design.ts, backend/preview/voiceBoothRoutes.ts, backend/server/routes/scripts.ts, backend/team/scriptStop.ts, editor/src/components/ScriptEditor.tsx, and editor/src/state/narration.ts.
 */

import type { CanvasEdge, CanvasNode, Film } from "../src/dl/schema";
import type { AnimatedPrimitive } from "./shotVisualHeuristic";
import {
  estimateNarrationSeconds,
  extractSpokenBlocks,
  MAX_CHAPTERS,
  parseClaudeScript,
  plainTextToSegments,
  SPOKEN_WORDS_PER_MINUTE,
  wholeTitle,
  type ScriptBeat,
  type ScriptSegment,
} from "./scriptIntake";

/** A single narration-anchored micro-shot grouped out of a segment's beats. */
export interface BeatGroup {
  visual?: string;
  narration?: string;
  onscreen: string[];
}

/** The block type discriminator for generated shots. */
export type GeneratedBlockType = AnimatedPrimitive | "Body";

/** A Remotion-ready text/body/primitive block generated from on-screen or visual beats. */
export interface GeneratedBlock {
  c: GeneratedBlockType;
  text?: string;
  size?: "display" | "headline" | "subhead";
  accentWord?: string;
  to?: number;
  label?: string;
  format?: "plain" | "compact";
  suffix?: string;
  value?: number;
  chapters?: number;
  code?: string;
  language?: string;
  caption?: string;
  title?: string;
  body?: string;
  state?: "idle" | "active";
}

/** A Remotion-ready shot (possibly a sub-shot split out of a multi-beat segment). */
export interface GeneratedShot {
  id: string;
  dur: number;
  look: string;
  move: "cut" | "pan" | "zoom-in" | "zoom-out" | "hold";
  stage: "anchor" | "frame" | "none";
  zoom: number;
  drift: boolean;
  visualDirection?: string;
  scriptText?: string;
  blocks: GeneratedBlock[];
}

/** The most characters the film schema allows on a canvas node. */
const NODE_LABEL_CHARS = 28;

/** Drops the empty VISUAL / ON SCREEN slots from segments, the way parsing the serialized script would. */
function withoutEmptyBeats(segments: ScriptSegment[]): ScriptSegment[] {
  return segments.map((seg) => ({ ...seg, beats: seg.beats.filter((beat) => beat.text.trim()) }));
}

/** Groups a segment's ordered beats into narration-anchored micro-shots (sub-shot splitting). */
function groupSegmentBeats(beats: ScriptBeat[]): BeatGroup[] {
  const groups: BeatGroup[] = [];
  let group: BeatGroup = { onscreen: [] };
  let lastVisual: string | undefined;
  let touched = false;

  for (const beat of beats) {
    if (beat.type === "visual") {
      lastVisual = beat.text;
      group.visual = beat.text;
      touched = true;
    } else if (beat.type === "onscreen") {
      group.onscreen.push(beat.text);
      touched = true;
    } else {
      if (group.narration) {
        groups.push(group);
        group = { visual: lastVisual, onscreen: [] };
      }
      group.narration = beat.text;
      touched = true;
    }
  }
  if (touched) groups.push(group);
  return groups;
}

/** Estimates shot duration from spoken word count at ~150wpm plus a natural breathing buffer. */
function estimateShotDuration(narrationText?: string): number {
  if (!narrationText) return 4;
  return estimateNarrationSeconds(narrationText);
}

// Builds conforming GeneratedBlock structures for a given animated primitive and beat group.
export function buildBlocksForPrimitive(
  primitive: AnimatedPrimitive,
  group: BeatGroup,
  fallbackTitle?: string,
): GeneratedBlock[] {
  const primaryText = (group.onscreen[0] || fallbackTitle || "Key concept").slice(0, 180);
  const secondaryText = group.onscreen.slice(1).join(" ") || group.visual;

  switch (primitive) {
    case "TextReveal":
      return (group.onscreen.length ? group.onscreen : [primaryText]).map((text) => ({ c: "TextReveal", text: text.slice(0, 180), size: "headline" }));
    case "StatCounter": {
      const searchTarget = `${group.narration || ""} ${group.onscreen.join(" ")}`;
      const match = searchTarget.match(
        /\b(\d+(?:\.\d+)?)\s*(%|percent\b|x\b|times\b|ms\b|fps\b|gb\b|mb\b|tb\b|k\b|m\b|b\b|billion\b|million\b|trillion\b)?/i,
      );
      // No number in the beat means no counter: the beat keeps its text rather than a made-up 100.
      if (!match || !match[1]) return buildBlocksForPrimitive("TextReveal", group, fallbackTitle);
      const val = parseFloat(match[1]);
      const rawSuffix = match[2] ? (match[2].toLowerCase() === "times" ? "x" : match[2]) : undefined;
      const label = (group.onscreen[0] || fallbackTitle || "Key Metric").slice(0, 44);
      return [
        {
          c: "StatCounter",
          text: label,
          to: val,
          label,
          format: val >= 1000 ? "compact" : "plain",
          ...(rawSuffix ? { suffix: rawSuffix } : {}),
        },
      ];
    }
    case "CodeBlock": {
      const fullText = `${group.onscreen.join("\n")}\n${group.visual || ""}`;
      const codeMatch = fullText.match(/`([^`]+)`/);
      // Only code the script actually writes is shown; there is no stand-in snippet.
      if (!codeMatch) return buildBlocksForPrimitive("TextReveal", group, fallbackTitle);
      const code = codeMatch[1].slice(0, 300);
      const caption = (group.onscreen[0] || fallbackTitle || "Snippet").slice(0, 60);
      return [
        {
          c: "CodeBlock",
          text: code,
          code,
          caption,
        },
      ];
    }
    case "Card": {
      const title = wholeTitle(group.onscreen[0] || fallbackTitle || "Overview", 30);
      const body = secondaryText ? secondaryText.slice(0, 80) : undefined;
      return [
        {
          c: "Card",
          text: title,
          title,
          ...(body ? { body } : {}),
          state: "idle",
        },
      ];
    }
    case "Divider": {
      return [{ c: "Divider", text: "" }, { c: "TextReveal", text: primaryText, size: "headline" }];
    }
    case "IconLabel": {
      const text = (group.onscreen[0] || fallbackTitle || "Status").slice(0, 60);
      return [
        {
          c: "IconLabel",
          text,
        },
      ];
    }
    case "ProgressBar": {
      const label = (group.onscreen[0] || fallbackTitle || "Progress").slice(0, 44);
      // The fill is a percentage the beat says; with none, the bar is not drawn (no canned 75%).
      const pct = /\b(\d{1,3}(?:\.\d+)?)\s*(?:%|percent\b)/i.exec(`${group.narration || ""} ${group.onscreen.join(" ")}`);
      if (!pct || Number(pct[1]) > 100) return buildBlocksForPrimitive("TextReveal", group, fallbackTitle);
      return [
        {
          c: "ProgressBar",
          text: label,
          value: Number(pct[1]) / 100,
          label,
        },
      ];
    }
  }
}

/**
 * The parts of a film that come from compiled scenes. Every section is a chapter and opens with a cut, because the film counts
 * its chapters by cuts (src/dl/camera.ts) and one without a shot cannot be shown. The film schema asks for at least two canvas
 * nodes, so an end node, which is no chapter, follows a story with one section.
 */
export function sceneFilmParts({ shots, nodes, edges }: Pick<ReturnType<typeof buildFilmPartsFromScript>, "shots" | "nodes" | "edges">) {
  const end = { id: "end", label: "End", x: 60, y: -100, w: 230, h: 68 };
  return {
    chapters: nodes.map(({ label }) => label),
    canvas: nodes.length === 1 ? { nodes: [...nodes, end], edges: [{ from: nodes[0].id, to: end.id, dashed: false }] } : { nodes, edges },
    shots: shots.map((shot, index) => (index > 0 && shot.look !== shots[index - 1].look ? { ...shot, move: "cut" as const } : shot)),
  };
}

/** Whether somebody designed this film, so that scenes built from its script would take that design away. */
export function isDesigned(film: Pick<Film, "scene" | "design">): boolean {
  return Boolean(film.scene || (film.design && film.design.source !== "templates"));
}

/** What to ask before the scenes of a designed film are built from its script again. */
export const REBUILD_QUESTION = "This film is already designed. Building the scenes again removes that design from the film.";

/** The film with its scenes built from the script, in place of any design. One with more sections than chapters fit keeps the chapters it had. */
export function withBuiltScenes(film: Film, built: Parameters<typeof sceneFilmParts>[0]): Film {
  const parts = sceneFilmParts(built);
  return { ...film, ...parts, chapters: parts.chapters.length > MAX_CHAPTERS ? film.chapters : parts.chapters, scene: undefined, design: undefined, plainGround: undefined } as Film;
}

/**
 * Compiles a raw Claude screenplay directly into film sub-shots, canvas nodes/edges,
 * and on-screen TextReveal overlays, splitting any multi-beat segment into alternating-move
 * micro-shots driven by narration length.
 */
export function buildFilmPartsFromScript(
  raw: string,
  targetDurationSec?: number,
): {
  shots: GeneratedShot[];
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  spokenText: string;
  wordCount: number;
  durationSec: number;
} {
  let segments = parseClaudeScript(raw);
  if (segments.length === 0 && raw && raw.trim()) {
    segments = withoutEmptyBeats(plainTextToSegments(raw));
  }
  const shots: GeneratedShot[] = [];
  const nodes: CanvasNode[] = [];

  segments.forEach((seg, segIdx) => {
    const groups = groupSegmentBeats(seg.beats);
    if (groups.length === 0) return;

    nodes.push({
      id: seg.id,
      label: wholeTitle(seg.title, NODE_LABEL_CHARS) || seg.id,
      sub: wholeTitle(groups[0].onscreen[0] || groups[0].visual || "Key concept", 32),
      x: -200 + (segIdx % 3) * 260,
      y: -100 + Math.floor(segIdx / 3) * 180,
      w: 230,
      h: 68,
    });

    const split = groups.length > 1;
    groups.forEach((group, gi) => {
      const shotId = split ? `${seg.id}-${gi + 1}` : seg.id;
      const isVeryFirstShot = shots.length === 0;
      const move: GeneratedShot["move"] = isVeryFirstShot ? "cut" : gi % 2 === 0 ? "pan" : "zoom-out";

      const blocks = buildBlocksForPrimitive("TextReveal", group, seg.title || shotId);

      // A [VISUAL] beat is a direction to the renderer, not copy for the viewer. It travels
      // on the shot's visualDirection field instead.
      shots.push({
        id: shotId,
        dur: estimateShotDuration(group.narration),
        look: seg.id,
        move,
        stage: gi === 0 ? (segIdx % 2 === 1 ? "none" : "frame") : "anchor",
        zoom: 1,
        drift: true,
        visualDirection: group.visual || undefined,
        scriptText: group.narration || undefined,
        blocks: blocks.slice(0, 12),
      });
    });
  });

  if (targetDurationSec && targetDurationSec > 0 && shots.length > 0) {
    const rawTotal = shots.reduce((sum, s) => sum + s.dur, 0);
    const scale = targetDurationSec / rawTotal;
    shots.forEach((s) => {
      s.dur = Number((s.dur * scale).toFixed(2));
    });
    const newTotal = shots.reduce((sum, s) => sum + s.dur, 0);
    const diff = Number((targetDurationSec - newTotal).toFixed(2));
    if (Math.abs(diff) >= 0.01) {
      shots[shots.length - 1].dur = Number((shots[shots.length - 1].dur + diff).toFixed(2));
    }
  }

  const edges: CanvasEdge[] = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    edges.push({ from: nodes[i].id, to: nodes[i + 1].id, dashed: false });
  }

  const spokenBlocks = extractSpokenBlocks(raw);
  const spokenText = spokenBlocks.join("\n\n");
  const wordCount = spokenText.split(/\s+/).filter(Boolean).length;
  const durationSec = targetDurationSec && targetDurationSec > 0 ? targetDurationSec : Math.round((wordCount / SPOKEN_WORDS_PER_MINUTE) * 60);

  return { shots, nodes, edges, spokenText, wordCount, durationSec };
}
