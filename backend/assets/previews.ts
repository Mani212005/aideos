/**
 * File Description: Makes the small pictures of an asset from its master: poster.jpg (one frame, long edge at most 1280), sheet.jpg (a contact sheet of up to 12 evenly spaced frames, or the one picture for an image), proxy.mp4 (a 540p H.264 copy for scrubbing in the studio, video only) and tagsheet.jpg (the preview sheet the tagging pass may send: up to 12 small stills chosen per segment, in reading order, never any sound; for an image, the one picture fitted inside the sheet limits on both sides). They are looked at by people and the tagging pass; the renderer never reads them.
 * Inputs and outputs: a master (master.mp4 or master.png) and its duration -> poster.jpg, sheet.jpg and (for a video) proxy.mp4 on disk; a master, its frame times and segments -> tagsheet.jpg and which segment each tile shows; an image master -> its tagsheet.jpg.
 * Used by: backend/assets/store.ts, backend/assets/tagging.ts.
 */

import fs from "node:fs";
import { frameAt } from "./cuts";
import { passthroughFrames, runFfmpeg } from "./ffmpeg";
import { AssetRefusal } from "./limits";

/** The longest edge of a poster, in pixels. */
export const POSTER_EDGE = 1280;
/** The short side of a proxy, in pixels. */
export const PROXY_SHORT_SIDE = 540;
/** The contact sheet's grid: 4 columns by 3 rows of 320 pixel wide frames. */
const SHEET_COLUMNS = 4;
const SHEET_ROWS = 3;
const SHEET_FRAME_WIDTH = 320;

/** The scale filter that fits a picture inside `edge` on its long side without enlarging it and with even sides. */
function fitLongEdge(edge: number): string {
  return `scale='if(gt(iw,ih),min(iw,${edge}),-2)':'if(gt(iw,ih),-2,min(ih,${edge}))':flags=lanczos`;
}

/** Writes poster.jpg: the frame a tenth of the way in for a video (the first frame for an image or a very short clip). */
export async function buildPoster(master: string, out: string, durationSec: number, isVideo: boolean): Promise<void> {
  const at = isVideo ? Math.max(0, Math.min(durationSec * 0.1, durationSec - 0.05)) : 0;
  const args = (seek: number) => ["-ss", seek.toFixed(3), "-i", master, "-frames:v", "1", "-vf", `${fitLongEdge(POSTER_EDGE)},format=yuvj420p`, "-q:v", "3", "-update", "1", out];
  try {
    await runFfmpeg(args(at), "undecodable", "ffmpeg could not make the poster");
  } catch (error) {
    if (at === 0) throw error;
    await runFfmpeg(args(0), "undecodable", "ffmpeg could not make the poster");
  }
}

/** Writes sheet.jpg: up to 12 frames spread evenly over a video in a 4 x 3 grid, or one scaled picture for an image. */
export async function buildContactSheet(master: string, out: string, durationSec: number, isVideo: boolean): Promise<void> {
  if (!isVideo) {
    await runFfmpeg(["-i", master, "-frames:v", "1", "-vf", `scale=${SHEET_FRAME_WIDTH * 2}:-2:flags=lanczos,format=yuvj420p`, "-q:v", "3", "-update", "1", out], "undecodable", "ffmpeg could not make the contact sheet");
    return;
  }
  const rate = (SHEET_COLUMNS * SHEET_ROWS) / Math.max(durationSec, 0.05);
  const filter = `fps=${rate.toFixed(6)},scale=${SHEET_FRAME_WIDTH}:-2:flags=lanczos,tile=${SHEET_COLUMNS}x${SHEET_ROWS}:padding=4:margin=4:color=0x101010,format=yuvj420p`;
  await runFfmpeg(["-i", master, "-frames:v", "1", "-vf", filter, "-q:v", "3", "-update", "1", out], "undecodable", "ffmpeg could not make the contact sheet");
}

/** Writes proxy.mp4: the master with its short side at most 540 pixels (never enlarged), H.264 with a keyframe every 12 frames so scrubbing is quick, video only. */
export async function buildProxy(master: string, out: string): Promise<void> {
  const filter = `scale='if(gt(iw,ih),-2,min(iw,${PROXY_SHORT_SIDE}))':'if(gt(iw,ih),min(ih,${PROXY_SHORT_SIDE}),-2)':flags=lanczos,format=yuv420p`;
  await runFfmpeg(
    ["-i", master, "-an", "-vf", filter, ...passthroughFrames(), "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-g", "12", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out],
    "undecodable",
    "ffmpeg could not make the proxy",
  );
}

/** The most tiles a preview sheet holds, its tile's long edge, and the hard limits a sheet must meet before it may be sent. */
export const TAG_SHEET = { maxTiles: 12, columns: 4, tileEdge: 240, maxBytes: 400 * 1024, maxEdge: 1200 } as const;

/** One tile of a preview sheet: the frame it shows, its time and the segment it belongs to. */
export interface TagTile {
  frame: number;
  seconds: number;
  segment: number;
}

/**
 * Chooses the stills of a preview sheet, deterministically: with 12 segments or fewer every segment gets at least one tile and the
 * rest go to the longest segments; with more, 12 evenly spaced stills each name the segment they fall in. Frames are never repeated.
 */
export function chooseTagTiles(segments: ReadonlyArray<{ in: number; out: number }>, frameTimes: readonly number[], maxTiles: number = TAG_SHEET.maxTiles): TagTile[] {
  if (segments.length === 0 || frameTimes.length === 0) return [];
  const duration = segments[segments.length - 1].out;
  const segmentOf = (seconds: number) => Math.max(0, segments.findIndex((s, i) => seconds < s.out || i === segments.length - 1));
  const times: number[] = [];
  if (segments.length > maxTiles) {
    for (let k = 0; k < maxTiles; k += 1) times.push(((k + 0.5) * duration) / maxTiles);
  } else {
    const counts = segments.map(() => 1);
    for (let left = maxTiles - segments.length; left > 0; left -= 1) {
      let best = 0;
      for (let i = 1; i < segments.length; i += 1) {
        if ((segments[i].out - segments[i].in) / (counts[i] + 1) > (segments[best].out - segments[best].in) / (counts[best] + 1)) best = i;
      }
      counts[best] += 1;
    }
    segments.forEach((segment, i) => {
      for (let k = 0; k < counts[i]; k += 1) times.push(segment.in + ((k + 0.5) * (segment.out - segment.in)) / counts[i]);
    });
  }
  const seen = new Set<number>();
  const tiles: TagTile[] = [];
  for (const seconds of times) {
    const frame = frameAt(frameTimes, seconds);
    if (seen.has(frame)) continue;
    seen.add(frame);
    tiles.push({ frame, seconds: Math.round(frameTimes[frame] * 1000) / 1000, segment: segmentOf(frameTimes[frame]) });
  }
  return tiles.sort((a, b) => a.frame - b.frame);
}

/** The facts of a written preview sheet that decide whether it may be sent. */
export interface TagSheetFacts {
  bytes: number;
  width: number;
  height: number;
  tiles: number;
}

/** Reads the pixel size of a baseline or progressive JPEG from its frame header, or null when the bytes are not a JPEG. */
export function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    const length = bytes.readUInt16BE(at + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + length;
  }
  return null;
}

/** Refuses a sheet that is not a small JPEG: over the byte or edge limit, or not a JPEG at all. Returns its facts. */
export function checkTagSheet(bytes: Buffer, tiles: number): TagSheetFacts {
  const size = jpegSize(bytes);
  if (!size) throw new AssetRefusal("master-invalid", "the preview sheet is not a JPEG picture, so it is not sent");
  if (bytes.length > TAG_SHEET.maxBytes) throw new AssetRefusal("master-invalid", `the preview sheet is ${Math.round(bytes.length / 1024)} KB, over the ${TAG_SHEET.maxBytes / 1024} KB limit, so it is not sent`);
  if (size.width > TAG_SHEET.maxEdge || size.height > TAG_SHEET.maxEdge) throw new AssetRefusal("master-invalid", `the preview sheet is ${size.width} x ${size.height}, over the ${TAG_SHEET.maxEdge} pixel limit, so it is not sent`);
  return { bytes: bytes.length, width: size.width, height: size.height, tiles };
}

/** Writes tagsheet.jpg from the chosen tiles of a video master (a grid of at most 4 columns, in reading order) and checks it is small. */
export async function buildTagSheet(master: string, out: string, tiles: readonly TagTile[]): Promise<TagSheetFacts> {
  if (tiles.length === 0) throw new AssetRefusal("master-invalid", "a preview sheet needs at least one frame");
  const columns = Math.min(TAG_SHEET.columns, tiles.length);
  const rows = Math.ceil(tiles.length / columns);
  const select = tiles.map((tile) => `eq(n,${tile.frame})`).join("+");
  const edge = TAG_SHEET.tileEdge;
  const filter = `select='${select}',scale='if(gt(iw,ih),${edge},-2)':'if(gt(iw,ih),-2,${edge})':flags=lanczos,tile=${columns}x${rows}:padding=4:margin=4:color=0x101010,format=yuvj420p`;
  await runFfmpeg(["-i", master, "-an", "-vf", filter, ...passthroughFrames(), "-frames:v", "1", "-q:v", "5", "-update", "1", out], "undecodable", "ffmpeg could not make the preview sheet");
  return checkTagSheet(fs.readFileSync(out), tiles.length);
}

/** Writes tagsheet.jpg for an image master: the one picture fitted inside the sheet's edge limit on both sides (never enlarged), made half as large when a very detailed picture is over the byte limit, and checks it is small. */
export async function buildImageTagSheet(master: string, out: string): Promise<TagSheetFacts> {
  for (const edge of [TAG_SHEET.maxEdge, TAG_SHEET.maxEdge / 2]) {
    await runFfmpeg(["-i", master, "-frames:v", "1", "-vf", `${fitLongEdge(edge)},format=yuvj420p`, "-q:v", "5", "-update", "1", out], "undecodable", "ffmpeg could not make the preview sheet");
    if (fs.statSync(out).size <= TAG_SHEET.maxBytes) break;
  }
  return checkTagSheet(fs.readFileSync(out), 1);
}
