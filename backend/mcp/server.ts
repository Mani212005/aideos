/**
 * File Description: MCP server exposing the Aideos production pipeline as agent-callable tools.
 * Inputs and outputs: MCP JSON-RPC messages via stdio (the full toolset) or the studio HTTP endpoint (the confined toolset) -> tool execution and results.
 * Used by: package.json, bin/aideos, backend/agentRun/mcpRoute.ts.
 *
 * A full render takes tens of minutes, which no request/response protocol should be asked to hold
 * open, so aideos_produce_film starts a run in the background and returns a run id immediately.
 * The caller polls aideos_run_status for stage-by-stage progress and collects the finished file
 * paths when the run reports "done". Nothing here blocks the protocol on a long render.
 *
 * An agent can propose a film's channel, approach and music (aideos_propose_film_approval) but no tool can mark
 * it approved: only the owner can, in the Studio or in their own terminal (aideos approval approve). aideos_produce_film never
 * exempts a film from that gate.
 */

import fs from "fs";
import path from "path";
import { z } from "zod";
import { productionControlsSchema } from "../../src/dl/productionControls";
import { AIDEOS_VERSION } from "../version";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { runProduction } from "../pipeline/run";
import { proposeFilmApproval } from "../filmApproval/record";
import { MUSIC_CHOICES } from "../../src/styleRecipes";
import { filmDirectionSchema } from "../../src/dl/productionControls";
import { FILM_ID, readFilm, ROOT } from "../pipeline/filmStore";
import { FilmDeleteRefusalError, proposeFilmDeletion } from "../pipeline/filmTrash";
import { getVideosDir, RESERVED_PACKAGE_NAMES } from "../videoPackageLoader";
import { DESIGN_MODES, PRODUCTION_STAGES, draftStopAfter, type ProductionProgress, type ProductionRequest, type ProductionResult } from "../pipeline/types";
import { taskQueue, traceBus } from "../agentBridge";
import { registerDesignTools } from "./designTools";
import { registerEditTools } from "./editTools";
import { registerReelTools } from "./reelTools";
import { registerBlockingTools } from "./blockingTools";
import { registerStoryboardTools } from "./storyboardTools";
import { json as jsonResult, registerTakeTools } from "./takeTools";
import { registerPromptPackTools } from "./promptPackTools";
import { registerToolboxTools } from "./toolboxTools";
import { registerVisionTools } from "./visionTools";

/** Everything known about one background production run. */
interface RunRecord {
  runId: string;
  slug: string;
  title: string;
  state: "running" | "done" | "failed";
  startedAt: string;
  finishedAt?: string;
  /** Progress events, newest last, capped so a long render cannot grow without bound. */
  events: ProductionProgress[];
  result?: ProductionResult;
  error?: string;
}

/** In-memory registry of runs this server process has started. */
const runs = new Map<string, RunRecord>();

/** How many progress events one run keeps; older ones are dropped as the render advances. */
const MAX_EVENTS = 400;

/** Mints a short, sortable run id. */
function newRunId(): string {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Starts a production run in the background and returns its record straight away. */
function startRun(request: ProductionRequest, produce: typeof runProduction): RunRecord {
  const record: RunRecord = {
    runId: newRunId(),
    slug: request.slug ?? "",
    title: request.title ?? "Untitled Aideos Film",
    state: "running",
    startedAt: new Date().toISOString(),
    events: [],
  };
  runs.set(record.runId, record);

  void produce(request, (event) => {
    record.events.push(event);
    if (record.events.length > MAX_EVENTS) record.events.splice(0, record.events.length - MAX_EVENTS);
  })
    .then((result) => {
      record.state = "done";
      record.result = result;
      record.slug = result.slug;
      record.title = result.title;
      record.finishedAt = new Date().toISOString();
    })
    .catch((err: unknown) => {
      record.state = "failed";
      record.error = err instanceof Error ? err.message : String(err);
      record.finishedAt = new Date().toISOString();
    });

  return record;
}

/** Formats a run record as the JSON payload a polling caller reads. */
function describeRun(record: RunRecord, eventLimit: number) {
  const latest = record.events[record.events.length - 1];
  return {
    runId: record.runId,
    state: record.state,
    slug: record.slug,
    title: record.title,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    currentStage: latest?.stage,
    stageProgress: latest?.progress,
    lastMessage: latest?.message,
    events: record.events.slice(-eventLimit),
    ...(record.error ? { error: record.error } : {}),
    ...(record.result
      ? {
          result: {
            status: record.result.status,
            nextSteps: record.result.nextSteps,
            slug: record.result.slug,
            durationSec: record.result.durationSec,
            shotCount: record.result.shotCount,
            ttsBackend: record.result.ttsBackend,
            filmPath: record.result.filmPath,
            voiceoverPath: record.result.voiceoverPath,
            captionsPath: record.result.captionsPath,
            outputs: record.result.outputs,
            warnings: record.result.warnings,
            stoppedAfter: record.result.stoppedAfter,
          },
        }
      : {}),
  };
}

/** The few task fields an agent needs back after claiming or completing (the full context is large). */
function taskSummary(task: { id: string; status: string; eventType: string; filmId: string; claimedAt?: string; completedAt?: string }) {
  return { id: task.id, status: task.status, eventType: task.eventType, filmId: task.filmId, claimedAt: task.claimedAt, completedAt: task.completedAt };
}

/** Options for building the server. */
export interface McpServerOptions {
  /**
   * The toolset the studio serves over HTTP to the agent it runs for a task (backend/agentRun/mcpRoute.ts): it leaves out
   * the production-run tools (a full render is the studio owner's call, not the agent's) and keeps film reading, editing,
   * design and task tools.
   */
  remote?: boolean;
  /** Injected production runner for testing; defaults to the real pipeline. */
  runProduction?: typeof runProduction;
  /** Folders a Studio run's hand-over may read from (checked on real paths). Unset for CLI/stdio. */
  handoverDirs?: readonly string[];
}

/** Instructions a remote agent reads: it has no shell, only these tools. */
const REMOTE_INSTRUCTIONS =
  "The Aideos studio started you for one task. You have no shell and no checkout of the studio: " +
  "work only through these tools. Call aideos_toolbox first: it lists every creative tool you have. To design a film: aideos_look_brief, write design/look.json, call aideos_look_check, " +
  "then aideos_design_brief and aideos_write_file for design/design.json " +
  "and visuals/<name>.svg, then aideos_design_build until it prints PASS, and aideos_design_check to review. " +
  "Report progress with aideos_report_step. For a shot film, aideos_prompt_pack gives the image and video prompts to run on your own tools. For Cinematic 3D use aideos_trace_picture. For external pictures and clips, use your own image and video tools " +
  "and hand each file over with aideos_add_picture or aideos_add_clip, with its prompt, tool and take; " +
  "aideos_list_takes lists the takes and aideos_pin_take chooses the one the film uses. The task ends when you stop.";

/** Builds the server and registers every tool on it. */
export function createMcpServer(options: McpServerOptions = {}): McpServer {
  const remote = options.remote === true;
  const server = new McpServer(
    { name: "aideos", version: AIDEOS_VERSION },
    {
      instructions: remote ? REMOTE_INSTRUCTIONS :
        "Aideos turns a narration script into a finished film. " +
        "For a new film, first ask the owner what they want and save it with aideos_save_vision. " +
        "Call aideos_toolbox before you plan one: it lists every creative tool you have, when each fits and how to use it. " +
        "Call aideos_produce_film with a script to start a run; it returns a runId immediately " +
        "because a full render takes tens of minutes. Poll aideos_run_status with that runId " +
        "until its state is 'done' or 'failed', then read the output paths from the result. " +
        "Runs are resumable: calling aideos_produce_film again with the same slug reuses every " +
        "stage whose inputs have not changed. The design mode defaults to inline. If a result has " +
        "status needs_look, read design/LOOK_BRIEF.md, write design/look.json with aideos_write_file, " +
        "call aideos_look_check, then call aideos_produce_film again with the same slug. If status " +
        "is needs_design, read design/BRIEF.md, write design/design.json and its SVGs, build the design, " +
        "then call aideos_produce_film again with the same slug. For Cinematic 3D use aideos_trace_picture. For external pictures or video, make them with your own native image and video tools and hand each file over " +
        "with aideos_add_picture or aideos_add_clip (with its prompt, tool and take), list the takes with aideos_list_takes and choose one with aideos_pin_take. To lay out a shot's composition for your own image tool, " +
        "write a grey-box blocking scene, call aideos_blocking_check then aideos_blocking_render, and give the reference PNGs it writes " +
        "to your own image tool; aideos never calls an image service itself. For a shot film made with your own image and video tools, " +
        "aideos_prompt_pack returns the per-shot image prompts, video prompts (with a SOUND RULE and timed AUDIO lines) and a take log skeleton; " +
        "aideos never calls a paid image or video service.",
    },
  );

  // Production runs are left out of the remote toolset (see McpServerOptions.remote).
  if (!remote) {
  registerVisionTools(server);
  server.registerTool(
    "aideos_produce_film",
    {
      title: "Produce an Aideos film",
      description:
        "Start a background production run: synthesize narration from the script and compile the film " +
        "design. It stops after the assemble stage (a draft) unless finalExport is true, " +
        "which you set only when the user explicitly asked in the terminal for the final export; then it also renders the requested formats and verifies the output. " +
        "Returns a runId right away; poll aideos_run_status to follow it. The design mode defaults " +
        "to inline. For needs_look, write look.json following LOOK_BRIEF.md, call aideos_look_check, " +
        "then call this tool again with the same slug. For needs_design, complete the design brief " +
        "and build, then call this tool again with the same slug.",
      inputSchema: {
        script: z
          .string()
          .min(1)
          .describe(
            "The script. Plain text works as written: paragraphs, optionally with #Start / #Conclusion style " +
              "markers, which Aideos converts to its internal tagged form itself. A screenplay using " +
              "'## timestamp - Title' headers with [VISUAL], [NARRATION] and [ON SCREEN] beats is used as is. " +
              "Either way the design stage fills the visual and on-screen slots; narration is never reformatted.",
          ),
        title: z.string().optional().describe("Film title. Defaults to the script's top-level heading."),
        direction: z.enum(["canvas", "cinema"]).optional().describe("Cinema pauses at needs_cinema for cinema/manifest.json after narration."),
        production: productionControlsSchema.optional().describe("Explicit per-film timing, component and format controls. Omit on resume to reuse saved controls."),
        slug: z
          .string()
          .regex(/^[a-z0-9-]+$/)
          .optional()
          .describe("Package slug under videos/. Derived from the title when omitted. Reuse it to resume a run."),
        formats: z
          .array(z.enum(["long", "reel"]))
          .optional()
          .describe("Which deliverables to render: long is 1920x1080, reel is 1080x1920. Canvas defaults to both, Cinema defaults to long."),
        design: z.enum(DESIGN_MODES).default("inline").describe("Look and design delivery policy. Defaults to inline and returns needs_look/needs_design steps when authoring is needed."),
        ttsBackend: z
          .enum(["vcd", "kokoro", "say", "tone"])
          .optional()
          .describe("Pin the speech synthesizer. Defaults to vcd (My voice, the local cloned voice and the voice of choice); use another only when the owner says so."),
        voice: z.string().optional().describe("Voice id for the chosen synthesizer (for example an enrolled vcd voice_... id or Kokoro af_heart)."),
        language: z
          .enum(["auto", "en", "hi"])
          .optional()
          .describe("Narration language for My voice (auto detects Devanagari Hindi and defaults to en; pass hi for Romanized Hinglish)."),
        speed: z.number().min(0.5).max(2).optional().describe("Narration pace multiplier. Below 1 slows delivery, which reads better for explainer copy. Defaults to 1."),
        music: z.string().optional().describe("Background music filename inside public/. Must match the film's approved custom track (used when omitted). Ducked under narration automatically."),
        outDir: z.string().optional().describe("Directory the finished mp4s land in as <slug>-<format>.mp4 instead of the title library. An existing file is never replaced. Omit it to deliver final exports to the title library."),
        resume: z.boolean().optional().describe("Reuse completed stages from a previous run of the same slug. Defaults to true."),
        force: z.array(z.enum(PRODUCTION_STAGES)).optional().describe("Stages to re-run even when resuming."),
        stopAfter: z.enum(PRODUCTION_STAGES).optional().describe("Stop cleanly after this stage instead of rendering."),
        finalExport: z
          .boolean()
          .optional()
          .describe(
            "Render the final long and reel mp4s. Leave unset unless the user explicitly asked for the final export in the terminal: " +
              "without it the run stops after the assemble stage (a draft: film, narration and design), and you check the work with stills.",
          ),
      },
    },
    async (input) => {
      const { finalExport, ...request } = input;
      const record = startRun(
        // An agent's run is always held to the owner's approval of channel, style and music.
        { ...request, deliver: finalExport, stopAfter: draftStopAfter(request.stopAfter, finalExport), exemptFromOwnerApproval: false } as ProductionRequest,
        options.runProduction ?? runProduction,
      );
      return jsonResult({
        runId: record.runId,
        state: record.state,
        message: "Production started. Poll aideos_run_status with this runId for progress.",
      });
    },
  );

  server.registerTool(
    "aideos_run_status",
    {
      title: "Check a production run",
      description:
        "Read the current stage, progress and messages of a run started by aideos_produce_film. " +
        "When state is 'done' the result carries the rendered file paths; when it is 'failed' the " +
        "error names the stage that failed and why.",
      inputSchema: {
        runId: z.string().describe("The runId returned by aideos_produce_film."),
        eventLimit: z.number().int().min(1).max(200).optional().describe("How many recent progress events to include. Defaults to 20."),
      },
    },
    async ({ runId, eventLimit }) => {
      const record = runs.get(runId);
      if (!record) {
        return jsonResult({ error: `no run named "${runId}" in this server process`, knownRuns: [...runs.keys()] });
      }
      return jsonResult(describeRun(record, eventLimit ?? 20));
    },
  );

  server.registerTool(
    "aideos_list_runs",
    {
      title: "List production runs",
      description: "List every run this server process has started, newest first.",
      inputSchema: {},
    },
    async () =>
      jsonResult(
        [...runs.values()]
          .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
          .map((r) => ({ runId: r.runId, slug: r.slug, title: r.title, state: r.state, startedAt: r.startedAt })),
      ),
  );
  }

  server.registerTool(
    "aideos_propose_film_approval",
    {
      title: "Propose a film's channel, approach and music",
      description:
        "Save a proposal of the channel, engine approach (drawn or 3D stage, with a plain-word reason), what the film is about, and music. " +
        "There are no fixed style presets or colour locks: inside a drawn film any painted pictures, SVG drawings and 3D scenes may mix freely. " +
        "aideos_produce_film refuses to start until the owner approves it. You cannot approve it: tell the owner to press Approve in the Studio, beside the chat, or to run " +
        "`aideos approval approve <slug>` in their own terminal. " +
        "Proposing different choices replaces an earlier proposal or approval, which the owner then confirms again.",
      inputSchema: {
        slug: z.string().regex(/^[a-z0-9-]+$/).describe("Package slug under videos/ of the film to propose for."),
        channel: z.string().min(1).describe("Local channel profile slug (~/.aideos/channels/<slug>)."),
        direction: filmDirectionSchema.optional().describe("Free per-film proposal: canvas (drawn, where painted pictures, SVG drawings and 3D scenes can mix) or cinema (3D stage shots). Defaults to the channel default or canvas."),
        reason: z.string().trim().min(1).max(400).optional().describe("Plain-word reason why drawn or 3D fits this film."),
        about: z.string().trim().min(1).max(400).optional().describe("Short plain-word summary of what the film is about."),
        music: z.enum(MUSIC_CHOICES).optional().describe("Music choice. Defaults to engine-score. custom-track (canvas only) needs musicFile."),
        musicFile: z.string().min(1).optional().describe("The background-music file in public/ of a custom-track music choice."),
      },
    },
    async ({ slug, channel, direction, reason, about, music, musicFile }) => {
      let replaced: string | undefined;
      const record = proposeFilmApproval(slug, channel, music ?? "engine-score", {
        direction,
        reason,
        about,
        musicFile,
        onReplacedInvalid: (problem) => { replaced = problem; },
      });
      return jsonResult({
        record,
        ...(replaced ? { replacedInvalidRecord: replaced } : {}),
        message: record.approval
          ? `Already approved by ${record.approval.by} at ${record.approval.at}.`
          : `Proposed. The owner must press Approve in the Studio, or run \`aideos approval approve ${slug}\` in their own terminal, before the film can be produced.`,
      });
    },
  );

  server.registerTool(
    "aideos_propose_film_deletion",
    {
      title: "Ask the owner to delete a film",
      description:
        "Save a request asking the owner to delete a film. Agents can never delete a film directly: " +
        "nothing is moved or hidden until the owner confirms on Your films in the Studio, or runs `aideos delete <slug>` in their own terminal.",
      inputSchema: {
        slug: z.string().regex(FILM_ID).describe("Package slug of the film to ask to delete."),
        reason: z.string().trim().min(1).max(400).describe("Plain-English reason why you suggest deleting this film."),
      },
    },
    async ({ slug, reason }) => {
      try {
        const running = [...runs.values()].find((r) => r.state === "running" && r.slug === slug);
        const request = proposeFilmDeletion(slug, reason, {
          busyReason: () =>
            running
              ? "This film is currently being produced. Wait for the production run to finish before deleting."
              : null,
        });
        return jsonResult({
          request,
          message: `Proposed deleting "${request.title}" (${slug}). Nothing was deleted yet. Tell the owner to confirm on Your films in the Studio, or to run \`aideos delete ${slug}\` in their own terminal.`,
        });
      } catch (error) {
        if (error instanceof FilmDeleteRefusalError) {
          return {
            content: [{ type: "text" as const, text: error.message }],
            isError: true,
          };
        }
        throw error;
      }
    },
  );

  server.registerTool(
    "aideos_list_films",
    {
      title: "List video packages",
      description: "List the video packages on disk under videos/, with their title, shot count and duration.",
      inputSchema: {},
    },
    async () => {
      const videosDir = getVideosDir();
      if (!fs.existsSync(videosDir)) return jsonResult([]);
      const packages = fs
        .readdirSync(videosDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !RESERVED_PACKAGE_NAMES.has(entry.name))
        .map((entry) => {
          // Some packages predate the lowercase-dash id rule; list them rather than
          // failing the whole call on the first one whose directory name is not a slug.
          const film = FILM_ID.test(entry.name) ? readFilm(entry.name) : null;
          if (!film) return { slug: entry.name, valid: false };
          return {
            slug: entry.name,
            valid: true,
            title: film.title,
            shots: film.shots.length,
            durationSec: Number(film.shots.reduce((sum, s) => sum + s.dur, 0).toFixed(2)),
            hasVoiceover: fs.existsSync(path.join(videosDir, entry.name, "voiceover.wav")),
            brollShots: film.shots.filter((s) => s.blocks.some((b) => b.c === "AnalogyInset" && Boolean(b.src))).length,
          };
        });
      return jsonResult(packages);
    },
  );

  server.registerTool(
    "aideos_get_film",
    {
      title: "Read a film manifest",
      description: "Return the validated film manifest for a package: chapters, canvas nodes, and every shot with its narration.",
      inputSchema: {
        slug: z.string().regex(FILM_ID).describe("The package slug under videos/."),
      },
    },
    async ({ slug }) => {
      const film = readFilm(slug);
      if (!film) return jsonResult({ error: `no film found for "${slug}"`, videosDir: path.relative(ROOT, getVideosDir()) });
      return jsonResult(film);
    },
  );

  registerEditTools(server);

  server.registerTool(
    "aideos_get_pending_tasks",
    {
      title: "Get pending agent tasks",
      description:
        "Fetch pending directing, voiceover, screenplay, and editing tasks dispatched from Aideos Studio. " +
        "Filter by film slug if provided.",
      inputSchema: {
        filmId: z.string().optional().describe("Optional package slug under videos/ to filter pending tasks."),
      },
    },
    async ({ filmId }) => {
      const tasks = taskQueue.listPendingTasks(filmId);
      return jsonResult({
        count: tasks.length,
        tasks,
      });
    },
  );

  server.registerTool(
    "aideos_claim_task",
    {
      title: "Claim an agent task",
      description:
        "Claim a pending task to begin autonomous execution and prevent hybrid timeout fallback.",
      inputSchema: {
        taskId: z.string().describe("The unique task ID to claim."),
        agentId: z.string().optional().describe("Identifier of the agent claiming the task. Defaults to 'agent'."),
      },
    },
    async ({ taskId, agentId }) => {
      try {
        const task = taskQueue.claimTask(taskId, agentId);
        return jsonResult({ ok: true, task: taskSummary(task) });
      } catch (err: any) {
        return jsonResult({ ok: false, error: err?.message || String(err) });
      }
    },
  );

  server.registerTool(
    "aideos_complete_task",
    {
      title: "Complete an agent task",
      description:
        "Mark a claimed agent task as completed with summary and optional execution results.",
      inputSchema: {
        taskId: z.string().describe("The unique task ID being completed."),
        summary: z.string().optional().describe("Brief description of actions taken and files modified."),
        result: z.record(z.string(), z.any()).optional().describe("Optional JSON data or modified artifact metadata."),
      },
    },
    async ({ taskId, summary, result }) => {
      try {
        const task = taskQueue.completeTask(taskId, { summary, ...(result || {}) });
        return jsonResult({ ok: true, task: taskSummary(task) });
      } catch (err: any) {
        return jsonResult({ ok: false, error: err?.message || String(err) });
      }
    },
  );

  server.registerTool(
    "aideos_report_step",
    {
      title: "Report execution step to live Agent Trace",
      description:
        "Report an autonomous tool call, reasoning step, research discovery, or invariant verification " +
        "to the Aideos Studio live Agent Trace timeline streamed to the user via SSE.",
      inputSchema: {
        title: z.string().min(1).describe("Short title of the step or action taken."),
        description: z.string().optional().describe("Detailed explanation of what was done or discovered."),
        phase: z
          .enum([
            "grounding",
            "synthesis",
            "authoring",
            "validation",
            "ai_edit",
            "dispatch",
            "complete",
          ])
          .optional()
          .describe("Phase category for this step. Defaults to 'authoring'."),
        status: z
          .enum(["pending", "running", "done", "corrected", "failed"])
          .optional()
          .describe("Current execution status. Defaults to 'done'."),
        details: z
          .array(z.string())
          .optional()
          .describe("Optional list of technical sub-steps, code snippets, or rule verification checks."),
        source: z
          .string()
          .optional()
          .describe("Originating entity, defaults to 'agent'."),
        filmId: z
          .string()
          .optional()
          .describe("Optional film slug this step relates to."),
        durationMs: z
          .number()
          .optional()
          .describe("Optional execution duration in milliseconds."),
      },
    },
    async (input) => {
      // recordStep fills the missing phase, description and status; only the source default differs here.
      const step = traceBus.recordStep({ ...input, source: input.source || "agent" });
      return jsonResult({ ok: true, stepId: step.id, step });
    },
  );

  registerToolboxTools(server);
  registerDesignTools(server);
  registerStoryboardTools(server);
  registerReelTools(server);
  registerBlockingTools(server);
  registerTakeTools(server, options.handoverDirs !== undefined ? { handoverDirs: options.handoverDirs } : undefined);
  registerPromptPackTools(server);

  return server;
}

/** Starts the MCP server on stdio and keeps it running until the transport closes. */
export async function startMcpServer(): Promise<void> {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
