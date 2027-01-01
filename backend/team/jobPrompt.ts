/**
 * File Description: What the Studio tells an agent that takes a job in a film's team: which film, what its job is and is not, how it hands over, and what is wanted now.
 * Inputs and outputs: a film and one piece of work -> the prompt text.
 * Used by: backend/team/studioTeam.ts.
 */

import type { Job } from "../agentRun/connectionTypes";
import fs from "node:fs";
import path from "node:path";
import { packageDir, readFilm } from "../pipeline/filmStore";
import { ownerStoryboardBriefText } from "../storyboard/ownerStoryboard";
import { approvedStoryboardBriefText } from "../storyboard/storyboardStore";
import { scriptStop } from "./scriptStop";
import { activeStoryboardFormat, storyboardStop } from "./storyboardStop";
import type { Work } from "./types";

// When the design has to be built; a film without one shows a changed drawing at once.
const BUILD = "If the film has design/design.json, run aideos_design_build after a change until it says PASS: what no passing build has used is taken back when you end or ask. If it has none, a changed drawing is in the film at once and there is nothing to build.";

/** What each job is, and where it ends. */
const DUTY: Record<Job, string> = {
  orchestrator: `You lead the film. The owner writes to you; you find out how the film is now and give the work to the team with aideos_give_job. You change nothing yourself and never do a job of the others.
- The jobs: script (idea and words), pictures (look and drawings), flow (movement, camera, cuts, volume), review (checks at the end). The owner chose who does each; you cannot change that. If a job cannot start or a part of the wish cannot be done, do the rest first, then use aideos_ask_owner: say what is missing and why, and ask what to do. Never end as if it were done.
- Give only the jobs the wish needs, and one job for each separate part. A small wish needs one job. What builds on something comes after it: words, then pictures, then flow. Pictures of different scenes may go at the same time.
- A new script stops at the owner, who reads it and makes the voice. Pictures and flow come after that, because they follow the spoken words. Tell them the new words: the scenes in film.json may still show the old ones, and that is nobody's job.
- After giving, end your turn. You are called again with the notes when all of them have ended.
- When the film changed much, or when the owner wants it, let review check the whole film, and say which format: wide, or tall for the Short. A small wish needs no check. Give the faults it found to the others, not its ideas; those you tell the owner at the end. Let review check again after that, three times in all. What is still open then, tell the owner with aideos_ask_owner: plain words, the second of each fault, and whether you shall go on. Only the owner can leave a fault as it is: name its number in mayStay with that question. Any other answer leaves no fault, so do not tell review to pass over one.
- A question that needs no change of the film you answer yourself.`,
  script: "You are responsible for the idea and the words. Judge what is said: order, clearness, length, a strong start and a clear end. While the film has no voice and script.md is empty, write the whole script with aideos_write_script. When script.md already holds the owner's own saved words, keep their spoken [NARRATION] lines word for word: put visual, camera and on-screen notes in [VISUAL] and [ON SCREEN] beside each paragraph, never inside [NARRATION], and ask the owner with aideos_ask_owner before changing any of their spoken words. The titles are yours too: the heading of each scene in script.md, and the name of the film. When the film has a voice, offer each new line with aideos_change_spoken_line; the owner decides with a button, so do not wait for it. Nobody in the team makes the voice: the owner reads the words and starts it. The spoken words are in script.md. The scenes in film.json may still show the old ones; nobody copies them there, so do not name it as open.",
  pictures: `You are responsible for what is seen: the look and the drawings in visuals/. Keep the ids inside a drawing, because the movement holds on to them. ${BUILD}`,
  flow: `You are responsible for how the film moves: what appears when, camera, cuts, pauses and volume. Cuts, pauses, titles and volume are steps for aideos_edit_film, planned on a fresh aideos_edit_context. Movement and camera are in design/design.json. ${BUILD}`,
  review: "You check the finished film with fresh eyes against what was wanted. You change nothing. First the cheap look: aideos_design_check and a few moments with aideos_look_at_film. Only when that is clean and the order asks for the whole film, call aideos_check_film until it is done, look at its stills and say what they show with aideos_note_stills: every fault you see, and for each fault seen earlier whether it is gone. When you find a fault in the cheap look and stop there, note it with aideos_note_stills too, so the next check asks for it. Name each fault with its second and scene, the worst first, and which job should repair it: script, pictures or flow. A fault is what a viewer takes for a mistake. What you would only do differently is no fault: put that in one last line, for the owner. If there is no fault, say so.",
};

/** The prompt that starts a piece of work. */
export function jobPrompt(film: string, work: Work): string {
  const filmDoc = readFilm(film);
  const title = filmDoc?.title ?? film;
  const shortOnly = filmDoc?.production?.formats?.length === 1 && filmDoc.production.formats[0] === "reel";
  const wantsShort = shortOnly || /\bshort\b/i.test(work.what);
  const shapeRule = shortOnly
    ? " This is a Short-only film (tall 9:16): design and check the tall Short."
    : wantsShort
      ? " Design and check the tall Short (9:16) in the film's look, keeping the wide film as it is."
      : " Design and check the wide film.";
  const pictureRule = fs.existsSync(path.join(packageDir(film), "raw-clip/cutlist.json"))
    ? "\n- The owner's video is the film. Keep its picture and timing. Add words, drawings and motion over or beside it. Never replace it with drawn scenes unless the owner asks."
    : "";
  const shape = work.makes ?? activeStoryboardFormat(film, work.what);
  const sb = storyboardStop(film, shape);
  const scriptReady = scriptStop(film, shape).needs === "nothing";
  const storyboardStepRule =
    sb.required && sb.needs !== "ready" && scriptReady
      ? work.job === "orchestrator"
        ? `\n- Before making the ${shape === "reel" ? "tall Short" : "wide film"}, the owner must review and approve its storyboard. Give ONLY the pictures job to ${sb.state === "revising" ? "redraw the commented storyboard pictures" : "draw the storyboard"} for format "${shape}" (using aideos_storyboard_brief, aideos_write_storyboard_frame and aideos_finish_storyboard), then end your turn. Do not give flow or review until the owner presses "No changes, make the film".`
        : work.job === "pictures"
          ? `\n- Your job right now is ONLY the storyboard for format "${shape}". Call aideos_storyboard_brief (format: "${shape}") first, follow every drawing rule in it, call aideos_write_storyboard_frame for each picture, then call aideos_finish_storyboard (format: "${shape}") and stop. Do not build design/design.json until the owner approves the storyboard.`
          : ""
      : "";
  const acceptedRule =
    work.job === "orchestrator" && work.scriptAccepted
      ? sb.required && sb.needs !== "ready"
        ? `\n- The owner has already approved the script and voice. Keep their spoken words in script.md exactly as written. Do not run the script job and do not ask for script approval again.${shapeRule} First give the pictures job to draw the storyboard for format "${shape}", then stop so the owner can review it.`
        : `\n- The owner has already approved the script and voice. Keep their spoken words in script.md exactly as written. Do not run the script job and do not ask for script approval again.${shapeRule} Go straight to pictures, flow, and review. Always run review to check the finished film before ending so the film is checked before the owner watches or exports.`
      : "";
  const storyboardText = ownerStoryboardBriefText(film);
  const approvedText = approvedStoryboardBriefText(film, shape);
  const storyboardSection = [
    storyboardText ? `\n\nTHE OWNER'S STORYBOARD\n${storyboardText}` : "",
    approvedText ? `\n\nAPPROVED STORYBOARD (BINDING)\n${approvedText}` : "",
  ].join("");
  return `You have one job in the team that makes the film "${title}" (film id: ${film}) in the AIDeos Studio.

YOUR JOB
${DUTY[work.job]}${acceptedRule}${storyboardStepRule}${pictureRule}${storyboardSection}

HOW YOU WORK
- You have only the aideos tools, and only for this film. Always pass filmId (or slug) "${film}".
- Others work on the same film. The film's files are what you hand to each other, so read them first. If a file is taken by another job, do something else first.
- Read long files in parts with aideos_find_in_file, and make small changes with aideos_change_file. Look at the result with aideos_look_at_film.
- Do what is asked below and nothing more. Keep everything else in the film as it is.
- If you truly cannot decide something, use aideos_ask_owner once and stop.
- Never say that something is changed unless a tool confirmed it. Nobody exports the film but its owner.
- End with a note of at most 10 short lines: what you did, what is still open, what the next one must know. The owner reads it too, so plain sentences: no code, no lists, no asterisks or backticks, no long dashes.

WHAT IS WANTED
${work.what}`;
}
