/**
 * File Description: Says where in a film something is, the way its owner would: scenes by number, clips by what they show or say.
 * Inputs and outputs: a film with a frame or selected clips -> a scene number, or short descriptions an agent can match to the film.
 * Used by: editor/src/App.tsx, editor/src/state/useUndo.ts, editor/src/state/useLayeredTimeline.ts.
 */

import { buildTimeline } from "../../../../src/dl/camera";
import type { Clip } from "../../../../src/dl/layeredSchema";
import type { Film } from "../../../../src/dl/schema";
import type { ChatMessage } from "../../../../backend/studioChat/types";

/** The longest name of a change, in letters. */
const NAME_LENGTH = 60;

/** What a message asked for, short enough to name its change. */
export function messageName({ text, words, comments }: Pick<ChatMessage, "text" | "words" | "comments">): string {
  const asked = (words ?? (comments?.length === 1 ? comments[0].text : comments ? `${comments.length} comments` : text)).replace(/\s+/g, " ").trim();
  return asked.length > NAME_LENGTH ? `${asked.slice(0, NAME_LENGTH).trimEnd()}...` : asked;
}

/** The number of the scene a frame is in, counted from 1; null before the film has a timeline or after its last scene. */
export function sceneAt(film: Film, frame: number): number | null {
  try {
    const index = buildTimeline(film, film.voiceover?.durationSec).findIndex((shot) => frame >= shot.from && frame < shot.to);
    return index < 0 ? null : index + 1;
  } catch {
    return null;
  }
}

/** The frame a scene starts at; null when the film has no such scene or no timeline yet. */
export function sceneStart(film: Film, shotId: string): number | null {
  try {
    return buildTimeline(film, film.voiceover?.durationSec).find(({ shot }) => shot.id === shotId)?.from ?? null;
  } catch {
    return null;
  }
}

/** What the selected clips are, in words. */
export function describeSelection(film: Film, clips: Clip[], ids: string[]): string[] {
  return ids.flatMap((id) => {
    const clip = clips.find((one) => one.id === id);
    if (!clip) return [];
    const from = `at ${clip.position.toFixed(1)} s`;
    switch (clip.kind) {
      case "animation": {
        const shotId = clip.payload.shotId;
        return [`scene ${film.shots.findIndex((shot) => shot.id === shotId) + 1}`];
      }
      case "subtitle":
        return [`the words "${clip.payload.text}" ${from}`];
      case "text":
        return [`the text "${clip.payload.text}" ${from}`];
      default:
        return [`the ${clip.kind === "audio" ? "sound" : clip.kind} "${clip.payload.src.split("/").pop()}" ${from}`];
    }
  });
}

/** What a clip is, as the owner sees it on the timeline: a scene by its number, anything else by its kind and time. */
export function clipName(film: Film, clip: Clip | undefined): string {
  if (!clip) return "a clip";
  if (clip.kind === "animation") {
    const shotId = clip.payload.shotId;
    return `scene ${film.shots.findIndex((shot) => shot.id === shotId) + 1}`;
  }
  const names = { video: "clip", image: "picture", text: "title", subtitle: "caption", voiceover: "voice", music: "music", sfx: "sound", external: "sound" } as const;
  return `the ${names[clip.kind === "audio" ? clip.payload.channel : clip.kind]} at ${clock(clip.position)}`;
}

/** Formats seconds as m:ss. */
export function clock(sec: number): string {
  const whole = Math.max(0, Math.floor(sec));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
