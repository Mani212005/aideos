/**
 * File Description: Opens the editor's native film preview (editor/journeys/player.html, the same FilmPreviewCanvas the Studio shows) at composition size through the editor dev server in headless Chrome, seeks it like a user, and captures the exact frame it drew (the canvas's own composition-size pixels); and draws the same frame through the native export path (a cold `aideos-render` frame of the staged film), the oracle the preview must match. Nothing here uses Remotion.
 * Inputs and outputs: film id, composition and frames -> preview and export PNGs, the visible preview status and the page's errors.
 * Used by: the J3 preview/export parity journeys (j3_j5_stage, j3_j4_dots, j3_studio_edit), J8, J13 and scripts/smoke_studio.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { getVideosDir } from "../videoPackageLoader";
import { findChromeBinary } from "../scene/renderStill";
import { startEditor, StudioPage } from "../testSupport/studioDriver";
import { readFilm } from "../pipeline/filmStore";
import { renderNativeFrame, ssim, stageNativePackage, type StagedNativePackage } from "./nativeFrames";
import type { NativeFormat } from "../renderIr/emit";

/** The composition names the journeys use. */
export type PreviewComposition = "Long" | "Reel";

/** The native format of a composition. */
export function formatOf(composition: PreviewComposition): NativeFormat {
  return composition === "Long" ? "long" : "reel";
}

/** The preview/export parity bar of the native reports (docs/NATIVE_RENDERER.md), over the whole frame. */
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

// Opens a composition-size native preview with real seek controls and waits for the exact frame it drew.
export async function openPlayer(slug: string, composition: PreviewComposition, options: { browserExecutable?: string; initialFrame?: number } = {}) {
  const chrome = options.browserExecutable ?? findChromeBinary();
  if (!chrome) throw new Error("no Chrome binary to open the preview in");
  const server = await startEditor(getVideosDir());
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    const opened = page;
    const [width, height] = composition === "Long" ? [1920, 1080] : [1080, 1920];
    await opened.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await opened.goto(`${server.url}journeys/player.html?film=${encodeURIComponent(slug)}&format=${composition}&frame=${options.initialFrame ?? 0}`);
    const waitFor = (expression: string, what: string) => opened.waitFor(expression, `${slug}: ${what}`, 120000);
    await waitFor(`document.getElementById("seek")`, "seek control");
    // The exact frame `f` is on the canvas once it carries that number and no preview status (opening, refusal) shows.
    const drawn = (f: number) => `document.querySelector("canvas[data-stage-frame]")?.getAttribute("data-stage-frame") === "${f}" && !document.querySelector('[role="status"]')`;
    return {
      errors: opened.errors,
      // Reads the visible preview status; this is the same status the studio user sees.
      status: () => opened.eval<string>(`document.querySelector('[role="status"]')?.textContent ?? ""`),
      // Seeks with the page's own button and captures the canvas once it holds that exact frame.
      snapshot: async (frame: number, output: string, seek = true) => {
        if (seek) await opened.eval(`(() => { document.getElementById("frame").value = "${frame}"; document.getElementById("seek").click(); })()`);
        await waitFor(drawn(frame), `drawn absolute frame ${frame}`);
        const url = await opened.eval<string>(`document.querySelector("canvas[data-stage-frame]").toDataURL("image/png")`);
        fs.writeFileSync(output, Buffer.from(url.replace(/^data:image\/png;base64,/, ""), "base64"));
      },
      // Hides one named stage object and waits for its replacement frame to draw in the same preview.
      setVisibility: async (frame: number, visibility: { character?: string; prop?: string }) => {
        await opened.eval(`(() => { document.querySelector("canvas[data-stage-frame]")?.removeAttribute("data-stage-frame"); window.dispatchEvent(new CustomEvent("aideos-test-stage-visibility", { detail: ${JSON.stringify(visibility)} })); })()`);
        await waitFor(drawn(frame), `redrawn frame ${frame} with test visibility override`);
      },
      // Releases only this journey's browser, server and temporary browser profile.
      close: async () => {
        await opened.close();
        server.stop();
      },
    };
  } catch (error) {
    await page?.close();
    server.stop();
    throw error;
  }
}
