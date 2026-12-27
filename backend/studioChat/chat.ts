/**
 * File Description: The Studio's film chat. A message goes to the coding agent the Studio runs, with the moment, the selection and the pictures; its words and steps are kept as they come; when it ends the film is compared with the copy taken before the message, and that comparison is what the panel shows as the change. A new spoken line is only offered, and carried out when the owner agrees. Undo puts the film, its design and its narration back, unless the film was edited since. Follow-up messages continue the agent's own session, or bring the earlier messages along when it has none.
 * Inputs and outputs: a film id and the owner's message, a stop or an undo -> the stored conversation, agent runs, and the film put back.
 * Used by: backend/studioChat/routes.ts, backend/mcp/chatTools.ts, backend/preview/voiceBoothRoutes.ts, backend/studioChat/chat.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { agentRunner, type AgentRunner, type RunConversation, type RunResult } from "../agentRun/runner";
import type { RunAgent } from "../agentRun/agents";
import { AGENT_PAINTS, CONNECTION_LABEL } from "../agentRun/connectionTypes";
import type { RunEvent } from "../agentRun/driver";
import { RespeakError } from "../filmRespeak";
import { isDrawingInFilm } from "../mcp/designTools";
import { showPinnedTakes } from "../pictures/cli";
import { readFilm, readStoredFilm, undoFilm, type StoredFilm } from "../pipeline/filmStore";
import { buildSvgSources } from "../scene/buildSvgSources";
import { planSpokenLine, respeakFromRecording, speakLine, stopWaiting, waitForRecording, type SpokenAt } from "../spokenLine";
import { getVideosDir } from "../videoPackageLoader";
import { describeChange } from "./changes";
import { commentsToSend, markSent, settleComments, showComments } from "./comments";
import { chatPrompt, chatRulesHash, clock } from "./prompt";
import { ChatRefusal } from "./refusal";
import { changedDrawings, forgetChat, readConversation, readDesignState, readDrawings, readSnapshot, restoreAgentDesignWrites, restoreDesign, savePicture, sendCommentPicture, takeSnapshot, writeConversation } from "./store";
import type { ChatChange, ChatMessage, ChatMoment, ChatPicture, ChatView, SentComment, SpokenLinePlan, SpokenProposal } from "./types";

/** What the owner sends. */
export interface NewMessage {
  /** Made by the page, so a repeated send of the same message is taken once. */
  id: string;
  text: string;
  moment?: ChatMoment;
  /** Pictures as data URLs. */
  pictures: Array<{ kind: ChatPicture["kind"]; dataUrl: string }>;
}

/** What the agent does now, in the owner's words, by the tool it uses. */
const DOING: Record<string, string> = {
  aideos_get_pictures: "Looking at your picture",
  aideos_look_at_film: "Looking at the film",
  aideos_get_film: "Reading the film",
  aideos_read_file: "Reading how the film is made",
  aideos_find_in_file: "Reading how the film is made",
  aideos_design_brief: "Reading how the film is made",
  aideos_look_brief: "Reading how the film is made",
  aideos_change_file: "Changing the picture",
  aideos_write_file: "Drawing",
  aideos_design_build: "Building the film",
  aideos_add_picture: "Adding the picture",
  aideos_list_takes: "Looking at earlier tries",
  aideos_pin_take: "Choosing the picture",
  aideos_design_check: "Checking the film",
  aideos_look_check: "Checking the film",
  aideos_edit_context: "Listening to the film",
  aideos_edit_film: "Editing the film",
  aideos_ask_owner: "Writing a question",
  aideos_comments_done: "Going through your comments",
  aideos_change_spoken_line: "Preparing the new words",
};

/** What the running message has said and done so far; written to the stored message when it ends. */
interface Live {
  filmId: string;
  messageId: string;
  doing: string;
  said: string;
  agent?: RunAgent;
  session?: string;
  /** Hash of the rules sent for this session so updated rules or paint capability are resent. */
  rulesHash?: string;
  /** Revision of the film after the agent's last own write; another one means the owner edited meanwhile. */
  agentRev: string | null;
  ownerEdited: boolean;
  /** The film and its drawings when the agent's present tool call began. */
  before?: { stored: StoredFilm; drawings: Map<string, string>; design: Map<string, Buffer> };
  /** Last design/drawing bytes known to belong to film.json on disk (updated after each good step). */
  goodDesign: Map<string, Buffer>;
  /** Files modified by design/picture tools since `goodDesign`, mapped to the bytes the agent wrote (null when deleted). */
  pendingDesign: Map<string, Buffer | null>;
  /** True while a picture take was stored or chosen that no build has used yet: the image under a picture's own name changes with it. */
  pendingTake: boolean;
  /** What each tool call changed, for when the owner edited the film meanwhile: comparing the whole film would call their edit the agent's. */
  steps: Array<Omit<ChatChange, "afterRev">>;
}

let live: Live | null = null;
const EMPTY_RETRY_PROMPT = "Your shell is not available. Use only the aideos tools, and answer in words.";
const emptyRetries = new Set<string>();
/** The messages whose new line a computer voice is saying now, by film. */
const speaking = new Map<string, string>();

// Changes one stored message.
function update(filmId: string, messageId: string, patch: Partial<ChatMessage>): void {
  const conversation = readConversation(filmId);
  const message = conversation.messages.find((one) => one.id === messageId);
  if (!message) return;
  Object.assign(message, patch);
  writeConversation(filmId, conversation);
}

// The film's own folder for the agent, outside the repository so no project instructions are read there, and the same for every message because an agent finds its session by folder.
function agentFolder(filmId: string): string {
  const key = crypto.createHash("sha256").update(path.join(getVideosDir(), filmId)).digest("hex").slice(0, 16);
  const folder = path.join(os.tmpdir(), `aideos-chat-${key}`);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  return folder;
}

// Compares the film with the copy taken before a message.
function findChange(filmId: string, messageId: string): ChatMessage["change"] {
  const before = readSnapshot(filmId, messageId);
  const now = readStoredFilm(filmId);
  if (!before || !now) return undefined;
  // A drawing the film uses is in the film as soon as its file changes, also when film.json stays the same.
  const change = describeChange(before.film, now.film, changedDrawings(filmId, before));
  return change ? { ...change, afterRev: now.rev } : undefined;
}

// What the agent's own tool calls changed, as one change that a plain Undo can no longer take back; undefined when they changed nothing.
function ownChange(steps: Live["steps"]): ChatMessage["change"] {
  if (steps.length === 0) return undefined;
  const titles = [...new Set(steps.map((step) => step.title))];
  return {
    title: titles.map((title, index) => (index === 0 ? title : title.charAt(0).toLowerCase() + title.slice(1))).join(", "),
    fromSec: Math.min(...steps.map((step) => step.fromSec)),
    toSec: Math.max(...steps.map((step) => step.toSec)),
    stretches: steps.flatMap((step) => step.stretches ?? []),
    afterRev: "",
  };
}

// Hands a message to the agent. False when no agent can take it.
function enqueue(filmId: string, messageId: string, runner: AgentRunner, retryPrompt?: string): boolean {
  const pinnedAgent = readConversation(filmId).session?.agent;
  const conversationRun: RunConversation = {
    begin: (agent) => {
      const conversation = readConversation(filmId);
      const index = conversation.messages.findIndex((one) => one.id === messageId);
      const message = conversation.messages[index];
      const stored = readStoredFilm(filmId);
      if (!message || !stored) throw new Error("the film or the message is gone");
      takeSnapshot(filmId, messageId);
      const session = conversation.session?.agent === agent ? conversation.session.id : undefined;
      const paints = AGENT_PAINTS[agent];
      const rulesHash = chatRulesHash(paints);
      const replacedRules = session !== undefined && conversation.session?.rulesHash !== rulesHash;
      live = { filmId, messageId, doing: "Thinking", said: "", agent, rulesHash, agentRev: stored.rev, ownerEdited: false, goodDesign: readDesignState(filmId), pendingDesign: new Map(), pendingTake: false, steps: [] };
      update(filmId, messageId, { state: "working", startedAt: new Date().toISOString(), agentLabel: CONNECTION_LABEL[agent] });
      return {
        prompt: retryPrompt
          ? session !== undefined
            ? retryPrompt
            : `${chatPrompt(stored.film, message, conversation.messages.slice(0, index), false, { paints })}\n\n${retryPrompt}`
          : chatPrompt(stored.film, message, conversation.messages.slice(0, index), session !== undefined, { paints, replacedRules }),
        folder: agentFolder(filmId),
        session,
      };
    },
    onEvent: (event) => hear(event),
    end: (result, answer) => finish(filmId, messageId, runner, result, answer),
  };
  return runner.enqueue({ id: messageId, eventType: "studio_chat", filmId, prompt: "", conversation: conversationRun, ...(pinnedAgent ? { pinnedAgent } : {}) });
}

// Keeps what the agent says and does for the panel.
function hear(event: RunEvent): void {
  if (!live) return;
  if (event.type === "text") live.said += event.text;
  else if (event.type === "session") live.session = event.id;
  else if (event.type === "tool") {
    const name = /aideos_[a-z_]+/.exec(event.title)?.[0] ?? "";
    // Words before a tool call are thinking aloud; the answer is what comes after the last one.
    if (event.status === "in_progress" || event.status === "pending") {
      live.said = "";
      live.doing = DOING[name] ?? "Working";
    }
  }
}

// Settles a message: the answer, what changed in the film, and the session to continue with.
function finish(filmId: string, messageId: string, runner: AgentRunner, result: RunResult, answer: string): void {
  const run = live?.messageId === messageId ? live : null;
  live = null;
  try {
    // An edit made after the last tool call is the owner's too.
    if (run && readStoredFilm(filmId)?.rev !== run.agentRev) run.ownerEdited = true;
    const conversation = readConversation(filmId);
    const message = conversation.messages.find((one) => one.id === messageId);
    if (!message) return;
    const hadSession = conversation.session !== undefined;
    if (!result.ok && !result.cancelled && hadSession && /no conversation found/i.test(answer)) {
      // The agent no longer has this conversation: start a new one that is told what was said before.
      delete conversation.session;
      message.state = "waiting";
      writeConversation(filmId, conversation);
      if (enqueue(filmId, messageId, runner)) return;
    }
    const agent = run?.agent ?? runner.chatAgent()?.agent;
    if (run?.session && agent) conversation.session = { agent, id: run.session, ...(run.rulesHash ? { rulesHash: run.rulesHash } : {}) };
    // A stopped or failed run must not leave half-written design edits or unbuilt pins behind.
    // Only files this run wrote (matching the agent's own bytes) go back, so owner edits and earlier good steps stay untouched.
    if (run) takeUnbuiltBack(run);
    const change = run?.ownerEdited ? ownChange(run.steps) : message.startedAt ? findChange(filmId, messageId) : undefined;
    const text = (answer || run?.said || "").trim();
    // An ok turn with no words and no change is not an answer: ask once more in the same session, then fail plainly.
    if (result.ok && !result.cancelled && !text && !change) {
      if (!emptyRetries.has(messageId)) {
        emptyRetries.add(messageId);
        message.state = "waiting";
        writeConversation(filmId, conversation);
        if (enqueue(filmId, messageId, runner, EMPTY_RETRY_PROMPT)) return;
      }
      emptyRetries.delete(messageId);
      Object.assign(message, {
        state: "failed",
        endedAt: result.endedAt,
        error: "The agent ended without an answer or a change. Send it again to try once more.",
      } satisfies Partial<ChatMessage>);
      writeConversation(filmId, conversation);
      return;
    }
    emptyRetries.delete(messageId);
    Object.assign(message, {
      state: result.cancelled ? "stopped" : result.ok ? "answered" : "failed",
      endedAt: result.endedAt,
      ...(result.ok ? { answer: text } : {}),
      ...(change ? { change } : {}),
      ...(!result.ok && !result.cancelled ? { error: result.hint ?? result.summary } : {}),
      ...(result.alternatives?.length ? { alternatives: result.alternatives.slice(0, 2) } : {}),
    } satisfies Partial<ChatMessage>);
    writeConversation(filmId, conversation);
  } catch (error) {
    console.error(`[Studio chat] Could not store the answer to ${messageId}`, error);
  }
}

// Puts what the agent wrote and no build used back to the last state that belongs to the film. A painted picture stays as an unused take; the image the film shows is the pinned one again.
function takeUnbuiltBack(run: Live): void {
  if (run.pendingDesign.size > 0) {
    restoreAgentDesignWrites(run.filmId, run.goodDesign, run.pendingDesign);
    run.pendingDesign.clear();
    buildSvgSources();
  }
  if (run.pendingTake) showPinnedTakes(run.filmId);
  run.pendingTake = false;
}

/** Notes which film writes are the agent's own: called around each of its tool calls, so an edit the owner made in between is seen. True when a failed build took the agent's design files back. */
export function watchFilm(filmId: string, moment: "before" | "after", outcome: { tool?: string; failed?: boolean } = {}): boolean {
  if (live?.filmId !== filmId) return false;
  let takenBack = false;
  const stored = readStoredFilm(filmId);
  if (moment === "before") {
    if (stored?.rev !== live.agentRev) live.ownerEdited = true;
    const design = readDesignState(filmId);
    // A design file that is not as the agent left it was saved by the owner: that version is the one to go back to.
    for (const rel of new Set([...live.goodDesign.keys(), ...live.pendingDesign.keys(), ...design.keys()])) {
      const known = live.pendingDesign.has(rel) ? live.pendingDesign.get(rel) ?? undefined : live.goodDesign.get(rel), now = design.get(rel);
      if (known === now || (known && now?.equals(known))) continue;
      live.pendingDesign.delete(rel);
      if (now) live.goodDesign.set(rel, now);
      else live.goodDesign.delete(rel);
    }
    live.before = stored ? { stored, drawings: readDrawings(filmId), design } : undefined;
  } else if (stored && live.before) {
    const { before } = live;
    const now = readDrawings(filmId);
    const nowDesign = readDesignState(filmId);
    const touchedFiles = [...new Set([...before.design.keys(), ...nowDesign.keys()])].filter((rel) => {
      const a = before.design.get(rel);
      const b = nowDesign.get(rel);
      return a === undefined ? b !== undefined : b === undefined || !a.equals(b);
    });
    if (outcome.tool === "aideos_design_build" && !outcome.failed) {
      // A passing build brings design files and film.json back in step.
      live.pendingDesign.clear();
      live.pendingTake = false;
      live.goodDesign = nowDesign;
    } else if (outcome.tool === "aideos_design_build") {
      takenBack = live.pendingDesign.size > 0 || live.pendingTake;
      // A failed build reverts only files this run wrote since the last good state (including any pin from a failed rebuild).
      for (const rel of touchedFiles) live.pendingDesign.set(rel, nowDesign.get(rel) ?? null);
      takeUnbuiltBack(live);
    } else {
      if (outcome.tool === "aideos_add_picture" || outcome.tool === "aideos_pin_take") live.pendingTake = true;
      // Any drawing already used by the film shows immediately regardless of which tool wrote it; new drawings and design files stay pending until a passing build.
      for (const rel of touchedFiles) {
        if (!outcome.failed && isDrawingInFilm(stored.film, filmId, rel)) {
          const bytes = nowDesign.get(rel);
          if (bytes) live.goodDesign.set(rel, bytes);
          else live.goodDesign.delete(rel);
        } else {
          live.pendingDesign.set(rel, nowDesign.get(rel) ?? null);
        }
      }
    }
    const redrawn = [...new Set([...before.drawings.keys(), ...now.keys()])].filter((name) => before.drawings.get(name) !== now.get(name));
    const step = stored.rev === before.stored.rev && redrawn.length === 0 ? null : describeChange(before.stored.film, stored.film, redrawn);
    if (step) live.steps.push(step);
  }
  live.agentRev = stored?.rev ?? null;
  return takenBack;
}

/** The message being worked on in a film, for the tools that need its pictures or put a question to the owner. */
export function currentMessage(filmId: string): ChatMessage | null {
  if (live?.filmId !== filmId) return null;
  const { messageId } = live;
  return readConversation(filmId).messages.find((one) => one.id === messageId) ?? null;
}

/** Stores the answers the agent offers to its question. */
export function offerChoices(filmId: string, choices: string[]): void {
  const message = currentMessage(filmId);
  if (message) update(filmId, message.id, { choices });
}

/** Notes which comments of its message the agent says it carried out. */
export function noteCarriedOut(filmId: string, numbers: number[]): void {
  const message = currentMessage(filmId);
  if (message) update(filmId, message.id, { carriedOut: numbers });
}

/** Shows the owner the new words the agent prepared; the film stays as it is until they decide. */
export function offerSpokenLine(filmId: string, plan: SpokenLinePlan): void {
  const message = currentMessage(filmId);
  if (message) update(filmId, message.id, { spoken: { ...plan, state: "offered" } });
}

// The new line of a message, or a refusal when it is not there or something else works on the film.
function spokenOf(filmId: string, messageId: string): SpokenProposal {
  const message = readConversation(filmId).messages.find((one) => one.id === messageId);
  if (!message?.spoken) throw new ChatRefusal(404, "There is no new line here.");
  if (live?.filmId === filmId) throw new ChatRefusal(409, "Claude is changing the film right now. Decide when it is ready, or stop it first.");
  if (speaking.has(filmId)) throw new ChatRefusal(409, "A new line is being spoken right now. Wait until it is ready.");
  return message.spoken;
}

// Keeps the film as it is before a new line goes in. A change the same message made just before is taken back together with it.
function keepBefore(filmId: string, messageId: string): void {
  const change = readConversation(filmId).messages.find((one) => one.id === messageId)?.change;
  const together = change && !change.undone && change.afterRev === readStoredFilm(filmId)?.rev && readSnapshot(filmId, messageId);
  if (!together) takeSnapshot(filmId, messageId);
}

// Notes that a new line is in the film, with the Undo for it.
function lineIsIn(filmId: string, messageId: string, spoken: SpokenProposal, at: SpokenAt, earlier: ChatChange | undefined): void {
  const stored = readStoredFilm(filmId);
  if (!stored) return;
  const words = `cene ${at.scene}: its words`;
  update(filmId, messageId, {
    spoken: { ...spoken, scene: at.scene, atSec: at.fromSec, state: "said", problem: undefined },
    change: {
      title: earlier ? `${earlier.title}, s${words}` : `S${words}`,
      fromSec: Math.min(at.fromSec, earlier?.fromSec ?? Infinity), toSec: Math.max(at.toSec, earlier?.toSec ?? 0),
      stretches: findChange(filmId, messageId)?.stretches, afterRev: stored.rev,
    },
  });
}

// The change of the same message that Undo takes back together with its new line.
function earlierChange(filmId: string, messageId: string): ChatChange | undefined {
  const change = readConversation(filmId).messages.find((one) => one.id === messageId)?.change;
  return change && !change.undone && change.afterRev === readStoredFilm(filmId)?.rev ? change : undefined;
}

/** Carries out a new line the owner agreed to. A computer voice says it now; with the owner's own recording the script gets it, and the Voice Booth asks for that one line. */
export function sayLine(filmId: string, messageId: string): void {
  const spoken = spokenOf(filmId, messageId);
  if (spoken.state === "recording") return;
  if (spoken.state !== "offered") throw new ChatRefusal(409, "This line is decided already.");
  let plan: SpokenLinePlan;
  try {
    // The film may have changed since the agent prepared this.
    plan = planSpokenLine(filmId, spoken.before, spoken.after);
    if (plan.voice === "own") waitForRecording(filmId, plan);
  } catch (error) {
    if (error instanceof RespeakError) throw new ChatRefusal(409, error.message);
    throw error;
  }
  const next: SpokenProposal = { ...plan, state: plan.voice === "own" ? "recording" : "speaking" };
  update(filmId, messageId, { spoken: next });
  if (plan.needsRecording) return;
  const earlier = earlierChange(filmId, messageId);
  if (plan.voice === "own") {
    // The recording holds these words already: it is only cut anew.
    const line = awaitedLine(filmId);
    try {
      const done = respeakFromRecording(filmId, undefined, line?.beforeWriting);
      if (done) line?.done(done.at);
    } catch (error) {
      stopWaiting(filmId, plan);
      update(filmId, messageId, { spoken: { ...plan, state: "offered" } });
      throw error instanceof RespeakError ? new ChatRefusal(409, error.message) : error;
    }
    return;
  }
  speaking.set(filmId, messageId);
  void speakLine(filmId, plan, { beforeWriting: () => keepBefore(filmId, messageId) })
    .then((at) => lineIsIn(filmId, messageId, next, at, earlier))
    .catch((error: unknown) => {
      console.error(`[Studio chat] The new line of ${messageId} could not be spoken`, error);
      const why = error instanceof Error ? error.message : String(error);
      update(filmId, messageId, { spoken: { ...next, state: "offered", problem: error instanceof RespeakError ? why : `The voice could not say it, so nothing was changed. ${why}` } });
    })
    .finally(() => speaking.delete(filmId));
}

/** Puts a new line aside. One that waited for the owner's recording leaves the script again. */
export function leaveLine(filmId: string, messageId: string): void {
  const spoken = spokenOf(filmId, messageId);
  if (spoken.state !== "offered" && spoken.state !== "recording") throw new ChatRefusal(409, "This line is in the film already. Undo takes it back.");
  if (spoken.state === "recording") stopWaiting(filmId, spoken);
  update(filmId, messageId, { spoken: { ...spoken, state: "left", problem: undefined } });
}

/** The new line that waits for the owner's recording, with what the Voice Booth calls before it changes the film and after it; null when none waits. */
export function awaitedLine(filmId: string): { beforeWriting: () => void; done: (at: SpokenAt) => void } | null {
  const message = readConversation(filmId).messages.find((one) => one.spoken?.state === "recording");
  if (!message?.spoken) return null;
  const { id, spoken } = message, earlier = earlierChange(filmId, id);
  return { beforeWriting: () => keepBefore(filmId, id), done: (at) => lineIsIn(filmId, id, spoken, at, earlier) };
}

/** A film's chat as the panel shows it, with the running message's words so far. */
export function viewChat(filmId: string, agent: AgentRunner = agentRunner()): ChatView {
  const { messages, session } = readConversation(filmId);
  const status = agent.status();
  const shown = messages.map((message) => {
      if (live?.messageId === message.id) return { ...message, doing: live.doing, answer: live.said.trim() };
      // A run ends with the Studio process: a message still marked as open belongs to one that was closed.
      const open = message.state === "working" || (message.state === "waiting" && status.running === undefined && status.queued === 0);
      if (message.spoken?.state === "speaking" && speaking.get(filmId) !== message.id) {
        return { ...message, spoken: { ...message.spoken, state: "offered" as const, problem: "The Studio was closed while the line was being spoken. The film did not change." } };
      }
      return open ? { ...message, state: "failed" as const, error: "The Studio was closed while this was being done. Send it again." } : message;
  });
  return { filmId, answers: agent.seated(session?.agent), messages: shown, ...showComments(filmId, shown) };
}

/** Takes a message and hands it to the agent. A message that came before is not taken twice. */
export function sendMessage(filmId: string, input: NewMessage, agent: AgentRunner = agentRunner()): void {
  if (!readFilm(filmId)) throw new ChatRefusal(404, `There is no film "${filmId}".`);
  const runner = ready(agent);
  if (readConversation(filmId).messages.some((one) => one.id === input.id)) return;
  take(filmId, {
    id: input.id,
    at: new Date().toISOString(),
    text: input.text,
    ...(input.moment ? { moment: input.moment } : {}),
    pictures: input.pictures.map(({ kind, dataUrl }) => ({ kind, file: savePicture(filmId, dataUrl) })),
    state: "waiting",
  }, runner);
}

// Stores a new message and hands it to the agent.
function take(filmId: string, message: ChatMessage, runner: AgentRunner): void {
  const conversation = readConversation(filmId);
  conversation.messages.push(message);
  writeConversation(filmId, conversation);
  hand(filmId, message.id, runner);
}

/** Sends open comments on the film as one message, each with its moment, its spot and its still. */
export function sendComments(filmId: string, messageId: string, ids: readonly string[], agent: AgentRunner = agentRunner()): void {
  const { messages } = viewChat(filmId, agent);
  if (messages.some((one) => one.id === messageId)) return;
  const comments = commentsToSend(filmId, ids, messages);
  const runner = ready(agent);
  const pictures = comments.flatMap(({ picture, number }): ChatPicture[] => (picture ? [{ kind: "moment", file: picture, comment: number }] : []));
  for (const { file } of pictures) sendCommentPicture(filmId, file);
  // Marked first, so a comment is never open and on its way at the same time.
  markSent(filmId, ids, messageId);
  take(filmId, { id: messageId, at: new Date().toISOString(), text: comments.map(asLine).join("\n"), comments, pictures, state: "waiting" }, runner);
}

// A comment as one line of the message it goes out with.
function asLine({ number, atSec, text }: SentComment): string {
  return `Comment ${number} at ${clock(atSec)}: ${text}`;
}

/** Sends a message that failed or was stopped once more, with its pictures and its moment. */
export function resendMessage(filmId: string, messageId: string, agent: AgentRunner = agentRunner()): void {
  const runner = ready(agent);
  const conversation = readConversation(filmId);
  const message = conversation.messages.find((one) => one.id === messageId);
  if (!message || message.change || live?.messageId === messageId) throw new ChatRefusal(409, "This message cannot be sent again. Write it once more.");
  const { id, at, text, moment, comments, pictures } = message;
  // It moves to the end: what was said meanwhile came before this try.
  conversation.messages = [...conversation.messages.filter((one) => one !== message), { id, at, text, ...(moment ? { moment } : {}), ...(comments ? { comments } : {}), pictures, state: "waiting" }];
  writeConversation(filmId, conversation);
  hand(filmId, messageId, runner);
}

// The runner, when an agent is there to take a message (or async cold-start decision will resolve it in pump()).
function ready(runner: AgentRunner): AgentRunner {
  if (runner.chatAgent() || runner.hasAsyncDecide()) return runner;
  throw new ChatRefusal(409, "Nobody is connected who could work on the film. Connect a subscription at the top of this panel, then send this again.");
}

// Hands a stored message to the agent, or marks it as failed when none could take it.
function hand(filmId: string, messageId: string, runner: AgentRunner): void {
  if (!enqueue(filmId, messageId, runner)) update(filmId, messageId, { state: "failed", error: "The agent could not start. Send it again in a moment." });
}

/** Stops a message that waits or is being worked on. */
export function stopMessage(messageId: string): boolean {
  return agentRunner().cancel(messageId);
}

/** Puts the film back to how it was before a message. Refuses when the film was edited since, because that edit would be lost. */
export function undoMessage(filmId: string, messageId: string): void {
  const { messages } = readConversation(filmId);
  const at = messages.findIndex((one) => one.id === messageId);
  const message = messages[at];
  if (!message?.change || message.change.undone) throw new ChatRefusal(409, "There is nothing to undo here.");
  if (live?.filmId === filmId) throw new ChatRefusal(409, "Claude is changing the film right now. Undo when it is ready, or stop it first.");
  if (speaking.has(filmId)) throw new ChatRefusal(409, "A new line is being spoken right now. Undo when it is ready.");
  const before = readSnapshot(filmId, messageId);
  const now = readStoredFilm(filmId);
  if (!before || !now) throw new ChatRefusal(409, "The film from before this change is no longer kept.");
  // A changed drawing leaves the film's revision as it was, so later messages are asked too.
  const changedLater = messages.slice(at + 1).some((one) => one.change && !one.change.undone);
  if (changedLater || now.rev !== message.change.afterRev) throw new ChatRefusal(409, "The film was changed again after this, and undoing it here would lose that. Undo the later change first, or use the Undo arrow at the top.");
  // A film with other spoken words takes its narration back with it.
  if (now.rev !== before.rev) undoFilm(filmId, before, now.rev);
  restoreDesign(filmId, before);
  buildSvgSources();
  update(filmId, messageId, { change: { ...message.change, undone: true } });
}

/** Forgets a film's conversation, so the next message starts a new one. */
export function clearChat(filmId: string): void {
  if (live?.filmId === filmId) throw new ChatRefusal(409, "Stop the running message first.");
  if (speaking.has(filmId)) throw new ChatRefusal(409, "A new line is being spoken right now. Wait until it is ready.");
  for (const { spoken } of readConversation(filmId).messages) if (spoken?.state === "recording") stopWaiting(filmId, spoken);
  // The comments stay when the conversation goes.
  settleComments(filmId, viewChat(filmId).messages);
  forgetChat(filmId);
}
