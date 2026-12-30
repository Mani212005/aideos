/**
 * File Description: Runs the export gate, the only way a film is called finished: on a canvas film before its export draws a frame, on a rendered Cinema video, on a Cinema draft, or on whatever a slug or an mp4 names.
 * Inputs and outputs: a film, render, draft or target -> GateReports, or a thrown ExportGateError for an export that is not finished.
 * Used by: backend/renderJob.ts, backend/pipeline/render.ts, backend/pipeline/run.ts, backend/allCheck/round.ts, backend/exportGate/cli.ts, scripts/farm.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { parseFilm, type Film } from "../../src/dl/schema";
import type { DeliveryFormat } from "../../src/dl/delivery";
import type { ProductionControls } from "../../src/dl/productionControls";
import type { ResolvedCinemaTimeline } from "../cinema/cues";
import { probeVideo } from "../media/probe";
import type { TimedWord } from "../pcm";
import { discoverCinemaEvidencePath } from "../review/cinemaEvidence";
import { sha256FileStreamed } from "../sha256";
import { renderFilmHash } from "../renderFilmHash";
import { FILM_ID, readPackageFilm, readFilm } from "../pipeline/filmStore";
import { savedProductionControls } from "../pipeline/runState";
import { cinemaInputs, reelForRender } from "../reelCut/store";
import { resolvePackageDir } from "../videoPackageLoader";
import { cinemaDraftFacts, cinemaFacts, filmFacts, type CinemaRender } from "./facts";
import { evaluateExportGate, ExportGateError, type GateReport } from "./gate";
import type { StemFiles } from "./sound";

export { ExportGateError, formatGateReport, gateProblems, type GateCheck, type GateReport } from "./gate";

/** Name of the report a Cinema render keeps beside its video. */
export const GATE_REPORT_FILE = "export-gate.json";

// Holds a canvas film to the gate.
export async function gateFilm(film: Film, format: DeliveryFormat, options: { words?: string; onProgress?: (message: string) => void } = {}): Promise<GateReport> {
  return evaluateExportGate(await filmFacts(film, format, options));
}

// Stops the export of a canvas film that is not finished.
export async function assertFilmFinished(film: Film, format: DeliveryFormat, onProgress?: (message: string) => void): Promise<GateReport> {
  const report = await gateFilm(film, format, { onProgress });
  if (!report.finished) throw new ExportGateError([report]);
  return report;
}

// Stops a run before its first frame when any of the canvas films it is about to export is not finished, naming every problem at once.
export async function assertFilmsFinished(exports: Array<{ film: Film; format: DeliveryFormat }>, onProgress?: (message: string) => void): Promise<void> {
  const failed: GateReport[] = [];
  for (const { film, format } of exports) {
    const report = await gateFilm(film, format, { onProgress });
    if (!report.finished) failed.push(report);
  }
  if (failed.length) throw new ExportGateError(failed);
}

// Holds a rendered Cinema video to the gate.
export async function gateCinemaRender(render: CinemaRender): Promise<GateReport> {
  return evaluateExportGate(await cinemaFacts(render));
}

// Holds a rendered Cinema video to the gate, keeps the report beside it, and stops the run when the film is not finished.
export async function assertCinemaFinished(render: CinemaRender): Promise<GateReport> {
  const report = await gateCinemaRender(render);
  fs.writeFileSync(path.join(path.dirname(render.mp4), GATE_REPORT_FILE), JSON.stringify(report, null, 2) + "\n");
  if (!report.finished) throw new ExportGateError([report]);
  return report;
}

// Reports what a Cinema draft would be refused for, before the time is spent on rendering it.
export function gateCinemaDraft(timeline: ResolvedCinemaTimeline, words: readonly TimedWord[], format: DeliveryFormat, controls?: ProductionControls): GateReport {
  return evaluateExportGate(cinemaDraftFacts(timeline, words, format, controls));
}

/** What to check, with the files a video made outside a package needs. */
export interface GateRequest {
  /** A film slug, or the path of an mp4. */
  target: string;
  format?: DeliveryFormat;
  /** film.json of a canvas video given by path. */
  film?: string;
  words?: string;
  evidence?: string;
  title?: string;
  stems?: Partial<StemFiles>;
  onProgress?: (message: string) => void;
}

const VIDEO_HASH_MISSING = "The film data was checked, but this video file could not be checked because its render record has no video hash. Render it again to record the hash.";

// A delivered master may be renamed and stored outside the package. Its render record identifies the source.
async function sceneExport(mp4: string, format: DeliveryFormat): Promise<{ film: Film; videoVerified: boolean } | null> {
  const sidecar = `${mp4}.render.json`;
  if (!fs.existsSync(sidecar)) return null;
  const record = JSON.parse(fs.readFileSync(sidecar, "utf8"));
  if (record?.renderer !== "native") return null;
  const slug = record.filmId;
  if (typeof slug !== "string" || !FILM_ID.test(slug) || record.output?.format !== format || record.frames !== undefined)
    throw new Error("The scene render record does not match a complete video in this format.");
  const videoVerified = record.outputHash !== undefined && record.outputHash !== null;
  if (videoVerified && record.outputHash !== await sha256FileStreamed(mp4))
    throw new Error("The video does not match its render record.");
  const source = readPackageFilm(slug);
  if (!source) throw new Error(`No film package for "${slug}". Give --film with the exported film data.`);
  const film = format === "reel" && renderFilmHash(source) !== record.filmHash ? reelForRender(slug) : source;
  if (renderFilmHash(film) !== record.filmHash)
    throw new Error("The current film does not match this export. Give --film with the original film data.");
  return { film, videoVerified };
}

// Explicit inputs take precedence over automatic detection.
async function gateVideo(request: GateRequest): Promise<GateReport> {
  const mp4 = path.resolve(request.target);
  if (!fs.existsSync(mp4)) throw new Error(`no video at ${mp4}`);
  const { width, height } = probeVideo(mp4);
  const format = request.format ?? (width < height ? "reel" : "long");
  if (request.film) {
    return gateFilm(parseFilm(JSON.parse(fs.readFileSync(request.film, "utf8"))), format, { words: request.words, onProgress: request.onProgress });
  }
  const { voice, music, effects } = request.stems ?? {};
  if (!request.evidence && !voice && !music && !effects) {
    const scene = await sceneExport(mp4, format);
    if (scene) {
      const report = await gateFilm(scene.film, format, { words: request.words, onProgress: request.onProgress });
      return scene.videoVerified ? report : { ...report, finished: false, videoNotChecked: VIDEO_HASH_MISSING };
    }
    if (!discoverCinemaEvidencePath(mp4))
      throw new Error("No scene render record or Cinema evidence found. Give --film with the exported film.json or --evidence with the Cinema evidence.");
  }
  if ((voice || music || effects) && !(voice && music && effects)) throw new Error("give all three stems: voice, music and effects");
  return gateCinemaRender({
    mp4, format, title: request.title ?? "", evidence: request.evidence, words: request.words,
    ...(voice && music && effects ? { stems: { voice, music, effects } } : {}),
  });
}

// Checks one format of a package: the rendered video of a Cinema program, else the canvas film as its export would be made.
async function gatePackage(slug: string, format: DeliveryFormat, onProgress?: (message: string) => void): Promise<GateReport> {
  const inputs = cinemaInputs(slug, format);
  const film = readFilm(slug);
  if (inputs.independent || (!film && fs.existsSync(inputs.manifestPath))) {
    const dir = path.join(resolvePackageDir(slug), "renders/cinema", format);
    const mp4 = path.join(dir, `${format}.mp4`);
    if (!fs.existsSync(mp4)) throw new Error(`the ${format} Cinema video of "${slug}" is not rendered yet`);
    const { title } = JSON.parse(fs.readFileSync(inputs.manifestPath, "utf8")) as { title: string };
    return gateCinemaRender({ mp4, format, title, words: path.join(dir, "rendered-words.json"), controls: film?.production ?? savedProductionControls(slug) });
  }
  if (!film) throw new Error(`"${slug}" is neither an mp4 nor a film: no film.json or Cinema manifest in videos/${slug}/`);
  return gateFilm(format === "reel" ? reelForRender(slug) : film, format, { onProgress });
}

// Checks what a slug or an mp4 names; a slug is checked in every format it delivers.
export async function runExportGate(request: GateRequest): Promise<GateReport[]> {
  if (/\.(mp4|mov|webm|mkv)$/i.test(request.target)) return [await gateVideo(request)];
  const film = readFilm(request.target);
  const cinema = (["long", "reel"] as const).filter((format) =>
    fs.existsSync(path.join(resolvePackageDir(request.target), "renders/cinema", format, `${format}.mp4`)));
  const formats = request.format ? [request.format] : film ? film.production?.formats ?? (["long", "reel"] as const) : cinema.length ? cinema : (["long"] as const);
  const reports: GateReport[] = [];
  for (const format of formats) reports.push(await gatePackage(request.target, format, request.onProgress));
  return reports;
}
