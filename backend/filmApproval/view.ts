/**
 * File Description: Says in plain words which films wait for the owner's approval of channel, approach and music, what can be changed in the card, and which music there is to listen to first.
 * Inputs and outputs: the approval records of the films, the owner's channels and the audio library -> WaitingApproval entries for the Studio.
 * Used by: backend/filmApproval/routes.ts.
 */

import fs from "node:fs";
import type { FilmDirection } from "../../src/dl/productionControls";
import { musicChoicesFor, type MusicChoice } from "../../src/styleRecipes";
import type { Film } from "../../src/dl/schema";
import { loadAudioLibrary } from "../audioLibrary/library";
import { listChannelProfiles, resolveChannelDefaults } from "../channels/store";
import { scoreDefaultSoundtrack } from "../defaultSoundtrack";
import { FILM_ID, readPackageFilm } from "../pipeline/filmStore";
import { listVideoPackages } from "../videoPackageLoader";
import { approvalApproachLabel, approvalDirection } from "./approach";
import { approvalPath, readFilmApproval, type FilmApproval } from "./record";
import type { ApprovalChannel, ApprovalTrack, WaitingApproval } from "./types";

const MUSIC_NAMES: Record<MusicChoice, string> = { "engine-score": "Music that AIDeos chooses", "custom-track": "Your own music", off: "No music" };
/** The parts of a film that have their own music, and what the owner calls them. */
const PARTS: Record<string, string> = { hook: "Start", explain: "Middle", payoff: "End" };

// The channels of the owner with the music choices allowed for the film's proposed approach.
function channelChoices(record: FilmApproval, direction: FilmDirection): ApprovalChannel[] {
  const music = musicChoicesFor(direction)
    .filter((id) => id !== "custom-track" || record.musicFile)
    .map((id) => ({ id, name: MUSIC_NAMES[id] }));
  return listChannelProfiles().map((profile) => ({
    id: profile.slug,
    name: profile.displayName,
    music,
  }));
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
function musicToHear(record: FilmApproval, direction: FilmDirection, film: Film | null): Pick<WaitingApproval["music"], "tracks" | "exact"> {
  if (record.music === "off") return { tracks: [], exact: true };
  if (record.music === "custom-track") return { tracks: [{ title: record.musicFile!, src: `/${record.musicFile!.split("/").map(encodeURIComponent).join("/")}` }], exact: true };
  const own = direction === "cinema" ? null : musicOfFilm(film);
  return { tracks: own ?? exampleMusic(), exact: own !== null };
}

// A film's proposal as the owner reads it; null when nothing waits.
function waitingApproval(slug: string): WaitingApproval | null {
  const record = readFilmApproval(slug);
  if (!record || record.approval) return null;
  const film = readPackageFilm(slug);
  const channelDefaults = resolveChannelDefaults(record.channel);
  const direction = approvalDirection(record, channelDefaults.direction);
  const channels = channelChoices(record, direction);
  return {
    film: slug,
    title: film?.title ?? slug.replace(/-/g, " "),
    ...(record.about ? { about: record.about } : {}),
    started: film !== null,
    revision: record.revision,
    choice: { channel: record.channel, music: record.music },
    channelName: channels.find(({ id }) => id === record.channel)?.name ?? record.channel,
    approach: { direction, label: approvalApproachLabel(direction), ...(record.reason ? { reason: record.reason } : {}) },
    music: { name: MUSIC_NAMES[record.music], ...musicToHear(record, direction, film) },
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
