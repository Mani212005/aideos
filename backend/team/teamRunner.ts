/**
 * File Description: Does the work of the owner's teams. Each piece of work is one session of the maker the owner put in that seat, in a folder of its own. Several run at once, within the Studio's limit on agent programs, and only one Lead at a time, so Leads can never take every place and wait for jobs that then cannot start. A maker that is signed out or has no allowance left never loses the work: it waits with the reason, and goes on when the owner gives the job to another seat or the maker works again. Nothing here ever chooses another maker. A Lead gives jobs and ends its turn; the Studio calls it again with their notes, and stops for the owner after the script and before the export where the owner wants that.
 * Inputs and outputs: a film, a job and what is wanted; a stop; an answer of the owner -> the work list of that film with its states, told to whoever listens, and kept in work.json.
 * Used by: backend/team/routes.ts, backend/team/teamRunner.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addTokenUsage, CONNECTION_LABEL, type AgentAlternative, type Job } from "../agentRun/connectionTypes";
import { takeProgramSlot } from "../agentRun/programSlots";
import { trackAgentStop } from "../agentRun/processGroup";
import type { runSeat } from "../agentRun/seatRun";
import { missingSpaceSentence } from "../diskRoom";
import type { checkFilm, CheckOutcome, Sheet } from "../filmCheck/studioCheck";
import { filmMark } from "../filmCheck/studioCheck";
import { AgentWrites, takeBackAfterKill, type AgentUndoResult } from "../filmWatch/agentWrites";
import { VOICED, WorkRecord } from "../filmWatch/workRecord";
import { autoCheckpointFilm } from "../filmVersions/store";
import { readPackageFilm } from "../pipeline/filmStore";
import { readReelFilm } from "../reelCut/store";
import { isDesigned } from "../scriptToFilm";
import { readVision } from "../vision/store";
import { voiceForShape } from "../../src/vision";
import type { StoryboardFrame } from "../../src/storyboard/storyboardTypes";
import {
  interruptStoryboardDraw,
  readStoryboard,
  retryStoryboardInstructions,
} from "../storyboard/storyboardStore";
import { DISK_FULL_MESSAGE, isDiskFullError, saysRecorded, type RecordedAnswerOutcome } from "./recordedIntent";
import { recordingsNote, refuseYes, scriptQuestion, scriptStop, markVoiceless } from "./scriptStop";
import { resolveStoryboardFormat, storyboardQuestion, storyboardStop } from "./storyboardStop";
import { earlierFaults, LEAVE_THEM, leaveQuestion, noteSeen, openLines, ownerLeaves, type Seen, type SeenFault } from "./seenFaults";
import { TeamRefusal, type TeamStore } from "./teamStore";
import { isOneWorkerTeam, JOB_LABEL, type FilmCheck, type ScriptStop, type Seat, type Shape, type Work } from "./types";
import { copiesOf, isUnfinished, loadWork, saveWork, STUDIO_CLOSED, unbuiltOf } from "./workStore";

/** The most lines one job hands to the next; empty ones do not count. */
const HAND_OVER_LINES = 10;
const HAND_OVER_CHARACTERS = 2000;
/** How often work that waits for its maker looks whether that maker works again. */
const LOOK_AGAIN_MS = 60 * 1000;
/** How long a change of the film waits for another job's change before its agent is told to come back later: well below the time after which agents give up on a tool. */
const CHANGE_WAIT_MS = 20 * 1000;
const TAKEN_BACK = "What was changed in the design after its last build that passed was taken back, because the film does not have it.";
/** The most jobs a Lead gives before the owner says something again, so a team that goes in circles does not eat an allowance. */
const JOBS_PER_WISH = 12;
/** The most whole checks of the film before the owner says something again: each one costs minutes of the Mac and a part of an allowance. */
const CHECKS_PER_WISH = 3;
/** How long a tool call waits for a check before it says how far it is. */
const CHECK_WAIT_MS = 25 * 1000;

/** What the owner is asked before the export. */
const EXPORT_QUESTION = "The team has stopped so you can look at the film. Export it when you like it, or say what should change.";
const SOLO_EXPORT_QUESTION = "Stopped so you can look at the film. Export it when you like it, or say what should change.";
/** Tools that require an approved script (and voice, when not voiceless) before a solo worker may call them. */
const POST_SCRIPT_TOOLS: ReadonlySet<string> = new Set([
  "aideos_storyboard_brief",
  "aideos_write_storyboard_frame",
  "aideos_finish_storyboard",
  "aideos_look_brief",
  "aideos_look_check",
  "aideos_design_brief",
  "aideos_write_file",
  "aideos_change_file",
  "aideos_design_build",
  "aideos_edit_film",
  "aideos_check_film",
  "aideos_note_stills",
  "aideos_trace_picture",
  "aideos_add_picture",
  "aideos_add_clip",
  "aideos_pin_take",
]);
/** Tools that require an approved or skipped storyboard before a solo worker may call them. */
const POST_STORYBOARD_TOOLS: ReadonlySet<string> = new Set([
  "aideos_write_file",
  "aideos_change_file",
  "aideos_design_build",
  "aideos_edit_film",
  "aideos_check_film",
  "aideos_note_stills",
  "aideos_trace_picture",
  "aideos_add_picture",
  "aideos_add_clip",
  "aideos_pin_take",
]);
/** What stands with the second shape while the first is made. */
const AFTER_OTHER: Record<Shape, string> = { long: "Starts after the Short", reel: "Starts after the wide film" };

// The shape a wish makes. Always keeps Short-only films on "reel"; otherwise honors work.makes or names of the Short.
const shapeOf = (film: string, work: Work): Shape => resolveStoryboardFormat(film, work.makes, work.what);

/** Uses the owner's waiting recording of one shape, and says whether that shape now speaks with it. */
export type AttachShapeTake = (film: string, shape: Shape) => Promise<boolean>;

/** Why a maker cannot work now, and who could. */
export interface SeatRefusal {
  message: string;
  alternatives: AgentAlternative[];
}

/** What the runner needs from the Studio; tests pass stand-ins. */
export interface TeamRunnerDeps {
  teams: Pick<TeamStore, "read" | "folder">;
  runSeat: typeof runSeat;
  /** The settings every turn has in common: environment, time limits. */
  turn: Omit<Parameters<typeof runSeat>[0], "agent" | "model" | "effort" | "prompt" | "mcpUrl" | "scratch" | "onWorkDir" | "conversation">;
  /** The address of the aideos tools for one piece of work, or null while the Studio does not know its own address. */
  toolsUrl: (workId: string) => string | null;
  /** Says why the maker of a seat cannot work: not ticked, not connected, no allowance. Null when it can. */
  refuseSeat: (seat: Seat) => Promise<SeatRefusal | null>;
  /** Says who else works on a film now, in a sentence for the owner, or null. */
  busyWith: (film: string) => string | null;
  prompt: (film: string, work: Work) => string;
  checkFilm: typeof checkFilm;
  /** The sentence for a check that has to wait for room on the disk, or null when there is room. */
  roomShort?: (film: string, format: FilmCheck["format"]) => string | null;
  /** Attaches the newest usable recording when the owner says in chat that they recorded it. */
  useRecording?: (film: string) => Promise<RecordedAnswerOutcome>;
  /** Synthesizes a computer voice automatically for an Auto-mode pasted script (never called for own-recording). */
  synthesizeVoice?: (film: string, shape: Shape, voice: "cloned-voice" | "other-voice") => Promise<void>;
  tmpDir?: string;
  lookAgainMs?: number;
  changeWaitMs?: number;
  checkWaitMs?: number;
}

/** How a tool that changes the film ended: with its answer, or because another job is at it. */
export type Changed<T> = { out: T; takenBack: boolean } | { busy: Work };

// One piece of work with what only the running Studio knows about it.
interface Task {
  film: string;
  work: Work;
  /** Set while an agent works on it or waits for a place. */
  abort?: AbortController;
  /** Set while its maker cannot work. */
  held?: boolean;
  /** The agent's own session, to go on with after an answer, and the maker it belongs to. */
  session?: { agent: Seat["agent"]; id: string };
  /** What to say when it goes on, instead of the whole order. */
  next?: string;
  /** Where the agent really works and leaves the pictures it made; the driver says so when it is another folder. */
  workDir?: string;
  /** Its own empty folder, the same for every turn because an agent finds its session by folder. */
  folder?: string;
  /** The question it asked in this turn. */
  asked?: string;
  /** The ready answers to it. */
  choices?: string[];
  /** The faults the owner may leave as they are with their answer to that question. */
  mayStay?: SeenFault[];
  /** Of a job a Lead gave: the Lead has read how it ended. */
  told?: boolean;
  /** Of a Lead: it ended its turn and is called again when its jobs are over. */
  awaits?: boolean;
  /** Set when the disk had no room to draw the film: this work goes on once there is. */
  needsRoom?: FilmCheck["format"];
  /** Plain sentence captured when a disk-low check refusal immediately ended the running turn. */
  roomStopMessage?: string;
  /** Of a Lead: the messages the owner wrote that no turn of it has read yet. */
  unread?: Set<string>;
  /** Of a Lead: how many jobs it gave since the owner last said something. */
  given?: number;
  /** Of a Lead: a script the owner has not agreed to yet. */
  scriptOpen?: boolean;
  /** Of a Lead: the owner was asked about that script and has not said yes yet, only something in words. */
  scriptAsked?: boolean;
  /** Of a solo worker: it wrote or offered a script in this turn and must pause for the owner if required. */
  wroteScript?: boolean;
  /** Of a Lead or solo worker: something in the film changed since the owner last looked at it as finished. */
  changedFilm?: boolean;
  /** Of a solo worker: it changed the film at least once in this wish, so it becomes ready to export. */
  didChangeFilm?: boolean;
  /** Of the piece of work a wish began with: how many whole checks were made since the owner last said something. */
  checks?: number;
  /** Of that same piece of work: every fault somebody saw in the film. */
  faults?: SeenFault[];
  /** The whole check that runs now, and what stops it. */
  checking?: { stop: AbortController; over: Promise<string | null> };
  /** What the tools found in the last check. */
  measured?: string[];
  /** The sheet with the stills of the last check. */
  sheet?: Sheet;
  /** What this turn writes into the film. */
  writes?: AgentWrites;
  /** Files of the film as this work last read or wrote them, by name. */
  seen: Map<string, string>;
  /** What the whole work changed, to take it back. */
  record?: WorkRecord;
  /** True once this wish saved an automatic checkpoint before touching the film. */
  checkpointed?: boolean;
}

/** A check as the agent that asked for it sees it. */
interface CheckNow {
  check: FilmCheck;
  sheet?: Sheet;
  /** What the tools found. */
  measured: string[];
  /** The faults seen earlier in this wish that the agent has to answer for. */
  earlier: SeenFault[];
  /** The faults the owner leaves as they are. */
  left: SeenFault[];
}

/** The teams at work. */
export class TeamRunner {
  private readonly deps: TeamRunnerDeps;
  private readonly tasks = new Map<string, Task[]>();
  private readonly listeners = new Map<string, Set<(work: Work[]) => void>>();
  private readonly anyListeners = new Set<(film: string, work: Work[]) => void>();
  /** Which work holds which file, by film and file name. */
  private readonly files = new Map<string, string>();
  /** Who changes a film right now; everybody else of that film waits for them. */
  private readonly changing = new Map<string, { task: Task; over: Promise<void> }>();
  /** In-flight recording-attach answers keyed by film:workId so a concurrent double send never attaches twice. */
  private readonly pendingRecordings = new Map<string, Promise<Work>>();
  private lookAgain: ReturnType<typeof setTimeout> | undefined;
  private idle: Array<() => void> = [];

  // Plain fields rather than parameter properties: the editor build allows only erasable syntax.
  constructor(deps: TeamRunnerDeps) {
    this.deps = deps;
  }

  /** The work of a film, oldest first. */
  list(film: string): Work[] {
    return this.of(film).map(({ work }) => ({ ...work, ...(work.check ? { check: asOfNow(film, work.check) } : {}) }));
  }

  /** Tells every change of a film's work, until the returned function is called. */
  listen(film: string, told: (work: Work[]) => void): () => void {
    const all = this.listeners.get(film) ?? new Set();
    this.listeners.set(film, all.add(told));
    return () => {
      all.delete(told);
      if (all.size === 0) this.listeners.delete(film);
    };
  }

  /** Tells every change of any film's work, until the returned function is called. */
  listenAll(told: (film: string, work: Work[]) => void): () => void {
    this.anyListeners.add(told);
    return () => {
      this.anyListeners.delete(told);
    };
  }

  /** Gives a job to the seat the owner chose for it. Refused in a sentence when that maker cannot work or somebody else works on the film. */
  async start(
    film: string,
    job: Job,
    what: string,
    by?: string,
    options?: {
      scriptAccepted?: true;
      useRecording?: (film: string) => Promise<RecordedAnswerOutcome>;
      makes?: Shape;
      after?: string;
    },
  ): Promise<Work> {
    const tasks = this.of(film);
    if (!this.deps.toolsUrl("")) throw new TeamRefusal(409, "The Studio is still starting. Try again in a moment.");
    const team = this.deps.teams.read(film).team;
    const seat = team[job];
    const solo = job === "orchestrator" && !by && isOneWorkerTeam(team);
    const refused = await this.deps.refuseSeat(seat);
    if (refused) throw new TeamRefusal(409, refused.message);
    const busy = this.deps.busyWith(film);
    if (busy) throw new TeamRefusal(409, busy);
    // If the owner starts a wish saying they already recorded the film and a usable take exists, attach it first so the team never asks for it again.
    let scriptAccepted = options?.scriptAccepted === true;
    const attach = options?.useRecording ?? this.deps.useRecording;
    if (job === "orchestrator" && !by && saysRecorded(what) && attach) {
      const stop = scriptStop(film);
      if (stop.needs !== "nothing" && stop.takes?.length) {
        const outcome = await attach(film);
        if (outcome.status === "disk_full") throw new TeamRefusal(507, outcome.message);
        if (outcome.status === "needs_approval") {
          const work: Work = {
            id: crypto.randomUUID(),
            job,
            seat,
            state: "needs_you",
            what,
            script: stop,
            question: outcome.message,
            ...(solo ? { solo: true as const } : {}),
            ...(options?.makes ? { makes: options.makes } : {}),
          };
          tasks.push({ film, work, seen: new Map(), scriptOpen: true, scriptAsked: true });
          this.changed(film);
          return { ...work };
        }
        if (outcome.status === "attached" && scriptStop(film).needs === "nothing") scriptAccepted = true;
      }
    }
    // Auto mode with a pasted finished script: synthesize a chosen computer voice automatically (never for own-recording),
    // or pause immediately for the owner's recording without rewriting their words.
    const targetShape: Shape = resolveStoryboardFormat(film, options?.makes, what);
    if (job === "orchestrator" && !by && scriptAccepted) {
      const visionAnswers = readVision(film)?.answers;
      const wantedVoice = voiceForShape(visionAnswers, targetShape);
      let currentStop = scriptStop(film, targetShape);
      if (
        currentStop.needs === "voice" &&
        (wantedVoice === "cloned-voice" || wantedVoice === "other-voice") &&
        this.deps.synthesizeVoice
      ) {
        await this.deps.synthesizeVoice(film, targetShape, wantedVoice);
        currentStop = scriptStop(film, targetShape);
      }
      if (currentStop.needs === "recording") {
        const work: Work = {
          id: crypto.randomUUID(),
          job,
          seat,
          state: "needs_you",
          what,
          scriptAccepted: true,
          script: currentStop,
          question: scriptQuestion(currentStop),
          ...(solo ? { solo: true as const } : {}),
          ...(options?.makes ? { makes: options.makes } : {}),
        };
        tasks.push({ film, work, seen: new Map(), scriptOpen: true, scriptAsked: true });
        this.changed(film);
        return { ...work };
      }
    }
    const work: Work = {
      id: crypto.randomUUID(),
      job,
      seat,
      state: "waiting",
      what,
      ...(by ? { by } : {}),
      ...(solo ? { solo: true as const } : {}),
      ...(scriptAccepted ? { scriptAccepted: true } : {}),
      ...(options?.makes ? { makes: options.makes } : {}),
      ...(options?.after ? { after: options.after, now: AFTER_OTHER[options.makes ?? "reel"] } : {}),
    };
    tasks.push({ film, work, seen: new Map() });
    this.changed(film);
    this.pump();
    return { ...work };
  }

  /** Gives a job for a running Lead. Refused in a sentence the Lead can tell the owner. */
  async give(leadId: string, job: Exclude<Job, "orchestrator">, what: string): Promise<Work> {
    const lead = this.find(leadId);
    if (!lead?.abort || lead.abort.signal.aborted) throw new TeamRefusal(409, "Your work is over.");
    if (lead.work.solo) throw new TeamRefusal(409, "You are the only worker on this film; do the work yourself instead of giving jobs.");
    if (job === "script" && lead.work.scriptAccepted) throw new TeamRefusal(409, "The owner already approved the script and voice. Keep their spoken words exactly as written and give pictures, flow, or review jobs instead.");
    const shape = shapeOf(lead.film, lead.work);
    const currentScriptStop = scriptStop(lead.film, shape);
    if (job !== "script" && currentScriptStop.needs === "recording") {
      lead.scriptAsked = true;
      throw new TeamRefusal(
        409,
        `The owner chose to record ${shape === "reel" ? "the Short" : "this film"} in their own voice. End your turn so they can record it first; you are called again once it is recorded.`,
      );
    }
    if (job !== "script" && (lead.scriptOpen || currentScriptStop.takes)) throw new TeamRefusal(409, "The owner reads the script and says yes to it with a button before anybody goes on with it. End your turn; they are asked, and you are called again.");
    const sb = storyboardStop(lead.film, shape);
    if (sb.required && sb.needs !== "ready" && scriptStop(lead.film, shape).needs === "nothing") {
      if (job === "flow" || job === "review") {
        throw new TeamRefusal(
          409,
          "The owner must review and approve the storyboard before movement or checks can start. Give the pictures job to draw the storyboard, then end your turn.",
        );
      }
      if (job === "pictures" && sb.needs === "review") {
        throw new TeamRefusal(
          409,
          "The storyboard is ready for the owner to review. End your turn and wait for their decision.",
        );
      }
    }
    if ((lead.given ?? 0) >= JOBS_PER_WISH) throw new TeamRefusal(409, `You have given ${JOBS_PER_WISH} jobs for this wish. Ask the owner whether the team should go on.`);
    // Noted before the start waits for the maker, so that several calls at once are held to the same limits.
    const { scriptOpen } = lead;
    lead.given = (lead.given ?? 0) + 1;
    if (job === "script") lead.scriptOpen ||= this.deps.teams.read(lead.film).stops.afterScript;
    try {
      const work = await this.start(lead.film, job, what, leadId, { makes: shape });
      // The owner may have stopped the Lead while its job was starting.
      if (!lead.abort || lead.abort.signal.aborted) this.stop(lead.film, work.id);
      return work;
    } catch (error) {
      lead.given--;
      lead.scriptOpen = scriptOpen;
      throw error;
    }
  }

  /** Enforces the owner's script and storyboard stops for a solo worker calling tools directly. Returns a refusal sentence, or null when allowed. */
  refuseTool(id: string, tool: string): string | null {
    const task = this.find(id);
    if (!task?.work.solo) return null;
    if (tool === "aideos_write_script" && task.work.scriptAccepted) {
      return "The owner already approved the script and voice. Keep their spoken words in script.md exactly as written and go on with the visuals, movement, and check.";
    }
    const shape = shapeOf(task.film, task.work);
    const script = scriptStop(task.film, shape);
    if (POST_SCRIPT_TOOLS.has(tool) && script.needs === "recording") {
      task.scriptAsked = true;
      return `The owner chose to record ${shape === "reel" ? "the Short" : "this film"} in their own voice. End your turn so they can record it first; you will continue in this same session once it is recorded.`;
    }
    if (
      POST_SCRIPT_TOOLS.has(tool) &&
      (task.scriptOpen || (task.wroteScript && script.needs !== "nothing") || (!task.work.scriptAccepted && script.takes !== undefined))
    ) {
      return "The owner reads the script and says yes to it with a button before drawing or filming begins. End your turn now; they will be asked, and you will continue in this same session.";
    }
    const sb = storyboardStop(task.film, shape);
    if (sb.required && sb.needs !== "ready" && script.needs === "nothing") {
      if (POST_STORYBOARD_TOOLS.has(tool)) {
        return "The owner must review and approve the storyboard before visuals, movement, or checks can start. Draw the storyboard with aideos_storyboard_brief, aideos_write_storyboard_frame and aideos_finish_storyboard, then end your turn.";
      }
      if ((tool === "aideos_write_storyboard_frame" || tool === "aideos_finish_storyboard") && sb.needs === "review") {
        return "The storyboard is ready for the owner to review. End your turn and wait for their decision.";
      }
    }
    return null;
  }

  /** Marks that a solo worker offered a spoken line change so it pauses for the owner at the end of its turn. */
  noteScriptOffered(id: string): void {
    const task = this.find(id);
    if (!task?.work.solo) return;
    task.wroteScript = true;
    task.scriptOpen ||= this.deps.teams.read(task.film).stops.afterScript;
  }

  /** Marks that a solo worker ran a clean design check after its latest change. */
  noteChecked(id: string): void {
    const task = this.find(id);
    if (!task?.work.solo) return;
    task.work.checked = true;
    this.changed(task.film);
  }

  /** How a job stands that this Lead gave, or null when it gave no such job. */
  given(leadId: string, id: string): Work | null {
    const task = this.jobsOf(leadId).find((one) => one.work.id === id);
    return task ? { ...task.work } : null;
  }

  /** Stops one piece of work, also one that waits or asks, and with a Lead the jobs it gave. False when it is not there or already over. */
  stop(film: string, id: string): boolean {
    const task = this.of(film).find((one) => one.work.id === id);
    if (!task || !isUnfinished(task.work)) return false;
    if (task.abort) task.abort.abort();
    else this.end(task, "stopped");
    for (const job of this.jobsOf(id)) this.stop(film, job.work.id);
    // What was to come after it was part of the same wish of the owner.
    for (const next of this.followersOf(id)) this.stop(film, next.work.id);
    this.pump();
    return true;
  }

  /** Stops everything a film's team does; says how many pieces of work that were. */
  stopAll(film: string): number {
    const open = this.of(film).filter((task) => isUnfinished(task.work));
    for (const task of open) this.stop(film, task.work.id);
    return open.length;
  }

  /**
   * Takes what the owner writes while a team is at this film: the Lead reads it at its next step. Returns that Lead's work, or
   * null when no team is at the film. Without a Lead (the owner gave one job alone), one is queued behind that job.
   */
  tell(film: string, words: string, messageId: string): string | null {
    const lead = this.openLeads(film)[0];
    if (lead) {
      const heading = lead.work.solo ? "The owner wrote while you were working:" : "The owner wrote while the team was working:";
      lead.next = [lead.next, `${heading}\n${words}`].filter(Boolean).join("\n\n");
      (lead.unread ??= new Set()).add(messageId);
      lead.given = lead.checks = 0;
      this.changed(film);
      this.pump();
      return lead.work.id;
    }
    const job = this.of(film).find(({ work }) => isUnfinished(work));
    if (!job) return null;
    const team = this.deps.teams.read(film).team;
    const solo = isOneWorkerTeam(team);
    const work: Work = {
      id: crypto.randomUUID(),
      job: "orchestrator",
      seat: team.orchestrator,
      state: "waiting",
      what: words,
      after: job.work.id,
      now: "Starts after the job that runs now",
      ...(solo ? { solo: true as const } : {}),
    };
    this.of(film).push({ film, work, seen: new Map(), unread: new Set([messageId]) });
    this.changed(film);
    this.pump();
    return work.id;
  }

  /** Whether the Lead still has to read a message the owner wrote, or has read it and is still at work; null once it is through. */
  heard(film: string, leadId: string, messageId: string): "unread" | "read" | null {
    const lead = this.of(film).find((task) => task.work.id === leadId);
    if (!lead || !isUnfinished(lead.work)) return null;
    return lead.unread?.has(messageId) ? "unread" : "read";
  }

  /** Gives the owner's answer to work that asked something; it goes on in its own session. */
  answer(film: string, id: string, text: string): Work {
    const task = this.of(film).find((one) => one.work.id === id);
    if (!task) throw new TeamRefusal(404, "There is no such work in this film.");
    if (task.work.state !== "needs_you") throw new TeamRefusal(409, "This work is not waiting for an answer.");
    task.next = `${task.next ? `${task.next}\n\n` : ""}The owner was asked: ${task.work.question}\nThe owner answered: ${text}${task.mayStay ? `\n${ownerLeaves(task.mayStay, text)}` : ""}`;
    delete task.mayStay;
    task.work.said = [...(task.work.said ?? []), { at: new Date().toISOString(), text }];
    this.goOn(task);
    return { ...task.work };
  }

  /**
   * Answers work waiting on the owner. When the work waits on a recording and the owner says in chat that they recorded it,
   * automatically uses a usable take (newest first) and advances the team instead of repeating the same question.
   * Deduplicates concurrent or rapid duplicate sends so a double send never attaches twice.
   */
  async answerWithRecording(
    film: string,
    id: string,
    text: string,
    useRecording?: (film: string) => Promise<RecordedAnswerOutcome>,
    attachShape?: AttachShapeTake,
  ): Promise<Work> {
    const key = `${film}:${id}`;
    const inflight = this.pendingRecordings.get(key);
    if (inflight && saysRecorded(text)) return inflight;

    const task = this.of(film).find((one) => one.work.id === id);
    if (!task) throw new TeamRefusal(404, "There is no such work in this film.");
    if (task.work.state !== "needs_you") {
      // Rapid double-send right after the first confirmation already attached and advanced the team.
      const lastSaid = task.work.said?.[task.work.said.length - 1];
      if (
        saysRecorded(text) &&
        lastSaid &&
        lastSaid.text.trim() === text.trim() &&
        Date.now() - Date.parse(lastSaid.at) < 10_000
      ) {
        return { ...task.work };
      }
      throw new TeamRefusal(409, "This work is not waiting for an answer.");
    }
    const attach = useRecording ?? this.deps.useRecording;
    if (!task.work.script || !saysRecorded(text) || !attach) {
      return this.answer(film, id, text);
    }
    const run = (async (): Promise<Work> => {
      // If the film already has its voice attached, accept immediately.
      const before = scriptStop(film, shapeOf(film, task.work));
      if (before.needs === "nothing") {
        task.work.said = [...(task.work.said ?? []), { at: new Date().toISOString(), text }];
        return this.agree(film, id, before.rev);
      }
      const outcome = await attach(film);
      if (outcome.status === "disk_full") {
        throw new TeamRefusal(507, outcome.message);
      }
      task.work.said = [...(task.work.said ?? []), { at: new Date().toISOString(), text }];
      if (outcome.status === "attached") {
        const used: Shape = outcome.attached.takeKind === "short" ? "reel" : "long";
        await this.useWideTake(film, used, attachShape);
        const now = scriptStop(film, shapeOf(film, task.work));
        if (now.needs === "nothing") {
          const nextStep = task.work.solo
            ? "The owner confirmed their recording and it is now attached to the film. Keep their spoken words exactly as written and go on with the storyboard, visuals, movement, and check."
            : "The owner confirmed their recording and it is now attached to the film. Keep their spoken words exactly as written and go on with pictures, flow, and review.";
          task.next = [task.next, nextStep].filter(Boolean).join("\n\n");
          const agreed = this.agree(film, id, now.rev);
          await this.makeShapes(film, used, attachShape);
          return agreed;
        }
        task.work.script = now;
        task.work.result = "Attached your latest recording, but some lines still need your voice before the team can go on.";
        task.work.question = now.lines?.length
          ? `Your latest recording is attached, and these lines still need your voice: ${now.lines.slice(0, 3).map((l) => `"${l}"`).join(", ")}.`
          : "Your latest recording is attached, and some lines still need your voice on the Script page.";
        this.changed(film);
        await this.makeShapes(film, used, attachShape);
        return { ...task.work };
      }
      task.work.script = scriptStop(film, shapeOf(film, task.work));
      if (outcome.status === "missing_lines") {
        task.work.result = outcome.message;
        task.work.question = outcome.message;
      } else if (outcome.status === "needs_approval" || outcome.status === "needs_action") {
        task.work.result = outcome.message;
        task.work.question = outcome.message;
      } else {
        const noTakeMsg = "No finished recording was found for this film yet. Record your voice on the Script page and click Use.";
        task.work.result = noTakeMsg;
        task.work.question = noTakeMsg;
      }
      this.changed(film);
      return { ...task.work };
    })();
    this.pendingRecordings.set(key, run);
    try {
      return await run;
    } finally {
      this.pendingRecordings.delete(key);
    }
  }

  /** Takes the owner's plain yes. Before the export it ends the wish: nobody has to be called to hear that. After a script the team goes on, when the yes belongs to the words of now and the voice says them; if not, it is refused and the question comes again as things stand. */
  agree(film: string, id: string, scriptRev?: string): Work {
    const task = this.of(film).find((one) => one.work.id === id);
    if (!task) throw new TeamRefusal(404, "There is no such work in this film.");
    const { script } = task.work;
    if (task.work.state === "needs_you" && script) {
      const refused = refuseYes(script, scriptStop(film, shapeOf(film, task.work)), scriptRev);
      if (refused) {
        this.askAboutScript(task);
        throw new TeamRefusal(409, refused);
      }
      task.scriptOpen = task.scriptAsked = task.wroteScript = false;
      markVoiceless(film);
      if (scriptStop(film, shapeOf(film, task.work)).needs === "nothing") task.work.scriptAccepted = true;
      const nextStep = task.work.solo
        ? "The owner has read the script and says yes. Keep their spoken words in script.md exactly as written and go on with the storyboard, visuals, movement, and check."
        : "The owner has read the script and says yes. Keep their spoken words in script.md exactly as written, skip the script job, and go on with pictures, flow, and review.";
      task.next = [task.next, nextStep].filter(Boolean).join("\n\n");
      this.goOn(task);
      return { ...task.work };
    }
    if (task.work.state !== "needs_you" || !task.work.readyToExport) throw new TeamRefusal(409, "This work is not waiting for your yes to the film.");
    this.end(task, "done");
    this.pump();
    return { ...task.work };
  }

  /** Takes the owner's recording as their yes to the words they spoke: a Lead that waited for it (or was still running the script job) goes on. False when none did, or when the film does not say all of the script yet. */
  recorded(film: string): boolean {
    const ready = (work: Work): boolean => scriptStop(film, shapeOf(film, work)).needs === "nothing";
    const tasks = this.of(film);
    const waiting = tasks.find(({ work }) => work.state === "needs_you" && work.script && !(work.script.needs === "nothing" && work.script.spoken) && ready(work));
    if (waiting) {
      const { rev } = scriptStop(film, shapeOf(film, waiting.work));
      this.agree(film, waiting.work.id, rev);
      return true;
    }
    // If a Lead or solo worker is currently running or awaiting a script job while the owner accepted script and voice directly, stop the script job and move on.
    const runningLead = tasks.find((task) => task.work.job === "orchestrator" && isUnfinished(task.work) && ready(task.work) && (task.scriptOpen || task.wroteScript || this.jobsOf(task.work.id).some((job) => job.work.job === "script" && isUnfinished(job.work))));
    if (!runningLead) return false;
    runningLead.work.scriptAccepted = true;
    runningLead.scriptOpen = runningLead.scriptAsked = runningLead.wroteScript = false;
    const nextStep = runningLead.work.solo
      ? "The owner has already approved the script and recorded the voice. Keep their spoken words in script.md exactly as written. Go straight to the storyboard, visuals, movement, and check."
      : "The owner has already approved the script and recorded the voice. Keep their spoken words in script.md exactly as written. Do not run the script job. Go straight to pictures, flow, and review.";
    runningLead.next = [runningLead.next, nextStep].filter(Boolean).join("\n\n");
    for (const job of this.jobsOf(runningLead.work.id)) {
      if (job.work.job === "script" && isUnfinished(job.work)) this.stop(film, job.work.id);
    }
    this.changed(film);
    this.pump();
    return true;
  }

  /**
   * Continues a waiting team, or starts one for an undesigned film with the owner's accepted script and voice (skipping the script
   * writer). A film that wants both shapes gets both made, one after the other: a voice that arrives while a team is at the other
   * shape is queued behind it, and `attachShape` takes the owner's waiting recording of the other shape. Keeps already-designed films untouched.
   */
  async startWithAcceptedVoice(
    film: string,
    takeKind: "long" | "short" = "long",
    attachShape?: AttachShapeTake,
  ): Promise<{ started: boolean; continued: boolean; refused?: string; work?: Work }> {
    const shape: Shape = takeKind === "short" ? "reel" : "long";
    await this.useWideTake(film, shape, attachShape);
    const continued = this.recorded(film);
    if (!continued && !this.speaks(film, shape)) return { started: false, continued: false };
    try {
      const work = continued ? undefined : await this.makeShape(film, shape);
      // Only a film that is being made now gets its shapes: a new voice on a finished film starts nothing by itself.
      if (work || continued) await this.makeShapes(film, shape, attachShape);
      return { started: work !== undefined, continued, ...(work ? { work } : {}) };
    } catch (error) {
      if (error instanceof TeamRefusal) return { started: false, continued, refused: error.message };
      throw error;
    }
  }

  // Whether a shape of the film has its voice and no design yet, so a team can make it.
  private speaks(film: string, shape: Shape): boolean {
    if (shape === "reel") {
      const reel = readReelFilm(film);
      return Boolean(reel?.voiceover?.src) && !isDesigned(reel!);
    }
    const doc = readPackageFilm(film);
    return doc !== null && !isDesigned(doc) && Boolean(doc.voiceover?.src) && scriptStop(film).needs === "nothing";
  }

  // Whether the film is wanted in this shape. A film that names no shapes is wanted in both.
  private wants(film: string, shape: Shape): boolean {
    const formats = readPackageFilm(film)?.production?.formats;
    return !formats || formats.includes(shape);
  }

  // The unfinished wishes of a film, oldest first.
  private openLeads(film: string): Task[] {
    return this.of(film).filter(({ work }) => work.job === "orchestrator" && isUnfinished(work));
  }

  // The wishes that wait for this one to be over.
  private followersOf(id: string): Task[] {
    return this.all().filter((task) => task.work.after === id && isUnfinished(task.work));
  }

  // Starts a Lead for one shape, behind the wish that is open now. Nothing when somebody makes that shape already.
  private async makeShape(film: string, shape: Shape): Promise<Work | undefined> {
    const open = this.openLeads(film);
    if (open.some(({ work }) => shapeOf(film, work) === shape)) return undefined;
    const before = open.at(-1);
    const filmDoc = readPackageFilm(film);
    const formats = filmDoc?.production?.formats;
    const voiceOff = filmDoc?.production?.voice === "off";
    const what = voiceOff
      ? (formats?.length === 1 && formats[0] === "reel"
          ? "Make my Short from my script."
          : shape === "reel"
            ? "Make the Short from my script."
            : "Make the film from my script.")
      : (formats?.length === 1 && formats[0] === "reel"
          ? "Make my Short from my script and my voice."
          : shape === "reel"
            ? "Make the Short from my script and my voice."
            : "Make the film from my script and my voice.");
    // A team that only waits for the owner's look at its finished shape is through: the next one must not wait for that click.
    if (before?.work.state === "needs_you" && before.work.readyToExport) this.end(before, "done", before.work.result);
    return this.start(film, "orchestrator", what, undefined, {
      scriptAccepted: true,
      makes: shape,
      ...(before && isUnfinished(before.work) ? { after: before.work.id } : {}),
    });
  }

  // When the Short's recording was used while a team is at a film of both shapes, a wide recording that waits is used too, so
  // the wide film does not ask for what is there already.
  private async useWideTake(film: string, used: Shape, attachShape?: AttachShapeTake): Promise<void> {
    if (used !== "reel" || !attachShape || !this.wants(film, "long") || !this.wants(film, "reel")) return;
    if (this.openLeads(film).length > 0 && scriptStop(film).needs === "recording") await attachShape(film, "long");
  }

  // Queues what is still to make of a film that wants both shapes, each once its voice is there or a waiting recording gives it
  // one. The team that went on may be at either shape, so the shape of the recording just used is looked at too.
  private async makeShapes(film: string, used: Shape, attachShape?: AttachShapeTake): Promise<void> {
    const other: Shape = used === "long" ? "reel" : "long";
    if (!this.wants(film, other) || !this.wants(film, used)) return;
    if (this.speaks(film, used) && !this.shapeAlreadyMade(film, used)) await this.makeShape(film, used);
    if (this.shapeAlreadyMade(film, other)) return;
    if (!this.speaks(film, other) && !(attachShape && (await attachShape(film, other)) && this.speaks(film, other))) return;
    await this.makeShape(film, other);
  }

  // True when an earlier Lead already finished building this shape in this film.
  private shapeAlreadyMade(film: string, shape: Shape): boolean {
    return this.of(film).some(
      ({ work }) => work.job === "orchestrator" && work.state === "done" && work.readyToExport && shapeOf(film, work) === shape,
    );
  }

  /** Continues or starts the team for one shape after an owner-only storyboard click (approve, skip, revise, or retry). */
  async storyboardChanged(
    film: string,
    format: Shape,
    action: "approved" | "skipped" | "revising" | "retry",
    commented: readonly StoryboardFrame[] = [],
  ): Promise<{ teamResumed: boolean; teamStarted: boolean; refused?: string }> {
    const tasks = this.of(film);
    const waiting = tasks.find(
      ({ work }) =>
        work.job === "orchestrator" &&
        work.state === "needs_you" &&
        (work.storyboard?.format === format || shapeOf(film, work) === format),
    );
    const noteFor = (solo: boolean): string =>
      action === "approved"
        ? `The owner approved the storyboard for ${format === "reel" ? "the Short" : "the wide film"}. Follow the approved storyboard as binding and go on with ${solo ? "visuals, movement, and check" : "pictures, flow, and review"}.`
        : action === "skipped"
          ? `The owner chose to make ${format === "reel" ? "the Short" : "the wide film"} without a storyboard. Go on with ${solo ? "visuals, movement, and check" : "pictures, flow, and review"}.`
          : action === "revising"
            ? `The owner asked to change ${commented.length} storyboard ${commented.length === 1 ? "picture" : "pictures"} for ${format === "reel" ? "the Short" : "the wide film"}. ${solo ? `Redraw ONLY those exact picture IDs (${commented.map((f) => f.id).join(", ")}), keeping every other picture untouched, then call aideos_finish_storyboard and stop so the owner can review:` : `Give ONLY the pictures job to redraw those exact picture IDs (${commented.map((f) => f.id).join(", ")}), keeping every other picture untouched:`}\n${commented
                .map((f) => {
                  const pin = f.comment?.pin ? ` (pointed at ${Math.round(f.comment.pin.x)}%, ${Math.round(f.comment.pin.y)}%)` : "";
                  return `- Picture ${f.order} (id "${f.id}"): "${f.comment?.text ?? ""}"${pin}`;
                })
                .join("\n")}`
            : retryStoryboardInstructions(film, format, { solo });

    if (waiting) {
      waiting.next = [waiting.next, noteFor(waiting.work.solo === true)].filter(Boolean).join("\n\n");
      delete waiting.work.storyboard;
      this.goOn(waiting);
      return { teamResumed: true, teamStarted: false };
    }

    const open = this.openLeads(film).find(({ work }) => shapeOf(film, work) === format);
    if (open) {
      open.next = [open.next, noteFor(open.work.solo === true)].filter(Boolean).join("\n\n");
      open.unread ??= new Set();
      open.unread.add(`storyboard:${action}:${Date.now()}`);
      this.changed(film);
      return { teamResumed: true, teamStarted: false };
    }

    try {
      const started = await this.makeShape(film, format);
      if (started) {
        const task = this.find(started.id);
        if (task && (action === "revising" || action === "retry")) {
          task.next = noteFor(task.work.solo === true);
        }
      }
      return { teamResumed: false, teamStarted: Boolean(started) };
    } catch (error) {
      if (error instanceof TeamRefusal) return { teamResumed: false, teamStarted: false, refused: error.message };
      throw error;
    }
  }

  // Lets work go on after the owner said something.
  private goOn(task: Task): void {
    task.given = task.checks = 0;
    delete task.work.question;
    delete task.work.choices;
    delete task.work.script;
    delete task.work.storyboard;
    task.work.state = "waiting";
    this.changed(task.film);
    this.pump();
  }

  // Asks the owner about the script of now.
  private askAboutScript(lead: Task, choices?: string[]): void {
    lead.scriptOpen = lead.scriptAsked = true;
    lead.work.script = scriptStop(lead.film, shapeOf(lead.film, lead.work));
    this.needOwner(lead, scriptQuestion(lead.work.script), choices);
  }

  // Pauses a Lead so the owner can review the drawn storyboard sheet.
  private askAboutStoryboard(lead: Task): void {
    const stop = storyboardStop(lead.film, shapeOf(lead.film, lead.work));
    lead.work.storyboard = { format: stop.format, round: stop.round, state: stop.state };
    this.needOwner(lead, storyboardQuestion(stop));
  }

  // Whether a Lead or solo worker cannot end without the words: the owner was asked about them, a new script awaits approval, or their recording waits to be used.
  private waitsForWords({ film, work, scriptAsked, wroteScript, scriptOpen }: Task): boolean {
    const { needs, takes } = scriptStop(film, shapeOf(film, work));
    if (work.scriptAccepted && needs === "nothing") return false;
    if (work.solo && wroteScript && (scriptOpen || needs !== "nothing")) return true;
    return work.job === "orchestrator" && (scriptAsked === true || takes !== undefined);
  }

  // Shows the owner's new recordings as soon as they are there, and asks for the yes alone once the voice says the words the owner was asked about. Other words are asked about again only at the yes.
  private seeVoice(lead: Task, asked: ScriptStop): void {
    const { rev, needs, takes, lines, shortSpoken } = scriptStop(lead.film, shapeOf(lead.film, lead.work));
    if (rev !== asked.rev || asked.needs === "nothing") return;
    if (needs !== "nothing" && shortSpoken === asked.shortSpoken && JSON.stringify(takes) === JSON.stringify(asked.takes)) return;
    // `spoken` stays as it was: the voice was made for these words, so nothing was offered in the chat.
    lead.work.script = { rev, needs, hasDesign: asked.hasDesign, spoken: asked.spoken, ...(needs !== "nothing" && lines ? { lines } : {}), ...(takes ? { takes } : {}), ...(shortSpoken ? { shortSpoken } : {}) };
    lead.work.question = scriptQuestion(lead.work.script);
    this.changed(lead.film);
  }

  /** The film, the job, the folder and the files last seen of work that runs now, for its tools; null once it is over. */
  running(id: string): { film: string; work: Work; folder: string; seen: Map<string, string> } | null {
    const task = this.find(id);
    return task?.abort && task.folder && task.work.state === "working" ? { film: task.film, work: { ...task.work }, folder: task.workDir ?? task.folder, seen: task.seen } : null;
  }

  /** Notes what running work does now, in the owner's words, and the scene it does it in. It comes from the tools it really calls: some makers also report reading what a tool is for. */
  doing(id: string, now: string, sceneId?: string): void {
    const task = this.find(id);
    // How far a check of the film is tells more than that somebody asks about it.
    if (!task?.abort || task.checking || (now === task.work.now && (!sceneId || sceneId === task.work.sceneId))) return;
    task.work.now = now;
    if (sceneId) task.work.sceneId = sceneId;
    this.changed(task.film);
  }

  /** Notes what running work asks the owner; it stops there and goes on with the answer. `mayStay` are the numbers of faults the owner may leave as they are. `answers` are shown as buttons. Returns a number that is no open fault, and then nothing is asked. */
  ask(id: string, question: string, mayStay: number[] = [], answers: string[] = []): number | null {
    const task = this.find(id);
    if (!task?.abort) return null;
    const open = (this.wishOf(task).faults ?? []).filter(({ state }) => state === "open");
    const unknown = mayStay.find((number) => !open.some((fault) => fault.id === number));
    if (unknown !== undefined) return unknown;
    const named = open.filter((fault) => mayStay.includes(fault.id));
    task.asked = named.length ? leaveQuestion(question, named) : question;
    if (named.length) task.mayStay = named;
    else delete task.mayStay;
    task.choices = named.length ? [...answers, LEAVE_THEM] : answers;
    return null;
  }

  /** The other work that is writing a file of the film now, or null. */
  writerOf(id: string, file: string): Work | null {
    const task = this.find(id);
    if (!task?.abort) throw new Error("this work is over");
    const holder = this.files.get(fileKey(task.film, file));
    return holder && holder !== id ? { ...this.find(holder)!.work } : null;
  }

  /** Takes a file of the film for running work until that work ends. Returns the work that already has it, or null when it is taken now. */
  takeFile(id: string, file: string): Work | null {
    const other = this.writerOf(id, file);
    if (!other) this.files.set(fileKey(this.find(id)!.film, file), id);
    return other;
  }

  /** Carries out one change of the film for running work, while no other job changes this film. `failed` tells from the answer whether nothing came of it. */
  async change<T>(id: string, tool: string, run: () => Promise<T> | T, failed: (out: T) => boolean): Promise<Changed<T>> {
    const task = this.find(id);
    if (!task) throw new Error("this work is over");
    const busy = await this.alone(task, this.deps.changeWaitMs ?? CHANGE_WAIT_MS);
    if (typeof busy !== "function") return { busy: { ...busy.work } };
    try {
      if (!task.abort || task.abort.signal.aborted) throw new Error("this work is over");
      if (!task.writes) throw new Error("there is no film here yet that could be changed");
      const wish = this.wishOf(task);
      if (!wish.checkpointed) {
        wish.checkpointed = true;
        const shortWhat = wish.work.what.trim().slice(0, 36);
        autoCheckpointFilm(task.film, shortWhat ? `Before team: ${shortWhat}` : "Before team rebuild");
      }
      const { writes } = task, holders = this.holdersOf(task);
      for (const one of holders) (one.record ??= this.recordOf(one)).before();
      writes.before();
      let out: T, bad = true, takenBack = false;
      try {
        out = await run();
        bad = failed(out);
      } finally {
        takenBack = writes.after({ tool, failed: bad });
        if (tool === "aideos_design_build" && !bad) for (const other of this.of(task.film)) if (other !== task) other.writes?.built();
        if (task.work.solo && !bad) {
          task.changedFilm = true;
          task.didChangeFilm = true;
          delete task.work.checked;
          if (tool === "aideos_write_script") {
            task.wroteScript = true;
            task.scriptOpen ||= this.deps.teams.read(task.film).stops.afterScript;
          }
        }
        for (const one of holders) this.note(one);
        this.changed(task.film);
      }
      return { out, takenBack };
    } finally {
      busy();
    }
  }

  /** Reverts the newest step that a running piece of work made, while no other job changes this film. */
  async undoStep(id: string): Promise<AgentUndoResult> {
    const task = this.find(id);
    if (!task) throw new Error("this work is over");
    const busy = await this.alone(task, this.deps.changeWaitMs ?? CHANGE_WAIT_MS);
    if (typeof busy !== "function") {
      return { ok: false, error: `Wait: the ${busy.work.job} job is changing the film right now (${busy.work.now ?? "working"}). Call this again in a moment.` };
    }
    try {
      if (!task.abort || task.abort.signal.aborted) throw new Error("this work is over");
      if (!task.writes) return { ok: false, error: "There is no earlier change from this run to undo." };
      const holders = this.holdersOf(task);
      for (const one of holders) (one.record ??= this.recordOf(one)).before();
      const result = task.writes.undoLastStep();
      if (result.ok) {
        for (const one of holders) this.note(one);
        this.changed(task.film);
      }
      return result;
    } finally {
      busy();
    }
  }

  /** Has the whole film drawn and judged for running work. It takes minutes, so this returns after a while with how far it is, and the next call goes on waiting. A film that was judged and not changed since is not drawn again. Returns the check with its sheet of stills, what the tools found and the faults seen earlier in this wish, or why there is none. */
  async check(id: string, format: FilmCheck["format"]): Promise<CheckNow | string> {
    const task = this.find(id);
    if (task?.needsRoom) return task.roomStopMessage ?? task.work.now ?? missingSpaceSentence();
    if (!task?.abort || task.abort.signal.aborted) throw new Error("this work is over");
    const { film, work } = task;
    if (!task.checking) {
      const known = work.check && asOfNow(film, work.check);
      if (known?.state === "done" && known.format === format) return this.checkNow(task, known);
      const wish = this.wishOf(task);
      if ((wish.checks ?? 0) >= CHECKS_PER_WISH) return `The film was checked ${CHECKS_PER_WISH} times for this wish. Do not check again. End and say what is still open, with the seconds, so the owner can decide whether it goes on.`;
      wish.checks = (wish.checks ?? 0) + 1;
      const stop = new AbortController();
      work.check = { format, state: "running", percent: 0, round: wish.checks, at: new Date().toISOString(), faults: [], looked: false, passed: false, mark: filmMark(film, format) };
      task.checking = { stop, over: this.judge(task, wish, work.check, AbortSignal.any([stop.signal, task.abort.signal])) };
      this.changed(film);
    }
    const { over } = task.checking;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refused = await Promise.race([over, new Promise<null>((resolve) => { timer = setTimeout(resolve, this.deps.checkWaitMs ?? CHECK_WAIT_MS, null); })]);
    clearTimeout(timer);
    return refused ?? (work.check ? this.checkNow(task, asOfNow(film, work.check)) : "The check was stopped.");
  }

  // The piece of work a wish began with: the Lead of a job, or the work itself.
  private wishOf(task: Task): Task {
    return (task.work.by ? this.find(task.work.by) : undefined) ?? task;
  }

  // A check with everything its agent needs to judge the film.
  private checkNow(task: Task, check: FilmCheck): CheckNow {
    const faults = this.wishOf(task).faults ?? [];
    return { check, sheet: task.sheet, measured: task.measured ?? [], earlier: earlierFaults(faults, check), left: faults.filter(({ state }) => state === "left") };
  }

  /** Notes what running work saw: new faults with their seconds, and for each fault seen earlier in this wish whether it is gone. The film passes only when nothing is open. `same` are the faults that cannot be gone because the film did not change. Without a check of the film as it is now, faults in the format that is named are kept for the next check, and the check is null. */
  looked(id: string, seen: Seen, format?: FilmCheck["format"]): { check: FilmCheck | null; same: number[] } {
    const task = this.find(id), check = task?.work.check;
    if (!task?.abort) return { check: null, same: [] };
    const all = (this.wishOf(task).faults ??= []);
    if (!check || asOfNow(task.film, check).state !== "done") {
      if (format) noteSeen(all, { faults: seen.faults, earlier: [] }, { format, mark: filmMark(task.film, format) });
      return { check: null, same: [] };
    }
    const same = noteSeen(all, seen, check);
    const faults = [...(task.measured ?? []), ...openLines(all, check)];
    task.work.check = { ...check, faults, looked: true, passed: faults.length === 0 };
    this.changed(task.film);
    return { check: task.work.check, same };
  }

  // Carries out one whole check. Returns why it did not happen, or null when the film was judged; only that counts as one of the wish.
  private async judge(task: Task, wish: Task, check: FilmCheck, signal: AbortSignal): Promise<string | null> {
    const { film, work } = task;
    // Refuse before starting the renderer when the disk already lacks room, ending the turn immediately.
    const shortBefore = !signal.aborted ? this.deps.roomShort?.(film, check.format) : null;
    if (shortBefore) {
      delete task.checking;
      wish.checks = Math.max(0, (wish.checks ?? 1) - 1);
      delete work.check;
      task.needsRoom = check.format;
      task.roomStopMessage = shortBefore;
      this.changed(film);
      task.abort?.abort();
      return `The film is not checked yet, because this Mac has no room to draw it. ${shortBefore}`;
    }
    // Tells the owner how far it is, in steps they can read.
    const onPercent = (percent: number): void => {
      if (work.check !== check || Math.floor(percent / 5) === Math.floor((check.percent ?? 0) / 5)) return;
      check.percent = percent;
      work.now = `Checking the film, ${percent} %`;
      this.changed(film);
    };
    let outcome: CheckOutcome;
    try {
      outcome = await this.deps.checkFilm({
        film, format: check.format, round: check.round, signal, onPercent,
        onWait: (why) => {
          Object.assign(check, { percent: 0, waits: why });
          work.now = why;
          this.changed(film);
        },
        // The film may have been changed while the check waited.
        onStart: () => {
          delete check.waits;
          check.mark = filmMark(film, check.format);
          work.now = "Checking the film, 0 %";
          this.changed(film);
        },
      });
    } catch (error) {
      outcome = { refused: `The film could not be checked: ${error instanceof Error ? error.message : String(error)}` };
    }
    delete task.checking;
    if (signal.aborted || "refused" in outcome) {
      wish.checks = Math.max(0, (wish.checks ?? 1) - 1);
      delete work.check;
      this.changed(film);
      if (!signal.aborted && "refused" in outcome && outcome.shortOfRoom) {
        const message = this.deps.roomShort?.(film, check.format) ?? missingSpaceSentence(outcome.missingGb);
        task.needsRoom = check.format;
        task.roomStopMessage = message;
        // End the running model turn immediately so the model never retries the check in a loop.
        task.abort?.abort();
        return `The film is not checked yet, because this Mac has no room to draw it. ${message}`;
      }
      return "refused" in outcome ? outcome.refused : "The check was stopped.";
    }
    const { percent: _done, waits: _waited, ...judged } = check;
    work.check = { ...judged, state: "done", faults: [...outcome.faults, ...openLines(wish.faults ?? [], check)] };
    task.measured = outcome.faults;
    task.sheet = outcome.sheet;
    work.now = "Reading what the check found";
    this.changed(film);
    return null;
  }

  /** Takes back what a piece of work changed, and with a Lead what all its jobs changed. What others changed since stays; where they changed the same thing, nothing is taken back and the thing is named. */
  undo(film: string, id: string): Work {
    const task = this.of(film).find((one) => one.work.id === id);
    if (!task) throw new TeamRefusal(404, "There is no such work in this film.");
    const { work } = task;
    if (!work.change || work.change.undone) throw new TeamRefusal(409, "There is nothing to take back here.");
    const working = this.workingOn(film);
    if (working) throw new TeamRefusal(409, `${working} Take this back when they are ready, or stop them first.`);
    const busy = this.deps.busyWith(film);
    if (busy) throw new TeamRefusal(409, busy);
    // What the owner changed since the Lead's last change is theirs, so the Lead's work must know it before this job's change goes.
    const lead = work.by ? this.find(work.by) : undefined;
    const whole = lead?.work.change && !lead.work.change.undone ? lead.record ?? this.recordOf(lead) : undefined;
    if (whole?.isWhole()) whole.before();
    const inTheWay = this.recordOf(task).undo();
    // No later change is in the way here: the words go with the voice, for this job and for the whole wish.
    if (inTheWay.includes(VOICED)) throw new TeamRefusal(409, `Nothing was taken back: ${VOICED}.`);
    if (inTheWay.length > 0) {
      throw new TeamRefusal(409, `Nothing was taken back, because this was changed by somebody else too, and that change would be lost: ${inTheWay.join("; ")}. ${work.by ? "Take the later change back first, or take back the whole wish of the Lead." : "Take the later change back first."}`);
    }
    work.change = { ...work.change, undone: true };
    for (const job of this.jobsOf(id)) if (job.work.change) job.work.change = { ...job.work.change, undone: true };
    // What the Lead's work holds as a whole is smaller now.
    if (lead && whole?.isWhole()) this.note(lead, whole);
    for (const one of [task, ...(lead ? [lead] : [])]) if (isUnfinished(one.work)) one.next = [one.next, `The owner took back what the job "${work.job}" had changed in the film.`].filter(Boolean).join("\n\n");
    this.changed(film);
    return { ...work };
  }

  /** Says who of the team works on a film now, in a sentence for the owner, or null when nobody does. */
  workingOn(film: string): string | null {
    const active = this.of(film).filter((task) => task.abort);
    if (active.length === 0) return null;
    if (active.length === 1 && active[0].work.solo) {
      return `${CONNECTION_LABEL[active[0].work.seat.agent]} is working on this film now.`;
    }
    const at = active.map(({ work }) => `${JOB_LABEL[work.job]} (${CONNECTION_LABEL[work.seat.agent]})`);
    return `The team is working on this film now: ${[...new Set(at)].join(", ")}.`;
  }

  /** Looks again at work that waits for its maker or for a voice: the owner changed the team, a film was spoken, or time went by. */
  reconsider(film?: string): void {
    for (const task of this.all().filter((one) => !film || one.film === film)) {
      if (task.needsRoom) {
        const short = this.deps.roomShort?.(task.film, task.needsRoom) ?? null;
        if (short) {
          const changed = task.work.now !== short || !task.work.needsRoom;
          task.held = true;
          Object.assign(task.work, { state: "waiting", now: short, needsRoom: true as const } satisfies Partial<Work>);
          delete task.work.alternatives;
          if (changed) this.changed(task.film);
          continue;
        }
        delete task.needsRoom;
        delete task.work.needsRoom;
      }
      task.held = false;
      if (task.work.state === "needs_you" && task.work.script) this.seeVoice(task, task.work.script);
    }
    this.pump();
  }

  /** Re-checks disk room for work paused by low disk space; spends no model time while space is still short, and resumes once there is room. */
  checkAgain(film: string, id: string): Work {
    const task = this.of(film).find((one) => one.work.id === id);
    if (!task) throw new TeamRefusal(404, "There is no such work in this film.");
    if (!task.needsRoom) return { ...task.work };
    const short = this.deps.roomShort?.(film, task.needsRoom) ?? null;
    if (short) {
      task.held = true;
      Object.assign(task.work, { state: "waiting", now: short, needsRoom: true as const } satisfies Partial<Work>);
      delete task.work.alternatives;
      this.changed(film);
      return { ...task.work };
    }
    delete task.needsRoom;
    delete task.work.needsRoom;
    task.held = false;
    this.changed(film);
    this.pump();
    return { ...task.work };
  }

  /** Resolves once no agent works and nothing can start. */
  whenIdle(): Promise<void> {
    if (!this.all().some((task) => task.abort)) return Promise.resolve();
    return new Promise((resolve) => this.idle.push(resolve));
  }

  // The work of a film; the first look reads what an earlier Studio left.
  private of(film: string): Task[] {
    let tasks = this.tasks.get(film);
    if (!tasks) {
      tasks = loadWork(this.deps.teams.folder(film), new Date().toISOString()).map((work) => ({ film, work, seen: new Map() }));
      this.tasks.set(film, tasks);
      for (const task of tasks) this.afterKill(task);
      this.askForRecording(tasks);
      this.recoverInterruptedStoryboard(film, tasks);
    }
    return tasks;
  }

  // Recovers any storyboard left mid-draw when the Studio closed, and restores review state cleanly after restart.
  private recoverInterruptedStoryboard(film: string, tasks: Task[]): void {
    for (const fmt of ["long", "reel"] as const) {
      try {
        const doc = readStoryboard(film, fmt);
        if (!doc) continue;
        if (doc.state === "drawing" || doc.state === "revising") {
          interruptStoryboardDraw(film, fmt, "The Studio was closed while the storyboard was drawing.");
        } else if (doc.state === "review") {
          const lead = tasks.filter(({ work }) => work.job === "orchestrator" && shapeOf(film, work) === fmt).pop();
          if (lead?.work.state === "stopped" && lead.work.result?.startsWith(STUDIO_CLOSED)) {
            delete lead.work.result;
            delete lead.work.endedAt;
            this.askAboutStoryboard(lead);
          }
        }
      } catch (error) {
        console.error(`[team] could not recover storyboard state for ${film}/${fmt}`, error);
      }
    }
  }

  // Puts the question about the owner's recordings back where the closing of the Studio took it away, so they can use one at once. The Lead then goes on with its whole order, for its session is gone.
  private askForRecording(tasks: Task[]): void {
    const lead = tasks.filter(({ work }) => work.job === "orchestrator").pop();
    if (lead?.work.state !== "stopped" || !lead.work.result?.startsWith(STUDIO_CLOSED)) return;
    try {
      if (!scriptStop(lead.film, shapeOf(lead.film, lead.work)).takes) return;
      delete lead.work.result;
      delete lead.work.endedAt;
      this.askAboutScript(lead);
    } catch (error) {
      console.error(`[team] could not look for recordings of ${lead.film}`, error);
    }
  }

  // Puts right what a Studio that was killed left half done: a design no build has used goes back, as at every other end of a turn.
  private afterKill(task: Task): void {
    const { film, work } = task;
    try {
      const unbuilt = unbuiltOf(this.deps.teams.folder(film), work.id);
      if (!fs.existsSync(unbuilt)) return;
      // Undo stays possible only where the copies were not cut off in the middle.
      const holders = this.holdersOf(task).map((one) => ({ one, record: this.recordOf(one) })).filter(({ record }) => record.isWhole());
      for (const { record } of holders) record.before();
      if (!takeBackAfterKill(film, unbuilt)) return;
      for (const { one, record } of holders) this.note(one, record);
      work.result = [work.result, TAKEN_BACK].filter(Boolean).join(" ");
      this.changed(film);
    } catch (error) {
      console.error(`[team] could not take back what ${work.id} left half done`, error);
    }
  }

  private all(): Task[] {
    return [...this.tasks.values()].flat();
  }

  private find(id: string): Task | undefined {
    return this.all().find((task) => task.work.id === id);
  }

  // The jobs a Lead gave, oldest first.
  private jobsOf(leadId: string): Task[] {
    return this.all().filter((task) => task.work.by === leadId);
  }

  // Starts everything that may start. How many programs run at once is held by the places they take.
  private pump(): void {
    for (const task of this.all()) {
      if (task.work.state !== "waiting" || task.abort || task.held || task.awaits) continue;
      const before = task.work.after ? this.find(task.work.after) : undefined;
      // The other shape does not sit behind a wish that only waits for the owner to record.
      const recordingAwaited = before?.work.state === "needs_you" && before.work.script?.needs === "recording";
      if (before && isUnfinished(before.work) && !(task.work.makes && recordingAwaited)) continue;
      if (task.work.job === "orchestrator" && this.all().some((other) => other.abort && other.work.job === "orchestrator")) continue;
      task.abort = new AbortController();
      void this.turn(task, task.abort.signal).then(() => this.pump());
    }
    clearTimeout(this.lookAgain);
    if (this.all().some((task) => task.held)) {
      this.lookAgain = setTimeout(() => this.reconsider(), this.deps.lookAgainMs ?? LOOK_AGAIN_MS);
      this.lookAgain.unref();
    }
    if (!this.all().some((task) => task.abort)) for (const resolve of this.idle.splice(0)) resolve();
  }

  // The pieces of work a change belongs to: a Lead's holds what all its jobs change.
  private holdersOf(task: Task): Task[] {
    const lead = task.work.by ? this.find(task.work.by) : undefined;
    return lead ? [task, lead] : [task];
  }

  // The record of what a piece of work changed.
  private recordOf(task: Task): WorkRecord {
    return new WorkRecord(task.film, copiesOf(this.deps.teams.folder(task.film), task.work.id), task.work.change);
  }

  // Tells what a piece of work has changed so far.
  private note(task: Task, record = task.record ?? this.recordOf(task)): void {
    const { work } = task, change = record.after();
    if (change) work.change = change;
    else delete work.change;
  }

  // Waits until nobody else changes the film, and holds it for this work until the returned function is called. After `waitMs` it gives up and returns who is at it.
  private async alone(task: Task, waitMs = Infinity): Promise<(() => void) | Task> {
    const until = Date.now() + waitMs;
    for (let at = this.changing.get(task.film); at; at = this.changing.get(task.film)) {
      const left = until - Date.now();
      if (left <= 0) return at.task;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([at.over, ...(left < Infinity ? [new Promise<void>((resolve) => { timer = setTimeout(resolve, left); })] : [])]);
      clearTimeout(timer);
    }
    let over = (): void => {};
    this.changing.set(task.film, { task, over: new Promise((resolve) => { over = resolve; }) });
    return () => {
      this.changing.delete(task.film);
      over();
    };
  }

  // Ends what a turn wrote: a design no build has used goes back, so the film and its design belong together whoever goes on. True when something went back.
  private async closeWrites(task: Task, handOver: boolean): Promise<boolean> {
    const { writes } = task;
    if (!writes) return false;
    // A tool call may still be running although its agent was stopped.
    const release = await this.alone(task) as () => void;
    try {
      delete task.writes;
      const holders = this.holdersOf(task).filter((one) => one.record);
      for (const one of holders) one.record!.before();
      writes.before();
      const back = writes.takeUnbuiltBack(handOver);
      for (const one of holders) this.note(one);
      return back;
    } finally {
      release();
    }
  }

  // Runs one turn of a piece of work and settles it. Whatever happens, its place and its files are free afterwards.
  private async turn(task: Task, signal: AbortSignal): Promise<void> {
    const freeSlot = await takeProgramSlot(signal);
    let settle = (): void => this.end(task, "stopped");
    try {
      if (!signal.aborted) settle = await this.work(task, signal);
    } catch (error) {
      settle = () => this.end(task, "failed", isDiskFullError(error) ? DISK_FULL_MESSAGE : error instanceof Error ? error.message : String(error));
    } finally {
      task.checking?.stop.abort();
      await task.checking?.over;
      // Whatever is still open here belongs to a turn that was stopped or broke off.
      await this.closeWrites(task, false).catch((error) => console.error(`[team] could not take back what ${task.work.id} left half done`, error));
      freeSlot();
      for (const [file, holder] of this.files) if (holder === task.work.id) this.files.delete(file);
      delete task.abort;
      settle();
    }
  }

  // Starts the agent of the seat as it is now, listens to it, and returns how the work goes on.
  private async work(task: Task, signal: AbortSignal): Promise<() => void> {
    const { film, work } = task;
    // The owner may have given the job to somebody else while it waited.
    work.seat = this.deps.teams.read(film).team[work.job];
    const refused = await this.deps.refuseSeat(work.seat);
    if (signal.aborted) return () => this.end(task, "stopped");
    if (refused) return () => this.hold(task, refused);
    const busy = this.deps.busyWith(film);
    if (busy) return () => this.hold(task, { message: busy, alternatives: [] });
    if (task.needsRoom) {
      const short = this.deps.roomShort?.(film, task.needsRoom);
      if (short) return () => this.holdForRoom(task, short);
      delete task.needsRoom;
      delete task.work.needsRoom;
    }
    const { agent, model, effort } = work.seat;
    // Another maker does not know this session: it starts from the film's files and the whole order.
    if (task.session && task.session.agent !== agent) {
      delete task.session;
      for (const job of this.jobsOf(work.id)) job.told = false;
    }
    task.folder ??= fs.mkdtempSync(path.join(this.deps.tmpDir ?? os.tmpdir(), "aideos-job-"));
    for (const key of ["alternatives", "result", "readyToExport"] as const) delete work[key];
    delete task.asked;
    delete task.mayStay;
    delete task.workDir;
    // What the owner wrote up to here is in this turn's prompt; whoever hears of this change learns that it is read.
    const read = task.next;
    task.unread?.clear();
    Object.assign(work, { state: "working", now: "Thinking", startedAt: work.startedAt ?? new Date().toISOString() } satisfies Partial<Work>);
    this.changed(film);

    const order = this.deps.prompt(film, work);
    const ended = this.jobsOf(work.id).filter((job) => !job.told && !isUnfinished(job.work));
    const checkBudgetNote = work.job === "orchestrator" && ended.some(({ work: job }) => job.job === "review")
      ? `Full film checks used so far: ${task.checks ?? 0} of ${CHECKS_PER_WISH} (${Math.max(0, CHECKS_PER_WISH - (task.checks ?? 0))} remaining). A review that stopped early or failed before drawing did not use up a check.`
      : "";
    const news = [
      ...ended.map(({ work: job }) => `The job "${job.job}" you gave has ended (${job.state}). Asked for: ${job.what}\nIts note:\n${noteOf(job) || "(none)"}`),
      ...(checkBudgetNote ? [checkBudgetNote] : []),
      ...(task.next ? [task.next] : []),
    ];
    const goOn = [...news, work.solo ? "Continue your work." : "Go on with your job."].join("\n\n");
    const wanted = news.length === 0 ? order : task.session ? goOn : `${order}\n\n${goOn}`;
    const prompt = [wanted, work.job === "orchestrator" ? recordingsNote(film, shapeOf(film, work)) : ""].filter(Boolean).join("\n\n");
    // A film that is only an idea has nothing to watch yet.
    if (readPackageFilm(film)) task.writes = new AgentWrites(film, unbuiltOf(this.deps.teams.folder(film), work.id));
    const { writes } = task;
    // When the Studio is closed in the middle, there is no later moment to put the design right.
    const untrack = trackAgentStop(() => void writes?.takeUnbuiltBack());
    const usageBeforeTurn = work.usage;
    const applyUsage = (turnUsage: typeof work.usage): void => {
      if (!turnUsage) return;
      const next = addTokenUsage(usageBeforeTurn, turnUsage);
      if (!next) return;
      const prev = work.usage;
      if (prev && prev.read === next.read && prev.written === next.written && prev.thinking === next.thinking && prev.total === next.total) return;
      work.usage = next;
      this.changed(film);
    };
    const ran = await this.deps.runSeat(
      { ...this.deps.turn, agent, model, effort, prompt, mcpUrl: this.deps.toolsUrl(work.id)!, scratch: task.folder, onWorkDir: (dir) => { task.workDir = dir; }, conversation: { session: task.session?.id } },
      (event) => {
        if (event.type === "session") task.session = { agent, id: event.id };
        else if (event.type === "usage") applyUsage(event.usage);
      },
      () => {},
      signal,
    ).finally(untrack);
    if (ran.usage) applyUsage(ran.usage);
    const stoppedForRoom = Boolean(task.needsRoom && task.roomStopMessage);
    const takenBack = await this.closeWrites(task, (ran.ok && !ran.cancelled) || stoppedForRoom) ? TAKEN_BACK : "";
    if (stoppedForRoom) {
      const message = task.roomStopMessage!;
      delete task.roomStopMessage;
      task.next = [task.next, "There is room on the disk again. Check the film now."].filter(Boolean).join("\n\n");
      return () => this.holdForRoom(task, message);
    }
    if (ran.cancelled) return () => this.end(task, "stopped");
    if (ran.ok) {
      // Only what was in the prompt is read; what came during the turn stays for the next one.
      const later = task.next?.slice(read?.length ?? 0).trimStart();
      const kept = [takenBack, later].filter(Boolean).join("\n\n");
      if (kept) task.next = kept;
      else delete task.next;
      for (const job of ended) job.told = true;
      const { asked } = task;
      const short = task.needsRoom && this.deps.roomShort?.(film, task.needsRoom);
      if (short && !asked) {
        task.next = [task.next, "There is room on the disk again. Check the film now."].filter(Boolean).join("\n\n");
        return () => this.holdForRoom(task, short);
      }
      delete task.needsRoom;
      delete task.work.needsRoom;
      if (asked && !this.waitsForWords(task)) return () => this.needOwner(task, asked, task.choices);
      // A question of the Lead stands beside the words, never in their place.
      if (asked) return () => { work.result = asked; this.askAboutScript(task, task.choices); };
      return () => this.finish(task, [handOver(ran.output) || "Done.", takenBack].filter(Boolean).join("\n"));
    }
    if (ran.sessionLost && task.session) {
      // The maker no longer has this conversation: once more, from the film's files and the whole order.
      delete task.session;
      for (const job of this.jobsOf(work.id)) job.told = false;
      return () => { work.state = "waiting"; this.changed(film); };
    }
    // Alternatives are there only when the maker itself cannot go on; the work then keeps its place.
    if (ran.alternatives) {
      const reason = { message: ran.hint ?? `${CONNECTION_LABEL[agent]} cannot work now.`, alternatives: ran.alternatives };
      return () => this.hold(task, reason);
    }
    return () => this.end(task, "failed", [ran.hint ?? (handOver(ran.output) || `${CONNECTION_LABEL[agent]} stopped without an answer.`), takenBack].filter(Boolean).join("\n"));
  }

  // Lets work wait for its maker, with the reason and who could take it.
  private hold(task: Task, refused: SeatRefusal): void {
    task.held = true;
    delete task.work.needsRoom;
    Object.assign(task.work, { state: "waiting", now: refused.message, alternatives: refused.alternatives } satisfies Partial<Work>);
    delete task.work.sceneId;
    this.changed(task.film);
  }

  // Ends the turn and waits for disk space without asking the model again until room returns.
  private holdForRoom(task: Task, message: string): void {
    task.held = true;
    Object.assign(task.work, { state: "waiting", now: message, needsRoom: true as const } satisfies Partial<Work>);
    delete task.work.alternatives;
    delete task.work.sceneId;
    this.changed(task.film);
  }

  // Ends work whose agent said its last words, unless it is a Lead or solo worker that pauses for the owner or is called again.
  private finish(task: Task, lastWords: string): void {
    const jobs = this.jobsOf(task.work.id);
    if (jobs.some((job) => !job.told)) {
      task.awaits = true;
      return this.callLead(task);
    }
    // A solo worker that wrote or offered a script stops for the owner just as after a script job.
    if (task.work.solo && task.wroteScript) {
      task.wroteScript = false;
      const { needs } = scriptStop(task.film, shapeOf(task.film, task.work));
      const acceptedAlready = task.work.scriptAccepted && needs === "nothing";
      if (!acceptedAlready && (task.scriptOpen || needs !== "nothing")) {
        task.work.result = lastWords;
        return this.askAboutScript(task);
      }
      if (!task.scriptAsked) task.scriptOpen = false;
    }
    // What the owner said about the script was no yes, so the question stands.
    if (this.waitsForWords(task)) {
      task.work.result = lastWords;
      return this.askAboutScript(task);
    }
    // Pause at the storyboard review sheet until the owner approves or asks for changes.
    if (task.work.job === "orchestrator") {
      const sb = storyboardStop(task.film, shapeOf(task.film, task.work));
      if (sb.required && sb.needs === "review") {
        task.work.result = lastWords;
        return this.askAboutStoryboard(task);
      }
    }
    // The owner wrote while this turn ran: the Lead reads it before the wish can end.
    if (task.unread?.size) {
      Object.assign(task.work, { state: "waiting", now: "Reading what you wrote" } satisfies Partial<Work>);
      return this.changed(task.film);
    }
    if (task.didChangeFilm || jobs.some((job) => changedFilm(job.work))) task.work.readyToExport = true;
    // When both shapes are wanted with different voices, hand off to the second shape with its own voice rules
    // (stopping for the owner's recording if that shape is own-voice, never synthesizing it with the other shape's voice).
    if (task.work.job === "orchestrator") {
      const vision = readVision(task.film)?.answers;
      if (vision?.shortVoice) {
        const doneShape = shapeOf(task.film, task.work);
        const other: Shape = doneShape === "long" ? "reel" : "long";
        const otherFilm = other === "reel" ? readReelFilm(task.film) : readPackageFilm(task.film);
        const otherDone = Boolean(otherFilm && isDesigned(otherFilm)) || this.shapeAlreadyMade(task.film, other);
        const otherOpen = this.openLeads(task.film).some((t) => shapeOf(task.film, t.work) === other);
        if (this.wants(task.film, other) && !otherDone && !otherOpen) {
          const otherStop = scriptStop(task.film, other);
          const otherWhat = other === "reel" ? "Make the Short from the script and its chosen voice." : "Make the wide film from the script and its chosen voice.";
          if (otherStop.needs === "recording" || (otherStop.needs === "voice" && task.work.scriptAccepted) || otherStop.needs === "nothing") {
            this.end(task, "done", lastWords);
            void this.start(task.film, "orchestrator", otherWhat, undefined, { scriptAccepted: true, makes: other }).catch(() => {});
            return;
          }
        }
      }
    }
    // With the other shape still to come, the owner looks at both when the last one is ready.
    if (task.changedFilm && this.deps.teams.read(task.film).stops.beforeExport && this.followersOf(task.work.id).length === 0) {
      delete task.changedFilm;
      task.work.result = lastWords;
      return this.needOwner(task, task.work.solo ? SOLO_EXPORT_QUESTION : EXPORT_QUESTION);
    }
    this.end(task, "done", lastWords);
  }

  // Lets a Lead go on once all its jobs are over; with a new script the owner is asked first.
  private callLead(lead: Task): void {
    const jobs = this.jobsOf(lead.work.id);
    const open = jobs.filter((job) => isUnfinished(job.work));
    lead.work.state = "waiting";
    lead.work.now = open.length ? `Waiting for ${[...new Set(open.map((job) => JOB_LABEL[job.work.job]))].join(" and ")}` : "Reading the notes of the others";
    if (open.length === 0) {
      delete lead.awaits;
      const script = jobs.some((job) => !job.told && job.work.job === "script" && job.work.state === "done");
      // A voice is only made or recorded by the owner, so without one the team stops here also when the owner wants no stop.
      const { needs } = scriptStop(lead.film, shapeOf(lead.film, lead.work));
      const acceptedAlready = lead.work.scriptAccepted && needs === "nothing";
      if (!acceptedAlready && script && (lead.scriptOpen || needs !== "nothing")) return this.askAboutScript(lead);
      if (!lead.scriptAsked) lead.scriptOpen = false;
      const sb = storyboardStop(lead.film, shapeOf(lead.film, lead.work));
      if (sb.required && sb.needs === "review") return this.askAboutStoryboard(lead);
    }
    this.changed(lead.film);
  }

  // Lets work wait for the owner.
  private needOwner(task: Task, question: string, choices: string[] = []): void {
    delete task.asked;
    delete task.choices;
    delete task.work.now;
    Object.assign(task.work, { state: "needs_you", question, ...(choices.length ? { choices } : {}) } satisfies Partial<Work>);
    this.changed(task.film);
  }

  // Ends work for good.
  private end(task: Task, state: "done" | "failed" | "stopped", result?: string): void {
    const { work } = task;
    if (state === "failed" && work.job === "orchestrator") result = [result, this.leaveJobs(task)].filter(Boolean).join("\n");
    if (work.job === "pictures" || work.job === "orchestrator") {
      const ownerLead = work.by ? this.find(work.by) : task;
      const shape = shapeOf(task.film, ownerLead?.work ?? work);
      const stillWorking = this.of(task.film).some((other) => {
        if (other === task) return false;
        if (other.work.job !== "pictures" && other.work.job !== "orchestrator") return false;
        if (other.work.state !== "working" && other.work.state !== "waiting") return false;
        const otherLead = other.work.by ? this.find(other.work.by) : other;
        return shapeOf(task.film, otherLead?.work ?? other.work) === shape;
      });
      if (!stillWorking) {
        const sb = storyboardStop(task.film, shape);
        if (sb.state === "drawing" || sb.state === "revising") {
          const reason =
            state === "failed"
              ? (result || "The storyboard could not be drawn.")
              : state === "stopped"
                ? "Drawing was stopped before all pictures were finished."
                : "Drawing stopped before all pictures were finished.";
          interruptStoryboardDraw(task.film, shape, reason, { countFailure: state === "failed" });
        }
      }
    }
    if (task.folder) fs.rmSync(task.folder, { recursive: true, force: true });
    for (const key of ["now", "question", "choices", "script", "storyboard", "alternatives", "needsRoom", "sceneId"] as const) delete work[key];
    Object.assign(work, { state, endedAt: new Date().toISOString(), ...(result ? { result } : {}) } satisfies Partial<Work>);
    for (const key of ["folder", "workDir", "session", "next", "asked", "choices", "held", "awaits", "unread", "needsRoom", "roomStopMessage", "record", "sheet", "measured", "mayStay", "wroteScript"] as const) delete task[key];
    if (!work.change && !this.jobsOf(work.id).some((job) => isUnfinished(job.work))) this.dropCopies(task);
    this.changed(task.film);
    const lead = work.by ? this.find(work.by) : undefined;
    if (!lead || !isUnfinished(lead.work)) return;
    if (changedFilm(work)) lead.changedFilm = true;
    if (lead.awaits) this.callLead(lead);
  }

  // Nobody reads the notes of a Lead that failed: what runs may end, what still waits does not start. Says which are still at it.
  private leaveJobs(lead: Task): string {
    const open = this.jobsOf(lead.work.id).filter((job) => isUnfinished(job.work));
    const [waiting, left] = [open.filter((job) => job.work.state === "waiting"), open.filter((job) => job.work.state !== "waiting")];
    for (const job of waiting) this.stop(lead.film, job.work.id);
    // Names the jobs once each.
    const names = (jobs: Task[]) => [...new Set(jobs.map((job) => JOB_LABEL[job.work.job]))].join(" and ");
    return [left.length ? `Still at work: ${names(left)}. What they do stays in the film.` : "", waiting.length ? `Not started any more: ${names(waiting)}.` : ""].filter(Boolean).join(" ");
  }

  // Removes the copies of work that changed nothing.
  private dropCopies({ film, work }: Task): void {
    try {
      fs.rmSync(copiesOf(this.deps.teams.folder(film), work.id), { recursive: true, force: true });
    } catch (error) {
      console.error(`[team] could not remove the copies of ${work.id}`, error);
    }
  }

  // Keeps the list and tells it.
  private changed(film: string): void {
    const work = this.list(film);
    try {
      saveWork(this.deps.teams.folder(film), work);
    } catch (error) {
      // A film deleted while its team works, or a full disk, must not stop the bookkeeping of the running agents.
      console.error(`[team] could not keep the work list of ${film}`, error);
    }
    for (const told of this.listeners.get(film) ?? []) told(work);
    for (const told of this.anyListeners) told(film, work);
  }
}

// A check as it counts now: one of another film than the present is old.
function asOfNow(film: string, check: FilmCheck): FilmCheck {
  if (check.state !== "done") return check;
  try {
    return filmMark(film, check.format) === check.mark ? check : { ...check, state: "old", passed: false };
  } catch {
    // The film is gone or cannot be read, so nothing is known about it.
    return { ...check, state: "old", passed: false };
  }
}

// Whether work was of the kind that changes the film, and came to its end.
function changedFilm({ job, state }: Work): boolean {
  return state === "done" && (job === "script" || job === "pictures" || job === "flow");
}

// One file of one film, however its path is written.
function fileKey(film: string, file: string): string {
  return `${film}/${path.normalize(file)}`;
}

// Cuts an agent's last words to what one job hands to the next.
function handOver(output: string): string {
  const lines = output.trim().split("\n");
  const [first = 0] = lines.flatMap((line, at) => (line.trim() ? [at] : [])).slice(-HAND_OVER_LINES);
  return lines.slice(first).join("\n").slice(-HAND_OVER_CHARACTERS);
}

/** What the Lead reads of a job it gave: its note, and every fault its check wrote down, because the note may be cut or leave one out. */
export function noteOf({ result, check }: Work): string {
  const faults = check?.state === "done" && check.faults.length > 0 ? `Every fault its check wrote down:\n${check.faults.map((fault) => `- ${fault}`).join("\n")}` : "";
  return [result, faults].filter(Boolean).join("\n");
}
