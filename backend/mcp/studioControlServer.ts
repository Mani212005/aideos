/**
 * File Description: External Studio Control MCP server exposed on POST /api/mcp/studio for Claude Code and other local apps acting for the owner. Offers only safe Studio-control actions (list films, start a film with first-page choices, check progress, read/comment/revise the storyboard, approve when the owner says so, ask for a change, stop work, and export through the export gate). Never offers tools that publish, delete films, or read keys.
 * Inputs and outputs: authenticated MCP tool calls -> calls to the same Studio backend functions the HTTP routes use.
 * Used by: backend/agentRun/mcpRoute.ts, backend/mcp/studioControl.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { GROUND_WISHES, NO_CHANNEL, VOICE_ANSWERS, YOU_DECIDE, type VoiceAnswer } from "../../src/vision";
import type { StoryboardFormat } from "../../src/storyboard/storyboardTypes";
import { listChannelProfiles } from "../channels/store";
import { readFilmApproval, stampOwnerApproval } from "../filmApproval/record";
import { FILM_ID, readActiveFilmId, readFilm, writtenFilmFilePath } from "../pipeline/filmStore";
import { readReelFilm } from "../reelCut/store";
import { isDesigned } from "../scriptToFilm";
import { startStudioExport, studioExportJobs } from "../server/routes/export";
import { createProjectFilm, deriveFilmTitleFromScript, pickUniqueFilmId } from "../server/routes/projects";
import {
  approveStoryboard,
  readStoryboard,
  requestStoryboardRevision,
  setStoryboardComment,
} from "../storyboard/storyboardStore";
import { sendMessage, stopMessage, viewChat } from "../studioChat/chat";
import { MAX_CHAT_TEXT } from "../studioChat/types";
import { shapeTakeOf, tryUseRecordedTake } from "../team/recordedAnswer";
import { scriptStop } from "../team/scriptStop";
import { resolveStoryboardFormat, storyboardStop } from "../team/storyboardStop";
import { teamRunner } from "../team/studioTeam";
import type { TeamRunner } from "../team/teamRunner";
import { JOBS, type Work } from "../team/types";
import { isExamplePackage, listVideoPackages, resolvePackageDir } from "../videoPackageLoader";
import { AIDEOS_VERSION } from "../version";
import { readVision } from "../vision/store";
import { guarded, reply } from "./reply";
import { registerReadStoryboardTool } from "./storyboardTools";

/** Optional dependency overrides for isolated unit and integration tests. */
export interface StudioControlServerDeps {
  team?: () => TeamRunner;
  exportJobs?: () => ReturnType<typeof studioExportJobs>;
  sendChat?: typeof sendMessage;
  stopChat?: typeof stopMessage;
  readChat?: typeof viewChat;
  ownerName?: () => string;
}

const VOICE_IDS = Object.keys(VOICE_ANSWERS) as [VoiceAnswer, ...VoiceAnswer[]];

const CONTROL_INSTRUCTIONS =
  "You are controlling the owner's local AIDeos Studio on this Mac. " +
  "Use aideos_list_films to see existing films, channels and voice choices. " +
  "Use aideos_start_film to create a new film from a script using the first-page choices (channel and voice are required; ask the owner if they have not chosen them). " +
  "Use aideos_film_status to see where a film is right now (team jobs, questions waiting for the owner, script stop, storyboard state, chat, pending approval, or export progress). " +
  "Use aideos_get_storyboard to view the storyboard pictures, aideos_comment_storyboard and aideos_revise_storyboard to request changes on specific pictures. " +
  "Use aideos_approve ONLY after the owner explicitly tells you to approve that storyboard, script, film, or proposal; never approve on your own. " +
  "Use aideos_ask_change to ask the Studio team or chat for a change or to answer a waiting question, and aideos_export_film to run a final export through the export gate.";

function json(data: unknown) {
  return reply(JSON.stringify(data, null, 2));
}

function isReadOnlyExample(slug: string): boolean {
  return !fs.existsSync(writtenFilmFilePath(slug)) && isExamplePackage(slug);
}

function teamWorkOf(team: TeamRunner, slug: string): Work[] {
  // Built-in examples have no writable package folder for team state; real films surface any read error.
  if (isReadOnlyExample(slug)) return [];
  return team.list(slug);
}

function chatOf(readChat: typeof viewChat, slug: string) {
  if (isReadOnlyExample(slug)) return { filmId: slug, answers: null, messages: [], comments: [] };
  return readChat(slug);
}

function hasVoiceoverFile(slug: string): boolean {
  return fs.existsSync(path.join(resolvePackageDir(slug), "voiceover.wav"));
}

function isOpenWork(work: Work): boolean {
  return work.state === "waiting" || work.state === "working" || work.state === "needs_you";
}

function filmStageSummary(
  slug: string,
  workList: readonly Work[],
  sbState: string,
  sbRequired: boolean,
  exportingThis: boolean,
  designed: boolean,
): string {
  if (exportingThis) return "exporting";
  const waiting = workList.find((w) => w.state === "needs_you");
  if (waiting) {
    if (waiting.readyToExport) return "ready_to_export";
    if (waiting.script) return "waiting_for_script_or_voice";
    return "waiting_for_you";
  }
  if (sbRequired && sbState === "review") return "storyboard_review";
  if (sbRequired && (sbState === "drawing" || sbState === "revising")) return "drawing_storyboard";
  if (workList.some((w) => w.state === "working" || w.state === "waiting")) return "working";
  if (designed) return "ready";
  return hasVoiceoverFile(slug) ? "voiced" : "draft";
}

function describeNextAction(input: {
  exportJob?: { status: string; progress: number; format: string; error?: string } | null;
  storyboard: ReturnType<typeof storyboardStop>;
  workList: readonly Work[];
  pendingApproval: boolean;
  scriptStopInfo: ReturnType<typeof scriptStop>;
  chatWorking: boolean;
}): string {
  const { exportJob, storyboard, workList, pendingApproval, scriptStopInfo, chatWorking } = input;
  if (exportJob && !["done", "failed", "cancelled"].includes(exportJob.status)) {
    const pct = Math.round(exportJob.progress * 100);
    return `Exporting ${exportJob.format} video (${exportJob.status}, ${pct}%).`;
  }
  const waiting = workList.find((w) => w.state === "needs_you");
  if (waiting) {
    if (waiting.readyToExport) return "Film is ready. Ask the owner if they want to approve and export it.";
    if (waiting.script) {
      return scriptStopInfo.needs === "nothing"
        ? "Waiting for the owner to approve the script."
        : "Waiting for the owner to record or attach the voice on the Script page.";
    }
    return waiting.question ? `Team is waiting for your answer: ${waiting.question}` : "Team is waiting for your reply.";
  }
  if (storyboard.required && storyboard.needs === "review") {
    return `Storyboard is ready for review (${storyboard.drawnCount} pictures). Call aideos_get_storyboard to view it, comment on pictures, or approve once the owner says so.`;
  }
  if (storyboard.required && (storyboard.state === "drawing" || storyboard.state === "revising")) {
    const total = storyboard.plannedCount ? ` of ${storyboard.plannedCount}` : "";
    return `Drawing storyboard (${storyboard.drawnCount}${total} pictures so far).`;
  }
  if (storyboard.required && storyboard.state === "failed") {
    return `Storyboard drawing failed: ${storyboard.error ?? "unknown error"}.`;
  }
  const active = workList.find((w) => w.state === "working" || w.state === "waiting");
  if (active) {
    return `Team is working (${active.job}: ${active.now ?? active.state}).`;
  }
  if (chatWorking) {
    return "Studio chat agent is working on a change.";
  }
  if (storyboard.required && storyboard.needs === "draw") {
    return "Storyboard has not been drawn yet. Ask the Studio team to start working on this film (aideos_ask_change with useTeam: true) before exporting.";
  }
  if (pendingApproval) {
    return "A film channel, approach and music proposal is waiting for owner approval.";
  }
  return "Idle. Ask the owner what they want to change or whether to export.";
}

function summarizeWork(work: Work) {
  return {
    id: work.id,
    job: work.job,
    state: work.state,
    what: work.what,
    ...(work.now ? { now: work.now } : {}),
    ...(work.question ? { question: work.question } : {}),
    ...(work.choices ? { choices: work.choices } : {}),
    ...(work.result ? { result: work.result } : {}),
    ...(work.readyToExport ? { readyToExport: true } : {}),
    ...(work.script ? { script: work.script } : {}),
    ...(work.makes ? { format: work.makes } : {}),
    seat: work.seat,
  };
}

/** Builds the safe external Studio Control MCP server (no publish, delete, or key-reading tools). */
export function createStudioControlMcpServer(deps: StudioControlServerDeps = {}): McpServer {
  const getTeam = deps.team ?? teamRunner;
  const getExportJobs = deps.exportJobs ?? studioExportJobs;
  const sendChat = deps.sendChat ?? sendMessage;
  const stopChat = deps.stopChat ?? stopMessage;
  const readChat = deps.readChat ?? viewChat;
  const getOwnerName = deps.ownerName ?? (() => userInfo().username);

  const server = new McpServer(
    { name: "aideos-studio", version: AIDEOS_VERSION },
    { instructions: CONTROL_INSTRUCTIONS },
  );

  // 1. List films + available first-page channels and voice options.
  server.registerTool(
    "aideos_list_films",
    {
      title: "List films and first-page choices",
      description:
        "List all films in this Studio with their current stage and progress, plus the available channels and voice choices needed to start a new film.",
      inputSchema: {},
    },
    () =>
      guarded(() => {
        const activeFilmId = readActiveFilmId();
        const currentExport = getExportJobs().current();
        const team = getTeam();
        const films = listVideoPackages().flatMap((slug) => {
          const film = readFilm(slug);
          if (!film) return [];
          const format = resolveStoryboardFormat(slug);
          const sb = storyboardStop(slug, format);
          const workList = teamWorkOf(team, slug);
          const openWork = workList.filter(isOpenWork);
          const hasVoiceover = hasVoiceoverFile(slug);
          const exportingThis = Boolean(
            currentExport &&
              currentExport.filmId === slug &&
              !["done", "failed", "cancelled"].includes(currentExport.status),
          );
          return [
            {
              slug,
              title: film.title,
              shots: film.shots.length,
              durationSec: Number(film.shots.reduce((sum, s) => sum + s.dur, 0).toFixed(2)),
              formats: film.production?.formats ?? ["long", "reel"],
              hasVoiceover,
              isActive: slug === activeFilmId,
              isExample: isReadOnlyExample(slug),
              stage: filmStageSummary(slug, workList, sb.state, sb.required, exportingThis, isDesigned(film)),
              storyboardState: sb.required ? sb.state : "not_required",
              activeWorkCount: openWork.length,
            },
          ];
        });
        const channels = listChannelProfiles().map(({ slug, displayName }) => ({ slug, displayName }));
        return json({
          activeFilmId,
          channels: [...channels, { slug: NO_CHANNEL, displayName: "No channel" }],
          voices: VOICE_ANSWERS,
          films,
        });
      }),
  );

  // 2. Start a film from a script with all first-page choices.
  server.registerTool(
    "aideos_start_film",
    {
      title: "Start a new film from a script",
      description:
        "Create a new film in this Studio using the same choices as the Start page (script, channel, voice, and optional feeling, audience, style, music, shape, extra). By default it also starts the Studio team working on the film right away.",
      inputSchema: {
        script: z.string().trim().min(1).describe("The script or story text."),
        title: z.string().trim().min(1).max(120).optional().describe("Optional film title. Derived from the script when omitted."),
        slug: z.string().regex(FILM_ID).optional().describe("Optional lowercase film id (letters, digits, dashes). Derived from the title when omitted."),
        channel: z.string().trim().min(1).describe(`Channel slug from aideos_list_films, or "${NO_CHANNEL}" for no channel.`),
        voice: z.enum(VOICE_IDS).describe("Whose voice tells it: own-recording, cloned-voice, other-voice, or no-voice."),
        feeling: z.string().trim().optional().describe(`What viewers should feel and do afterwards. Defaults to "${YOU_DECIDE}".`),
        audience: z.string().trim().optional().describe(`Who the film is for. Defaults to "${YOU_DECIDE}".`),
        style: z.string().trim().optional().describe(`Visual style notes. Defaults to "${YOU_DECIDE}".`),
        music: z.string().trim().optional().describe(`Music mood, track, or none. Defaults to "${YOU_DECIDE}".`),
        shape: z.string().trim().optional().describe(`Length and shape, e.g. "60 seconds, wide 16:9" or "45 seconds, tall 9:16". Defaults to "${YOU_DECIDE}".`),
        extra: z.string().trim().optional().describe(`Anything else the film needs. Defaults to "${YOU_DECIDE}".`),
        ground: z.enum(GROUND_WISHES).optional().describe('Set to "plain" only if the owner asked for a plain background.'),
        startTeam: z.boolean().optional().default(true).describe("Start the Studio team working on the film right away (defaults to true)."),
      },
    },
    (input) =>
      guarded(async () => {
        const title = input.title || deriveFilmTitleFromScript(input.script);
        const id = input.slug || pickUniqueFilmId(title);
        const vision = {
          channel: input.channel,
          voice: input.voice,
          feeling: input.feeling || YOU_DECIDE,
          audience: input.audience || YOU_DECIDE,
          style: input.style || YOU_DECIDE,
          music: input.music || YOU_DECIDE,
          shape: input.shape || YOU_DECIDE,
          extra: input.extra || YOU_DECIDE,
          ...(input.ground ? { ground: input.ground } : {}),
        };
        const created = createProjectFilm(
          {
            title,
            id,
            script: input.script,
            autoCompile: true,
            vision,
          },
          "an agent",
        );

        let teamStarted = false;
        let work: ReturnType<typeof summarizeWork> | undefined;
        let teamNotice: string | undefined;
        if (input.startTeam !== false) {
          try {
            const started = await getTeam().start(created.id, "orchestrator", `Make a film from this:\n\n${input.script}`, undefined, {
              useRecording: tryUseRecordedTake,
            });
            teamStarted = true;
            work = summarizeWork(started);
          } catch (error) {
            teamNotice = error instanceof Error ? error.message : String(error);
          }
        }

        return json({
          ok: true,
          filmId: created.id,
          title: created.film.title,
          shots: created.film.shots.length,
          formats: created.film.production?.formats ?? ["long", "reel"],
          teamStarted,
          ...(work ? { work } : {}),
          ...(teamNotice ? { teamNotice } : {}),
        });
      }),
  );

  // 3. See how far a film is.
  server.registerTool(
    "aideos_film_status",
    {
      title: "Check film progress and status",
      description:
        "See how far a film is: team jobs, questions waiting for the owner, script/voice stop, storyboard state and comments, recent chat messages, pending proposal approval, active export job, and the plain-word next action.",
      inputSchema: {
        filmId: z.string().regex(FILM_ID).describe("Film id"),
        format: z.enum(["long", "reel"]).optional().describe("Optional shape (long = wide 16:9, reel = tall 9:16)."),
      },
    },
    ({ filmId, format }) =>
      guarded(() => {
        const film = readFilm(filmId);
        if (!film) return reply(`Film "${filmId}" was not found.`, true);
        const resolvedFormat = resolveStoryboardFormat(filmId, format);
        const sb = storyboardStop(filmId, resolvedFormat);
        const sStop = scriptStop(filmId, resolvedFormat);
        const workList = teamWorkOf(getTeam(), filmId);
        const chat = chatOf(readChat, filmId);
        const recentChat = chat.messages.slice(-6).map((m) => ({
          id: m.id,
          at: m.at,
          text: m.text,
          state: m.state,
          ...(m.answer ? { answer: m.answer } : {}),
          ...(m.error ? { error: m.error } : {}),
        }));
        const chatWorking = chat.messages.some((m) => m.state === "waiting" || m.state === "working");
        const approvalRecord = readFilmApproval(filmId);
        const pendingApproval = approvalRecord && !approvalRecord.approval ? approvalRecord : null;
        const currentExport = getExportJobs().current();
        const exportJob = currentExport && currentExport.filmId === filmId ? currentExport : null;
        const hasVoiceover = hasVoiceoverFile(filmId);

        return json({
          film: {
            id: film.id,
            title: film.title,
            shots: film.shots.length,
            durationSec: Number(film.shots.reduce((sum, s) => sum + s.dur, 0).toFixed(2)),
            formats: film.production?.formats ?? ["long", "reel"],
            hasVoiceover,
            isDesigned: isDesigned(film),
            isActive: readActiveFilmId() === filmId,
          },
          format: resolvedFormat,
          vision: readVision(filmId)?.answers ?? null,
          scriptStop: sStop,
          storyboard: {
            required: sb.required,
            needs: sb.needs,
            state: sb.state,
            round: sb.round,
            drawnCount: sb.drawnCount,
            ...(sb.plannedCount ? { plannedCount: sb.plannedCount } : {}),
            ...(sb.pendingRevisionIds ? { pendingRevisionIds: sb.pendingRevisionIds } : {}),
            ...(sb.error ? { error: sb.error } : {}),
            ...(sb.stale ? { stale: sb.stale } : {}),
            frames: sb.frames.map((f) => ({
              id: f.id,
              order: f.order,
              source: f.source,
              scriptLine: f.scriptLine,
              fromSec: f.fromSec,
              toSec: f.toSec,
              ...(f.comment ? { comment: f.comment } : {}),
            })),
          },
          teamWork: workList.map(summarizeWork),
          recentChat,
          pendingApproval,
          exportJob,
          nextAction: describeNextAction({
            exportJob,
            storyboard: sb,
            workList,
            pendingApproval: Boolean(pendingApproval),
            scriptStopInfo: sStop,
            chatWorking,
          }),
        });
      }),
  );

  // 4. Read a film manifest.
  server.registerTool(
    "aideos_get_film",
    {
      title: "Read a film manifest",
      description: "Read the film manifest (shots, narration lines, chapters and production settings) for a film.",
      inputSchema: {
        filmId: z.string().regex(FILM_ID).describe("Film id"),
        format: z.enum(["long", "reel"]).optional().describe("Use reel to read a separate tall Short manifest when one exists."),
      },
    },
    ({ filmId, format }) =>
      guarded(() => {
        const film = format === "reel" ? (readReelFilm(filmId) ?? readFilm(filmId)) : readFilm(filmId);
        if (!film) return reply(`Film "${filmId}" was not found.`, true);
        return json(film);
      }),
  );

  // 5. Read the storyboard pictures (reuses the read-only viewer tool).
  registerReadStoryboardTool(server);

  // 6. Comment on a storyboard picture (and optionally trigger redraw right away).
  server.registerTool(
    "aideos_comment_storyboard",
    {
      title: "Comment on a storyboard picture",
      description:
        "Save, update, or clear a comment on one storyboard picture. Pass an empty comment to clear it. Set requestRevision to true to ask the Studio team to redraw the commented pictures right away, or call aideos_revise_storyboard after commenting on several pictures.",
      inputSchema: {
        filmId: z.string().regex(FILM_ID).describe("Film id"),
        format: z.enum(["long", "reel"]).optional().describe("Optional shape (long = wide 16:9, reel = tall 9:16)."),
        frameId: z.string().min(1).optional().describe("Storyboard picture id (from aideos_get_storyboard or aideos_film_status)."),
        pictureNumber: z.number().int().min(1).optional().describe("1-based picture number if frameId is omitted."),
        comment: z.string().describe("What should change in this picture. Pass empty string to clear the comment."),
        pin: z
          .object({
            x: z.number().min(0).max(100).describe("Horizontal spot in percent (0 = left, 100 = right)."),
            y: z.number().min(0).max(100).describe("Vertical spot in percent (0 = top, 100 = bottom)."),
          })
          .optional()
          .describe("Optional spot on the picture to point at."),
        requestRevision: z.boolean().optional().default(false).describe("When true, immediately start redrawing all commented pictures."),
      },
    },
    ({ filmId, format, frameId, pictureNumber, comment, pin, requestRevision }) =>
      guarded(async () => {
        const resolvedFormat = resolveStoryboardFormat(filmId, format);
        let targetId = frameId?.trim() ?? "";
        if (!targetId && pictureNumber !== undefined) {
          const doc = readStoryboard(filmId, resolvedFormat);
          const matched = doc?.frames.find((f) => f.order === pictureNumber);
          if (!matched) return reply(`Picture ${pictureNumber} was not found in the ${resolvedFormat} storyboard.`, true);
          targetId = matched.id;
        }
        if (!targetId) {
          return reply("Provide either frameId or pictureNumber.", true);
        }
        setStoryboardComment(filmId, resolvedFormat, targetId, comment, pin ?? null);
        if (requestRevision) {
          const { commented } = requestStoryboardRevision(filmId, resolvedFormat);
          const teamResult = await getTeam().storyboardChanged(filmId, resolvedFormat, "revising", commented);
          return json({
            ok: true,
            frameId: targetId,
            revisionStarted: true,
            commentedCount: commented.length,
            stop: storyboardStop(filmId, resolvedFormat),
            ...teamResult,
          });
        }
        return json({
          ok: true,
          frameId: targetId,
          revisionStarted: false,
          stop: storyboardStop(filmId, resolvedFormat),
        });
      }),
  );

  // 7. Request storyboard redraw for all commented pictures.
  server.registerTool(
    "aideos_revise_storyboard",
    {
      title: "Redraw commented storyboard pictures",
      description:
        "Ask the Studio team to redraw only the storyboard pictures that have comments. Uncommented pictures stay untouched byte for byte.",
      inputSchema: {
        filmId: z.string().regex(FILM_ID).describe("Film id"),
        format: z.enum(["long", "reel"]).optional().describe("Optional shape (long = wide 16:9, reel = tall 9:16)."),
      },
    },
    ({ filmId, format }) =>
      guarded(async () => {
        const resolvedFormat = resolveStoryboardFormat(filmId, format);
        const { commented } = requestStoryboardRevision(filmId, resolvedFormat);
        const teamResult = await getTeam().storyboardChanged(filmId, resolvedFormat, "revising", commented);
        return json({
          ok: true,
          commentedIds: commented.map((f) => f.id),
          stop: storyboardStop(filmId, resolvedFormat),
          ...teamResult,
        });
      }),
  );

  // 8. Approve a waiting gate ONLY when the owner explicitly asked.
  server.registerTool(
    "aideos_approve",
    {
      title: "Approve a waiting step when the owner says so",
      description:
        "Approve a waiting storyboard, script, finished film, or channel/music proposal. Call this ONLY after the owner explicitly told you to approve it; never approve on your own. Pass the exact revision or round shown to the owner (from aideos_film_status) so stale approvals are refused.",
      inputSchema: {
        filmId: z.string().regex(FILM_ID).describe("Film id"),
        what: z.enum(["storyboard", "script", "film", "proposal"]).describe("Which waiting step to approve."),
        ownerConfirmed: z
          .literal(true)
          .describe("Must be true. Set only after the owner explicitly asked you to approve this step."),
        format: z.enum(["long", "reel"]).optional().describe("Shape for storyboard approval (long = wide 16:9, reel = tall 9:16)."),
        workId: z.string().optional().describe("Work id for script or film approval (defaults to the single waiting work item)."),
        revision: z.string().optional().describe("Required for proposal approval: exact proposal revision from aideos_film_status."),
        scriptRev: z.string().optional().describe("Required for script approval: exact scriptStop.rev from aideos_film_status."),
        round: z.number().int().min(1).optional().describe("Required for storyboard approval: exact storyboard round from aideos_film_status."),
      },
    },
    ({ filmId, what, format, workId, revision, scriptRev, round }) =>
      guarded(async () => {
        const resolvedFormat: StoryboardFormat = resolveStoryboardFormat(filmId, format);
        const team = getTeam();

        if (what === "storyboard") {
          const doc = readStoryboard(filmId, resolvedFormat);
          if (!doc || doc.frames.length === 0) {
            return reply(`There is no finished ${resolvedFormat} storyboard to approve for "${filmId}".`, true);
          }
          if (round === undefined) {
            return reply(
              `Pass round (${doc.round} from aideos_film_status) to confirm the owner reviewed this storyboard round.`,
              true,
            );
          }
          if (doc.round !== round) {
            return reply(
              `The storyboard changed to round ${doc.round} in the meantime. Show the new round to the owner before approving.`,
              true,
            );
          }
          approveStoryboard(filmId, resolvedFormat);
          const teamResult = await team.storyboardChanged(filmId, resolvedFormat, "approved");
          return json({
            ok: true,
            approved: "storyboard",
            format: resolvedFormat,
            round: doc.round,
            stop: storyboardStop(filmId, resolvedFormat),
            ...teamResult,
          });
        }

        if (what === "proposal") {
          const current = readFilmApproval(filmId);
          if (!current) return reply(`There is no pending proposal to approve for "${filmId}".`, true);
          if (current.approval) {
            return json({ ok: true, approved: "proposal", alreadyApproved: true, approval: current.approval });
          }
          if (!revision) {
            return reply(
              "Pass revision (pendingApproval.revision from aideos_film_status) so only the exact choices shown to the owner are approved.",
              true,
            );
          }
          if (current.revision !== revision) {
            return reply("The proposal changed in the meantime. Check aideos_film_status and confirm the new choices with the owner first.", true);
          }
          const stamped = stampOwnerApproval(filmId, current.revision, getOwnerName());
          return json({ ok: true, approved: "proposal", record: stamped });
        }

        const workList = teamWorkOf(team, filmId);
        if (what === "script") {
          const target = workId
            ? workList.find((w) => w.id === workId)
            : workList.find((w) => w.state === "needs_you" && Boolean(w.script));
          if (!target) return reply(`No script is waiting for approval on "${filmId}".`, true);
          if (target.state !== "needs_you" || !target.script) {
            return reply(`Work "${target.id}" is not waiting for script approval.`, true);
          }
          if (!scriptRev) {
            return reply(
              "Pass scriptRev (scriptStop.rev from aideos_film_status) so only the exact script words reviewed by the owner are approved.",
              true,
            );
          }
          const updated = team.agree(filmId, target.id, scriptRev);
          return json({ ok: true, approved: "script", work: summarizeWork(updated) });
        }

        const target = workId
          ? workList.find((w) => w.id === workId)
          : workList.find((w) => w.state === "needs_you" && Boolean(w.readyToExport));
        if (!target) return reply(`No finished film check is waiting for approval on "${filmId}".`, true);
        if (target.state !== "needs_you" || !target.readyToExport) {
          return reply(`Work "${target.id}" is not waiting for finished film approval.`, true);
        }
        const updated = team.agree(filmId, target.id);
        return json({ ok: true, approved: "film", work: summarizeWork(updated) });
      }),
  );

  // 9. Ask for a change (or answer a waiting question).
  server.registerTool(
    "aideos_ask_change",
    {
      title: "Ask for a change on a film",
      description:
        "Ask the Studio to make a change on a film, or answer a question the team is waiting on. Routes to a waiting team question, the running team Lead, a new team job (when useTeam or job is set), or the film's chat.",
      inputSchema: {
        filmId: z.string().regex(FILM_ID).describe("Film id"),
        message: z.string().trim().min(1).max(MAX_CHAT_TEXT).describe("What to change, or your answer to the team's question."),
        workId: z.string().optional().describe("Specific waiting work id to answer."),
        useTeam: z.boolean().optional().describe("Set true to send a new wish to the film's team Lead instead of the single-agent chat."),
        job: z.enum(JOBS).optional().describe("Optional specific team job to start (orchestrator, script, pictures, flow, review)."),
        atSec: z.number().min(0).optional().describe("Optional timestamp in seconds to point at."),
        format: z.enum(["long", "reel"]).optional().describe("Optional shape (long = wide 16:9, reel = tall 9:16)."),
      },
    },
    ({ filmId, message, workId, useTeam, job, atSec, format }) =>
      guarded(async () => {
        if (!readFilm(filmId)) return reply(`Film "${filmId}" was not found.`, true);
        const team = getTeam();
        const workList = teamWorkOf(team, filmId);

        // 1. Answering a waiting team question. An explicit workId must match a waiting item; never silently start different work.
        if (workId) {
          const matched = workList.find((w) => w.id === workId);
          if (!matched) return reply(`Work "${workId}" was not found on "${filmId}".`, true);
          if (matched.state !== "needs_you") {
            return reply(`Work "${workId}" is not waiting for an answer (current state: ${matched.state}).`, true);
          }
          const answered = await team.answerWithRecording(filmId, matched.id, message, tryUseRecordedTake, shapeTakeOf);
          return json({ ok: true, mode: "team_answer", work: summarizeWork(answered) });
        }

        const waitingTarget =
          !useTeam && !job
            ? workList.find((w) => w.state === "needs_you" && !w.readyToExport)
            : undefined;
        if (waitingTarget) {
          const answered = await team.answerWithRecording(filmId, waitingTarget.id, message, tryUseRecordedTake, shapeTakeOf);
          return json({ ok: true, mode: "team_answer", work: summarizeWork(answered) });
        }

        // 2. If a team is currently working on the film, deliver the note to the Lead through chat.
        const moment =
          atSec !== undefined
            ? { atSec, format: resolveStoryboardFormat(filmId, format) }
            : undefined;
        if (team.workingOn(filmId)) {
          const id = `m-mcp-${crypto.randomUUID().slice(0, 12)}`;
          sendChat(filmId, { id, text: message, pictures: [], ...(moment ? { moment } : {}), toTeam: true });
          return json({ ok: true, mode: "team_note", messageId: id });
        }

        // 3. Explicit team wish / job.
        if (useTeam || job) {
          const started = await team.start(filmId, job ?? "orchestrator", message, undefined, {
            useRecording: tryUseRecordedTake,
          });
          return json({ ok: true, mode: "team_start", work: summarizeWork(started) });
        }

        // 4. Send to the film's chat (the same path as typing in the Studio chat box).
        const id = `m-mcp-${crypto.randomUUID().slice(0, 12)}`;
        sendChat(filmId, { id, text: message, pictures: [], ...(moment ? { moment } : {}) });
        return json({ ok: true, mode: "chat", messageId: id });
      }),
  );

  // 10. Stop active work on a film.
  server.registerTool(
    "aideos_stop_work",
    {
      title: "Stop active work on a film",
      description: "Stop running team jobs or in-progress chat messages on a film. Deletes nothing.",
      inputSchema: {
        filmId: z.string().regex(FILM_ID).describe("Film id"),
        workId: z.string().optional().describe("Optional single team work id to stop; stops all active work on the film when omitted."),
      },
    },
    ({ filmId, workId }) =>
      guarded(() => {
        const team = getTeam();
        const stoppedWork = workId ? (team.stop(filmId, workId) ? 1 : 0) : team.stopAll(filmId);
        let stoppedChatCount = 0;
        if (!workId) {
          const openMessages = chatOf(readChat, filmId).messages.filter((m) => m.state === "waiting" || m.state === "working");
          for (const msg of openMessages) {
            if (stopChat(msg.id)) stoppedChatCount += 1;
          }
        }
        return json({ ok: true, stoppedWork, stoppedChat: stoppedChatCount > 0, stoppedChatCount });
      }),
  );

  // 11. Export a film through the Studio export gate (only when the owner explicitly asks).
  server.registerTool(
    "aideos_export_film",
    {
      title: "Export a finished film",
      description:
        "Start a final video export (wide 16:9 long or tall 9:16 reel) through the Studio's export gate, end-card voice check and audio master. Call this ONLY when the owner explicitly asked to export. Poll aideos_export_status for progress and the delivered file path.",
      inputSchema: {
        filmId: z.string().regex(FILM_ID).describe("Film id"),
        format: z.enum(["long", "reel"]).optional().describe("Shape to export (defaults to the film's shape, or long)."),
        ownerConfirmed: z
          .literal(true)
          .describe("Must be true. Set only after the owner explicitly asked to export this film."),
      },
    },
    ({ filmId, format }) =>
      guarded(() => {
        const resolvedFormat = resolveStoryboardFormat(filmId, format);
        const film = resolvedFormat === "reel" ? (readReelFilm(filmId) ?? readFilm(filmId)) : readFilm(filmId);
        if (!film) return reply(`Film "${filmId}" was not found.`, true);
        if (typeof film.title !== "string" || !film.title.trim()) {
          return reply("A film title is required for export.", true);
        }
        const openWork = teamWorkOf(getTeam(), filmId).filter(isOpenWork);
        if (openWork.length > 0) {
          return reply("The Studio team is still working on or waiting on this film. Finish or stop that work before exporting.", true);
        }
        const pendingApproval = readFilmApproval(filmId);
        if (pendingApproval && !pendingApproval.approval) {
          return reply("Approve the film's channel, approach and music proposal before exporting.", true);
        }
        const sb = storyboardStop(filmId, resolvedFormat);
        if (sb.required && sb.needs !== "ready") {
          return reply("Approve the storyboard before exporting.", true);
        }
        const { job, busy } = startStudioExport(film, resolvedFormat, getExportJobs());
        if (busy) {
          const sameFilm = job.filmId === film.id;
          return reply(
            sameFilm ? "This film is already exporting." : `Another export is already running (${job.filmTitle}).`,
            true,
          );
        }
        return json({ ok: true, job });
      }),
  );

  // 12. Check or cancel an export job.
  server.registerTool(
    "aideos_export_status",
    {
      title: "Check or cancel an export",
      description: "Read the progress and delivered path of an export job, or cancel an in-flight export.",
      inputSchema: {
        jobId: z.string().optional().describe("Export job id from aideos_export_film. Uses the active export when omitted."),
        cancel: z.boolean().optional().default(false).describe("Set true to cancel an in-flight export."),
      },
    },
    ({ jobId, cancel }) =>
      guarded(async () => {
        const jobs = getExportJobs();
        const targetId = jobId ?? jobs.current()?.id;
        if (!targetId) return json({ active: false, job: null });
        if (cancel) {
          const cancelled = await jobs.cancel(targetId);
          if (!cancelled) return reply(`Unknown export "${targetId}".`, true);
          return json({ ok: true, cancelled: true, job: cancelled });
        }
        const job = jobs.get(targetId);
        if (!job) return reply(`Unknown export "${targetId}".`, true);
        return json({ active: !["done", "failed", "cancelled"].includes(job.status), job });
      }),
  );

  return server;
}
