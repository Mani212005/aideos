/**
 * File Description: Does the work of the owner's teams. Each piece of work is one session of the maker the owner put in that seat, in a folder of its own. Several run at once, within the Studio's limit on agent programs, and only one Lead at a time, so Leads can never take every place and wait for jobs that then cannot start. A maker that is signed out or has no allowance left never loses the work: it waits with the reason, and goes on when the owner gives the job to another seat or the maker works again. Nothing here ever chooses another maker.
 * Inputs and outputs: a film, a job and what is wanted; a stop; an answer of the owner -> the work list of that film with its states, told to whoever listens, and kept in work.json.
 * Used by: backend/team/routes.ts, backend/team/teamRunner.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONNECTION_LABEL, type AgentAlternative, type Job } from "../agentRun/connectionTypes";
import { takeProgramSlot } from "../agentRun/programSlots";
import type { runSeat } from "../agentRun/seatRun";
import { TeamRefusal, type TeamStore } from "./teamStore";
import type { Seat, Work } from "./types";
import { isUnfinished, loadWork, saveWork } from "./workStore";

/** The most lines one job hands to the next. */
const HAND_OVER_LINES = 10;
const HAND_OVER_CHARACTERS = 2000;
/** How often work that waits for its maker looks whether that maker works again. */
const LOOK_AGAIN_MS = 60 * 1000;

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
  tmpDir?: string;
  lookAgainMs?: number;
}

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
}

/** The teams at work. */
export class TeamRunner {
  private readonly deps: TeamRunnerDeps;
  private readonly tasks = new Map<string, Task[]>();
  private readonly listeners = new Map<string, Set<(work: Work[]) => void>>();
  /** Which work holds which file, by film and file name. */
  private readonly files = new Map<string, string>();
  private lookAgain: ReturnType<typeof setTimeout> | undefined;
  private idle: Array<() => void> = [];

  // Plain fields rather than parameter properties: the editor build allows only erasable syntax.
  constructor(deps: TeamRunnerDeps) {
    this.deps = deps;
  }

  /** The work of a film, oldest first. */
  list(film: string): Work[] {
    return this.of(film).map((task) => ({ ...task.work }));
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

  /** Gives a job to the seat the owner chose for it. Refused in a sentence when that maker cannot work or somebody else works on the film. */
  async start(film: string, job: Job, what: string): Promise<Work> {
    const tasks = this.of(film);
    if (!this.deps.toolsUrl("")) throw new TeamRefusal(409, "The Studio is still starting. Try again in a moment.");
    const seat = this.deps.teams.read(film).team[job];
    const refused = await this.deps.refuseSeat(seat);
    if (refused) throw new TeamRefusal(409, refused.message);
    const busy = this.deps.busyWith(film);
    if (busy) throw new TeamRefusal(409, busy);
    const work: Work = { id: crypto.randomUUID(), job, seat, state: "waiting", what };
    tasks.push({ film, work });
    this.changed(film);
    this.pump();
    return { ...work };
  }

  /** Stops one piece of work, also one that waits or asks. False when it is not there or already over. */
  stop(film: string, id: string): boolean {
    const task = this.of(film).find((one) => one.work.id === id);
    if (!task || !isUnfinished(task.work)) return false;
    if (task.abort) task.abort.abort();
    else this.end(task, "stopped");
    return true;
  }

  /** Stops everything a film's team does; says how many pieces of work that were. */
  stopAll(film: string): number {
    return this.of(film).filter((task) => this.stop(film, task.work.id)).length;
  }

  /** Gives the owner's answer to work that asked something; it goes on in its own session. */
  answer(film: string, id: string, text: string): Work {
    const task = this.of(film).find((one) => one.work.id === id);
    if (!task) throw new TeamRefusal(404, "There is no such work in this film.");
    if (task.work.state !== "needs_you") throw new TeamRefusal(409, "This work is not waiting for an answer.");
    task.next = `You asked the owner: ${task.work.question}\nThe owner answered: ${text}\nGo on with your job.`;
    delete task.work.question;
    task.work.state = "waiting";
    this.changed(film);
    this.pump();
    return { ...task.work };
  }

  /** The film, the job and the folder of work that runs now, for its tools; null once it is over. */
  running(id: string): { film: string; work: Work; folder: string } | null {
    const task = this.find(id);
    return task?.abort && task.folder && task.work.state === "working" ? { film: task.film, work: { ...task.work }, folder: task.workDir ?? task.folder } : null;
  }

  /** Notes what running work does now, in the owner's words, and the scene it does it in. It comes from the tools it really calls: some makers also report reading what a tool is for. */
  doing(id: string, now: string, sceneId?: string): void {
    const task = this.find(id);
    if (!task?.abort || (now === task.work.now && (!sceneId || sceneId === task.work.sceneId))) return;
    task.work.now = now;
    if (sceneId) task.work.sceneId = sceneId;
    this.changed(task.film);
  }

  /** Notes what running work asks the owner; it stops there and goes on with the answer. */
  ask(id: string, question: string): void {
    const task = this.find(id);
    if (task?.abort) task.asked = question;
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

  /** Looks again at work that waits for its maker: the owner changed the team, or time went by. */
  reconsider(film?: string): void {
    for (const task of this.all()) if (task.held && (!film || task.film === film)) task.held = false;
    this.pump();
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
      tasks = loadWork(this.deps.teams.folder(film), new Date().toISOString()).map((work) => ({ film, work }));
      this.tasks.set(film, tasks);
    }
    return tasks;
  }

  private all(): Task[] {
    return [...this.tasks.values()].flat();
  }

  private find(id: string): Task | undefined {
    return this.all().find((task) => task.work.id === id);
  }

  // Starts everything that may start. How many programs run at once is held by the places they take.
  private pump(): void {
    for (const task of this.all()) {
      if (task.work.state !== "waiting" || task.abort || task.held) continue;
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

  // Runs one turn of a piece of work and settles it. Whatever happens, its place and its files are free afterwards.
  private async turn(task: Task, signal: AbortSignal): Promise<void> {
    const freeSlot = await takeProgramSlot(signal);
    let settle = (): void => this.end(task, "stopped");
    try {
      if (!signal.aborted) settle = await this.work(task, signal);
    } catch (error) {
      settle = () => this.end(task, "failed", error instanceof Error ? error.message : String(error));
    } finally {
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
    const { agent, model, effort } = work.seat;
    // Another maker does not know this session: it starts from the film's files and the whole order.
    if (task.session?.agent !== agent) delete task.session;
    task.folder ??= fs.mkdtempSync(path.join(this.deps.tmpDir ?? os.tmpdir(), "aideos-job-"));
    delete work.alternatives;
    delete task.asked;
    delete task.workDir;
    Object.assign(work, { state: "working", now: "Thinking", startedAt: work.startedAt ?? new Date().toISOString() } satisfies Partial<Work>);
    this.changed(film);

    const order = this.deps.prompt(film, work);
    const prompt = !task.next ? order : task.session ? task.next : `${order}\n\n${task.next}`;
    const ran = await this.deps.runSeat(
      { ...this.deps.turn, agent, model, effort, prompt, mcpUrl: this.deps.toolsUrl(work.id)!, scratch: task.folder, onWorkDir: (dir) => { task.workDir = dir; }, conversation: { session: task.session?.id } },
      (event) => { if (event.type === "session") task.session = { agent, id: event.id }; },
      () => {},
      signal,
    );
    if (ran.cancelled) return () => this.end(task, "stopped");
    if (ran.ok) {
      delete task.next;
      const { asked } = task;
      if (asked) return () => this.needOwner(task, asked);
      return () => this.end(task, "done", handOver(ran.output) || "Done.");
    }
    // Alternatives are there only when the maker itself cannot go on; the work then keeps its place.
    if (ran.alternatives) {
      const reason = { message: ran.hint ?? `${CONNECTION_LABEL[agent]} cannot work now.`, alternatives: ran.alternatives };
      return () => this.hold(task, reason);
    }
    return () => this.end(task, "failed", ran.hint ?? (handOver(ran.output) || `${CONNECTION_LABEL[agent]} stopped without an answer.`));
  }

  // Lets work wait for its maker, with the reason and who could take it.
  private hold(task: Task, refused: SeatRefusal): void {
    task.held = true;
    Object.assign(task.work, { state: "waiting", now: refused.message, alternatives: refused.alternatives } satisfies Partial<Work>);
    delete task.work.sceneId;
    this.changed(task.film);
  }

  // Lets work wait for the owner.
  private needOwner(task: Task, question: string): void {
    delete task.asked;
    delete task.work.now;
    Object.assign(task.work, { state: "needs_you", question } satisfies Partial<Work>);
    this.changed(task.film);
  }

  // Ends work for good.
  private end(task: Task, state: "done" | "failed" | "stopped", result?: string): void {
    const { work } = task;
    if (task.folder) fs.rmSync(task.folder, { recursive: true, force: true });
    for (const key of ["now", "question", "alternatives", "sceneId"] as const) delete work[key];
    Object.assign(work, { state, endedAt: new Date().toISOString(), ...(result ? { result } : {}) } satisfies Partial<Work>);
    for (const key of ["folder", "workDir", "session", "next", "asked", "held"] as const) delete task[key];
    this.changed(task.film);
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
  }
}

// One file of one film, however its path is written.
function fileKey(film: string, file: string): string {
  return `${film}/${path.normalize(file)}`;
}

// Cuts an agent's last words to what one job hands to the next.
function handOver(output: string): string {
  return output.trim().split("\n").slice(-HAND_OVER_LINES).join("\n").slice(-HAND_OVER_CHARACTERS);
}
