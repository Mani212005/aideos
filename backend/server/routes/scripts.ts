/**
 * File Description: The Studio's script routes: the narration change list with the recorded and heard lines, reading and saving script.md, building scenes from a screenplay, and the edit provenance log.
 * Inputs and outputs: Incoming HTTP requests -> JSON replies, or false when the request is not one of these (an /api/scripts/ request that is neither GET nor POST goes on to the next handler).
 * Used by: backend/server/studioServer.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { traceBus } from "../../agentBridge/index";
import { resolveVoiceCloneSettings } from "../../aideosConfig";
import { readEditProvenanceLog } from "../../editPlanner/provenanceLog";
import { hasShortScriptFile, readNarrationLog, readScriptText, readShortScriptText, syncNarrationLog, writeScriptWithLog, writeShortScriptWithLog } from "../../narrationLog";
import { buildShortScenesFromScript, ShortDesignedError } from "../../audio/voiceBooth/attachTake";
import { shortLines } from "../../audio/voiceBooth/filmLines";
import { readFilm } from "../../pipeline/filmStore";
import { isDeletedFilm } from "../../pipeline/filmTrash";
import { undoShortSnapshot } from "../../reelCut/shortUndo";
import { hasOwnShortFilm, readReelFilm } from "../../reelCut/store";
import { heardLines } from "../../pipeline/recordedNarration";
import { plainTextToTaggedScript, screenplayFromFilmShots } from "../../scriptIntake";
import { buildFilmPartsFromScript } from "../../scriptToFilm";
import { narrationLines } from "../../storyScript";
import { SAFE_ID as FILM_ID } from "../../studioRequest";
import { scriptMark } from "../../team/scriptStop";
import { isVcdStudioVoice, probeVcdService, vcdStudioVoiceLanguage, vcdVoiceCacheKey } from "../../vcdClient";
import { getVideosDir } from "../../videoPackageLoader";
import { recordedStatus } from "../../voiceLines";
import { requestedVoiceKey } from "../../voiceSynthesis";
import { readBody, sendFilmReadError, sendJson } from "../http";
import { DEFAULT_VOICE_KEY, detectProjectVoice, filmNarrationRate, studioLineCacheKey } from "../studioVoice";

/** The body of POST /api/parse-script-scenes as the studio sends it; the checks in the route are its only validation. */
interface ParseScriptScenesBody {
  script?: string;
  targetDurationSec?: number;
  projectId?: string;
  format?: "long" | "reel";
  confirmRebuild?: boolean;
}

/** Answers one narration, script, scene parsing or edit log request and returns true, or returns false when the request is for another handler. */
export function handleScriptsRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // The folder is read on each request, after the Studio has loaded .env.
  const videosDir = getVideosDir();

  // Handle /api/narration/:id (the narration change list, and which lines already have a recording)
  if (url.startsWith('/api/narration/') && req.method === 'GET') {
    void (async () => {
      const parsedUrl = new URL(req.url ?? '', 'http://localhost');
      const narrationId = parsedUrl.pathname.slice('/api/narration/'.length);
      if (!narrationId || !FILM_ID.test(narrationId)) {
        sendJson(res, 400, { error: `Invalid project ID: "${narrationId}"` });
        return;
      }
      const pkgDir = path.join(videosDir, narrationId);
      if (!fs.existsSync(pkgDir)) {
        sendJson(res, 404, { error: `Project "${narrationId}" not found` });
        return;
      }
      const isReel = parsedUrl.searchParams.get('format') === 'reel';
      const targetDir = isReel ? path.join(pkgDir, 'reel') : pkgDir;
      const projectVoice = detectProjectVoice(targetDir, isReel ? readReelFilm(narrationId) : readFilm(narrationId));
      const requestedVoice = parsedUrl.searchParams.get('voice') || projectVoice || DEFAULT_VOICE_KEY;
      let cacheVoiceKey = requestedVoiceKey(requestedVoice);
      let voiceService: Awaited<ReturnType<typeof probeVcdService>> | null = null;
      if (isVcdStudioVoice(requestedVoice)) {
        const settings = resolveVoiceCloneSettings();
        voiceService = await probeVcdService({ url: settings.url, voiceId: settings.voiceId });
        if (voiceService.voiceId) {
          cacheVoiceKey = vcdVoiceCacheKey(
            voiceService.voiceId,
            vcdStudioVoiceLanguage(requestedVoice, settings.language),
          );
        }
      }
      if (isReel && !fs.existsSync(targetDir)) {
        sendJson(res, 200, {
          ok: true,
          revision: 'empty',
          entries: [],
          lines: [],
          projectVoice,
          voiceService,
        });
        return;
      }
      // Anything that changed script.md since the last look was not made by this studio: it is the agent's.
      syncNarrationLog(targetDir, 'agent');
      const text = readScriptText(targetDir);
      const lines = narrationLines(text);
      const heard = heardLines(targetDir, lines);
      const recorded = recordedStatus(targetDir, lines, studioLineCacheKey([cacheVoiceKey], isVcdStudioVoice(requestedVoice), filmNarrationRate(narrationId)));
      sendJson(res, 200, {
        ok: true,
        revision: createHash('sha1').update(text).digest('hex').slice(0, 12),
        entries: (readNarrationLog(targetDir)?.entries ?? []).slice(-100).reverse(),
        lines: lines.map((line, index) => ({ text: line, recorded: recorded[index], heard: heard[index] })),
        projectVoice,
        voiceService,
      });
    })().catch((err) => sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  // Handle /api/scripts/:id/undo-short (restore the Short's previous manifest and voice snapshot)
  if (url.startsWith('/api/scripts/') && req.method === 'POST') {
    const parsedUndo = new URL(req.url ?? url, 'http://localhost');
    const undoMatch = /^\/api\/scripts\/([^/]+)\/undo-short$/.exec(parsedUndo.pathname);
    if (undoMatch) {
      const undoId = undoMatch[1];
      if (!FILM_ID.test(undoId)) {
        sendJson(res, 400, { error: `Invalid script ID: "${undoId}"` });
        return true;
      }
      const pkgDir = path.join(videosDir, undoId);
      const restored = undoShortSnapshot(pkgDir);
      if (!restored) {
        sendJson(res, 404, { ok: false, error: 'No earlier version of the Short is saved to undo.' });
        return true;
      }
      sendJson(res, 200, { ok: true, reelFilm: restored });
      return true;
    }
  }

  // Handle /api/scripts/:id (Read and Save scripts, self-contained under videos/<id>/ and videos/<id>/reel/)
  if (url.startsWith('/api/scripts/')) {
    const parsedUrl = new URL(req.url ?? url, 'http://localhost');
    const scriptId = parsedUrl.pathname.slice('/api/scripts/'.length);
    if (!scriptId || !FILM_ID.test(scriptId)) {
      sendJson(res, 400, { error: `Invalid script ID: "${scriptId}"` });
      return true;
    }
    const pkgDir = path.join(videosDir, scriptId);
    const queryFormat = parsedUrl.searchParams.get('format') === 'reel' ? 'reel' : 'long';

    if (req.method === 'GET') {
      try {
        if (queryFormat === 'reel') {
          if (hasShortScriptFile(pkgDir)) {
            const script = readShortScriptText(pkgDir);
            sendJson(res, 200, { ok: true, script, mark: scriptMark(script), hasOwnShortScript: true });
            return true;
          }
          const cutLines = shortLines(pkgDir);
          if (cutLines.length > 0) {
            const script = cutLines.map((line) => `[NARRATION]\n${line}`).join('\n\n') + '\n';
            sendJson(res, 200, { ok: true, script, mark: scriptMark(script), hasOwnShortScript: true, derivedFromCut: true });
            return true;
          }
          const reelFilm = readReelFilm(scriptId);
          if (reelFilm && (hasOwnShortFilm(pkgDir, scriptId) || reelFilm.shots.some((s) => s.scriptText?.trim()))) {
            const script = screenplayFromFilmShots(reelFilm.shots);
            sendJson(res, 200, { ok: true, script, mark: scriptMark(script), hasOwnShortScript: Boolean(script.trim()) });
            return true;
          }
          sendJson(res, 200, { ok: true, script: '', mark: scriptMark(''), hasOwnShortScript: false });
          return true;
        }
        const scriptFile = path.join(pkgDir, 'script.md');
        let script: string;
        try {
          script = fs.readFileSync(scriptFile, 'utf8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          // A fresh checkout can have only the film. A corrupt film must never open as an empty draft.
          script = screenplayFromFilmShots(readFilm(scriptId)?.shots ?? []);
        }
        sendJson(res, 200, { ok: true, script, mark: scriptMark(script) });
      } catch (error) {
        sendFilmReadError(res, error);
      }
      return true;
    }

    if (req.method === 'POST') {
      void readBody(req).then((body) => {
        if (isDeletedFilm(scriptId)) {
          sendJson(res, 404, { ok: false, error: `"${scriptId}" was deleted, so its script was not saved. Undo the delete first.` });
          return;
        }
        const { script, format } = (body as { script?: string; format?: "long" | "reel" } | null) || {};
        const targetFormat = format === 'reel' || queryFormat === 'reel' ? 'reel' : 'long';
        // A plain-text story is converted here (no agent); a tagged script is stored exactly as sent.
        const saved = (script || '').trim() ? plainTextToTaggedScript(script || '') : '';
        if (targetFormat === 'reel') {
          writeShortScriptWithLog(pkgDir, saved);
          sendJson(res, 200, { ok: true, mark: scriptMark(saved), file: `videos/${scriptId}/reel/script.md` });
          return;
        }
        writeScriptWithLog(pkgDir, saved);
        sendJson(res, 200, { ok: true, mark: scriptMark(saved), file: `videos/${scriptId}/script.md` });
      }).catch(err => sendJson(res, 500, { error: String(err) }));
      return true;
    }
  }

  // Handle /api/parse-script-scenes (Intelligently construct shots, visual directions & nodes from screenplay)
  if (url === '/api/parse-script-scenes' && req.method === 'POST') {
    void readBody(req).then(async (body) => {
      const { script, targetDurationSec, projectId, format, confirmRebuild } = (body as ParseScriptScenesBody | null) || {};
      if (!projectId || !FILM_ID.test(projectId)) {
        sendJson(res, 400, { error: `Invalid project ID: "${projectId}"` });
        return;
      }
      if (!script || !script.trim()) {
        sendJson(res, 400, { error: 'Script text is required' });
        return;
      }

      // A plain-text story is converted by Aideos itself (deterministic, no agent, no model call); a tagged
      // script comes back unchanged. The agent only ever fills the visual and on-screen slots afterwards.
      const scriptToBuild = plainTextToTaggedScript(script);
      const transformed = scriptToBuild !== script;

      if (format === 'reel') {
        const pkgDir = path.join(videosDir, projectId);
        try {
          const { film: reelFilm, parts, hadBackup } = buildShortScenesFromScript(projectId, scriptToBuild, targetDurationSec, { confirmRebuild });
          writeShortScriptWithLog(pkgDir, scriptToBuild);
          sendJson(res, 200, {
            ok: true,
            ...parts,
            script: transformed ? scriptToBuild : undefined,
            transformed,
            reelFilm,
            hadBackup,
          });
        } catch (err) {
          if (err instanceof ShortDesignedError) {
            sendJson(res, 409, { ok: false, code: err.code, error: err.message });
            return;
          }
          throw err;
        }
        return;
      }

      const { shots, nodes, edges, spokenText, wordCount, durationSec } = buildFilmPartsFromScript(scriptToBuild, targetDurationSec);

      if (shots.length === 0) {
        sendJson(res, 422, {
          ok: false,
          error: 'No video scenes could be created from the provided script text.',
          shots: [],
          nodes: [],
          edges: [],
        });
        return;
      }

      traceBus.recordStep({
        phase: "authoring",
        source: "pipeline",
        filmId: projectId,
        title: "Auto-Build: Scenes & Graph Built",
        description: `Constructed ${shots.length} shots and ${nodes.length} canvas nodes (${durationSec}s total duration)`,
        status: "done",
        details: [
          `Spoken Words: ${wordCount}`,
          `Shots: ${shots.length}`,
          `Canvas Nodes: ${nodes.length}`,
          `Story converted to tagged script: ${transformed ? "yes (deterministic, no agent)" : "no (already tagged)"}`,
        ],
      });

      sendJson(res, 200, {
        ok: true,
        shots,
        nodes,
        edges,
        spokenText,
        wordCount,
        durationSec,
        script: transformed ? scriptToBuild : undefined,
        transformed,
      });
    }).catch(err => sendJson(res, 500, { error: String(err) }));
    return true;
  }

  // Handle /api/edit-log (Provenance log for a film's AI edit history - Phase 4)
  if (url.startsWith('/api/edit-log') && req.method === 'GET') {
    const qs = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const filmId = qs.get('filmId') || '';
    if (!filmId || !FILM_ID.test(filmId)) {
      sendJson(res, 400, { error: 'filmId query param is required and must be a valid film slug' });
      return true;
    }
    const records = readEditProvenanceLog(videosDir, filmId);
    sendJson(res, 200, { filmId, count: records.length, records });
    return true;
  }

  return false;
}
