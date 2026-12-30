/**
 * File Description: Small still pictures of a saved film: one of the whole film, so a person knows it by its look and not by its file name, and one of each scene as it really looks. It draws the frame through the preview engine, one picture at a time so a long list never crowds out the film on screen, and keeps the JPEG in the temp directory until the film or any file it is drawn from changes.
 * Inputs and outputs: a stored film with its revision and an optional scene -> JPEG bytes, or null when it cannot be drawn here (no renderer, something the renderer does not support, or no such scene).
 * Used by: backend/preview/previewRoutes.ts, backend/preview/filmPicture.test.ts.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildTimeline } from "../../src/dl/camera";
import { deliveryTimeline } from "../../src/dl/delivery";
import type { Film } from "../../src/dl/schema";
import { resolvePackageDir } from "../videoPackageLoader";
import { readExternalEmitInputs } from "../nativeRenderer";
import type { CinemaPreviewEngine } from "./cinemaPreview";
import type { PreviewEngine } from "./previewEngine";
import { sha256Hex } from "../sha256";

/** Twice the width it is shown at, for sharp screens. */
const PICTURE_WIDTH = 480;
const PICTURE_QUALITY = 80;
/** How far into the story the picture of a film is taken: past the opening, before the end. */
const FILM_AT = 1 / 3;
/** How far into a scene its picture is taken: what enters has entered, nothing has left. */
const SCENE_AT = 0.7;

/** What drawing a picture borrows. */
export interface PictureDeps {
  engine: () => PreviewEngine;
  cinema: () => CinemaPreviewEngine;
  /** True when nobody waits for this picture any more, so it is not drawn. */
  abandoned?: () => boolean;
}

let queue: Promise<unknown> = Promise.resolve();

// The frame a picture shows, or null when the film has no such scene.
function frameOf(film: Film, scene: string | undefined): number | null {
  if (scene === undefined) return Math.floor(deliveryTimeline(film, "long").storyFrames * FILM_AT);
  const timed = buildTimeline(film, film.voiceover?.durationSec).find(({ shot }) => shot.id === scene);
  return timed ? Math.floor(timed.from + (timed.to - 1 - timed.from) * SCENE_AT) : null;
}

const digest = (text: string) => sha256Hex(text).slice(0, 32);

/** Folders of a package that no picture is drawn from. */
const NOT_DRAWN = new Set(["renders", "chat", "versions"]);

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

/** The picture of a stored film or of one of its scenes, drawn once for each state of the film and its files. */
export function filmPicture(film: Film, rev: string, scene: string | undefined, deps: PictureDeps): Promise<Buffer | null> {
  const turn = queue.then(async () => {
    const frame = frameOf(film, scene);
    if (frame === null) return null;
    const source = resolvePackageDir(film.id);
    const ofFilm = path.join(os.tmpdir(), "aideos-film-pictures", digest(source));
    const version = digest(`${rev}\n${packageStamp(source)}\n${JSON.stringify(readExternalEmitInputs(film))}`);
    const file = path.join(ofFilm, version, `${frame}.jpg`);
    if (fs.existsSync(file)) return fs.readFileSync(file);
    if (deps.abandoned?.()) return null;

    const cinema = deps.cinema();
    const engine = cinema.isCinemaFilm(film, "long") ? cinema : deps.engine();
    const session = await engine.openSession(film, "long");
    if (!session.supported) return null;
    const { bytes } = await engine.frame(session.session, frame, { encoding: "jpeg", width: PICTURE_WIDTH, quality: PICTURE_QUALITY });

    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // The pictures of older versions are of no use to anyone.
    for (const old of fs.readdirSync(ofFilm)) if (old !== version) fs.rmSync(path.join(ofFilm, old), { recursive: true, force: true });
    const partial = `${file}.${process.pid}`;
    fs.writeFileSync(partial, bytes);
    fs.renameSync(partial, file);
    return bytes;
  });
  queue = turn.catch(() => undefined);
  return turn;
}
