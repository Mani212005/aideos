/**
 * File Description: Pure schema, reversible cut list and Film compiler for turning a dropped raw talking clip into a Wide and Tall Aideos film without modifying the original video.
 * Inputs and outputs: Trim report, transcript words and uploaded asset facts -> RawClipCutlist, output-timed caption words and a schema-valid Film with linked videoClips and voiceover.
 * Used by: backend/rawClip/rawClip.ts, editor/src/components/paper/PaperCutView.tsx, editor/src/components/paper/PaperCutBar.tsx, backend/rawClip/rawClip.test.ts.
 */

import { z } from "zod";
import { filmSchema, type Film } from "../../src/dl/schema";
import { newProjectFilmTheme } from "../../src/projectTheme";

/** Schema version tag written into raw-clip/cutlist.json. */
export const RAW_CLIP_CUTLIST_SCHEMA = "aideos.raw-clip-cutlist/1";

/** One timed word from speech recognition. */
const timedWordSchema = z.object({
  word: z.string().min(1),
  start: z.number().finite().nonnegative(),
  end: z.number().finite().positive(),
});

type RawClipWord = z.infer<typeof timedWordSchema>;

/** One kept span in source and cleaned-output seconds. */
const keptSegmentSchema = z.object({
  start: z.number().finite().nonnegative(),
  end: z.number().finite().positive(),
  outputStart: z.number().finite().nonnegative(),
  outputEnd: z.number().finite().positive(),
  crossfadeSec: z.number().finite().nonnegative(),
});

export type RawClipKeptSegment = z.infer<typeof keptSegmentSchema>;

/** One reversible cut or "Needs your ear" item shown inline on the Paper Page. */
const rawClipCutSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["pause", "retake", "filler"]),
  start: z.number().finite().nonnegative(),
  end: z.number().finite().positive(),
  /** Splice anchor in the cleaned output timeline (seconds) for 3-second audition. */
  outputSec: z.number().finite().nonnegative(),
  text: z.string(),
  keptText: z.string().optional(),
  reason: z.string().min(1),
  /** True when the cut was flagged for human ear rather than auto-removed. */
  flagged: z.boolean(),
  /** Current reversible state: "cut" removes this span from the film, "kept" includes it. */
  status: z.enum(["cut", "kept"]),
});

export type RawClipCut = z.infer<typeof rawClipCutSchema>;

/** Reversible rough-cut state stored at <film>/raw-clip/cutlist.json. */
export const rawClipCutlistSchema = z.object({
  schema: z.literal(RAW_CLIP_CUTLIST_SCHEMA),
  filmId: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  assetId: z.string().min(1),
  assetMasterRel: z.string().min(1),
  originalName: z.string().min(1),
  width: z.number().positive(),
  height: z.number().positive(),
  rawDurationSec: z.number().positive(),
  cleanedDurationSec: z.number().positive(),
  noSpeech: z.boolean(),
  badSound: z.boolean(),
  veryLong: z.boolean(),
  words: z.array(timedWordSchema),
  cuts: z.array(rawClipCutSchema),
  keptSegments: z.array(keptSegmentSchema),
  rawAudioUrl: z.string().min(1),
  masterAudioUrl: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type RawClipCutlist = z.infer<typeof rawClipCutlistSchema>;

/** Minimum gap duration (seconds) treated as a real cut when recomputing kept segments. */
const MIN_CUT_SEC = 0.04;
/** Crossfade applied at each audio splice (25 ms, matching autoTrim.ts). */
const CROSSFADE_SEC = 0.025;

/** Plain short reason label shown on inline paper cut chips. */
export function shortCutReason(cut: Pick<RawClipCut, "kind" | "flagged" | "start" | "end">): string {
  if (cut.flagged) return "Needs your ear";
  if (cut.kind === "retake") return "Repeated start";
  if (cut.kind === "filler") return "Filler";
  const seconds = cut.end - cut.start;
  return `${seconds.toFixed(seconds < 0.1 ? 2 : 1)} s pause`;
}

/** Merges active ("cut") spans and computes contiguous kept segments with output timestamps. */
function computeKeptSegments(
  durationSec: number,
  cuts: ReadonlyArray<Pick<RawClipCut, "start" | "end" | "status">>,
): { keptSegments: RawClipKeptSegment[]; cleanedDurationSec: number } {
  const active = cuts
    .filter((c) => c.status === "cut" && c.end - c.start >= MIN_CUT_SEC)
    .map((c) => ({ start: Math.max(0, c.start), end: Math.min(durationSec, c.end) }))
    .filter((c) => c.end > c.start)
    .sort((a, b) => a.start - b.start);

  const merged: Array<{ start: number; end: number }> = [];
  for (const span of active) {
    const prev = merged[merged.length - 1];
    if (prev && span.start <= prev.end + 0.01) prev.end = Math.max(prev.end, span.end);
    else merged.push({ ...span });
  }

  const kept: RawClipKeptSegment[] = [];
  let cursor = 0;
  let outCursor = 0;
  for (const cut of [...merged, { start: durationSec, end: durationSec }]) {
    const stop = Math.min(durationSec, cut.start);
    const len = stop - cursor;
    if (len > 0.02) {
      const prev = kept[kept.length - 1];
      const fade = prev ? Math.min(CROSSFADE_SEC, len / 2, (prev.end - prev.start) / 2) : 0;
      outCursor = Math.max(0, outCursor - fade);
      kept.push({
        start: Number(cursor.toFixed(4)),
        end: Number(stop.toFixed(4)),
        outputStart: Number(outCursor.toFixed(4)),
        outputEnd: Number((outCursor + len).toFixed(4)),
        crossfadeSec: Number(fade.toFixed(4)),
      });
      outCursor += len;
    }
    cursor = Math.max(cursor, cut.end);
  }
  if (kept.length === 0) {
    kept.push({ start: 0, end: Number(durationSec.toFixed(4)), outputStart: 0, outputEnd: Number(durationSec.toFixed(4)), crossfadeSec: 0 });
    outCursor = durationSec;
  }
  return { keptSegments: kept, cleanedDurationSec: Number(outCursor.toFixed(3)) };
}

/** Maps a source timestamp (seconds) onto the cleaned output timeline (clamped to the nearest splice when inside a cut). */
export function mapSourceSecToOutput(sourceSec: number, keptSegments: readonly RawClipKeptSegment[]): number {
  for (const seg of keptSegments) {
    if (sourceSec <= seg.start) return seg.outputStart;
    if (sourceSec <= seg.end) return Number((seg.outputStart + (sourceSec - seg.start)).toFixed(3));
  }
  const last = keptSegments[keptSegments.length - 1];
  return last ? last.outputEnd : 0;
}

/** Maps raw transcript words through kept segments into output-timed caption words (dropping words inside cut spans). */
export function mapWordsThroughKeptSegments(
  words: readonly RawClipWord[],
  keptSegments: readonly RawClipKeptSegment[],
): RawClipWord[] {
  const out: RawClipWord[] = [];
  for (const w of words) {
    const mid = (w.start + w.end) / 2;
    const seg = keptSegments.find((s) => mid >= s.start - 0.01 && mid <= s.end + 0.01);
    if (!seg) continue;
    const start = Math.max(seg.outputStart, seg.outputStart + (Math.max(seg.start, w.start) - seg.start));
    const end = Math.min(seg.outputEnd, seg.outputStart + (Math.min(seg.end, w.end) - seg.start));
    if (end <= start + 0.005) continue;
    out.push({
      word: w.word,
      start: Number(start.toFixed(3)),
      end: Number(end.toFixed(3)),
    });
  }
  return out;
}

/** Refreshes `outputSec` on every cut after toggling a cut's status. */
export function recomputeCutlistAfterToggle(cutlist: RawClipCutlist, cutId: string, nowIso = new Date().toISOString()): RawClipCutlist {
  const exists = cutlist.cuts.some((c) => c.id === cutId);
  if (!exists) throw new Error(`Cut "${cutId}" was not found.`);
  const nextCuts = cutlist.cuts.map((c) => (c.id === cutId ? { ...c, status: c.status === "cut" ? ("kept" as const) : ("cut" as const) } : c));
  const { keptSegments, cleanedDurationSec } = computeKeptSegments(cutlist.rawDurationSec, nextCuts);
  const updatedCuts = nextCuts.map((c) => ({
    ...c,
    outputSec: mapSourceSecToOutput(c.start, keptSegments),
  }));
  return {
    ...cutlist,
    cleanedDurationSec,
    cuts: updatedCuts,
    keptSegments,
    updatedAt: nowIso,
  };
}

/** Builds kept script text (one sentence per line) from output-timed words. */
export function keptScriptFromWords(words: readonly RawClipWord[]): string {
  if (words.length === 0) return "";
  const lines: string[] = [];
  let cur: string[] = [];
  for (const item of words) {
    cur.push(item.word);
    if (/(?:[!?]|(?<!\.)\.)$/.test(item.word) || cur.length >= 16) {
      lines.push(cur.join(" "));
      cur = [];
    }
  }
  if (cur.length > 0) lines.push(cur.join(" "));
  return lines.join("\n");
}

/**
 * Compiles a RawClipCutlist into a schema-valid Film manifest with linked videoClips,
 * cleaned voiceover, captions (Wide 16:9 and Tall 9:16 ready), and subtle alternating 1.05x jump-cut punch.
 */
export function compileRawClipFilm(cutlist: RawClipCutlist, keptWords: readonly RawClipWord[]): Film {
  const totalSec = cutlist.cleanedDurationSec;
  const videoSrc = `videos/${cutlist.filmId}/${cutlist.assetMasterRel}`;
  const filmTheme = newProjectFilmTheme(undefined, undefined);

  // Build shots covering the exact cleaned duration so CalmTimeline, preview and export stay aligned.
  const shotCount = Math.max(1, Math.min(12, Math.round(totalSec / 6)));
  const baseDur = Number((totalSec / shotCount).toFixed(2));
  const shots = Array.from({ length: shotCount }, (_, idx) => {
    const startSec = idx * baseDur;
    const endSec = idx === shotCount - 1 ? totalSec : (idx + 1) * baseDur;
    const dur = Number((endSec - startSec).toFixed(3));
    const wordsInShot = keptWords.filter((w) => {
      const mid = (w.start + w.end) / 2;
      return mid >= startSec && (idx === shotCount - 1 ? mid <= endSec + 1 : mid < endSec);
    });
    const scriptText = wordsInShot.map((w) => w.word).join(" ").trim() || undefined;
    return {
      id: `shot-${idx + 1}`,
      ch: cutlist.title.slice(0, 28),
      dur,
      look: idx === 0 ? "clip" : "end",
      move: "cut" as const,
      stage: "none" as const,
      drift: false,
      zoom: 1,
      ...(scriptText ? { scriptText } : {}),
      blocks: [],
    };
  });

  // Subtle 1.05x alternating scale crop across speech cuts softens jump cuts while keeping full-bleed cover in Wide and Tall.
  const videoClips = cutlist.keptSegments.map((seg, idx) => ({
    id: `vc-${idx + 1}`,
    src: videoSrc,
    position: seg.outputStart,
    start: seg.start,
    end: seg.end,
    sourceDuration: cutlist.rawDurationSec,
    width: cutlist.width,
    height: cutlist.height,
    fit: "cover" as const,
    ...(idx % 2 === 1 ? { crop: { x: 0.025, y: 0.025, w: 0.95, h: 0.95 } } : {}),
    opacity: 1,
    volume: 1,
    muted: !cutlist.noSpeech,
  }));

  const candidate = {
    schemaVersion: "1.0.0",
    id: cutlist.filmId,
    title: cutlist.title,
    fps: 30,
    production: { tempo: "free", ...(cutlist.noSpeech ? { voice: "off", timeSource: { kind: "shots", seconds: shots.map(s => s.dur) } } : {}) },
    accent: filmTheme.accent,
    theme: filmTheme,
    chapters: [cutlist.title.slice(0, 28)],
    canvas: {
      nodes: [
        { id: "clip", label: cutlist.title.slice(0, 28), x: -200, y: -100, w: 230, h: 70 },
        { id: "end", label: "End", x: 160, y: -100, w: 230, h: 70 },
      ],
      edges: [{ from: "clip", to: "end", dashed: false }],
    },
    shots,
    videoClips,
    ...(cutlist.noSpeech
      ? { captions: "off" as const }
      : {
          captions: "bottom" as const,
          voiceover: {
            src: `videos/${cutlist.filmId}/voiceover.wav`,
            durationSec: cutlist.cleanedDurationSec,
            voice: "own-clip",
          },
        }),
  };

  return filmSchema.parse(candidate);
}
