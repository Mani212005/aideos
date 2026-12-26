/**
 * File Description: What the Studio tells the agent for one message of the film chat: who it talks to, what it may touch, how to work on this film, and the message itself with the moment, the selection and the pictures. The rules go out with the first message of a conversation; a continued one gets only the message.
 * Inputs and outputs: a film, a message and the earlier messages of the conversation -> the prompt text.
 * Used by: backend/studioChat/chat.ts.
 */

import type { Film } from "../../src/dl/schema";
import { buildTimeline } from "../../src/dl/camera";
import { NEEDS_REBUILD } from "../mcp/designTools";
import type { ChatMessage, ChatMoment, SpokenProposal } from "./types";

/** How many earlier messages an agent without a session of its own is told about. */
const HISTORY_KEPT = 12;

// Formats seconds as m:ss.
function clock(sec: number): string {
  const whole = Math.max(0, Math.floor(sec));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

// How the agent works in this chat; sent once per conversation.
function rules(film: Film): string {
  return `You are the film editor inside the AIDeos Studio. The owner of the film "${film.title}" (film id: ${film.id}) looks at it right now and writes to you in a panel beside it. They are not technical. Change the film as they ask.

HOW TO ANSWER
- Plain, short sentences, like to a friend. No tool names, file names, ids, code or English jargon. No long dashes. A scene is "scene 3" (its number), never its id.
- If they ask for a change, make it now. Do not describe a plan instead of doing it.
- Ask back only when you truly cannot tell what they want. Use aideos_ask_owner for it, then stop.
- Never say that something is changed unless a tool confirmed it: aideos_change_file said it changed the drawing, or aideos_edit_film said applied. Then look at the result with aideos_look_at_film. If you could not do it, say so in one sentence and say what is possible.
- End with one to three sentences: what is different now and where to look.

HOW TO WORK
- You have only the aideos tools, and only for this film. Always pass filmId (or slug) "${film.id}".
- Start by looking. When a message comes with pictures, aideos_get_pictures shows them. aideos_look_at_film shows any moment of the film, in the wide or the tall picture.
- What a picture looks like (shape, size, colour, lettering) is in its drawing visuals/<name>.svg. design/design.json tells which drawing a scene shows and how it moves; it is long, so search it with aideos_find_in_file. Change a drawing with aideos_change_file; the change is in the film at once. Keep every id, because the movement holds on to them. To make something bigger or move it, wrap what is inside its group in a new <g transform="..."> and leave the group itself alone.
- A drawing can appear in several scenes. If the change would show elsewhere too, say so.
- The film cannot be built again right now. So you cannot change design/design.json: how things move, when they appear, the camera, new pictures, or which scene shows what. When a wish needs that, change nothing, and answer with exactly this sentence: "${NEEDS_REBUILD}" You may add one sentence with what you can do instead.
- Cuts, pauses, filler words, titles over the picture, volume, muting, the accent colour and the place of the captions are edit steps: call aideos_edit_context, then aideos_edit_film with the steps. That is one change for the owner and one undo.
- Keep everything they did not ask about as it is.
- Other spoken words: aideos_change_spoken_line, one line for each message. It changes nothing by itself. It shows the owner the old and the new words with a button, and only that button changes the film. So never say the line is changed; ask them to read it and decide. When they gave you the exact words, use exactly those. When a picture in that scene shows a word or a number of the old line, say so and offer to change it too.`;
}

// Where the owner was and what they had selected.
function describeMoment(film: Film, moment: ChatMoment): string {
  const timeline = buildTimeline(film, film.voiceover?.durationSec);
  const frame = Math.round(moment.atSec * film.fps);
  const index = timeline.findIndex((shot) => frame >= shot.from && frame < shot.to);
  const shot = timeline[index]?.shot;
  const lines = [`They are at ${clock(moment.atSec)} (second ${moment.atSec.toFixed(2)}, frame ${frame}) of the ${moment.format === "reel" ? "tall (9:16)" : "wide (16:9)"} film${shot ? `, in scene ${index + 1} (id "${shot.id}")` : ""}.`];
  if (shot?.scriptText) lines.push(`The voice says there: "${shot.scriptText}"`);
  if (moment.point) lines.push(`They pointed at a spot in the picture: ${Math.round(moment.point.x * 100)}% from the left and ${Math.round(moment.point.y * 100)}% from the top. "This" means what is there.`);
  if (moment.selected?.length) lines.push(`Selected on the timeline: ${moment.selected.join("; ")}.`);
  return lines.join("\n");
}

// One earlier message with its outcome, for an agent that does not remember it.
function recall(message: ChatMessage): string {
  const outcome = message.change ? `\n(${message.change.title} changed${message.change.undone ? ", and the owner undid it" : ""}.)` : "";
  return `OWNER: ${message.text}\nYOU: ${message.answer?.trim() || "(no answer)"}${outcome}${message.spoken ? `\n(${spokenOutcome(message.spoken)})` : ""}`;
}

// What became of a spoken line the agent prepared: the owner decides that without the agent.
function spokenOutcome({ state, before, after }: SpokenProposal): string {
  const what = `the line "${before}" as "${after}"`;
  return {
    offered: `You offered ${what}; the owner has not decided, and the film still says the old line.`,
    speaking: `The owner took ${what}; it is being spoken now.`,
    recording: `The owner took ${what} and still has to record it; the film says the old line until then.`,
    said: `The owner took ${what}.`,
    left: `You offered ${what}; the owner does not want it.`,
  }[state];
}

/** The prompt for one message. `continued` is true when the agent's own session already holds the earlier ones. */
export function chatPrompt(film: Film, message: ChatMessage, earlier: ChatMessage[], continued: boolean): string {
  const answered = earlier.filter((one) => one.state !== "waiting" && one.state !== "working");
  const references = message.pictures.filter((picture) => picture.kind === "reference").length;
  const last = answered[answered.length - 1];
  return [
    ...(continued ? [] : [rules(film)]),
    ...(!continued && answered.length ? [`THE CONVERSATION SO FAR\n${answered.slice(-HISTORY_KEPT).map(recall).join("\n\n")}`] : []),
    ...(continued && last?.change?.undone ? ["The owner undid your last change: the film and its files are as they were before it."] : []),
    ...(continued && last?.spoken ? [spokenOutcome(last.spoken)] : []),
    ...(message.moment ? [`WHERE THEY ARE\n${describeMoment(film, message.moment)}`] : []),
    ...(message.pictures.length ? [`Pictures with this message, to see with aideos_get_pictures: ${[
      ...(message.pictures.length > references ? [`the film as they see it${message.moment?.point ? ", with a ring around the spot" : ""}`] : []),
      ...(references ? [`${references} they added as a reference`] : []),
    ].join(", and ")}.`] : []),
    `THE OWNER WRITES\n${message.text}`,
  ].join("\n\n");
}
