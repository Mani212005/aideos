/**
 * File Description: Comprehensive Semantic Validator for Video Edit Programs (Phase 2).
 * Validates EditOp programs against the closed Zod schema, semantic timeline bounds,
 * referenced entity integrity, and a dry-run simulation against validateLayeredFilm.
 * Enforces the "add the rule to the validator, not just the prompt" principle.
 * Inputs and outputs: EditProgram and LayeredFilm -> semantic validation result and diagnostics.
 * Used by: backend/mcp/editTools.ts.
 */

import { DEFAULT_FPS } from "../../src/dl/defaults";

import type { EditContext, EditContextClipSummary, FilmBackgroundSource } from "../editContext/buildEditContext";
import {
  audioPayloadSchema,
  imagePayloadSchema,
  subtitlePayloadSchema,
  textPayloadSchema,
  videoPayloadSchema,
  type LayeredFilm,
  type Layer,
  type Clip,
} from "../../src/dl/layeredSchema";
import { findRealSoundEffect } from "../../src/dl/audio/foleyLibrary";
import { shotSchema } from "../../src/dl/schema";
import { isDerivedSubtitleId, isSoundtrackClipId } from "../../src/dl/convertFilm";
import { editProgramSchema, type EditOp } from "./schema";
import { errorMessage } from "../fsErrors";
import { applyEditProgram } from "./interpreter";
import { DEFAULT_PROJECT_ACCENT } from "../../src/projectTheme";

export interface EditProgramValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  program?: EditOp[];
}

/** Source and text a stand-in clip carries: the context summarises clips without their payloads. */
const STAND_IN_SRC = "media/source.mp4";
const STAND_IN_TEXT = "stand-in";

/**
 * Rebuilds one context clip as a clip of its own kind, with a stand-in payload that kind's schema accepts,
 * so the dry run checks the timeline the program edits rather than failing on the missing payload.
 */
function standInClip(c: EditContextClipSummary): Clip {
  const base = { id: c.id, layerId: c.layerId, position: c.position, start: c.start, end: c.end, linkedClipId: c.linkedClipId ?? null, opacity: 1, volume: 1 };
  switch (c.kind) {
    case "animation": {
      const shotId = c.captionShot?.id ?? c.id;
      const shot = shotSchema.parse({ id: shotId, dur: Math.max(0.5, c.end - c.start), look: ["n1"], stage: "none" });
      return { ...base, kind: "animation", payload: { ...shot, shotId, captionPlacement: c.captionShot?.captionPlacement } };
    }
    case "video":
      return { ...base, kind: "video", payload: videoPayloadSchema.parse({ src: STAND_IN_SRC }) };
    case "audio":
      return {
        ...base,
        kind: "audio",
        payload: audioPayloadSchema.parse({
          src: STAND_IN_SRC,
          ...(c.id.startsWith("clip-soundtrack-sfx-") ? { channel: "sfx" as const } : {}),
          speed: c.speed,
        }),
      };
    case "image":
      return { ...base, kind: "image", payload: imagePayloadSchema.parse({ src: STAND_IN_SRC }) };
    case "text":
      return { ...base, kind: "text", payload: textPayloadSchema.parse({ text: STAND_IN_TEXT }) };
    case "subtitle":
      return { ...base, kind: "subtitle", payload: subtitlePayloadSchema.parse({ text: STAND_IN_TEXT }) };
    default:
      throw new Error(`clip "${c.id}" has unknown kind "${c.kind}"`);
  }
}

/**
 * Constructs a minimal LayeredFilm from an EditContext to enable dry-run simulation.
 */
function createLayeredFilmFromContext(context: EditContext): LayeredFilm {
  const layers: Layer[] = context.lanes.map((l) => ({
    id: l.id,
    label: l.label,
    number: l.number,
    hidden: l.hidden,
    muted: l.muted,
    locked: l.locked,
    height: 48,
  }));

  const clips: Clip[] = context.clips.map(standInClip);

  return {
    id: "context-film",
    title: "Context Film",
    fps: (context.meta.fps as 24 | 30 | 60) || DEFAULT_FPS,
    accent: context.meta.accent || DEFAULT_PROJECT_ACCENT,
    theme: context.meta.theme,
    captionPlacement: context.meta.captionPlacement,
    canvas: { nodes: [{ id: "n1", label: "Scene", x: 0, y: 0, w: 190, h: 62 }], edges: [] },
    chapters: [],
    layers,
    clips,
  };
}

/** Plain explanation when film.theme does not control this film's background and what to edit instead. */
const SET_THEME_REFUSAL: Record<FilmBackgroundSource, string> = {
  drawn:
    "this film's background comes from its own drawings, not film.theme. Edit the background drawing in visuals/*.svg or design/design.json with aideos_write_file and run aideos_design_build instead (or use set_accent for the accent colour).",
  cinema:
    "this Cinema film's background comes from its manifest, not film.theme. Edit palette or shots[].ground in cinema/manifest.json (or reel/cinema/manifest.json) with aideos_write_file instead.",
  footage:
    "this film's background comes from its footage clips, not film.theme. Replace or edit the footage clips instead (or use set_accent for the accent colour).",
};

/**
 * Validates an edit program array against schema, semantic rules, and dry-run simulation.
 */
export function validateEditProgram(
  input: unknown,
  context: EditContext,
): EditProgramValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  // 1. Zod schema validation (Closed union rejects unknown ops)
  const parseResult = editProgramSchema.safeParse(input);
  if (!parseResult.success) {
    for (const issue of parseResult.error.issues) {
      const pathStr = issue.path.join(".");
      errors.push(`Schema violation at ${pathStr || "root"}: ${issue.message}`);
    }
    return { valid: false, errors, warnings };
  }

  const ops = parseResult.data;
  if (ops.length === 0) {
    errors.push("Edit program is empty: at least one edit operation is required");
    return { valid: false, errors, warnings };
  }

  const knownClipIds = new Set(context.clips.map((c) => c.id));
  const knownLaneIds = new Set(context.lanes.map((l) => l.id));
  const filmDuration =
    context.meta.durationSec ||
    context.clips.reduce((max, c) => Math.max(max, c.position + (c.end - c.start)), 0) ||
    3600;

  // 2. Semantic parameter checks
  for (let idx = 0; idx < ops.length; idx++) {
    const op = ops[idx];
    const opPrefix = `Op #${idx + 1} (${op.op}):`;

    switch (op.op) {
      case "add_text_overlay": {
        if (op.startSec >= op.endSec) {
          errors.push(`${opPrefix} startSec (${op.startSec}) must be strictly less than endSec (${op.endSec})`);
        }
        if (op.endSec > filmDuration + 10) {
          warnings.push(`${opPrefix} endSec (${op.endSec}) extends past film duration (${filmDuration.toFixed(1)}s)`);
        }
        if (!op.text || op.text.trim().length === 0) {
          errors.push(`${opPrefix} text content cannot be empty`);
        }
        break;
      }

      case "add_lower_third": {
        if (op.startSec >= op.endSec) {
          errors.push(`${opPrefix} startSec (${op.startSec}) must be strictly less than endSec (${op.endSec})`);
        }
        if (op.endSec > filmDuration + 10) {
          warnings.push(`${opPrefix} endSec (${op.endSec}) extends past film duration (${filmDuration.toFixed(1)}s)`);
        }
        if (!op.title || op.title.trim().length === 0) {
          errors.push(`${opPrefix} title content cannot be empty`);
        }
        break;
      }

      case "add_caption_track": {
        if (op.fromSec !== undefined && op.toSec !== undefined && op.fromSec >= op.toSec) {
          errors.push(`${opPrefix} fromSec (${op.fromSec}) must be strictly less than toSec (${op.toSec})`);
        }
        break;
      }

      case "remove_fillers": {
        if (op.scope && typeof op.scope === "object" && !Array.isArray(op.scope)) {
          if (op.scope.fromSec >= op.scope.toSec) {
            errors.push(`${opPrefix} scope fromSec (${op.scope.fromSec}) must be strictly less than toSec (${op.scope.toSec})`);
          }
        }
        break;
      }

      case "remove_dead_air": {
        if (op.range && op.range.fromSec >= op.range.toSec) {
          errors.push(`${opPrefix} range fromSec (${op.range.fromSec}) must be strictly less than toSec (${op.range.toSec})`);
        }
        if (op.minSilenceSec !== undefined && op.targetGapSec !== undefined && op.minSilenceSec <= op.targetGapSec) {
          warnings.push(`${opPrefix} minSilenceSec (${op.minSilenceSec}) should be greater than targetGapSec (${op.targetGapSec})`);
        }
        break;
      }

      case "trim_range": {
        if (op.fromSec >= op.toSec) {
          errors.push(`${opPrefix} fromSec (${op.fromSec}) must be strictly less than toSec (${op.toSec})`);
        }
        break;
      }

      case "hold_picture":
      case "split_at": {
        if (op.atSec < 0 || op.atSec > filmDuration + 5) {
          errors.push(`${opPrefix} atSec (${op.atSec}) is out of timeline bounds [0, ${filmDuration.toFixed(1)}]`);
        }
        if (op.op === "split_at" && op.clipId && !knownClipIds.has(op.clipId)) {
          errors.push(`${opPrefix} referenced clipId "${op.clipId}" does not exist in timeline context`);
        }
        break;
      }

      case "move_clip": {
        if (!knownClipIds.has(op.clipId)) {
          errors.push(`${opPrefix} referenced clipId "${op.clipId}" does not exist in timeline context`);
        }
        break;
      }

      case "add_sfx": {
        if (!findRealSoundEffect(op.item)) {
          errors.push(
            `${opPrefix} sound effect "${op.item}" is not a real recorded foley effect with a clear no-credit licence; choose one from aideos_edit_context.soundEffects`,
          );
        }
        if (op.atSec < 0 || op.atSec > filmDuration + 5) {
          errors.push(`${opPrefix} atSec (${op.atSec}) is out of timeline bounds [0, ${(filmDuration + 5).toFixed(1)}]`);
        }
        break;
      }

      case "remove_sfx": {
        if (!op.clipId.startsWith("clip-soundtrack-sfx-")) {
          errors.push(`${opPrefix} only soundtrack sound effect clips (clip-soundtrack-sfx-*) can be removed with remove_sfx`);
        } else if (!knownClipIds.has(op.clipId)) {
          errors.push(`${opPrefix} referenced clipId "${op.clipId}" does not exist in timeline context`);
        }
        break;
      }

      case "remove_clip": {
        if (isDerivedSubtitleId(op.clipId)) {
          errors.push(`${opPrefix} derived subtitle clip "${op.clipId}" follows the spoken words; use hide_lane to hide subtitles or add_caption_track to resync them`);
        } else if (op.clipId.startsWith("clip-soundtrack-sfx-")) {
          errors.push(`${opPrefix} use remove_sfx to remove sound effect clip "${op.clipId}"`);
        } else if (op.clipId === "clip-voiceover-spine" || op.clipId === "clip-music-main" || /^clip-sfx-\d+$/.test(op.clipId) || isSoundtrackClipId(op.clipId)) {
          errors.push(`${opPrefix} summary audio clip "${op.clipId}" cannot be deleted with remove_clip; use mute_lane or set_volume, or edit the soundtrack in design/design.json`);
        } else if (!knownClipIds.has(op.clipId)) {
          errors.push(`${opPrefix} referenced clipId "${op.clipId}" does not exist in timeline context`);
        }
        break;
      }

      case "set_clip_speed": {
        if (op.clipId !== "base" && !knownClipIds.has(op.clipId)) {
          errors.push(`${opPrefix} referenced clipId "${op.clipId}" does not exist in timeline context`);
        }
        break;
      }

      case "set_volume": {
        if (op.clipId && !knownClipIds.has(op.clipId)) {
          errors.push(`${opPrefix} referenced clipId "${op.clipId}" does not exist in timeline context`);
        }
        if (op.laneId && !knownLaneIds.has(op.laneId)) {
          errors.push(`${opPrefix} referenced laneId "${op.laneId}" does not exist in timeline context`);
        }
        break;
      }

      case "mute_lane":
      case "hide_lane": {
        if (!knownLaneIds.has(op.laneId)) {
          errors.push(`${opPrefix} referenced laneId "${op.laneId}" does not exist in timeline context`);
        }
        break;
      }

      case "set_caption_placement": {
        const shots = context.clips.flatMap((clip) => clip.captionShot ? [{ id: clip.captionShot.id, captionPlacement: clip.captionShot.captionPlacement }] : []);
        const scope = op.scope;
        const target = scope.kind === "shot" ? shots.find((shot) => shot.id === scope.shotId) : undefined;
        if (op.scope.kind === "shot" && !target) errors.push(`${opPrefix} unknown shot ${op.scope.shotId}`);
        const entry = target?.captionPlacement?.[op.format] ?? context.meta.captionPlacement?.[op.format];
        if (entry?.locked) errors.push(`${opPrefix} caption placement is locked; unlock it in the studio first`);
        break;
      }
      case "set_theme": {
        if (context.meta.backgroundSource) {
          errors.push(`${opPrefix} ${SET_THEME_REFUSAL[context.meta.backgroundSource]}`);
        }
        break;
      }

      case "reorder_segments": {
        for (const cid of op.order) {
          if (!knownClipIds.has(cid)) {
            errors.push(`${opPrefix} referenced clipId "${cid}" in order list does not exist in timeline context`);
          }
        }
        break;
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }

  // 3. Dry-run simulation gate: refuse only problems introduced by this edit, never pre-existing ones.
  try {
    const workingFilm = createLayeredFilmFromContext(context);
    const result = applyEditProgram(workingFilm, ops, context);
    for (const rej of result.rejected) {
      errors.push(`Simulation failed for ${rej.op.op}: ${rej.reason}`);
    }
  } catch (err: unknown) {
    const dryRunError = errorMessage(err);
    errors.push(`Dry-run simulation failed: ${dryRunError}`);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    program: errors.length === 0 ? ops : undefined,
  };
}
