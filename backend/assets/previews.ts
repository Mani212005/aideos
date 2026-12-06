/**
 * File Description: Makes the small pictures of an asset from its master: poster.jpg (one frame, long edge at most 1280), sheet.jpg (a contact sheet of up to 12 evenly spaced frames, or the one picture for an image) and proxy.mp4 (a 540p H.264 copy for scrubbing in the studio, video only). They are looked at by people and the tagging pass; the renderer never reads them.
 * Inputs and outputs: a master (master.mp4 or master.png) and its duration -> poster.jpg, sheet.jpg and (for a video) proxy.mp4 on disk.
 * Used by: backend/assets/store.ts.
 */

import { passthroughFrames, runFfmpeg } from "./ffmpeg";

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
