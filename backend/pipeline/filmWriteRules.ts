/**
 * File Description: Shared write-time film validation rules that refuse only problems a save introduces (comparing against the film on disk per offending item), so older saved films always open, stay savable when another shot is edited, and report any pre-existing export problems at export time.
 * Inputs and outputs: candidate Film and optional previous Film on disk -> plain-language refusal messages for newly introduced problems only.
 * Used by: backend/pipeline/filmStore.ts (writeChecked).
 */

import { filmSchema, type Film } from "../../src/dl/schema";
import { RASTER_ANIMATABLE_PROPERTIES } from "../../src/dl/scene/animationProperties";
import { SCENE_TRACK_IDS } from "../../src/dl/scene/schema";
import { unresolvedShotEndCues } from "../cinema/cues";
import { parseCinemaManifest } from "../cinema/schema";
import { filmUnsupportedTextReasons } from "../renderIr/fontCoverage";

/** One keyed write-time problem on a film; matching keys against the previous film on disk lets untouched legacy problems stay savable. */
interface FilmWriteProblem {
  key: string;
  message: string;
}

/**
 * Returns plain messages for problems in `next` that were not already present in `previous`
 * (using multiset counts per key so adding a second copy of an existing problem is still refused).
 */
function diffWriteProblems(next: readonly FilmWriteProblem[], previous: readonly FilmWriteProblem[] | null): string[] {
  if (next.length === 0) return [];
  if (!previous) return [...new Set(next.map((p) => p.message))];
  const existing = new Map<string, number>();
  for (const p of previous) existing.set(p.key, (existing.get(p.key) ?? 0) + 1);
  const introduced: string[] = [];
  for (const p of next) {
    const left = existing.get(p.key) ?? 0;
    if (left > 0) existing.set(p.key, left - 1);
    else introduced.push(p.message);
  }
  return [...new Set(introduced)];
}

// Records a required blank-text problem if `value` contains only white space.
function checkRequiredText(out: FilmWriteProblem[], shotId: string, blockKind: string, field: string, value: string): void {
  if (value.trim().length > 0) return;
  out.push({
    key: `block-blank:${shotId}:${blockKind}:${field}:${JSON.stringify(value)}`,
    message: `shot "${shotId}": ${blockKind} ${field} cannot be blank`,
  });
}

// Records an optional whitespace-only problem when `value` is non-empty white space.
function checkOptionalText(out: FilmWriteProblem[], shotId: string, blockKind: string, field: string, value: string | undefined): void {
  if (value === undefined || value === "" || value.trim().length > 0) return;
  out.push({
    key: `block-space:${shotId}:${blockKind}:${field}:${JSON.stringify(value)}`,
    message: `shot "${shotId}": ${blockKind} ${field} cannot be only white space`,
  });
}

// Collects every block-level input problem across all shots.
function collectBlockProblems(film: Film, out: FilmWriteProblem[]): void {
  for (const shot of film.shots) {
    for (const block of shot.blocks) {
      switch (block.c) {
        case "Kicker":
        case "IconLabel":
        case "Body":
        case "TextReveal":
        case "Math":
          checkRequiredText(out, shot.id, block.c, "text", block.text);
          break;
        case "StatCounter":
          checkRequiredText(out, shot.id, block.c, "label", block.label);
          break;
        case "ProgressBar":
          checkOptionalText(out, shot.id, block.c, "label", block.label);
          break;
        case "Card":
          checkRequiredText(out, shot.id, block.c, "title", block.title);
          checkOptionalText(out, shot.id, block.c, "body", block.body);
          checkOptionalText(out, shot.id, block.c, "tag", block.tag);
          break;
        case "CodeBlock":
          checkRequiredText(out, shot.id, block.c, "code", block.code);
          checkOptionalText(out, shot.id, block.c, "language", block.language);
          checkOptionalText(out, shot.id, block.c, "caption", block.caption);
          break;
        case "Distribution":
          block.items.forEach((item, i) => checkRequiredText(out, shot.id, block.c, `items[${i}].label`, item.label));
          break;
        case "TokenStrip":
        case "AttentionArcs":
          block.tokens.forEach((tok, i) => checkRequiredText(out, shot.id, block.c, `tokens[${i}]`, tok));
          break;
        case "ScaleBar":
          block.ticks.forEach((tick, i) => checkRequiredText(out, shot.id, block.c, `ticks[${i}]`, tick));
          break;
        case "MatrixGrid": {
          const cols = block.values[0]?.length ?? 0;
          if (!block.values.every((row) => row.length === cols)) {
            out.push({
              key: `matrix-ragged:${shot.id}:${block.values.map((r) => r.length).join(",")}`,
              message: `shot "${shot.id}": every row in MatrixGrid must have the same number of columns`,
            });
          }
          break;
        }
        case "AnalogyInset":
          checkRequiredText(out, shot.id, block.c, "caption", block.caption);
          if (!block.src) {
            out.push({
              key: `analogy-no-src:${shot.id}:${JSON.stringify(block.caption)}`,
              message: `shot "${shot.id}": AnalogyInset requires a video clip src (.mp4, .webm, .mov); for a still picture use imagery/exhibit`,
            });
          }
          break;
        default:
          break;
      }
    }
  }
}

// Collects title glyphTrack keyframe problems (missing ease before last, ease on last, unordered frames, out of title time).
function collectTitleProblems(film: Film, out: FilmWriteProblem[]): void {
  for (const title of film.effects?.titles ?? []) {
    const titleKey = `${JSON.stringify(title.text)}:${title.fromFrame}:${title.toFrame}`;
    for (const track of title.glyphTracks) {
      const keys = track.keyframes;
      keys.forEach((kf, i) => {
        const base = `title:${titleKey}:${track.glyph}:${track.property}:${kf.frame}`;
        if (i > 0 && kf.frame <= keys[i - 1].frame) {
          out.push({
            key: `${base}:order:${keys[i - 1].frame}`,
            message: `title "${title.text}": keyframe frames must strictly increase`,
          });
        }
        if (kf.frame < title.fromFrame || kf.frame > title.toFrame) {
          out.push({
            key: `${base}:range`,
            message: `title "${title.text}": keyframe frame ${kf.frame} must lie inside the title's time [${title.fromFrame}, ${title.toFrame}]`,
          });
        }
        if (i < keys.length - 1 && kf.ease === undefined) {
          out.push({
            key: `${base}:ease-missing`,
            message: `title "${title.text}": every keyframe except the last must set an ease`,
          });
        }
        if (i === keys.length - 1 && kf.ease !== undefined) {
          out.push({
            key: `${base}:ease-last:${kf.ease}`,
            message: `title "${title.text}": the last keyframe must not set an ease`,
          });
        }
      });
    }
  }
}

// Collects scene trackId and raster picture animation clip problems.
function collectSceneProblems(film: Film, out: FilmWriteProblem[]): void {
  const scene = film.scene;
  if (!scene) return;
  const assets = [scene.background, ...scene.props].filter(Boolean);
  for (const asset of assets) {
    for (const track of asset.tracks ?? []) {
      if (!(SCENE_TRACK_IDS as readonly string[]).includes(track.trackId)) {
        out.push({
          key: `scene-track:${asset.assetId}:${track.trackId}`,
          message: `asset "${asset.assetId}": trackId "${track.trackId}" is not drawn; trackId must be one of ${SCENE_TRACK_IDS.join(", ")}`,
        });
        continue;
      }
      if (track.trackId === "scale" || track.trackId === "opacity") {
        track.keyframes.forEach((kf, i) => {
          if (track.trackId === "scale" && (!Number.isFinite(kf.value) || kf.value <= 0)) {
            out.push({
              key: `scene-track:${asset.assetId}:scale:${i}:${kf.frame}:${kf.value}`,
              message: `asset "${asset.assetId}": scale track keyframe ${i} value ${kf.value} must be > 0`,
            });
          } else if (track.trackId === "opacity" && (!Number.isFinite(kf.value) || kf.value < 0 || kf.value > 1)) {
            out.push({
              key: `scene-track:${asset.assetId}:opacity:${i}:${kf.frame}:${kf.value}`,
              message: `asset "${asset.assetId}": opacity track keyframe ${i} value ${kf.value} must be between 0 and 1`,
            });
          }
        });
      }
    }
    if (asset.raster && asset.animation) {
      for (const clip of asset.animation.clips) {
        if (!(RASTER_ANIMATABLE_PROPERTIES as readonly string[]).includes(clip.property)) {
          out.push({
            key: `raster-clip:${asset.assetId}:${clip.clipId}:${clip.property}`,
            message: `asset "${asset.assetId}" clip "${clip.clipId}": a picture's ${clip.property} cannot be animated; move, scale, rotate or fade it`,
          });
        }
      }
    }
  }
}

// Collects unresolved Cinema shot endCue problems on embedded manifests.
function collectCinemaProblems(film: Film, out: FilmWriteProblem[]): void {
  for (const slot of ["manifest", "reelManifest"] as const) {
    const raw = film.cinema?.[slot];
    if (!raw) continue;
    try {
      const parsed = parseCinemaManifest(raw, { onNotice: () => {} });
      for (const p of unresolvedShotEndCues(parsed)) {
        out.push({ key: `${slot}:${p.key}`, message: p.message });
      }
    } catch {
      // Malformed Cinema manifests are checked by Cinema's own parser on write/load.
    }
  }
}

// Collects unsupported-character refusals across authored drawn text (transcript captions stay export-only).
function collectTextCoverageProblems(film: Film, out: FilmWriteProblem[]): void {
  for (const message of filmUnsupportedTextReasons(film, { includeTranscript: false, drawnOnly: false })) {
    out.push({ key: `unsupported-text:${message}`, message });
  }
}

/** Collects every write-time film input problem (keyed per offending item). */
function filmWriteProblems(film: Film): FilmWriteProblem[] {
  const out: FilmWriteProblem[] = [];
  collectTextCoverageProblems(film, out);
  collectBlockProblems(film, out);
  collectTitleProblems(film, out);
  collectSceneProblems(film, out);
  collectCinemaProblems(film, out);
  return out;
}

/** Returns plain refusal messages for problems that `next` introduces relative to `previous` (all problems when `previous` is null or does not parse as a film). */
export function newFilmWriteProblems(next: Film, previous: Film | null): string[] {
  const nextProblems = filmWriteProblems(next);
  if (nextProblems.length === 0) return [];
  if (!previous) return diffWriteProblems(nextProblems, null);
  const parsed = filmSchema.safeParse(previous);
  return diffWriteProblems(nextProblems, parsed.success ? filmWriteProblems(parsed.data) : null);
}
