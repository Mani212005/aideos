/**
 * File Description: Prepares a hand-off folder from a verified final export without copying video bytes.
 * Inputs and outputs: Film and post revision -> video, PNG and plain text.
 * Used by: Studio posting routes.
 */
import fs from "node:fs";
import path from "node:path";
import { latestDeliveredMaster } from "../deliveredMaster";
import { renderFilmHash } from "../renderFilmHash";
import { readFilm, withFilmLock } from "../pipeline/filmStore";
import { execFileSyncBounded } from "../proc";
import { reelForRender } from "../reelCut/store";
import { matchesProductionRender } from "../renderJob";
import { current, filmFolder, posts, type Post, type Version } from "./store";

async function verifiedVideo(film: string, item: Post) {
  const dir = filmFolder(film);
  const main = readFilm(film);
  if (!main) throw new Error("Film not found");
  const delivered = latestDeliveredMaster(film, main.title, item.format);
  const file = delivered?.path ?? path.join(dir, "renders", item.format + ".mp4");
  const identity = fs.lstatSync(file, { throwIfNoEntry: false });
  if (identity?.isFile() && fs.existsSync(file + ".render.json")) {
    const receipt = fs.readFileSync(file + ".render.json", "utf8");
    const record = JSON.parse(receipt);
    const source = () => item.format === "reel" ? reelForRender(film) : readFilm(film);
    const original = source();
    if (original && record.filmId === film && record.profile === "final" &&
        record.gate?.schema === "aideos.export-gate/1" && record.gate.finished === true &&
        record.gate.format === item.format && !record.gate.videoNotChecked &&
        await matchesProductionRender([original], file, item.format)) {
      const check = () => {
        const latest = source();
        const stat = fs.lstatSync(file);
        if (!latest || renderFilmHash(latest) !== record.filmHash || stat.ino !== identity.ino ||
            stat.dev !== identity.dev || stat.mtimeMs !== identity.mtimeMs ||
            fs.readFileSync(file + ".render.json", "utf8") !== receipt)
          throw new Error("Export changed. Check the film again.");
      };
      check();
      return { file, hash: String(record.outputHash), check };
    }
  }
  throw new Error("Export this film again before posting.");
}

export async function prepare(film: string, version: Version) {
  const item = current(posts(film), version);
  const dir = filmFolder(film);
  const { file, hash, check } = await verifiedVideo(film, item);
  return withFilmLock(dir, () => {
    current(posts(film), version);
    check();
    const root = path.join(dir, "post-packages");
    if (!fs.existsSync(root)) fs.mkdirSync(root);
    if (!fs.lstatSync(root).isDirectory()) throw new Error("Invalid package folder");
    const folder = path.join(root, item.id);
    const temp = fs.mkdtempSync(path.join(root, ".prepare-"));
    try {
      const video = path.join(temp, "video.mp4");
      fs.linkSync(file, video);
      const cover = path.join(temp, "cover.png");
      execFileSyncBounded("ffmpeg", ["-v", "error", "-nostdin", "-ss", String(item.coverSeconds), "-i", video, "-frames:v", "1", cover]);
      if (!fs.existsSync(cover)) throw new Error("Choose a frame inside the film");
      fs.writeFileSync(path.join(temp, "post.txt"), [item.title, item.description, item.tags.join(", ")].join("\n\n"));
      const previous = temp + ".previous";
      if (fs.existsSync(folder)) {
        const owned = ["video.mp4", "cover.png", "post.txt"];
        if (!fs.lstatSync(folder).isDirectory() || fs.readdirSync(folder, { withFileTypes: true })
          .some(entry => !entry.isFile() || !owned.includes(entry.name)))
          throw new Error("Move extra files out of the package before preparing it again.");
        fs.renameSync(folder, previous);
      }
      try {
        fs.renameSync(temp, folder);
      } catch (error) {
        if (fs.existsSync(previous)) fs.renameSync(previous, folder);
        throw error;
      }
      fs.rmSync(previous, { recursive: true, force: true });
      return { folder, hash };
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
}
