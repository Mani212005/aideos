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

const SAFE_POST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNSUPPORTED_LINK = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV"]);

async function verifiedVideo(film: string, item: Post) {
  const dir = filmFolder(film);
  const main = readFilm(film);
  if (!main) throw new Error("Film not found");
  const delivered = latestDeliveredMaster(film, main.title, item.format);
  const file = delivered?.path ?? path.join(dir, "renders", item.format + ".mp4");
  const receiptPath = file + ".render.json";
  const identity = fs.lstatSync(file, { throwIfNoEntry: false });
  const receiptStat = fs.lstatSync(receiptPath, { throwIfNoEntry: false });
  if (identity?.isFile() && receiptStat?.isFile()) {
    let receipt: string;
    let record: Record<string, unknown>;
    try {
      receipt = fs.readFileSync(receiptPath, "utf8");
      record = JSON.parse(receipt) as Record<string, unknown>;
    } catch {
      throw new Error("Export this film again before posting.");
    }
    const source = () => {
      try {
        return item.format === "reel" ? reelForRender(film) : readFilm(film);
      } catch {
        return null;
      }
    };
    const original = source();
    const gate = record.gate as { schema?: unknown; finished?: unknown; format?: unknown; videoNotChecked?: unknown } | undefined;
    if (original && record.filmId === film && record.profile === "final" &&
        gate?.schema === "aideos.export-gate/1" && gate.finished === true &&
        gate.format === item.format && !gate.videoNotChecked &&
        await matchesProductionRender([original], file, item.format)) {
      const check = () => {
        const latest = source();
        const stat = fs.lstatSync(file, { throwIfNoEntry: false });
        const latestReceiptStat = fs.lstatSync(receiptPath, { throwIfNoEntry: false });
        let latestReceipt: string | null = null;
        if (latestReceiptStat?.isFile()) {
          try {
            latestReceipt = fs.readFileSync(receiptPath, "utf8");
          } catch {
            latestReceipt = null;
          }
        }
        if (!latest || renderFilmHash(latest) !== record.filmHash || !stat?.isFile() ||
            stat.ino !== identity.ino || stat.dev !== identity.dev ||
            stat.size !== identity.size || stat.mtimeMs !== identity.mtimeMs ||
            latestReceipt !== receipt)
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
  if (!SAFE_POST_ID.test(item.id)) throw new Error("Invalid post id");
  const dir = filmFolder(film);
  const { file, hash, check } = await verifiedVideo(film, item);
  return withFilmLock(dir, () => {
    current(posts(film), version);
    check();
    const root = path.join(dir, "post-packages");
    const rootStat = fs.lstatSync(root, { throwIfNoEntry: false });
    if (!rootStat) fs.mkdirSync(root);
    else if (!rootStat.isDirectory()) throw new Error("Invalid package folder");
    const folder = path.join(root, item.id);
    if (path.dirname(folder) !== root) throw new Error("Invalid package folder");
    const temp = fs.mkdtempSync(path.join(root, ".prepare-"));
    try {
      const video = path.join(temp, "video.mp4");
      try {
        fs.linkSync(file, video);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code && UNSUPPORTED_LINK.has(code)) {
          throw new Error("Could not link the exported video without copying it. Keep the film folder and title library on the same local volume.", { cause: error });
        }
        throw error;
      }
      const cover = path.join(temp, "cover.png");
      execFileSyncBounded("ffmpeg", ["-v", "error", "-nostdin", "-ss", String(item.coverSeconds), "-i", video, "-frames:v", "1", cover]);
      if (!fs.lstatSync(cover, { throwIfNoEntry: false })?.isFile() || fs.statSync(cover).size === 0) {
        throw new Error("Choose a frame inside the film");
      }
      const postText = [item.title, item.description, item.tags.join(", ")].filter(Boolean).join("\n\n") + "\n";
      fs.writeFileSync(path.join(temp, "post.txt"), postText);
      const previous = temp + ".previous";
      const folderStat = fs.lstatSync(folder, { throwIfNoEntry: false });
      if (folderStat) {
        const owned = ["video.mp4", "cover.png", "post.txt"];
        if (!folderStat.isDirectory() || fs.readdirSync(folder, { withFileTypes: true })
          .some(entry => !entry.isFile() || !owned.includes(entry.name)))
          throw new Error("Move extra files out of the package before preparing it again.");
        fs.renameSync(folder, previous);
      }
      try {
        fs.renameSync(temp, folder);
      } catch (error) {
        if (fs.lstatSync(previous, { throwIfNoEntry: false })) fs.renameSync(previous, folder);
        throw error;
      }
      fs.rmSync(previous, { recursive: true, force: true });
      return { folder, hash };
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
}
