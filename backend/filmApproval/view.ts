/**
 * File Description: Says in plain words which films wait for the owner's approval of channel, style and music, what can be chosen instead, and which music there is to listen to first.
 * Inputs and outputs: the approval records of the films, the owner's channels and the audio library -> WaitingApproval entries for the Studio.
 * Used by: backend/filmApproval/routes.ts.
 */

import fs from "node:fs";
import { STYLE_RECIPES, findStyleRecipe, musicChoicesFor, type MusicChoice } from "../../src/styleRecipes";
import type { Film } from "../../src/dl/schema";
import { loadAudioLibrary } from "../audioLibrary/library";
import { channelAllowedRecipes, listChannelProfiles, resolveChannelDefaults } from "../channels/store";
import { scoreDefaultSoundtrack } from "../defaultSoundtrack";
import { FILM_ID, readPackageFilm } from "../pipeline/filmStore";
import { listVideoPackages } from "../videoPackageLoader";
import { approvalPath, readFilmApproval, type FilmApproval } from "./record";
import type { ApprovalChannel, ApprovalTrack, WaitingApproval } from "./types";

const MUSIC_NAMES: Record<MusicChoice, string> = { "engine-score": "Music that AIDeos chooses", "custom-track": "Your own music", off: "No music" };
const USUAL_STYLE = { name: "The usual look of this channel", summary: "This channel has a look of its own." };
/** The parts of a film that have their own music, and what the owner calls them. */
const PARTS: Record<string, string> = { hook: "Start", explain: "Middle", payoff: "End" };

// The channels of the owner with every choice that would be accepted for them. Own music needs its file, so only a film that has one keeps that choice.
function channelChoices(record: FilmApproval): ApprovalChannel[] {
  return listChannelProfiles().map((profile) => {
    const allowed = channelAllowedRecipes(profile);
    const music = (direction: (typeof STYLE_RECIPES)[number]["direction"]) => musicChoicesFor(direction)
      .filter((id) => id !== "custom-track" || record.musicFile).map((id) => ({ id, name: MUSIC_NAMES[id] }));
    return {
      id: profile.slug, name: profile.displayName,
      styles: allowed.length
        ? allowed.map(({ id, name, summary, direction }) => ({ id, name, summary, music: music(direction) }))
        : [{ id: null, ...USUAL_STYLE, music: music(resolveChannelDefaults(profile.slug).direction ?? "canvas") }],
    };
  });
}

// The music of the film itself, when it has its scenes; null when nobody can know it yet.
function musicOfFilm(film: Film | null): ApprovalTrack[] | null {
  if (!film) return null;
  const items = loadAudioLibrary().items;
  try {
    const sections = film.soundtrack?.sections.length ? film.soundtrack.sections : scoreDefaultSoundtrack(film, "long").soundtrack?.sections ?? [];
    const tracks = sections.map(({ role, item }) => ({ title: items.find((one) => one.id === item)?.title ?? item, part: PARTS[role], item }));
    return tracks.length ? tracks : null;
  } catch {
    return null; // Too short for its chapters, or the music is not on this machine yet.
  }
}

// One piece for each part, as an example of what AIDeos chooses.
function exampleMusic(): ApprovalTrack[] {
  const free = loadAudioLibrary().items.filter((item) => item.kind === "music" && item.licence.attribution === null);
  return Object.entries(PARTS).flatMap(([role, part]) => {
    const item = free.find((one) => one.roles.some((has) => String(has) === role));
    return item ? [{ title: item.title, part, item: item.id }] : [];
  });
}

// What there is to listen to for the chosen music.
function musicToHear(record: FilmApproval, film: Film | null): Pick<WaitingApproval["music"], "tracks" | "exact"> {
  if (record.music === "off") return { tracks: [], exact: true };
  if (record.music === "custom-track") return { tracks: [{ title: record.musicFile!, src: `/${record.musicFile!.split("/").map(encodeURIComponent).join("/")}` }], exact: true };
  const own = record.recipe && findStyleRecipe(record.recipe)?.direction === "cinema" ? null : musicOfFilm(film);
  return { tracks: own ?? exampleMusic(), exact: own !== null };
}

/** A film's proposal as the owner reads it; null when nothing waits. */
export function waitingApproval(slug: string): WaitingApproval | null {
  const record = readFilmApproval(slug);
  if (!record || record.approval) return null;
  const film = readPackageFilm(slug), channels = channelChoices(record), recipe = record.recipe ? findStyleRecipe(record.recipe)! : null;
  return {
    film: slug,
    title: film?.title ?? slug.replace(/-/g, " "),
    started: film !== null,
    revision: record.revision,
    choice: { channel: record.channel, style: record.recipe, music: record.music },
    channelName: channels.find(({ id }) => id === record.channel)?.name ?? record.channel,
    style: recipe ? { name: recipe.name, summary: recipe.summary } : USUAL_STYLE,
    music: { name: MUSIC_NAMES[record.music], ...musicToHear(record, film) },
    channels,
  };
}

/** Every film that waits. One whose record cannot be read waits for a new proposal, not for the owner. */
export function waitingApprovals(): WaitingApproval[] {
  return listVideoPackages().filter((slug) => FILM_ID.test(slug) && fs.existsSync(approvalPath(slug))).flatMap((slug) => {
    try {
      return waitingApproval(slug) ?? [];
    } catch (error) {
      console.warn(`[approval] ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  });
}
