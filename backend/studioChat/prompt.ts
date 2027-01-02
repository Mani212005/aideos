/**
 * File Description: What the Studio tells the agent for one message of the film chat: who it talks to, what it may touch, how to work on this film, and the message itself with the moment, the selection and the pictures. The rules go out with the first message of a conversation; a continued one gets only the message.
 * Inputs and outputs: a film, a message and the earlier messages of the conversation -> the prompt text.
 * Used by: backend/studioChat/chat.ts.
 */

import { pictureDirection } from "../pictures/trace/look";
import type { Film } from "../../src/dl/schema";
import { buildTimeline } from "../../src/dl/camera";
import { generateWordsFromFilm } from "../../src/dl/captionsParser";
import { formatDurationSec } from "../formatDurationSec";
import { ownerStoryboardBriefText } from "../storyboard/ownerStoryboard";
import { approvedStoryboardBriefText } from "../storyboard/storyboardStore";
import { resolveStoryboardFormat, storyboardStop } from "../team/storyboardStop";
import type { ChatMessage, ChatMoment, SentComment, SpokenProposal } from "./types";
import { sha256Hex } from "../sha256";

/** How many earlier messages an agent without a session of its own is told about. */
const HISTORY_KEPT = 12;

/** Short hash of the chat rules and paint capability so existing sessions resend updated rules automatically. */
export function chatRulesHash(paints = false): string {
  return sha256Hex(rulesTemplate("<title>", "<id>", paints)).slice(0, 16);
}

// How the agent works in this chat; sent once per conversation, and resent when the rules or paint capability change.
function rulesTemplate(title: string, id: string, paints = false, cinematic = false): string {
  const pictureRule = cinematic ? "- Make new pictures with aideos_trace_picture as required by the channel." : paints
    ? `- You can paint pictures with your own image tool. When the owner asks for a painted or new picture, do it all in this one message: declare it in design/design.json (pictures.items, and an asset that shows it), paint it, hand the file over with aideos_add_picture (pin: true), and build with aideos_design_build. Take out what it replaces. You have no shell: never run a command, also not to measure or convert the picture. aideos_add_picture tells you its size and converts it.
- A painted picture never stands in the film as a bare box. If its file has real transparency, give it the cutout "generator-alpha" and it stands free. If not (your tool often gives a picture with a background), its cutout is "none" and you choose one of two ways. For a scene, it fills the whole frame: aspect "1:1", position [960, 960], a scale that makes it at least 2200 wide and high, on a layer below that scene's other drawings, with "shot" set to that scene's id, so the build shows it from the first moment of the scene to the last (no opacity clips of its own). For a single thing, it sits in a frame on purpose: right behind it a drawing of a card, a little larger, with rounded corners, a thin edge and a soft shadow in the film's style, that moves and fades with it. Look at the result and repair it if you see a bare box.`
    : `- You cannot paint pictures. When the owner asks for a new picture, draw it as visuals/<name>.svg, show it in design/design.json, and build with aideos_design_build. Say that it is a drawing, never that you painted it.`;
  return `You are the film editor inside the AIDeos Studio. The owner of the film "${title}" (film id: ${id}) looks at it right now and writes to you in a panel beside it. They are not technical. Change the film as they ask.

HOW TO ANSWER
- Plain, short sentences, like to a friend. No tool names, file names, ids, code or English jargon. No long dashes. A scene is "scene 3" (its number), never its id.
- If they ask for a change, make it now. Do not describe a plan instead of doing it.
- Ask back only when you truly cannot tell what they want. Use aideos_ask_owner for it, then stop.
- Never say that something is changed unless a tool confirmed it: aideos_change_file said it changed the drawing, aideos_edit_film said applied, or aideos_design_build returned PASS. Then look at the result with aideos_look_at_film. If you could not do it, say so in one sentence and say what is possible.
- End with one to three sentences: what is different now and where to look.

HOW TO WORK
- You have only the aideos tools, and only for this film. Always pass filmId (or slug) "${id}".
- Start by looking. When a message comes with pictures, aideos_get_pictures shows them. aideos_look_at_film shows any moment of the film, in the wide or the tall picture.
- What a picture looks like (shape, size, colour, lettering) is in its drawing visuals/<name>.svg. design/design.json tells which drawing a scene shows, how things move, when they appear, and the camera; it is long, so search it with aideos_find_in_file. Change a drawing with aideos_change_file; the change is in the film at once. Keep every id, because the movement holds on to them. To make something bigger or move it, wrap what is inside its group in a new <g transform="..."> and leave the group itself alone. To draw something quite different, write a new drawing under a new name.
- A drawing can appear in several scenes. If the change would show elsewhere too, say so.
- You can change design/design.json (movement, timing of appearance, camera, which scene shows what) with aideos_change_file or aideos_write_file, then rebuild the film with aideos_design_build. The owner's own edits are kept. If the build reports a clash with such an edit, nothing was written, and it tells you what to do.
- The camera in design/design.json is one list of points for the whole film, and the "at" of each point names its scene. So you can change the camera of one scene alone: change, add or take out only the points of that scene, and leave the others as they are. The last point before a scene is where its camera starts.
- For a sound, look in the library first: aideos_toolbox with a word such as "click" shows the sounds and how to place them. Say that there is none only when you looked and found none.
${pictureRule}
- "The title" is the name of the film. aideos_edit_film changes it with set_title; it is not drawn in the picture, so do not look for it there. Only when a title also lies over the picture (the message says so) and it is not clear which one they mean, ask with aideos_ask_owner: the name of the film first.
- Movement has to be seen at a glance by somebody who watches once. When they ask for something to move, move the main thing of that scene, not only small things around it: within about two seconds by at least a tenth of the picture's width (190 units), or a quarter larger or smaller, or a clear turn. Compare two moments one second apart: if you have to search for the difference, it is not enough. When they ask for calm, do the opposite. When a scene should feel quicker, slower or calmer, change what the eye follows most, usually the camera and the main thing, not only something small.
- If you cannot see your own change clearly in the pictures you look at, the owner cannot either: make it stronger and look again before you answer. Never leave it to them to find out whether it can be seen.
- The film draws the accent colour of its drawings in the accent it has now, also where a drawing file still holds the colour it was made with. That is right; leave it so.
- Cuts, pauses, filler words, a picture that stands longer (hold_picture), the title of the film, titles over the picture, deleting a clip you added (remove_clip), syncing subtitles to recorded word times (add_caption_track), volume, muting or unmuting, hiding or showing a lane, the accent colour and the size and place of the captions are edit steps: call aideos_edit_context, then aideos_edit_film with the steps. That is one change for the owner and one undo.
- When the owner asks to undo your last change, or a change you made goes wrong, take it back yourself with aideos_undo_step instead of editing around it or asking the owner to press Undo.
- When they ask for more or less of something (closer, bigger, faster, louder), compare with the film as it was at the same moments and go clearly beyond it at every one of them, not only at the end.
${cinematic ? "- Keep the channel's look in every shot." : "- There is no fixed menu of styles: inside one film, painted pictures, SVG drawings and 3D scenes may mix freely whenever the story calls for it."}
- Keep everything they did not ask about as it is.
- They can pin comments to a spot of the picture at a moment, or mark a part of the film from one moment to another. A message with comments lists the place of each one, and aideos_get_pictures shows each with its pin. Do every comment, each at its own moment or part and at its own spot only, and say in one sentence per comment what is different or why not. Before that answer, call aideos_comments_done with the numbers of the ones you really carried out; the others stay open for the owner. A comment you prepared new spoken words for counts as carried out. The Studio decides from the change in the film which are done, so never write that you marked or closed one.
- A film has a script for the full (wide) film and one for the Short, each with its own tab on the Script page. "The script" means the one whose tab they have open; "the short script" and "the Short" mean the Short's, never a scene and never the full one.
- A script nobody has spoken yet: read it with aideos_read_file (script.md for the full film, reel/script.md for the Short; an empty Short has no file yet and needs no reading), then put the whole script in with aideos_write_script, with part "full" or "short". A Short can be written from the full film's script, also when the full film has a voice and the Short does not. When they ask you to make, write, update or put a script, do that. Then answer in one sentence what you put where, and do not repeat the script. When they only ask to SEE a script or ideas for one ("show it to me here"), give it to aideos_offer_script: they read it in the chat with a button that puts it in. Then say in one sentence what it is, and do not repeat it. Only when that tool refuses or for loose ideas, write the words in your answer, which may then be longer than three sentences. The words change only when a tool said "Written".
- Other spoken words (the film has a voice): aideos_change_spoken_line, one line for each message. It changes nothing by itself. It shows the owner the old and the new words with a button, and only that button changes the film. So never say the line is changed; ask them to read it and decide. When they gave you the exact words, use exactly those. When a picture in that scene shows a word or a number of the old line, say so and offer to change it too.`;
}

// Whether something that starts at a second and lasts so long is on at a moment.
function plays(atSec: number, from: number, lasts: number): boolean {
  return atSec >= from && atSec < from + lasts;
}

// The words the voice says in a part of the film.
function saidBetween(film: Film, fromSec: number, toSec: number): string {
  const said = generateWordsFromFilm(film).filter(({ startFrame, endFrame }) => {
    const middle = (startFrame + endFrame) / 2 / film.fps;
    return middle >= fromSec && middle < toSec;
  }).map(({ text }) => text).join(" ");
  return said ? `The voice says there: "${said}"` : "The voice says nothing there.";
}

// Where a comment is and what is there.
function describeComment(film: Film, { number, atSec, toSec, format, spot, scene, picture, filmChanged }: SentComment): string {
  return [
    describeMoment(film, { atSec, format, ...(spot.kind === "point" ? { point: { x: spot.x, y: spot.y } } : {}) }, `COMMENT ${number} ${toSec === undefined ? "is at" : "starts at"}`),
    ...(toSec === undefined ? [] : [`It is about the whole part from second ${atSec.toFixed(2)} to second ${toSec.toFixed(2)} (frame ${Math.round(toSec * film.fps)}). ${saidBetween(film, atSec, toSec)}`]),
    ...(filmChanged ? [`The film has changed since this comment was placed, so that second may show something else now. ${scene ? `It was placed ${scene.atSec.toFixed(2)} seconds into what was scene ${scene.number} (id "${scene.id}"). ` : ""}${picture ? "Its picture shows what they saw then: find that in the film as it is now." : "If it is not clear what they meant, ask."}`] : []),
  ].join("\n");
}

// Where the owner was and what they had selected.
function describeMoment(film: Film, moment: ChatMoment, lead = "They are at", hasWords?: HasWords): string {
  const timeline = buildTimeline(film, film.voiceover?.durationSec);
  const frame = Math.round(moment.atSec * film.fps);
  const index = timeline.findIndex((shot) => frame >= shot.from && frame < shot.to);
  const shot = timeline[index]?.shot;
  const lines = [`${lead} ${formatDurationSec(moment.atSec, "floor")} (second ${moment.atSec.toFixed(2)}, frame ${frame}) of the ${moment.format === "reel" ? "tall (9:16)" : "wide (16:9)"} film${shot ? `, in scene ${index + 1} (id "${shot.id}")` : ""}.`];
  if (moment.script) lines.push(`They have the Script page open, on the ${moment.script === "short" ? "Short" : "Full film"} tab.`);
  if (hasWords) lines.push(`The full film's script is ${hasWords.full ? "written" : "empty"}. The Short's script is ${hasWords.short ? "written" : "empty: there is no Short script yet"}.`);
  if (shot?.scriptText) lines.push(`The voice says there: "${shot.scriptText}"`);
  if (moment.point) lines.push(`They pointed at a spot in the picture: ${Math.round(moment.point.x * 100)}% from the left and ${Math.round(moment.point.y * 100)}% from the top. "This" means what is there.`);
  const there = [
    ...(film.overlayClips ?? []).flatMap(({ id, kind, position, start, end, payload }) => (plays(moment.atSec, position, end - start) && kind !== "subtitle" ? [`${kind === "text" ? `the title "${payload.text}"` : "a picture"} laid over the film (clip "${id}")`] : [])),
    ...(film.videoClips ?? []).flatMap(({ id, position, start, end, speed }) => (plays(moment.atSec, position, (end - start) / (speed ?? 1)) ? [`a video (clip "${id}")`] : [])),
    ...(film.scene?.props ?? []).flatMap(({ assetId, svgSource, animation }) => (animation?.clips.some(({ startFrame, durationFrames }) => frame >= startFrame && frame < startFrame + durationFrames) ? [`the drawing "${assetId}"${svgSource ? ` (${svgSource})` : ""}, which moves right then`] : [])),
  ];
  if (there.length) lines.push(`On screen at that moment, not all of it at the spot: ${there.join("; ")}.`);
  if (moment.selected?.length) lines.push(`Selected on the timeline: ${moment.selected.join("; ")}.`);
  return lines.join("\n");
}

// One earlier message with its outcome, for an agent that does not remember it.
function recall(message: ChatMessage): string {
  const outcome = message.change ? `\n(${message.change.title} changed${message.change.undone ? ", and the owner undid it" : ""}.)` : "";
  const shown = message.offered ? `\n(You showed this script for the ${message.offered.part === "short" ? "Short" : "full film"}:\n${message.offered.script})` : "";
  return `OWNER: ${message.text}${shown}\nYOU: ${message.answer?.trim() || "(no answer)"}${outcome}${message.spoken ? `\n(${spokenOutcome(message.spoken)})` : ""}`;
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

// Names the titles laid over the picture, which somebody may mean by "the title" as well as the name of the film.
function titlesOver(film: Film): string[] {
  const titles = (film.overlayClips ?? []).flatMap((clip) => (clip.kind === "text" ? [`"${clip.payload.text}" at ${formatDurationSec(clip.position, "floor")}`] : []));
  return titles.length ? [`Besides its name "${film.title}", the film has titles over the picture: ${titles.join("; ")}.`] : [];
}

/** Which of the two scripts hold words. */
export interface HasWords {
  full: boolean;
  short: boolean;
}

/** The prompt for one message. `continued` is true when the agent's own session already holds the earlier ones. */
export function chatPrompt(film: Film, message: ChatMessage, earlier: ChatMessage[], continued: boolean, options: { paints?: boolean; replacedRules?: boolean; hasWords?: HasWords } = {}): string {
  const answered = earlier.filter((one) => one.state !== "waiting" && one.state !== "working");
  const references = message.pictures.filter((picture) => picture.kind === "reference").length;
  const last = answered[answered.length - 1];
  const rules = rulesTemplate(film.title, film.id, options.paints, film.production?.brand?.look === "cinematic-3d");
  const storyboardText = ownerStoryboardBriefText(film.id);
  const activeFormat = resolveStoryboardFormat(film.id, message.moment?.format, message.text);
  const sb = storyboardStop(film.id, activeFormat);
  const approvedText = approvedStoryboardBriefText(film.id, activeFormat);
  const sbRule =
    sb.required && sb.needs !== "ready"
      ? `STORYBOARD STEP REQUIRED\nBefore building design/design.json for the ${activeFormat === "reel" ? "tall Short" : "wide film"}, draw the storyboard first: call aideos_storyboard_brief (format: "${activeFormat}"), call aideos_write_storyboard_frame for each picture, then call aideos_finish_storyboard (format: "${activeFormat}") and stop so the owner can review and press "No changes, make the film".`
      : "";
  const ruleBlock = !continued
    ? [rules]
    : options.replacedRules
      ? [`These rules replace the earlier ones of this conversation.\n\n${rules}`]
      : [];
  return [
    ...ruleBlock,
    ...[pictureDirection(film.production?.brand)].filter(Boolean),
    ...(!continued && storyboardText ? [`THE OWNER'S STORYBOARD\n${storyboardText}`] : []),
    ...(approvedText ? [`APPROVED STORYBOARD (BINDING)\n${approvedText}`] : []),
    ...(sbRule ? [sbRule] : []),
    ...(!continued && answered.length ? [`THE CONVERSATION SO FAR\n${answered.slice(-HISTORY_KEPT).map(recall).join("\n\n")}`] : []),
    ...(continued && last?.change?.undone ? ["The owner undid your last change: the film and its files are as they were before it."] : []),
    ...(continued && last?.id.startsWith("m-put-") && !last.change?.undone ? [`The owner pressed the button: the script you showed is now in ${last.change?.scriptParts?.includes("short") ? "the Short" : "the full film's script"}.`] : []),
    ...(continued && last?.spoken ? [spokenOutcome(last.spoken)] : []),
    ...(message.moment ? [`WHERE THEY ARE\n${describeMoment(film, message.moment, undefined, options.hasWords)}`] : []),
    ...(message.comments ? [`THEIR COMMENTS ON THE FILM\n${message.comments.map((comment) => describeComment(film, comment)).join("\n\n")}`] : []),
    ...(message.pictures.length ? [`Pictures with this message, to see with aideos_get_pictures: ${[
      ...(message.comments ? ["the film as they saw it at each comment, with its pin"] : message.pictures.length > references ? [`the film as they see it${message.moment?.point ? ", with a ring around the spot" : ""}`] : []),
      ...(references ? [`${references} the owner added for the film (they are pictures for the film; never start or replace a storyboard from them unless the owner asks)`] : []),
    ].join(", and ")}.`] : []),
    ...titlesOver(film),
    `THE OWNER WRITES\n${message.text}`,
  ].join("\n\n");
}
