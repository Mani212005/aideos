/**
 * File Description: The tools each job of a film's team has, in one table: which job needs which tool and why, what the owner reads while it is used, and which files of the film it writes. The server of one piece of work holds every tool to its film and lets a file have only one writer at a time.
 * Inputs and outputs: one running piece of work -> an MCP server with the tools of its job, which tells the team what is done now.
 * Used by: backend/agentRun/mcpRoute.ts, backend/team/jobTools.test.ts.
 */

import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CONNECTION_LABEL, type Job } from "../agentRun/connectionTypes";
import { checkFilmDesignById } from "../designCheck/designCheck";
import type { DesignBuildStatus } from "../designSpec/build";
import { readScriptText } from "../narrationLog";
import { packageDir } from "../pipeline/filmStore";
import { offerTeamLine } from "../studioChat/chat";
import { FILM_ARGUMENTS } from "../mcp/chatTools";
import { registerDesignTools } from "../mcp/designTools";
import { registerEditTools } from "../mcp/editTools";
import { afterFailedBuild, MAX_FIND_BYTES, MAX_MOMENTS, momentsOf, registerFilmFileTools } from "../mcp/filmFileTools";
import { type Content, guarded, reply } from "../mcp/reply";
import { registerStoryboardTools } from "../mcp/storyboardTools";
import { registerTakeTools } from "../mcp/takeTools";
import { registerToolboxTools } from "../mcp/toolboxTools";
import { registerScriptTool, registerSpokenLineTool, SCRIPT } from "../mcp/wordTools";
import { resolveStoryboardFormat } from "./storyboardStop";
import { noteOf, type TeamRunner } from "./teamRunner";
import { faultLine, type SeenFault } from "./seenFaults";
import { JOB_LABEL, JOBS, type FilmCheck, type Work } from "./types";

type Args = Record<string, unknown>;
type ToolRun = (args: Args, extra: unknown) => Promise<ReturnType<typeof reply>> | ReturnType<typeof reply>;

/** What the team says about one tool. */
interface JobTool {
  jobs: readonly Job[];
  /** Why exactly these jobs have it. */
  why: string;
  /** What the owner reads while it is used. */
  doing: string;
  /** The files it writes, kept from every other job until this one's turn ends. film.json is not among them: its store merges or refuses each change by itself. */
  writes?: (args: Args) => string[];
  /** The files it puts into the film as they are: refused while somebody else is still writing one. */
  uses?: readonly string[];
  /** It changes the film or its files, so it runs while no other job does. */
  changes?: true;
  /** It reads nothing of any film, so it cannot be held to one. */
  noFilm?: true;
}

const DESIGN_FILE = "design/design.json";
const TEAM_ONLY_TOOLS: ReadonlySet<string> = new Set(["aideos_give_job", "aideos_job_result"]);

// A path as an agent may write it, as the name of the file in the film.
const fileName = (file: unknown): string => String(file).replace(/^\.?\//, "");

// The files a picture take touches: the picture itself, and the design when the take is chosen for it.
const pictureFiles = ({ pictureId }: Args, chosen: boolean): string[] => (typeof pictureId === "string" ? [`pictures/${pictureId}`, ...(chosen ? [DESIGN_FILE] : [])] : []);

const JOB_TOOLS: Record<string, JobTool> = {
  aideos_edit_context: { jobs: JOBS, why: "Everybody must know what is said when, and what is on the timeline.", doing: "Reading the film" },
  aideos_read_file: { jobs: JOBS, why: "The film's files are how the jobs hand over to each other.", doing: "Reading the film" },
  aideos_get_storyboard: { jobs: JOBS, why: "Everybody must see the storyboard pictures the owner gave or approved.", doing: "Looking at your storyboard" },
  aideos_storyboard_brief: { jobs: ["orchestrator", "pictures"], why: "Who plans or draws the storyboard needs the script timing, colours and quality rules.", doing: "Planning the storyboard" },
  aideos_write_storyboard_frame: { jobs: ["pictures"], why: "Only the pictures job draws storyboard pictures.", doing: "Drawing the storyboard" },
  aideos_finish_storyboard: { jobs: ["pictures"], why: "Only the pictures job marks a storyboard drawing pass ready for owner review.", doing: "Finishing the storyboard" },
  aideos_ask_owner: { jobs: JOBS, why: "Whoever cannot go on without the owner asks them instead of guessing.", doing: "Writing a question to you" },
  aideos_give_job: { jobs: ["orchestrator"], why: "Only the Lead says who does what; the Studio starts the one the owner chose.", doing: "Giving out a job" },
  aideos_job_result: { jobs: ["orchestrator"], why: "The Lead sees how the jobs it gave stand.", doing: "Looking how the others are doing" },
  aideos_list_edit_log: { jobs: ["orchestrator", "review"], why: "The Lead and the review see what was changed; the others only change.", doing: "Looking at what was changed" },
  aideos_write_script: { jobs: ["script"], why: "Only the script job writes words, and only while nobody has spoken them.", doing: "Writing the script", writes: () => [SCRIPT], changes: true },
  aideos_change_spoken_line: { jobs: ["script"], why: "Words that are spoken already change only with the owner's own button.", doing: "Preparing new words" },
  aideos_design_check: { jobs: ["orchestrator", "pictures", "flow", "review"], why: "Who draws, moves or judges needs the findings; the words have none.", doing: "Checking the film" },
  aideos_toolbox: { jobs: ["pictures", "flow"], why: "Only these two choose how something is drawn or moves.", doing: "Choosing how to show it", noFilm: true },
  aideos_look_brief: { jobs: ["pictures"], why: "The look of the film belongs to the pictures.", doing: "Planning the look" },
  aideos_look_check: { jobs: ["pictures"], why: "The look of the film belongs to the pictures.", doing: "Checking the look" },
  aideos_design_brief: { jobs: ["pictures", "flow"], why: "It holds the format of the files only these two write.", doing: "Reading what each scene needs" },
  aideos_check_film: { jobs: ["review"], why: "The review judges the drawn film; the others repair what it names.", doing: "Checking the film" },
  aideos_note_stills: { jobs: ["review"], why: "Whoever checks the film says what its stills show.", doing: "Looking at the stills" },
  aideos_write_file: { jobs: ["pictures", "flow"], why: "Drawings and the look are the pictures' files, the design is where both meet.", doing: "Drawing and arranging", writes: ({ path }) => [fileName(path)], changes: true },
  aideos_find_in_file: { jobs: JOBS, why: "Long files come in parts, and everybody reads files.", doing: "Reading the film" },
  aideos_look_at_film: { jobs: ["orchestrator", "pictures", "flow", "review"], why: "Whoever judges or changes the picture must see it.", doing: "Looking at the film" },
  aideos_change_file: { jobs: ["pictures", "flow"], why: "A small change in a long file, without writing all of it again.", doing: "Drawing and arranging", writes: ({ path }) => [fileName(path)], changes: true },
  aideos_design_build: { jobs: ["pictures", "flow"], why: "Only a passing build brings their files into the film.", doing: "Building the film", uses: [DESIGN_FILE], changes: true },
  aideos_edit_film: { jobs: ["flow"], why: "Cuts, pauses and volume are the flow of the film.", doing: "Editing the timeline", changes: true },
  aideos_undo_step: { jobs: ["pictures", "flow"], why: "Every job that changes the film can take back its own mistake without asking the owner to press Undo.", doing: "Undoing the last step" },
  aideos_list_takes: { jobs: ["pictures", "review"], why: "The takes are the pictures' work, and the review names the wrong one.", doing: "Looking at the takes" },
  aideos_trace_picture: { jobs: ["pictures"], why: "Only the pictures job draws scenes.", doing: "Drawing in Cinematic 3D", writes: ({ scene }) => scene ? [`visuals/${scene}.metal`] : [], changes: true },
  aideos_add_picture: { jobs: ["pictures"], why: "Only the pictures job makes pictures.", doing: "Adding a picture", writes: (args) => pictureFiles(args, args.pin === true), changes: true },
  aideos_add_clip: { jobs: ["pictures"], why: "Only the pictures job makes clips.", doing: "Adding a clip", writes: ({ shot }) => [`clips/${String(shot)}`], changes: true },
  aideos_pin_take: { jobs: ["pictures"], why: "Who made the takes chooses among them.", doing: "Choosing a take", writes: (args) => (args.shot ? [`clips/${String(args.shot)}`] : pictureFiles(args, true)), changes: true },
};

// Tells an agent who is writing the file it needs.
function taken(writer: Work, file: string) {
  return reply(`Nothing was changed: the ${writer.job} job is writing ${file} now ("${writer.what.slice(0, 200)}"). Do another part of your job first and try again later. If nothing else is left, end and say what is still to do.`, true);
}

// The places of earlier faults as they look now, as many as one look takes. A place that cannot be drawn is named, so it is looked at by hand.
async function placesOf(film: string, format: FilmCheck["format"], faults: SeenFault[]): Promise<Content[]> {
  const seconds = [...new Set(faults.map(({ atSec }) => atSec))].slice(0, MAX_MOMENTS);
  if (seconds.length === 0) return [];
  const drawn = await momentsOf(film, seconds, format).catch((error: unknown) => String(error));
  if (typeof drawn === "string") return [{ type: "text", text: `The places of the earlier faults could not be drawn here (${drawn}). Look at them with aideos_look_at_film.` }];
  return [{ type: "text", text: "The places of the earlier faults as they are now:" }, ...drawn];
}

/** What the tools need to know about the running team. */
export type RunningTeam = Pick<
  TeamRunner,
  "running" | "doing" | "ask" | "give" | "given" | "writerOf" | "takeFile" | "change" | "undoStep" | "check" | "looked" | "refuseTool" | "noteScriptOffered" | "noteChecked"
>;

/** Builds the server of one piece of work, or null when no such work runs. */
export function createJobMcpServer(id: string, team: RunningTeam): McpServer | null {
  const task = team.running(id);
  if (!task) return null;
  const { film, work, folder, seen } = task;
  const server = new McpServer({ name: "aideos", version: "1.0.0" }, { instructions: work.solo ? "The tools of the AIDeos Studio for one film." : "The tools of the AIDeos Studio for your job in one film." });
  const missing = new Set(
    work.solo
      ? Object.keys(JOB_TOOLS).filter((name) => !TEAM_ONLY_TOOLS.has(name))
      : Object.keys(JOB_TOOLS).filter((name) => JOB_TOOLS[name].jobs.includes(work.job)),
  );
  const register = server.registerTool.bind(server) as (name: string, config: { inputSchema?: object }, run: ToolRun) => unknown;
  let lastBuild: DesignBuildStatus | undefined;
  // Leaves out what the job does not need, and holds the rest to the film and to files nobody else is writing.
  server.registerTool = ((name: string, config: { inputSchema?: object }, run: ToolRun) => {
    if (!missing.delete(name)) return undefined;
    const { writes, uses, changes, noFilm, doing } = JOB_TOOLS[name];
    const names = FILM_ARGUMENTS.filter((argument) => argument in (config.inputSchema ?? {}));
    if (names.length === 0 && !noFilm) throw new Error(`the tool ${name} does not say which film it works on (${FILM_ARGUMENTS.join(", ")})`);
    return register(name, config, async (args, extra) => {
      const other = names.find((argument) => args[argument] !== film);
      if (other) return reply(`Your job is in the film "${film}"; you may not touch "${String(args[other])}".`, true);
      const refused = team.refuseTool(id, name);
      if (refused) return reply(refused, true);
      const scene = [args.sceneId, args.shotId, args.shot].find((one) => typeof one === "string") as string | undefined;
      team.doing(id, doing, scene);
      for (const file of uses ?? []) {
        const writer = team.writerOf(id, file);
        if (writer) return taken(writer, file);
      }
      for (const file of writes?.(args) ?? []) {
        const writer = team.takeFile(id, file);
        if (writer) return taken(writer, file);
      }
      // The script as it was before the answer: a save of the owner in between is then noticed.
      const script = readScriptText(packageDir(film));
      if (!changes) {
        const out = await run(args, extra);
        if (fileName(args.path) === SCRIPT && !out.isError) seen.set(SCRIPT, script);
        if (name === "aideos_change_spoken_line" && !out.isError) team.noteScriptOffered(id);
        if (name === "aideos_design_check" && !out.isError) team.noteChecked(id);
        return out;
      }
      const done = await team.change(id, name, () => run(args, extra), (out) => out.isError === true);
      if ("busy" in done) return reply(`Wait: the ${done.busy.job} job is changing the film right now (${done.busy.now ?? "working"}). Nothing was changed. Call this again in a moment.`);
      const { out, takenBack } = done;
      if (name === "aideos_write_script" && !out.isError) seen.set(SCRIPT, readScriptText(packageDir(film)));
      if (name !== "aideos_design_build" || !out.isError) return out;
      return { ...out, content: [...out.content, ...afterFailedBuild(film, lastBuild, takenBack, false).map((line) => ({ type: "text" as const, text: line }))] };
    });
  }) as McpServer["registerTool"];

  registerDesignTools(server, {
    maxReadBytes: MAX_FIND_BYTES,
    onBuild: (status) => { lastBuild = status; },
    storyboardFormat: () => resolveStoryboardFormat(film, work.makes, work.what),
  });
  registerFilmFileTools(server);
  registerStoryboardTools(server);
  registerEditTools(server, { undoStep: () => team.undoStep(id) });
  registerTakeTools(server, { handoverDirs: [folder] });
  registerToolboxTools(server);
  registerScriptTool(server, { lastRead: () => seen.get(SCRIPT), ownerApproved: () => Boolean(team.running(id)?.work.said?.length) });
  registerSpokenLineTool(server, (filmId, plan) => offerTeamLine(filmId, id, plan));
  server.registerTool(
    "aideos_ask_owner",
    {
      title: "Ask the owner",
      description: "Puts one question to the owner of the film. Only for what only the owner can know: never for facts already in channel settings (such as the end-card handle) or vision.json, never for your own mistake that you can undo or repair, and never to ask permission for another check while full checks remain. Call it once, then stop: you go on with their answer.",
      inputSchema: {
        filmId: z.string(),
        question: z.string().min(1).max(1000).describe("The question in plain words, with the possible answers when there are some"),
        answers: z.array(z.string().trim().min(1).max(400)).max(4).default([]).describe("Ready answers in the owner's words, each complete enough to act on; they appear as buttons, and the owner can also write something else"),
        mayStay: z.array(z.number().int()).max(40).default([]).describe("The numbers of open faults the owner may leave as they are. The Studio names them below your question; only a fault asked about here can be left"),
      },
    },
    ({ question, mayStay, answers }) => {
      const unknown = team.ask(id, question, mayStay, answers);
      if (unknown !== null) return reply(`Nothing was asked: there is no open fault ${unknown}.`, true);
      return reply("The owner will see your question. Stop now; you go on with their answer.");
    },
  );
  server.registerTool(
    "aideos_check_film",
    {
      title: "Check the whole film",
      description: "Draws the whole film in one format, measures it and asks the export gate: sound, captions, text at the edges, timing. It takes minutes: this answers with how far it is, and you call it again until it is done. Then you get every fault and a sheet with stills of the drawn film. Only for a film that changed much or when the owner wants it; at most three times for one wish. It exports nothing.",
      inputSchema: { filmId: z.string(), format: z.enum(["long", "reel"]).default("long").describe("long is the wide 16:9 film, reel the tall 9:16 one. Only the one the owner works on, unless they want both") },
    },
    ({ filmId, format }) => guarded(async () => {
      const cheap = checkFilmDesignById(filmId).findings.filter(({ severity }) => severity === "error");
      if (cheap.length > 0) return reply(`Nothing was drawn yet, because the film has faults that show without it:\n${cheap.slice(0, 20).map(({ where, message }) => `- ${where}: ${message}`).join("\n")}\n${work.solo ? "Repair them first before running the full check." : "End and name them, so they are repaired first."}`, true);
      const result = await team.check(id, format);
      if (typeof result === "string") return reply(result, true);
      const { check, sheet, measured, earlier, left } = result;
      if (check.waits) return reply(`The check has not begun yet: ${check.waits}. It begins by itself as soon as it can. Call this again.`);
      if (check.state === "running") return reply(`The film is being checked: ${check.percent ?? 0} %. Call this again.`);
      if (check.state === "old") return reply("The film was changed while it was checked, so what was found does not count. Check it again when nobody changes it any more.", true);
      const faults = measured.length > 0 ? `The tools found:\n${measured.map((fault) => `- ${fault}`).join("\n")}` : "The tools found nothing.";
      const again = earlier.length > 0 ? `\n\nThese faults were seen earlier. Look at the place of each one, and answer for every one in aideos_note_stills whether it is gone or still there. One without an answer counts as open:\n${earlier.map((fault) => `- ${faultLine(fault)}`).join("\n")}` : "";
      const stay = left.length > 0 ? `\n\nThe owner leaves these as they are, and only these; do not name them again:\n${left.map((fault) => `- ${faultLine(fault)}`).join("\n")}` : "";
      const words = `${faults}${again}${stay}\n\n${sheet ? `The sheet shows these seconds, row by row: ${sheet.seconds.join(", ")}. ` : ""}Look for cut off or overlapping text, things outside the picture, empty pictures, and captions over something important; look closer with aideos_look_at_film. Then call aideos_note_stills.`;
      return reply([{ type: "text", text: words }, ...(sheet && fs.existsSync(sheet.file) ? [{ type: "image" as const, data: fs.readFileSync(sheet.file).toString("base64"), mimeType: "image/jpeg" }] : []), ...(await placesOf(filmId, format, earlier))]);
    }),
  );
  server.registerTool(
    "aideos_note_stills",
    {
      title: "Say what the stills show",
      description: "After aideos_check_film: the faults you saw in the pictures, each with its second, or an empty list when you looked and found none, and for every fault seen earlier whether it is gone. Without this the check does not count as passed. Also for a fault you saw in the cheap look when you do not check the whole film: say the format then, and the next check asks for it.",
      inputSchema: {
        filmId: z.string(),
        faults: z.array(z.object({ atSec: z.number().min(0), what: z.string().trim().min(1).max(300) })).max(40).describe("Only what you see for the first time"),
        earlier: z.array(z.object({ fault: z.number().int().describe("The number of the fault"), now: z.enum(["gone", "still there"]) })).max(40).default([]).describe("One answer for each fault that aideos_check_film says was seen earlier. gone only when you looked at that second and the fault is not in the picture any more"),
        format: z.enum(["long", "reel"]).optional().describe("Only without a check: the format you saw the faults in"),
      },
    },
    ({ faults, earlier, format }) => {
      const { check, same } = team.looked(id, { faults, earlier }, format);
      const fixStep = work.solo ? "Repair each fault and check again." : "End and name each fault with its second and the job that should repair it.";
      if (!check && format && faults.length > 0) return reply(`Noted for the next check. This was no check of the film. ${fixStep}`);
      if (!check) return reply("There is no check of the film as it is now. Call aideos_check_film first, or say the format when you only looked at a few moments.", true);
      if (same.length > 0) return reply(`Fault ${same.join(" and ")} cannot be gone: the film is the same as when it was seen. The check did not pass. Look at that second again and answer "still there", or ${work.solo ? "repair it" : "end and name it"}; if it is no fault, only the owner can leave it.`, true);
      return reply(check.passed ? "Noted: the film passes the check." : `Noted. ${check.faults.length} ${check.faults.length === 1 ? "fault is" : "faults are"} open. ${work.solo ? "Repair each fault and check again." : "End and name each with its second and the job that should repair it."}`);
    },
  );
  server.registerTool(
    "aideos_give_job",
    {
      title: "Give a job",
      description: "Gives one job to the one the owner chose for it, who starts as soon as there is a place. They see the film's files and what you write here, nothing else. Give all jobs that can be done now, then end your turn: you are called again with their notes when all of them have ended.",
      inputSchema: {
        filmId: z.string(),
        job: z.enum(["script", "pictures", "flow", "review"]),
        what: z.string().trim().min(1).max(8000).describe("What is wanted, complete enough for somebody who has not heard the owner: which scenes, what must stay, when it is good"),
      },
    },
    async ({ job, what }) => {
      try {
        const given = await team.give(id, job, what);
        return reply(`Given to ${CONNECTION_LABEL[given.seat.agent]} (id ${given.id}). End your turn when you have given everything that can be done now.`);
      } catch (error) {
        return reply(`The job was not given: ${error instanceof Error ? error.message : String(error)}`, true);
      }
    },
  );
  server.registerTool(
    "aideos_job_result",
    {
      title: "See how a job stands",
      description: "Says how a job you gave stands now and, when it has ended, its note. Do not wait here for a job to end: end your turn and you are called again.",
      inputSchema: { filmId: z.string(), id: z.string().describe("The id aideos_give_job gave") },
    },
    ({ id: jobId }) => {
      const given = team.given(id, jobId);
      if (!given) return reply("You gave no such job.", true);
      return reply([`${JOB_LABEL[given.job]}: ${given.state}`, given.now, given.question && `It asked the owner: ${given.question}`, noteOf(given)].filter(Boolean).join("\n"));
    },
  );
  if (missing.size > 0) throw new Error(`no such tools for the job ${work.job}: ${[...missing].join(", ")}`);
  return server;
}

/** Read-only tools exposed to the Test Swim stills reviewer: inspection only, never any file or film edit tool. */
const SWIM_REVIEW_TOOLS = new Set(["aideos_read_file", "aideos_find_in_file", "aideos_look_at_film", "aideos_edit_context"]);

/** Builds a strictly read-only MCP server scoped to one film for the Test Swim stills reviewer. */
export function createSwimReviewMcpServer(film: string): McpServer {
  const server = new McpServer({ name: "aideos", version: "1.0.0" }, { instructions: "Read-only inspection tools for the Test Swim stills check of one film." });
  const register = server.registerTool.bind(server) as (name: string, config: { inputSchema?: object }, run: ToolRun) => unknown;
  server.registerTool = ((name: string, config: { inputSchema?: object }, run: ToolRun) => {
    if (!SWIM_REVIEW_TOOLS.has(name)) return undefined;
    const names = FILM_ARGUMENTS.filter((argument) => argument in (config.inputSchema ?? {}));
    return register(name, config, async (args, extra) => {
      const other = names.find((argument) => args[argument] !== film);
      if (other) return reply(`This Test Swim review is read-only for "${film}"; you may not read "${String(args[other])}".`, true);
      return run(args, extra);
    });
  }) as McpServer["registerTool"];
  registerDesignTools(server, { maxReadBytes: MAX_FIND_BYTES });
  registerFilmFileTools(server);
  registerEditTools(server);
  return server;
}
