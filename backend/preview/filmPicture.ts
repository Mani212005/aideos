/**
 * File Description: One small still picture of a saved film, so a person knows a film by its look and not by its file name. It draws the frame through the preview engine, one picture at a time so a long list never crowds out the film on screen, and keeps the JPEG in the temp directory until the film or any file it is drawn from changes.
 * Inputs and outputs: a stored film with its revision -> JPEG bytes, or null when the film cannot be drawn here (no renderer, or something it does not support).
 * Used by: backend/preview/previewRoutes.ts, backend/preview/filmPicture.test.ts.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deliveryTimeline } from "../../src/dl/delivery";
import type { Film } from "../../src/dl/schema";
import { resolvePackageDir } from "../videoPackageLoader";
import type { CinemaPreviewEngine } from "./cinemaPreview";
import type { PreviewEngine } from "./previewEngine";

/** Twice the width of a card in the films list, for sharp screens. */
const PICTURE_WIDTH = 480;
const PICTURE_QUALITY = 80;
/** How far into the story the picture is taken: past the opening, before the end. */
const PICTURE_AT = 1 / 3;

/** What drawing a picture borrows. */
export interface PictureDeps {
  engine: () => PreviewEngine;
  cinema: () => CinemaPreviewEngine;
  /** Where the finished pictures are kept; default a private folder of this user in the temp directory. */
  cacheDir?: string;
  /** True when nobody waits for this picture any more, so it is not drawn. */
  abandoned?: () => boolean;
}

let queue: Promise<unknown> = Promise.resolve();

// Draws the frame through the engine that shows this film.
async function draw(film: Film, deps: PictureDeps): Promise<Buffer | null> {
  const cinema = deps.cinema();
  const engine = cinema.isCinemaFilm(film, "long") ? cinema : deps.engine();
  const session = await engine.openSession(film, "long");
  if (!session.supported) return null;
  const frame = Math.floor(deliveryTimeline(film, "long").storyFrames * PICTURE_AT);
  return (await engine.frame(session.session, frame, { encoding: "jpeg", width: PICTURE_WIDTH, quality: PICTURE_QUALITY })).bytes;
}

/** Folders of a package that no picture is drawn from. */
const NOT_DRAWN = new Set(["renders", "chat"]);

// What a package holds to draw from. A drawing or a clip can change while film.json does not, so the revision alone is not enough.
function packageStamp(dir: string): string {
  if (!fs.existsSync(dir)) return "";
  const stamp = (file: string): string => {
    const stat = fs.statSync(path.join(dir, file), { throwIfNoEntry: false });
    if (stat?.isDirectory()) return fs.readdirSync(path.join(dir, file)).sort().map((name) => stamp(path.join(file, name))).join("\n");
    return stat ? `${file} ${stat.size} ${stat.mtimeMs}` : "";
  };
  return fs.readdirSync(dir).filter((name) => !NOT_DRAWN.has(name)).sort().map(stamp).join("\n");
}

/** The picture of a stored film, drawn once for each state of the film and its files. */
export function filmPicture(film: Film, rev: string, deps: PictureDeps): Promise<Buffer | null> {
  const dir = deps.cacheDir ?? path.join(os.tmpdir(), "aideos-film-pictures");
  const turn = queue.then(async () => {
    const source = resolvePackageDir(film.id);
    const file = path.join(dir, `${createHash("sha256").update(`${source}\n${rev}\n${packageStamp(source)}`).digest("hex").slice(0, 32)}.jpg`);
    if (fs.existsSync(file)) return fs.readFileSync(file);
    if (deps.abandoned?.()) return null;
    const bytes = await draw(film, deps);
    if (!bytes) return null;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const partial = `${file}.${process.pid}`;
    fs.writeFileSync(partial, bytes);
    fs.renameSync(partial, file);
    return bytes;
  });
  queue = turn.catch(() => undefined);
  return turn;
}
