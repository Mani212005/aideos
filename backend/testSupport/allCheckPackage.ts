/**
 * File Description: Throwaway film packages for the all-check tests: a two-node film.json with one shot and a voiceover stub, and its cleanup.
 * Inputs and outputs: a film slug -> a package folder in the test videos folder, or its removal.
 * Used by: backend/allCheck/allCheck.test.ts, backend/allCheck/sameAgent.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { getVideosDir } from "../videoPackageLoader";

/** Makes a throwaway video package (film.json plus a voiceover) in the test videos folder and returns its folder. */
export function makePackage(slug: string, opts: { voiceover?: boolean } = {}): string {
  const dir = path.join(getVideosDir(), slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "film.json"), JSON.stringify({
    id: slug,
    title: slug,
    fps: 30,
    chapters: ["Chapter"],
    canvas: {
      nodes: [
        { id: "a", label: "A", x: 0, y: 0 },
        { id: "b", label: "B", x: 200, y: 0 },
      ],
      edges: [{ from: "a", to: "b" }],
    },
    shots: [{ id: "a", dur: 10, stage: "none", look: "a", move: "cut" }],
    voiceover: { src: `videos/${slug}/voiceover.wav` },
  }));
  if (opts.voiceover !== false) fs.writeFileSync(path.join(dir, "voiceover.wav"), "RIFF");
  return dir;
}

/** Removes a throwaway package. */
export function dropPackage(slug: string): void {
  fs.rmSync(path.join(getVideosDir(), slug), { recursive: true, force: true });
}
