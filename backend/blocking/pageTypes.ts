/**
 * File Description: The data the render page and its Node driver exchange: the poses to draw and the PNG data URLs that come back. Kept apart from the browser entry so Node code can import the types without pulling the page (and the DOM) into its type check.
 * Inputs and outputs: nothing at run time (types only).
 * Used by: backend/blocking/page.ts, backend/blocking/render.ts.
 */
import type { BlockingScene } from "./schema";

/** One camera pose to draw, with the key its PNG comes back under. */
export interface PageShot {
  key: string;
  position: [number, number, number];
  lookAt: [number, number, number];
  fov: number;
}

/** What the page is given: the validated scene and the poses to draw. */
export interface PageRequest { scene: BlockingScene; shots: PageShot[] }

/** One drawn pose: its key and the PNG as a data URL. */
export interface PageImage { key: string; dataUrl: string }
