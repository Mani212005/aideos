/**
 * File Description: The MCP tools that edit a film's timeline as one program of checked steps: read what an edit needs to know (words with times, fillers, pauses, lanes, clips), apply the steps the agent chose in one write, and list earlier edits. The agent plans the steps itself; no other model is asked.
 * Inputs and outputs: a film id and edit steps (EditOp) -> the timeline facts, one guarded film write, and a record in the film's edit log.
 * Used by: backend/mcp/server.ts, backend/mcp/chatTools.ts.
 */

import fs from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { DEFAULT_SFX_VOLUME, isRealSoundEffect, realSoundEffects } from "../../src/dl/audio/foleyLibrary";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm, isDerivedSubtitleId } from "../../src/dl/convertFilm";
import { holdsAnyClip } from "../../src/dl/footageWiring";
import { filmDirection } from "../../src/dl/productionControls";
import type { Film } from "../../src/dl/schema";
import { computeShotStartTimes } from "../../src/dl/shotTiming";
import { fetchAudioItem, getDefaultLibraryPath, loadAudioLibrary, verifyAudioItem } from "../audioLibrary/library";
import { buildEditContext, type FilmBackgroundSource } from "../editContext/buildEditContext";
import { detectFillers } from "../editContext/detectFillers";
import { spokenWords } from "../editContext/spokenWords";
import { detectSilences } from "../editContext/detectSilences";
import { applyEditProgram } from "../editPlanner/interpreter";
import { appendEditProvenanceRecord, readEditProvenanceLog } from "../editPlanner/provenanceLog";
import { editOpSchema } from "../editPlanner/schema";
import { validateEditProgram } from "../editPlanner/validator";
import type { AgentUndoResult } from "../filmWatch/agentWrites";
import { FILM_ID, isHandEdited, StaleFilmError, changeFilm, readStoredFilm, ROOT, undoFilm, VIDEOS_DIR, type StoredFilm } from "../pipeline/filmStore";
import { sha256File } from "../sha256";
import { prepareSoundtrack } from "../soundtrack";
import { assertLayeredAssetsExist, layeredMediaSources } from "../timeline/layerAssetCheck";
import { readTranscriptWords } from "../transcribe";

const slugSchema = z.string().regex(FILM_ID).describe("The package slug under videos/.");

// Wraps a JSON payload in the content shape MCP tool results use.
function jsonResult(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload) }] };
}

/** How many films handed out for planning are remembered; an edit planned on an older one has to read the film again. */
const PLANNED_FILMS_KEPT = 20;
const plannedFilms = new Map<string, StoredFilm>();

// Remembers a film an agent plans on, so its edit is made against exactly what it saw.
function rememberPlanned(slug: string, stored: StoredFilm): void {
  const key = `${slug}@${stored.rev}`;
  plannedFilms.delete(key);
  plannedFilms.set(key, stored);
  if (plannedFilms.size > PLANNED_FILMS_KEPT) plannedFilms.delete(plannedFilms.keys().next().value!);
}

// Identifies films whose background comes from drawings, a Cinema manifest, or footage rather than film.theme.
function filmBackgroundSource(film: Film, slug: string, layered: ReturnType<typeof convertFilmToLayeredFilm>): FilmBackgroundSource | undefined {
  const pkgDir = path.join(VIDEOS_DIR, slug);
  if (
    filmDirection(film) === "cinema" ||
    fs.existsSync(path.join(pkgDir, "cinema/manifest.json")) ||
    fs.existsSync(path.join(pkgDir, "reel/cinema/manifest.json"))
  ) {
    return "cinema";
  }
  if (film.scene) return "drawn";
  if (film.shots.length > 0 && film.shots.every((shot) => holdsAnyClip(shot.blocks))) return "footage";
  if (film.shots.length === 0 && layered.clips.some((clip) => clip.kind === "video")) return "footage";
  return undefined;
}

// Everything an edit is planned on: the film's lanes and clips, its words, and the fillers and pauses in them.
function editContextOf(film: Film, slug: string) {
  const layered = convertFilmToLayeredFilm(film);
  // A corrupt transcript is reported, not silently planned without.
  const { words: recording, warning } = readTranscriptWords(slug);
  const words = spokenWords(layered, recording);
  const clipsEnd = layered.clips.reduce((max, clip) => Math.max(max, clip.position + (clip.end - clip.start)), 0);
  const shotsEnd = film.shots.reduce((sum, shot) => sum + (shot.dur || 3), 0);
  const backgroundSource = filmBackgroundSource(film, slug, layered);
  const context = buildEditContext(layered, words, detectFillers(words), detectSilences(words), {
    fps: film.fps,
    durationSec: clipsEnd || shotsEnd || 30,
    accent: film.accent,
    theme: film.theme,
    ...(backgroundSource ? { backgroundSource } : {}),
  }, recording);
  return { context, warnings: warning ? [warning] : [] };
}

/** How many standalone edit snapshots per film are kept for self-undo outside chat/team runs. */
const MAX_STANDALONE_UNDO = 20;

interface StandaloneUndoEntry {
  beforeText: string;
  beforeHandEdited: boolean;
  afterRev: string;
  summary: string;
}

/** Optional hooks for registerEditTools so chat and team runs share one self-undo tool backed by AgentWrites. */
export interface EditToolsOptions {
  undoStep?: (slug: string) => Promise<AgentUndoResult> | AgentUndoResult;
}

/** Registers the edit tools on a server. */
export function registerEditTools(server: McpServer, options: EditToolsOptions = {}): void {
  const standaloneUndo = new Map<string, StandaloneUndoEntry[]>();

  server.registerTool(
    "aideos_edit_context",
    {
      title: "Read what an edit needs to know",
      description: "The film's timeline for planning edit steps: every spoken word with its time, the filler words and pauses found in the voice, the cuts (shot boundaries), the real recorded foley soundEffects available for add_sfx, the lanes, and the clips with their ids. Word times and clip times are seconds on the timeline. Derived subtitle word clips are left out: they follow the words (any standalone subtitle overlays are listed so they can be removed).",
      inputSchema: { slug: slugSchema },
    },
    async ({ slug }) => {
      const stored = readStoredFilm(slug);
      if (!stored) return jsonResult({ error: `no film found for "${slug}"` });
      rememberPlanned(slug, stored);
      const { context, warnings } = editContextOf(stored.film, slug);
      const seconds = (value: number) => Number(value.toFixed(2));
      const shotStarts = computeShotStartTimes(stored.film.shots);
      const cuts = stored.film.shots.map((shot, index) => ({
        shotId: shot.id,
        atSec: seconds(shotStarts[index] ?? 0),
        kind: index === 0 || shot.move === "cut" || (index > 0 && shot.ch !== stored.film.shots[index - 1].ch)
          ? "chapter-cut"
          : "cut",
      }));
      const soundEffects = realSoundEffects().map((item) => ({
        id: item.id,
        title: item.title,
        group: item.group,
        durationSec: seconds(item.durationSec),
      }));
      const sfxList = stored.film.soundtrack?.sfx ?? [];
      return jsonResult({
        rev: stored.rev,
        captionSize: stored.film.captionSize ?? "usual",
        durationSec: seconds(context.meta.durationSec ?? 0),
        words: (context.transcript ?? []).map((word) => `${seconds(word.start)} ${word.punctuated_word || word.word}`).join(" | "),
        fillers: (context.fillers ?? []).map((filler) => ({ text: filler.text, from: seconds(filler.start), to: seconds(filler.end) })),
        pauses: (context.silences ?? []).map((pause) => ({ from: seconds(pause.start), to: seconds(pause.end) })),
        cuts,
        soundEffects,
        lanes: context.lanes.map((lane) => ({ id: lane.id, name: lane.label, muted: lane.muted, hidden: lane.hidden })),
        clips: context.clips
          .filter((clip) => clip.kind !== "subtitle" || !isDerivedSubtitleId(clip.id))
          .map((clip) => {
            const sfxMatch = /^clip-soundtrack-sfx-(\d+)$/.exec(clip.id);
            const sfxEntry = sfxMatch ? sfxList[Number(sfxMatch[1])] : undefined;
            return {
              id: clip.id,
              kind: clip.kind,
              lane: clip.layerId,
              from: seconds(clip.position),
              to: seconds(clip.position + clip.end - clip.start),
              ...(sfxEntry ? { item: sfxEntry.item, event: sfxEntry.event, volume: sfxEntry.volume ?? 1 } : {}),
            };
          }),
        warnings,
      });
    },
  );

  server.registerTool(
    "aideos_edit_film",
    {
      title: "Edit an Aideos film",
      description:
        "Applies edit steps to a film's timeline in one write, so they are one change and one undo; if one step does not fit, nothing is changed and the answer says why. " +
        "Steps: cut fillers, pauses or a range (video, sound and overlays move together), let a picture stand longer (hold_picture: everything after it starts later, and the voice goes on from its nearest pause), titles and lower thirds over the picture, place real recorded foley sound effects on cuts and hits (add_sfx using ids from aideos_edit_context.soundEffects; real recordings only, quiet under the voice, default volume " + DEFAULT_SFX_VOLUME + "), remove a placed sound effect (remove_sfx), delete a clip you added (remove_clip), sync subtitles to the exact recorded word times in voiceover_words.json (add_caption_track), split, move, reorder, speed, volume, mute or unmute a lane (mute_lane with muted: false), hide or show a lane (hide_lane with hidden: false), caption place and film-wide size (set_caption_size: small, usual, large), the title of the film, accent colour, theme. " +
        "A cut that would fall into a word goes into the nearest pause of the voice, and the answer says so. Call aideos_edit_context first, for the times, the cuts, the ids and the rev this tool needs. If a step goes wrong, take it back with aideos_undo_step instead of asking the owner to press Undo. Text on screen never has long dashes.",
      inputSchema: {
        slug: slugSchema,
        rev: z.string().min(1).describe("The rev aideos_edit_context gave: the film these steps were planned on. An edit the owner saved since then stays."),
        request: z.string().min(1).describe("What was asked for, in the owner's words; kept in the edit log."),
        plan: z.string().min(1).describe("What the steps do, in one or two plain sentences."),
        ops: z.array(editOpSchema).min(1).describe("The steps, applied in order."),
        dryRun: z.boolean().optional().describe("When true, only checks the steps without changing the film. Defaults to false."),
      },
    },
    async ({ slug, rev, request, plan, ops, dryRun = false }) => {
      if (!readStoredFilm(slug)) return jsonResult({ error: `no film found for "${slug}"`, videosDir: path.relative(ROOT, VIDEOS_DIR) });
      const stored = plannedFilms.get(`${slug}@${rev}`);
      if (!stored) return jsonResult({ slug, applied: false, error: "This rev is not one aideos_edit_context gave lately. Call it again and plan the steps on what it returns." });
      const { context, warnings } = editContextOf(stored.film, slug);
      const checked = validateEditProgram(ops, context);
      warnings.push(...checked.warnings);
      if (!checked.valid || !checked.program) return jsonResult({ slug, applied: false, error: "These steps do not fit the film.", problems: checked.errors, warnings });
      const program = checked.program;
      // Records what was asked and done in the film's edit log.
      const log = () => appendEditProvenanceRecord(VIDEOS_DIR, slug, { request, plan, ops: program, attempts: 1, dryRun, source: "mcp", warnings });
      if (dryRun) {
        log();
        return jsonResult({ slug, applied: false, dryRun, plan, ops: program, warnings });
      }

      const addedSfxIds = Array.from(
        new Set(program.flatMap((op) => (op.op === "add_sfx" ? [op.item] : []))),
      );
      if (addedSfxIds.length > 0) {
        const library = loadAudioLibrary();
        for (const itemId of addedSfxIds) {
          const item = library.items.find((candidate) => candidate.id === itemId);
          if (!item || !isRealSoundEffect(item)) {
            return jsonResult({
              slug,
              applied: false,
              error: `Sound effect "${itemId}" is not a real recorded foley effect with a clear no-credit licence.`,
            });
          }
          try {
            await fetchAudioItem(item);
            const verified = verifyAudioItem(item);
            if (verified.status !== "valid") {
              return jsonResult({
                slug,
                applied: false,
                error: verified.message ?? `Sound effect "${itemId}" is not available in the audio cache.`,
              });
            }
          } catch (error) {
            return jsonResult({
              slug,
              applied: false,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }

      const beforeWrite = !options.undoStep ? readStoredFilm(slug) : null;
      const beforeHandEdited = !options.undoStep ? isHandEdited(slug) : false;
      let mergedOthers = false;
      let notes: string[] = [];
      let rejected: ReturnType<typeof applyEditProgram>["rejected"] = [];
      // Makes the planned edit on the film as it is now; the owner may have saved it since the plan was made.
      const applyPlan = (current: Film): Film => {
        const currentLayers = convertFilmToLayeredFilm(current);
        const result = applyEditProgram(currentLayers, program, context);
        rejected = result.rejected;
        if (rejected.length > 0) throw new Error("Failed to apply planned operations");
        notes = result.warnings;
        assertLayeredAssetsExist(result.film, { baseDir: path.join(ROOT, "public"), knownSources: layeredMediaSources(currentLayers) });
        const converted = convertLayeredFilmToFilm(result.film, current);
        if (addedSfxIds.length > 0 && converted.soundtrack) {
          const stamped: Film = {
            ...converted,
            soundtrack: {
              ...converted.soundtrack,
              library: converted.soundtrack.library ?? sha256File(getDefaultLibraryPath()),
            },
          };
          return prepareSoundtrack(stamped);
        }
        return converted;
      };
      let saved: Film;
      try {
        saved = await changeFilm(slug, applyPlan, {
          from: stored,
          owner: false,
          agentEdit: program.some((op) => op.op === "set_caption_placement"),
          planned: true,
          unedited: (current) => convertLayeredFilmToFilm(convertFilmToLayeredFilm(current), current),
          onOthersKept: (parts) => {
            mergedOthers = true;
            warnings.push(`Someone else changed ${parts.join(", ")} while this edit was being planned. That change is kept, and this edit was made on top of it.`);
          },
        });
      } catch (error) {
        return jsonResult({
          slug,
          applied: false,
          error: error instanceof Error ? error.message : String(error),
          ...(error instanceof StaleFilmError ? { code: error.code } : {}),
          ...(rejected.length > 0 ? { rejected } : {}),
        });
      }
      if (!options.undoStep && !mergedOthers && beforeWrite) {
        const afterRev = readStoredFilm(slug)?.rev;
        if (afterRev && afterRev !== beforeWrite.rev) {
          const stack = standaloneUndo.get(slug) ?? [];
          stack.push({ beforeText: beforeWrite.text, beforeHandEdited, afterRev, summary: plan });
          if (stack.length > MAX_STANDALONE_UNDO) stack.shift();
          standaloneUndo.set(slug, stack);
        }
      }
      warnings.push(...notes);
      log();
      return jsonResult({
        slug,
        applied: true,
        dryRun,
        plan,
        ops: program,
        warnings,
        filmSummary: { id: saved.id, title: saved.title, shots: saved.shots.length, accent: saved.accent, durationSec: Number(saved.shots.reduce((sum, shot) => sum + shot.dur, 0).toFixed(2)) },
      });
    },
  );

  server.registerTool(
    "aideos_undo_step",
    {
      title: "Undo your last change",
      description:
        "Takes back the last change you made to this film (in this run or in your previous reply in this chat: an edit step, a drawing write, a design change, or a build). " +
        "Use this whenever the owner asks to undo your last change, or when a step goes wrong. Call it again to step further back. Refuses cleanly if someone else changed the film in between. Never ask the owner to press Undo for your own mistake.",
      inputSchema: { slug: slugSchema },
    },
    async ({ slug }) => {
      if (options.undoStep) {
        const result = await options.undoStep(slug);
        return result.ok
          ? jsonResult({ slug, undone: true, tool: result.tool, summary: result.summary, remaining: result.remaining })
          : { isError: true, ...jsonResult({ slug, undone: false, error: result.error }) };
      }
      const stack = standaloneUndo.get(slug);
      const entry = stack?.[stack.length - 1];
      if (!entry) return { isError: true, ...jsonResult({ slug, undone: false, error: "There is no earlier edit from this session to undo." }) };
      const current = readStoredFilm(slug);
      if (!current) return { isError: true, ...jsonResult({ slug, undone: false, error: `no film found for "${slug}"` }) };
      if (current.rev !== entry.afterRev) {
        return { isError: true, ...jsonResult({ slug, undone: false, error: "Cannot undo that edit because someone else changed the film after it. Call aideos_edit_context again first." }) };
      }
      undoFilm(slug, { text: entry.beforeText, handEdited: entry.beforeHandEdited }, current.rev);
      stack.pop();
      return jsonResult({ slug, undone: true, tool: "aideos_edit_film", summary: entry.summary, remaining: stack.length });
    },
  );

  server.registerTool(
    "aideos_list_edit_log",
    {
      title: "List AI edit provenance log",
      description: "Return the audit trail of a film's agent edits: for each one the request, the plan, the steps, and whether it was only checked or applied.",
      inputSchema: {
        slug: slugSchema,
        limit: z.number().int().min(1).max(200).optional().describe("Maximum number of records to return (newest first). Defaults to 50."),
      },
    },
    async ({ slug, limit }) => {
      const records = readEditProvenanceLog(VIDEOS_DIR, slug).slice(0, limit ?? 50);
      return jsonResult({ slug, returned: records.length, records });
    },
  );
}
