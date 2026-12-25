/**
 * File Description: Keeps the YouTube numbers of a film in its own package (videos/<film>/youtube.json, never in git): links a film to its video, reads the record, and saves new readings.
 * Inputs and outputs: a film id and a YouTube address or new readings -> the stored YoutubeRecord; the videos folder -> every linked film.
 * Used by: backend/youtube/cli.ts, backend/youtube/routes.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { getExamplesDir, listVideoPackages, resolvePackageDir } from "../videoPackageLoader";
import { accountStatus } from "./account";
import { videoIdFrom, youtubeRecordSchema, type YoutubeRecord } from "./numbers";
import { NOT_CONNECTED, readNumbers, youtubeConnection, type YoutubeConnection } from "./reader";

// The file that holds a film's numbers; refuses a film that does not exist.
function recordFile(filmId: string): string {
  const folder = resolvePackageDir(filmId);
  if (!fs.existsSync(path.join(folder, "film.json"))) throw new Error(`there is no film "${filmId}"`);
  return path.join(folder, "youtube.json");
}

/** The stored record of a film, or null when it is not linked. A damaged file is an error, never an empty record. */
export function readRecord(filmId: string): YoutubeRecord | null {
  const file = recordFile(filmId);
  if (!fs.existsSync(file)) return null;
  return youtubeRecordSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
}

// Saves a record in one step, so an interrupted save leaves the earlier numbers whole.
function writeRecord(filmId: string, record: YoutubeRecord): void {
  const file = recordFile(filmId);
  if (path.dirname(path.dirname(file)) === getExamplesDir()) throw new Error(`"${filmId}" is a shipped example, not a film of yours`);
  const staged = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(staged, `${JSON.stringify(youtubeRecordSchema.parse(record), null, 2)}\n`);
  fs.renameSync(staged, file);
}

/** Links a film to its YouTube video. Linking the same video again keeps its numbers; another video is refused while numbers exist, so they are never mixed or lost. */
export function linkFilm(filmId: string, address: string, publishedOn: string): YoutubeRecord {
  const videoId = videoIdFrom(address);
  if (!videoId) throw new Error("this is not a YouTube video address or an 11 character video id");
  if (Number.isNaN(Date.parse(publishedOn))) throw new Error("the publish day must be a real date, as YYYY-MM-DD");
  const known = readRecord(filmId);
  if (known && known.videoId !== videoId && (known.readings.length > 0 || Object.keys(known.reach).length > 0)) {
    throw new Error(`"${filmId}" already has numbers for video ${known.videoId}; move its youtube.json away before linking another video`);
  }
  const record = youtubeRecordSchema.parse({ schema: "aideos.youtube/1", videoId, publishedOn, readings: known?.videoId === videoId ? known.readings : [], reach: known?.videoId === videoId ? known.reach : {} });
  writeRecord(filmId, record);
  return record;
}

/** Every linked film with its record. */
export function linkedFilms(): Map<string, YoutubeRecord> {
  const films = new Map<string, YoutubeRecord>();
  for (const filmId of listVideoPackages()) {
    if (!fs.existsSync(path.join(resolvePackageDir(filmId), "youtube.json"))) continue;
    const record = readRecord(filmId);
    if (record) films.set(filmId, record);
  }
  return films;
}

/** Reads new numbers for one film or every linked film and saves them; returns a note when click rate is not ready. */
export async function refreshNumbers(filmId?: string, connection: YoutubeConnection | null = youtubeConnection()): Promise<{ films: string[]; note?: string }> {
  if (!connection) throw new Error(accountStatus().ended ?? NOT_CONNECTED);
  let wanted = linkedFilms();
  if (filmId !== undefined) {
    const record = readRecord(filmId);
    if (!record) throw new Error(`"${filmId}" is not linked to a YouTube video`);
    wanted = new Map([[filmId, record]]);
  }
  if (wanted.size === 0) throw new Error("no film is linked to a YouTube video yet");
  const { records, note } = await readNumbers(connection, wanted);
  for (const [id, record] of records) writeRecord(id, record);
  return { films: [...records.keys()], note };
}
