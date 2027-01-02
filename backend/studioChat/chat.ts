/**
 * File Description: The Studio's film chat. A message goes to the coding agent the Studio runs, with the moment, the selection and the pictures; its words and steps are kept as they come; when it ends the film is compared with the copy taken before the message, and that comparison is what the panel shows as the change. A new spoken line is only offered, and carried out when the owner agrees. Undo puts the film, its design and its narration back, unless the film was edited since. Follow-up messages continue the agent's own session, or bring the earlier messages along when it has none.
 * Inputs and outputs: a film id and the owner's message, a stop or an undo -> the stored conversation, agent runs, and the film put back.
 * Used by: backend/studioChat/routes.ts, backend/mcp/chatTools.ts, backend/preview/voiceBoothRoutes.ts, backend/studioChat/chat.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { liveActivity } from "../agentBridge/liveActivity";
import { agentRunner, type AgentRunner, type RunConversation } from "../agentRun/runner";
import { addTokenUsage, AGENT_PAINTS, CONNECTION_LABEL, type RunResult, type TokenUsage } from "../agentRun/connectionTypes";
import { voiceErrorInWords } from "../narrationCleanup";
import type { RunAgent } from "../agentRun/agents";
import type { RunEvent } from "../agentRun/driver";
import { WAITING_FOR_PLACE } from "../agentRun/programSlots";
import { RespeakError } from "../filmRespeak";
import { formatDurationSec } from "../formatDurationSec";
import { teamRunner } from "../team/studioTeam";
import { interruptStoryboardDraw } from "../storyboard/storyboardStore";
import { AgentWrites, type AgentUndoResult } from "../filmWatch/agentWrites";
import { drawingsIn, filmFolder, putFilmBack } from "../filmWatch/filmCopy";
import { changedParts, readFilm, readStoredFilm } from "../pipeline/filmStore";
import { planSpokenLine, respeakFromRecording, speakLine, stopWaiting, waitForRecording, type SpokenAt } from "../spokenLine";
import { designChangedSince } from "../voiceVersions";
import { getVideosDir } from "../videoPackageLoader";
import { dropLegacyFilmBlocks, parseFilm, type Film } from "../../src/dl/schema";
import { shortScriptNow } from "../shortScript";
import { copyScript, putScriptBack, readScriptText, writeScriptWithLog, type ScriptCopy } from "../narrationLog";
import { openWords } from "../newWords";
import { describeChange } from "./changes";
import { commentsToSend, markSent, settleComments, showComments } from "./comments";
import { readFilmOrder } from "./order";
import { chatPrompt, chatRulesHash } from "./prompt";
import { speaking } from "./speaking";
import { ChatRefusal } from "./refusal";
import { forgetChat, noteAfter, readAfter, readConversation, readScriptNote, readSnapshot, noteScriptWrite, savePicture, sendCommentPicture, takeSnapshot, unbuiltOfChat, writeConversation } from "./store";
import type { ChatChange, ChatMessage, ChatMoment, ChatPicture, ChatView, ScriptOffer, ScriptPart, SentComment, SpokenLinePlan, SpokenProposal } from "./types";
import { sha256Hex } from "../sha256";

/** What the owner sends. */
export interface NewMessage {
  /** Made by the page, so a repeated send of the same message is taken once. */
  id: string;
  text: string;
  moment?: ChatMoment;
  /** Pictures as data URLs. */
  pictures: Array<{ kind: ChatPicture["kind"]; dataUrl: string }>;
  /** The owner writes to the team, also when nobody of it works right now. */
  toTeam?: boolean;
}

/** What the agent does now, in the owner's words, by the tool it uses. */
const DOING: Record<string, string> = {
  aideos_get_pictures: "Looking at your picture",
  aideos_get_storyboard: "Looking at your storyboard",
  aideos_storyboard_brief: "Planning the storyboard",
  aideos_write_storyboard_frame: "Drawing the storyboard",
  aideos_finish_storyboard: "Finishing the storyboard",
  aideos_look_at_film: "Looking at the film",
  aideos_get_film: "Reading the film",
  aideos_read_file: "Reading how the film is made",
  aideos_find_in_file: "Reading how the film is made",
  aideos_design_brief: "Reading how the film is made",
  aideos_look_brief: "Reading how the film is made",
  aideos_change_file: "Changing the picture",
  aideos_write_file: "Drawing",
  aideos_design_build: "Building the film",
  aideos_trace_picture: "Drawing in Cinematic 3D",
  aideos_add_picture: "Adding the picture",
  aideos_list_takes: "Looking at earlier tries",
  aideos_pin_take: "Choosing the picture",
  aideos_design_check: "Checking the film",
  aideos_look_check: "Checking the film",
  aideos_edit_context: "Listening to the film",
  aideos_edit_film: "Editing the film",
  aideos_undo_step: "Undoing the last step",
  aideos_ask_owner: "Writing a question",
  aideos_comments_done: "Going through your comments",
  aideos_change_spoken_line: "Preparing the new words",
  aideos_write_script: "Writing the script",
  aideos_offer_script: "Writing the script",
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
  /** What it writes into the film. */
  writes: AgentWrites;
  /** Each script as it last read or wrote it; a write is refused when the file differs. */
  scripts: Partial<Record<ScriptPart, string>>;
  /** Official tokens accumulated before the current turn (for retries on the same message). */
  usageBeforeTurn?: TokenUsage;
  /** Official tokens reported so far for this message. */
  usage?: TokenUsage;
  /** True once aideos_undo_step reverted an earlier chat message during this turn. */
  undidEarlier?: boolean;
}

let live: Live | null = null;
const EMPTY_RETRY_PROMPT = "Your shell is not available. Use only the aideos tools, and answer in words.";
const emptyRetries = new Set<string>();

// Refuses while a team changes the film: two at once would take each other's half-done work for the owner's.
function leaveToTeam(filmId: string): void {
  const working = teamRunner().workingOn(filmId);
  if (working) throw new ChatRefusal(409, `${working} Do this when they are ready, or stop them first.`);
}

// Gives a message to the team's Lead and keeps it in the conversation. False when no team is at the film.
function tellTeam(filmId: string, message: ChatMessage): boolean {
  const at = message.moment ? `\n(Written while looking at ${formatDurationSec(message.moment.atSec, "floor")}.)` : "";
  const lead = teamRunner().tell(filmId, `${message.text}${at}`, message.id);
  if (!lead) return false;
  const conversation = readConversation(filmId);
  conversation.messages.push({ ...message, toTeam: lead, state: "answered", endedAt: message.at });
  writeConversation(filmId, conversation);
  return true;
}

const WORDS_ONLY = "The team takes words only. Take your pictures out, then send.";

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
  const key = sha256Hex(path.join(getVideosDir(), filmId)).slice(0, 16);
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
  const change = describeChange(before.film, now.film, [drawingsIn(before.dir), drawingsIn(filmFolder(filmId))]);
  if (!change) return undefined;
  if (now.text) noteAfter(filmId, messageId, now.text);
  return { ...change, afterRev: now.rev };
}

// What the agent's own tool calls changed, as one change that a plain Undo can no longer take back; undefined when they changed nothing.
function ownChange(steps: AgentWrites["steps"]): ChatMessage["change"] {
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

const PARTS: readonly ScriptPart[] = ["full", "short"];
const SCRIPT_TITLE: Record<ScriptPart, string> = { full: "the script", short: "the Short's script" };

/** The folder that holds one of a film's scripts. */
export function wordsDir(filmId: string, part: ScriptPart): string {
  return part === "short" ? path.join(filmFolder(filmId), "reel") : filmFolder(filmId);
}

// The change of a message with the scripts it wrote, which the film itself does not show.
function withScript(filmId: string, messageId: string, change: ChatMessage["change"]): ChatMessage["change"] {
  const now = readStoredFilm(filmId);
  const scriptParts = PARTS.filter((part) => {
    const note = readScriptNote(filmId, messageId, part);
    return note !== null && note.after !== (note.before.script ?? "");
  });
  if (!now || !scriptParts.length) return change;
  const written = scriptParts.map((part) => SCRIPT_TITLE[part]).join(" and ");
  if (change) return { ...change, title: `${change.title}, ${written}`, script: "too", scriptParts };
  return { title: `${written[0].toUpperCase()}${written.slice(1)}`, fromSec: 0, toSec: 0, stretches: [], afterRev: now.rev, script: "only", scriptParts };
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
      // A team may have started while this message waited.
      leaveToTeam(filmId);
      takeSnapshot(filmId, messageId);
      const session = conversation.session?.agent === agent ? conversation.session.id : undefined;
      const paints = AGENT_PAINTS[agent];
      const rulesHash = chatRulesHash(paints);
      const replacedRules = session !== undefined && conversation.session?.rulesHash !== rulesHash;
      const hasWords = { full: Boolean(readScriptText(wordsDir(filmId, "full")).trim()), short: Boolean(shortScriptNow(filmFolder(filmId), filmId).script.trim()) };
      live = { filmId, messageId, doing: "Thinking", said: "", agent, rulesHash, scripts: {}, writes: new AgentWrites(filmId, unbuiltOfChat(filmId)), ...(message.usage ? { usageBeforeTurn: message.usage, usage: message.usage } : {}) };
      const seated = runner.chatAgent(agent);
      liveActivity.startRun({
        filmId,
        runId: messageId,
        wishId: messageId,
        agent,
        model: seated?.model,
        effort: seated?.effort,
      });
      update(filmId, messageId, { state: "working", startedAt: new Date().toISOString(), agentLabel: CONNECTION_LABEL[agent] });
      return {
        prompt: retryPrompt
          ? session !== undefined
            ? retryPrompt
            : `${chatPrompt(stored.film, message, conversation.messages.slice(0, index), false, { paints, hasWords })}\n\n${retryPrompt}`
          : chatPrompt(stored.film, message, conversation.messages.slice(0, index), session !== undefined, { paints, replacedRules, hasWords }),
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
  liveActivity.recordEvent(live.filmId, live.messageId, event);
  if (event.type === "note") {
    if (event.text.startsWith(WAITING_FOR_PLACE)) live.doing = event.text;
    return;
  }
  if (live.doing.startsWith(WAITING_FOR_PLACE)) live.doing = "Thinking";
  if (event.type === "text") live.said += event.text;
  else if (event.type === "session") live.session = event.id;
  else if (event.type === "usage") live.usage = addTokenUsage(live.usageBeforeTurn, event.usage);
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
  liveActivity.endRun(filmId, messageId, result.ok && !result.cancelled);
  try {
    run?.writes.end();
    const conversation = readConversation(filmId);
    const message = conversation.messages.find((one) => one.id === messageId);
    if (!message) return;
    const hadSession = conversation.session !== undefined;
    if (!result.ok && !result.cancelled && hadSession && result.sessionLost) {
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
    run?.writes.takeUnbuiltBack();
    const pureEarlierUndo = Boolean(run?.undidEarlier && run.writes.steps.length === 0 && Object.keys(run.scripts).length === 0);
    const inFilm = pureEarlierUndo ? undefined : run?.writes.ownerEdited ? ownChange(run.writes.steps) : message.startedAt ? findChange(filmId, messageId) : undefined;
    const change = pureEarlierUndo ? undefined : message.startedAt ? withScript(filmId, messageId, inFilm) : inFilm;
    const text = (answer || run?.said || "").trim();
    const finalUsage = result.usage ? addTokenUsage(run?.usageBeforeTurn, result.usage) : run?.usage;
    // An ok turn with no words and no change is not an answer: ask once more in the same session, then fail plainly.
    if (result.ok && !result.cancelled && !text && !change && !pureEarlierUndo) {
      if (!emptyRetries.has(messageId)) {
        emptyRetries.add(messageId);
        message.state = "waiting";
        if (finalUsage) message.usage = finalUsage;
        writeConversation(filmId, conversation);
        if (enqueue(filmId, messageId, runner, EMPTY_RETRY_PROMPT)) return;
      }
      emptyRetries.delete(messageId);
      Object.assign(message, {
        state: "failed",
        endedAt: result.endedAt,
        error: "The agent ended without an answer or a change. Send it again to try once more.",
        ...(finalUsage ? { usage: finalUsage } : {}),
      } satisfies Partial<ChatMessage>);
      writeConversation(filmId, conversation);
      settleInterruptedStoryboard(filmId, "The agent ended without finishing the storyboard.", true);
      return;
    }
    emptyRetries.delete(messageId);
    Object.assign(message, {
      state: result.cancelled ? "stopped" : result.ok ? "answered" : "failed",
      endedAt: result.endedAt,
      ...(result.ok ? { answer: text } : {}),
      ...(change ? { change } : {}),
      ...(pureEarlierUndo ? { undid: true as const } : {}),
      ...(!result.ok && !result.cancelled ? { error: result.hint ?? result.summary } : {}),
      ...(result.alternatives?.length ? { alternatives: result.alternatives.slice(0, 4) } : {}),
      ...(finalUsage ? { usage: finalUsage } : {}),
    } satisfies Partial<ChatMessage>);
    writeConversation(filmId, conversation);
    const stopReason = result.cancelled
      ? "Drawing was stopped before all pictures were finished."
      : !result.ok
        ? (result.hint ?? result.summary ?? "Drawing stopped with an error before all pictures were finished.")
        : "Drawing stopped before all pictures were finished.";
    settleInterruptedStoryboard(filmId, stopReason, !result.cancelled && !result.ok);
  } catch (error) {
    console.error(`[Studio chat] Could not store the answer to ${messageId}`, error);
  }
}

// Closes any storyboard left in "drawing" or "revising" when a chat turn ends and no team is working on the film.
function settleInterruptedStoryboard(filmId: string, reason: string, countFailure: boolean): void {
  if (teamRunner().workingOn(filmId)) return;
  for (const fmt of ["long", "reel"] as const) {
    try {
      interruptStoryboardDraw(filmId, fmt, reason, { countFailure });
    } catch (error) {
      console.error(`[Studio chat] Could not settle storyboard ${filmId}/${fmt}`, error);
    }
  }
}

/** Notes which film writes are the agent's own: called around each of its tool calls. True when a failed build took the agent's design files back. */
export function watchFilm(filmId: string, moment: "before" | "after", outcome: { tool?: string; failed?: boolean } = {}): boolean {
  if (live?.filmId !== filmId) return false;
  if (moment === "after") return live.writes.after(outcome);
  live.writes.before();
  return false;
}

/** Reverts the last change made by the running chat turn, or (when this turn has not written yet) the newest un-undone earlier chat message. */
export function undoChatStep(filmId: string): AgentUndoResult {
  if (live?.filmId !== filmId) return { ok: false, error: "There is no earlier change from this run to undo." };
  const step = live.writes.undoLastStep();
  if (step.ok) return step;
  if (live.writes.steps.length > 0) return step;
  const { messages } = readConversation(filmId);
  const currentIdx = messages.findIndex((one) => one.id === live?.messageId);
  const earlier = currentIdx >= 0 ? messages.slice(0, currentIdx) : messages;
  const target = [...earlier].reverse().find((one) => one.change && !one.change.undone);
  if (!target?.change) return step;
  try {
    revertStoredMessage(filmId, target.id, live.messageId);
    live.undidEarlier = true;
    // Reset AgentWrites against the restored film revision so any later step in the same turn tracks cleanly.
    live.writes = new AgentWrites(filmId, unbuiltOfChat(filmId));
    const remaining = earlier.filter((one) => one.id !== target.id && one.change && !one.change.undone).length;
    return { ok: true, tool: "aideos_undo_step", summary: target.change.title, remaining };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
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

/** Notes where the last build of the running message met an edit; none when it met none. */
export function noteClashes(filmId: string, clashes: string[]): void {
  const message = currentMessage(filmId);
  if (message) update(filmId, message.id, { clashes: clashes.length > 0 ? clashes : undefined });
}

/** The parts the owner was last asked about, before the message that runs now: only for those can their answer put the new version in the place of an edit. */
export function askedAbout(filmId: string): readonly string[] {
  const running = currentMessage(filmId);
  const earlier = readConversation(filmId).messages.filter((one) => one.id !== running?.id && one.choices && one.clashes?.length);
  return earlier.pop()?.clashes ?? [];
}

/** A script as the running message last read or wrote it, or undefined when it has not. */
export function scriptRead(filmId: string, part: ScriptPart): string | undefined {
  return live?.filmId === filmId ? live.scripts[part] : undefined;
}

/** Notes what the running message read in a script. */
export function noteScriptRead(filmId: string, part: ScriptPart, text: string): void {
  if (live?.filmId === filmId) live.scripts[part] = text;
}

/** Notes that the running message wrote a script, with the words from before it for Undo. */
export function noteScriptWritten(filmId: string, part: ScriptPart, before: ScriptCopy): void {
  if (live?.filmId !== filmId) return;
  const after = readScriptText(wordsDir(filmId, part));
  live.scripts[part] = after;
  noteScriptWrite(filmId, live.messageId, part, { before, after });
}

/** Notes that the owner's own words were kept in the running message. */
export function noteKeptWords(filmId: string): void {
  const message = currentMessage(filmId);
  if (message) update(filmId, message.id, { keptWords: true });
}

/** True when this message answers a question that followed a refusal to change the owner's own words. */
export function mayChangeOwnerWords(filmId: string): boolean {
  const running = currentMessage(filmId);
  const before = readConversation(filmId).messages.filter((one) => one.id !== running?.id).pop();
  return Boolean(before?.keptWords && before.choices);
}

/** Shows the owner the new words the agent prepared; the film stays as it is until they decide. */
export function offerSpokenLine(filmId: string, plan: SpokenLinePlan): void {
  const message = currentMessage(filmId);
  if (message) update(filmId, message.id, { spoken: { ...plan, state: "offered" } });
}

/** Keeps a script the agent only showed, with the words the file held then. */
export function offerScript(filmId: string, offered: Pick<ScriptOffer, "part" | "script" | "lines">): void {
  const message = currentMessage(filmId), open = openWords(filmId, offered.part);
  if (message && "now" in open) update(filmId, message.id, { offered: { ...offered, was: open.now } });
}

/** Puts a shown script in, exactly as shown. It is a change of its own, so one Undo takes it back. */
export function putOffered(filmId: string, messageId: string): void {
  const { messages } = readConversation(filmId);
  const message = messages.find((one) => one.id === messageId), offered = message?.offered;
  if (!offered) throw new ChatRefusal(404, "There is no script to put in here.");
  if (offered.putBy && !messages.find((one) => one.id === offered.putBy)?.change?.undone) throw new ChatRefusal(409, "This script is in already.");
  if (live?.filmId === filmId) throw new ChatRefusal(409, "Your agent is changing the film right now. Press it again when it is ready, or stop it first.");
  leaveToTeam(filmId);
  const open = openWords(filmId, offered.part);
  if ("closed" in open) throw new ChatRefusal(409, "This script takes no new words any more. Ask in the chat what to change.");
  if (open.now !== offered.was) throw new ChatRefusal(409, "The script has changed since this was shown, so putting it in would lose that. Ask for it again.");
  const id = `m-put-${crypto.randomUUID()}`, now = new Date().toISOString(), dir = wordsDir(filmId, offered.part);
  takeSnapshot(filmId, id);
  const before = copyScript(dir);
  writeScriptWithLog(dir, offered.script, "agent");
  noteScriptWrite(filmId, id, offered.part, { before, after: offered.script });
  const put: ChatMessage = { id, at: now, endedAt: now, text: `Put it in the ${offered.part === "short" ? "Short" : "script"}.`, pictures: [], state: "answered", change: withScript(filmId, id, undefined) };
  const conversation = readConversation(filmId);
  writeConversation(filmId, { ...conversation, messages: [...conversation.messages.map((one) => (one.id === messageId ? { ...one, offered: { ...offered, putBy: id } } : one)), put] });
}

/** Shows the owner new words the team prepared, as a message of the team with the same buttons. Another offer of the same work for the same line takes the place of the first. */
export function offerTeamLine(filmId: string, workId: string, plan: SpokenLinePlan): void {
  const conversation = readConversation(filmId), now = new Date().toISOString();
  const before = conversation.messages.filter((one) => !(one.team === workId && one.spoken?.state === "offered" && one.spoken.before === plan.before));
  const message: ChatMessage = { id: `m-team-${crypto.randomUUID()}`, at: now, endedAt: now, team: workId, text: `The team offers other words for scene ${plan.scene}.`, pictures: [], state: "answered", spoken: { ...plan, state: "offered" } };
  writeConversation(filmId, { ...conversation, messages: [...before, message] });
}

// The new line of a message, or a refusal when it is not there or something else works on the film.
function spokenOf(filmId: string, messageId: string): SpokenProposal {
  const message = readConversation(filmId).messages.find((one) => one.id === messageId);
  if (!message?.spoken) throw new ChatRefusal(404, "There is no new line here.");
  if (live?.filmId === filmId) throw new ChatRefusal(409, "Your agent is changing the film right now. Decide when it is ready, or stop it first.");
  if (speaking.has(filmId)) throw new ChatRefusal(409, "A new line is being spoken right now. Wait until it is ready.");
  leaveToTeam(filmId);
  return message.spoken;
}

// Keeps the film as it is before a new line goes in. A change the same message made just before is taken back together with it.
function keepBefore(filmId: string, messageId: string): void {
  const together = earlierChange(filmId, messageId) && readSnapshot(filmId, messageId);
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
      offerAgain(filmId, messageId, next);
      throw error instanceof RespeakError ? new ChatRefusal(409, error.message) : error;
    }
    return;
  }
  speaking.set(filmId, messageId);
  void speakLine(filmId, plan, { beforeWriting: () => keepBefore(filmId, messageId) })
    .then((at) => lineIsIn(filmId, messageId, next, at, earlier))
    .catch((error: unknown) => {
      console.error(`[Studio chat] The new line of ${messageId} could not be spoken`, error);
      const why = voiceErrorInWords(error);
      update(filmId, messageId, { spoken: { ...next, state: "offered", problem: error instanceof RespeakError ? why : `The voice could not say it, so nothing was changed. ${why}` } });
    })
    .finally(() => {
      speaking.delete(filmId);
      teamRunner().reconsider(filmId);
    });
}

// Offers a line again that is recorded but that the film did not take, and takes it out of the script, so other words can be tried.
function offerAgain(filmId: string, messageId: string, spoken: SpokenProposal, problem?: string): void {
  stopWaiting(filmId, spoken);
  update(filmId, messageId, { spoken: { ...spoken, state: "offered", needsRecording: false, problem } });
}

/** Puts a new line aside. One that waited for the owner's recording leaves the script again. */
export function leaveLine(filmId: string, messageId: string): void {
  const spoken = spokenOf(filmId, messageId);
  if (spoken.state !== "offered" && spoken.state !== "recording") throw new ChatRefusal(409, "This line is in the film already. Undo takes it back.");
  if (spoken.state === "recording") stopWaiting(filmId, spoken);
  update(filmId, messageId, { spoken: { ...spoken, state: "left", problem: undefined } });
}

/** The new line that waits for the owner's recording, with what the Voice Booth calls before it changes the film, after it, and when the film cannot take the line; null when none waits. */
export function awaitedLine(filmId: string): { beforeWriting: () => void; done: (at: SpokenAt) => void; refused: (why: string) => void } | null {
  const message = readConversation(filmId).messages.find((one) => one.spoken?.state === "recording");
  if (!message?.spoken) return null;
  const { id, spoken } = message, earlier = earlierChange(filmId, id);
  return { beforeWriting: () => keepBefore(filmId, id), done: (at) => lineIsIn(filmId, id, spoken, at, earlier), refused: (why) => offerAgain(filmId, id, spoken, why) };
}

/** A film's chat as the panel shows it, with the running message's words so far. */
export function viewChat(filmId: string, agent: AgentRunner = agentRunner()): ChatView {
  const { messages, session } = readConversation(filmId);
  const status = agent.status();
  const shown = messages.map((message) => {
      const atTeam = message.toTeam ? teamRunner().heard(filmId, message.toTeam, message.id) : null;
      if (atTeam) return { ...message, atTeam };
      if (live?.messageId === message.id) return { ...message, doing: live.doing, answer: live.said.trim(), ...(live.usage ? { usage: live.usage } : {}) };
      // A run ends with the Studio process: a message still marked as open belongs to one that was closed.
      const open = message.state === "working" || (message.state === "waiting" && status.running === undefined && status.queued === 0);
      if (message.spoken?.state === "speaking" && speaking.get(filmId) !== message.id) {
        return { ...message, spoken: { ...message.spoken, state: "offered" as const, problem: "The Studio was closed while the line was being spoken. The film did not change." } };
      }
      return open ? { ...message, state: "failed" as const, error: "The Studio was closed while this was being done. Send it again." } : message;
  });
  const order = readFilmOrder(filmId);
  return { filmId, answers: agent.seated(session?.agent), ...(order ? { order } : {}), messages: shown, ...showComments(filmId, shown) };
}

/** Takes a message and hands it to the agent. A message that came before is not taken twice. */
export function sendMessage(filmId: string, input: NewMessage, agent: AgentRunner = agentRunner()): void {
  if (!readFilm(filmId)) throw new ChatRefusal(404, `There is no film "${filmId}".`);
  if (readConversation(filmId).messages.some((one) => one.id === input.id)) return;
  const message: ChatMessage = { id: input.id, at: new Date().toISOString(), text: input.text, ...(input.moment ? { moment: input.moment } : {}), pictures: [], state: "waiting" };
  // While a team works, what the owner writes goes to its Lead: a message is always taken.
  if (input.toTeam || teamRunner().workingOn(filmId)) {
    if (input.pictures.some(({ kind }) => kind === "reference")) throw new ChatRefusal(409, WORDS_ONLY);
    if (tellTeam(filmId, message)) return;
  }
  const runner = ready(agent);
  take(filmId, { ...message, pictures: input.pictures.map(({ kind, dataUrl }) => ({ kind, file: savePicture(filmId, dataUrl) })) }, runner);
}

// Stores a new message and hands it to the agent.
function take(filmId: string, message: ChatMessage, runner: AgentRunner): void {
  const conversation = readConversation(filmId);
  conversation.messages.push(message);
  writeConversation(filmId, conversation);
  hand(filmId, message.id, runner);
}

/** Sends open comments on the film as one message, each with its moment, its spot and its still, and what the owner wrote and showed beside them. */
export function sendComments(filmId: string, messageId: string, ids: readonly string[], agent: AgentRunner = agentRunner(), { words = "", references = [] }: { words?: string; references?: readonly string[] } = {}): void {
  const { messages } = viewChat(filmId, agent);
  if (messages.some((one) => one.id === messageId)) return;
  const forTeam = teamRunner().workingOn(filmId) !== null;
  if (forTeam && references.length > 0) throw new ChatRefusal(409, WORDS_ONLY);
  const comments = commentsToSend(filmId, ids, messages);
  const runner = forTeam ? null : ready(agent);
  const pictures = comments.flatMap(({ picture, number }): ChatPicture[] => (picture ? [{ kind: "moment", file: picture, comment: number }] : []));
  for (const { file } of pictures) sendCommentPicture(filmId, file);
  pictures.push(...references.map((dataUrl): ChatPicture => ({ kind: "reference", file: savePicture(filmId, dataUrl) })));
  // Marked first, so a comment is never open and on its way at the same time.
  markSent(filmId, ids, messageId);
  const message: ChatMessage = { id: messageId, at: new Date().toISOString(), text: [...comments.map(asLine), ...(words ? [words] : [])].join("\n"), ...(words ? { words } : {}), comments, pictures, state: "waiting" };
  if (runner) take(filmId, message, runner);
  else tellTeam(filmId, message);
}

// A comment as one line of the message it goes out with.
function asLine({ number, atSec, toSec, text }: SentComment): string {
  return `Comment ${number} at ${formatDurationSec(atSec, "floor")}${toSec === undefined ? "" : ` to ${formatDurationSec(toSec, "floor")}`}: ${text}`;
}

/** Sends a message that failed or was stopped once more, with its pictures and its moment. */
export function resendMessage(filmId: string, messageId: string, agent: AgentRunner = agentRunner()): void {
  const runner = ready(agent);
  leaveToTeam(filmId);
  const conversation = readConversation(filmId);
  const message = conversation.messages.find((one) => one.id === messageId);
  if (!message || message.team || message.change || live?.messageId === messageId) throw new ChatRefusal(409, "This message cannot be sent again. Write it once more.");
  const { id, at, text, words, moment, comments, pictures } = message;
  // It moves to the end: what was said meanwhile came before this try.
  conversation.messages = [...conversation.messages.filter((one) => one !== message), { id, at, text, ...(words ? { words } : {}), ...(moment ? { moment } : {}), ...(comments ? { comments } : {}), pictures, state: "waiting" }];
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

// Whether a team changed the film after a moment and that is still in it.
function changedByTeam(filmId: string, since = ""): boolean {
  return teamRunner().list(filmId).some(({ change, endedAt }) => change && !change.undone && (!endedAt || endedAt > since));
}

// Whether the film holds what a message left in it. An edit made after it and taken back again leaves the same film in other bytes.
function holdsAsLeft(filmId: string, messageId: string, now: Film): boolean {
  const after = readAfter(filmId, messageId);
  return after !== null && changedParts(parseFilm(dropLegacyFilmBlocks(after)), parseFilm(now)).length === 0;
}

// Shared safe revert of one stored chat message (used by owner Undo and by agent aideos_undo_step across turns).
function revertStoredMessage(filmId: string, messageId: string, ignoreLiveMessageId?: string): void {
  const { messages } = readConversation(filmId);
  const at = messages.findIndex((one) => one.id === messageId);
  const message = messages[at];
  if (!message?.change || message.change.undone) throw new ChatRefusal(409, "There is nothing to undo here.");
  if (speaking.has(filmId)) throw new ChatRefusal(409, "A new line is being spoken right now. Undo when it is ready.");
  leaveToTeam(filmId);
  const before = readSnapshot(filmId, messageId);
  const now = readStoredFilm(filmId);
  if (!before || !now) throw new ChatRefusal(409, "The film from before this change is no longer kept.");
  // A changed drawing leaves the film's revision as it was, so later messages are asked too.
  const changedLater = messages.slice(at + 1).some((one) => one.id !== ignoreLiveMessageId && one.change && !one.change.undone) || changedByTeam(filmId, message.endedAt);
  if (changedLater) throw new ChatRefusal(409, "The film was changed again after this, and undoing it here would lose that. Undo the later change first.");
  const scripts = (message.change.script ? message.change.scriptParts ?? ["full" as const] : []).map((part) => ({ part, note: readScriptNote(filmId, messageId, part) }));
  if (scripts.some(({ note }) => !note)) throw new ChatRefusal(409, "The script from before this change is no longer kept.");
  if (scripts.some(({ part, note }) => readScriptText(wordsDir(filmId, part)) !== note?.after)) throw new ChatRefusal(409, "You changed the script after this, and undoing it here would lose that. Say in the chat what should go back.");
  const putScriptsBack = () => scripts.forEach(({ part, note }) => note && putScriptBack(wordsDir(filmId, part), note.before));
  if (message.change.script === "only") {
    // The film itself holds nothing of this message, so later edits of the film stay.
    putScriptsBack();
    update(filmId, messageId, { change: { ...message.change, undone: true } });
    return;
  }
  if (!message.change.afterRev) throw new ChatRefusal(409, "The film was changed again after this began, by you, and undoing it here would lose that. Say in the chat what should go back.");
  if (now.rev !== message.change.afterRev && !holdsAsLeft(filmId, messageId, now.film)) throw new ChatRefusal(409, "The film was changed again after this, and undoing it here would lose that. Undo the later change first.");
  // A design nobody has built yet does not show in the film. Undoing a new line brings the design from before it back.
  if (message.spoken?.state === "said" && designChangedSince(filmFolder(filmId), now.film)) throw new ChatRefusal(409, "The design of the film was changed again after this, and undoing it here would lose that. Say in the chat what should go back.");
  putFilmBack(filmId, before, now.rev);
  putScriptsBack();
  update(filmId, messageId, { change: { ...message.change, undone: true } });
}

/** Puts the film back to how it was before a message. Refuses when the film was edited since, because that edit would be lost. */
export function undoMessage(filmId: string, messageId: string): void {
  if (live?.filmId === filmId) throw new ChatRefusal(409, "Your agent is changing the film right now. Undo when it is ready, or stop it first.");
  revertStoredMessage(filmId, messageId);
}

/** Forgets a film's conversation, so the next message starts a new one. */
export function clearChat(filmId: string): void {
  if (live?.filmId === filmId) throw new ChatRefusal(409, "Stop the running message first.");
  if (speaking.has(filmId)) throw new ChatRefusal(409, "A new line is being spoken right now. Wait until it is ready.");
  for (const { spoken } of readConversation(filmId).messages) if (spoken?.state === "recording") stopWaiting(filmId, spoken);
  // The comments stay when the conversation goes.
  settleComments(filmId, viewChat(filmId).messages);
  liveActivity.clear(filmId);
  forgetChat(filmId);
}
