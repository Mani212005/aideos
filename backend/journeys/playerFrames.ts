/**
 * File Description: Captures frames from the Studio preview canvas at composition size and draws the same frame through the native export path (a cold `aideos-render` frame of the staged film), the oracle the preview must match. Nothing here uses Remotion.
 * Inputs and outputs: film id, composition and frames -> preview and export PNGs and SSIM comparisons.
 * Used by: the J3 preview/export parity journeys (j3_studio_edit), J8, J13 and scripts/smoke_studio.ts.
 */
import fs from "node:fs";
import path from "node:path";
import type { StudioPage } from "../testSupport/studioDriver";
import { readFilm } from "../pipeline/filmStore";
import { renderNativeFrame, ssim, stageNativePackage, type StagedNativePackage } from "./nativeFrames";
import type { NativeFormat } from "../renderIr/emit";

/** The composition names the journeys use. */
export type PreviewComposition = "Long" | "Reel";

/** The native format of a composition. */
export function formatOf(composition: PreviewComposition): NativeFormat {
  return composition === "Long" ? "long" : "reel";
}

/** The preview/export parity bar of the native reports, over the whole frame. */
export const PREVIEW_SSIM_MIN = 0.995;

/** The SSIM of a preview frame and its export frame over the whole picture. */
export function previewSsim(preview: string, exported: string): number {
  return ssim(preview, exported, "null");
}

/** Draws frames of a film through the native export path, staging its package once per format. */
export function openNativeExport(slug: string, workDir: string) {
  const film = readFilm(slug);
  if (!film) throw new Error(`no film ${slug} to export`);
  const staged = new Map<NativeFormat, StagedNativePackage>();
  return {
    /** Draws one frame of a composition to a PNG in its own `aideos-render` process (a cold frame, nothing carried over). */
    still: (composition: PreviewComposition, frame: number, output: string) => {
      const format = formatOf(composition);
      let pkg = staged.get(format);
      if (!pkg) staged.set(format, (pkg = stageNativePackage(film, format, path.join(workDir, `native-export-${format}`), { pictureOnly: true })));
      renderNativeFrame(pkg, format, frame, output);
    },
  };
}

/** Waits until the Studio's preview canvas holds the exact frame `frame`, then writes its composition-size pixels to `output`. */
export async function captureStudioCanvas(page: StudioPage, frame: number, output: string): Promise<void> {
  await page.waitFor(`document.querySelector('[data-film-preview] canvas')?.getAttribute('data-stage-frame') === '${frame}'`, `the preview to draw the exact frame ${frame}`, 120000);
  const url = await page.eval<string>(`document.querySelector('[data-film-preview] canvas').toDataURL('image/png')`);
  fs.writeFileSync(output, Buffer.from(url.replace(/^data:image\/png;base64,/, ""), "base64"));
}
