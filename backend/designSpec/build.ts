/**
 * File Description: `aideos design build` - turns videos/<id>/design/design.json into the film.
 * Reads the spec and the measured narration, resolves each declared picture to its pinned file in the picture
 * cache (never generating one), compiles the scene, runs the design check, and only
 * writes film.json through filmStore when the check passes,
 * so a broken design never replaces a working film. The first build saves the undesigned film as
 * design/base-film.json and every build starts from it. Edits made to the film since the last build are put back into
 * the new one; a build that changes the same thing as such an edit is refused and says so. Every outcome is recorded in
 * videos/<id>/design/status.json, with the hash of its inputs and the id of the request that asked for it.
 * Inputs and outputs: film slug and design specification -> built video package with assets and film.json.
 * Used by: backend/designSpec/designer.ts.
 */

import { carryCaptionPlacement } from "../../src/dl/captionPlacement";
import fs from "node:fs";
import { getAudioItemCachePath, loadAudioLibrary } from "../audioLibrary/library";
import path from "node:path";
import { parseFilm, type Film } from "../../src/dl/schema";
import { withFootage } from "../../src/dl/footageWiring";
import { activeClipPins } from "../clips/clips";
import { boundTheme, filmAccent, sameColour, wasAccent, withDrawingsNoted } from "../../src/projectTheme";
import { collectSvgElementIds, parseSvgDocument, repeatedSvgIds } from "../../src/dl/scene/svgDocument";
import { asStored, BEFORE_REBUILD, copyFilmFile, filmDisplayPath, readStoredFilm, StaleFilmError, withEdits, writeFilm, type RemadeFilm } from "../pipeline/filmStore";
import { clashAdvice, describeClashes, type EditClash } from "../filmEdits";
import { buildSvgSources } from "../scene/buildSvgSources";
import { checkFilmDesign, narratorContext, type DesignFinding, type DesignCheckContext } from "../designCheck/designCheck";
import { compileDesign, type DesignSource } from "./compile";
import type { TimedWord } from "../pcm";
import { DEFAULT_BACKGROUND_FILE, designSpecSchema, removedCharacterDesignError, type DesignSpec } from "./spec";
import { checkLookPlan } from "../lookPlan/check";
import { startingFilm } from "./startingFilm";
import { parseLookPlan, type LookPlan } from "../lookPlan/schema";
import { fieldIssues } from "../../src/dl/schemaIssues";
import { cuesOfFilm } from "../sceneKit";
import { readVisualChoices } from "../pipeline/visualChoices";
import { resolveCue } from "./cues";
import { resolvePackageDir } from "../videoPackageLoader";
import { fillDefaultSoundtrack, resolveReelSpecSoundtrack } from "../defaultSoundtrack";
import { setBeatCuts, wantsBeatCuts, withoutBeatTiming } from "../beatTiming/record";
import { filmDifferences } from "../filmAcceptance/machine";
import { filmEditState } from "../filmAcceptance/store";
import { readReelFilm, readUneditedReel, withShortEdits, writeReelFilm } from "../reelCut/store";
import { bindLookContract, contractErrors, cameraTargetsFor, realizeLookContract, type PlanItem } from "../lookPlan/contract";
import { designDir, designInputHash, readOpenBuildRequest } from "./buildRecord";
import { writeJsonAtomic } from "../fsAtomic";
import { resolvePinnedPictures } from "../pictures/cache";
import { prepareExhibitDesign } from "./exhibits";
import { readTimedWords } from "../timedWords";


/** The outcome of one build, as written to design/status.json. */
export interface DesignBuildStatus {
  state: "passed" | "failed";
  source: DesignSource;
  at: string;
  errors: string[];
  findings: DesignFinding[];
  ledger?: PlanItem[];
  /** Hash of what this build was made from (spec, look plan, narration timing, svgs). Absent in records written before it existed. */
  inputHash?: string;
  /** The request this build answers, or null when nothing asked for it (a pipeline rebuild, a hand build). */
  requestId?: string | null;
  /** Edits made to the film since the last build that this one kept, by name. */
  kept?: string[];
  /** What this build and an edit to the film both changed; the build was refused and the film stays as it is. */
  clashes?: Array<Pick<EditClash, "part" | "replaceable">>;
  /** What the person who asked for the build should know although it passed. */
  notes?: string[];
}

/** Everything that stopped a build, in one list. */
export function buildFaults({ errors, findings }: DesignBuildStatus): string[] {
  return [...errors, ...findings.filter(({ severity }) => severity === "error").map(({ where, message }) => `${where}: ${message}`)];
}

/** Who a build is attributed to: the film's open request ("open-request", for a build run on an agent's behalf) or nobody. */
export interface BuildDesignOptions {
  requestId?: string;
  /** Only says whether the design passes: the film and the record of its last build stay as they are. */
  checkOnly?: boolean;
  /** The parts, as the clashes of an earlier build name them, whose new version the owner chose over their edit. */
  replace?: readonly string[];
}

/** The plain canvas-colour backdrop used when a spec names none. */
export const DEFAULT_BACKGROUND_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-300 -200 600 400" preserveAspectRatio="xMidYMid meet">
  <rect id="canvas" x="-300" y="-200" width="600" height="400" fill="#0A0A0B"/>
</svg>
`;

// Reads a film's last build status, or null when it has never been built.
export function readDesignStatus(filmId: string): DesignBuildStatus | null {
  const file = path.join(designDir(filmId), "status.json");
  try {
    if (!fs.existsSync(file)) return null;
    const status = JSON.parse(fs.readFileSync(file, "utf8")) as DesignBuildStatus | null;
    return status && (status.state === "passed" || status.state === "failed") &&
      ["agent", "server-model", "hand-built"].includes(status.source) && typeof status.at === "string" &&
      Array.isArray(status.errors) && Array.isArray(status.findings) ? status : null;
  } catch {
    return null;
  }
}

// Reads and checks the look against the actual narrated film, including complete shot coverage.
export function readCheckedLookPlan(film: Film): { plan?: LookPlan; errors: string[]; warnings?: string[] } {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(designDir(film.id), "look.json"), "utf8"));
    const wordsFile = path.join(resolvePackageDir(film.id), "voiceover_words.json");
    const words = readTimedWords(wordsFile);
    const cues = cuesOfFilm(film, words);
    const report = checkLookPlan(raw, film.id, { ...(words.length ? { cues } : {}) });
    const warnings = report.findings.filter((f) => f.severity === "warning" && f.rule === "timing")
      .map((f) => `look.json ${f.where}: ${f.message}`);
    if (!report.ok) return {
      errors: report.findings.filter((f) => f.severity === "error").map((f) => `look.json ${f.where}: ${f.message}`),
      warnings,
    };
    const plan = parseLookPlan(raw);
    const errors: string[] = [];
    const ids = new Set(film.shots.map((s) => s.id));
    for (const shot of film.shots) {
      if (!plan.shots.some((s) => s.id === shot.id)) errors.push(`look.json missing treatment for shot "${shot.id}"`);
    }
    for (const shot of plan.shots) {
      if (!ids.has(shot.id)) errors.push(`look.json names unknown shot "${shot.id}"`);
    }
    for (const item of plan.film.cast) {
      for (const at of [item.enters, ...item.changes.map((c) => c.at)]) {
        if (!ids.has(at)) errors.push(`look.json cast "${item.id}" names unknown shot "${at}"`);
      }
    }
    for (const pose of plan.film.camera) {
      try { resolveCue(pose.at, cues); }
      catch (err) { errors.push(`look.json camera: ${err instanceof Error ? err.message : String(err)}`); }
    }
    return errors.length ? { errors } : { plan, errors, warnings };
  } catch (err) {
    return { errors: [`look.json: ${err instanceof Error ? err.message : String(err)}`] };
  }
}

// Loads artwork evidence and binds the look contract without performing renderer work.
export function bindDesignLook(film: Film, spec: DesignSpec, words: TimedWord[], pkg: string, plan: LookPlan, options: { collapsed?: ReadonlyMap<string, number> } = {}) {
  const idsByAsset = new Map<string, string[]>(spec.assets.map((a): [string, string[]] => [a.id,
    "file" in a ? collectSvgElementIds(parseSvgDocument(fs.readFileSync(path.join(pkg, a.file), "utf8"))) : [],
  ]));
  const cues = cuesOfFilm(film, words, options);
  return bindLookContract(film, spec, plan, { idsByAsset, cues, choices: readVisualChoices(film.id)?.shots ?? {}, collapsed: options.collapsed });
}

function record(filmId: string, status: DesignBuildStatus): DesignBuildStatus {
  fs.mkdirSync(designDir(filmId), { recursive: true });
  if (status.ledger) fs.writeFileSync(path.join(designDir(filmId), "plan-ledger.json"), JSON.stringify(status.ledger, null, 2) + "\n");
  else fs.rmSync(path.join(designDir(filmId), "plan-ledger.json"), { force: true });
  writeJsonAtomic(path.join(designDir(filmId), "status.json"), status);
  return status;
}

// Says what a build without a record of the last one replaced, because the old version may have been an edit.
function unsureNotes(filmId: string, { replaced }: RemadeFilm): string[] {
  if (replaced.length === 0) return [];
  return [`This film was last built before AIDeos kept a record of edits, so it cannot tell whether these were the old design or an edit: ${replaced.join(", ")}. The new design replaced them. The film as it was is in videos/${filmId}/${BEFORE_REBUILD}.`];
}

// The theme of the film on disk, with the accents its design was made with noted once the owner picked another. A film with a chosen accent that was changed before films kept this note gets it now.
function notedTheme(film: Film, base: Film, pkg: string): Film["theme"] {
  const chosen = boundTheme(film)?.accent, first = boundTheme(base)?.accent;
  if (!film.theme) return undefined;
  const theme = !film.theme.drawnWith && chosen && first && !sameColour(chosen, first) ? { ...film.theme, drawnWith: [first] } : film.theme;
  const drawings = theme.drawnWith && fs.existsSync(path.join(pkg, "visuals")) ? fs.readdirSync(path.join(pkg, "visuals")).filter((name) => name.endsWith(".svg")).map((name) => path.join("visuals", name)) : [];
  return withDrawingsNoted(theme, filmAccent(film), ["design/design.json", ...drawings].map((file) => fs.readFileSync(path.join(pkg, file), "utf8")));
}

// Names the music and sounds of a design that the library knows and this computer does not have. The design is right, but until they are here nobody can watch or export the film.
function missingSounds({ soundtrack }: DesignSpec): string[] {
  const named = new Set([...soundtrack?.sections ?? [], ...soundtrack?.sfx ?? []].map(({ item }) => item));
  return loadAudioLibrary().items.filter((item) => named.has(item.id) && !fs.existsSync(getAudioItemCachePath(item)))
    .map((item) => `the sound "${item.id}" is not on this computer (${getAudioItemCachePath(item)}), so the film cannot be shown yet. aideos audio fetch gets it.`);
}

// Builds a film's design from its spec and writes the film only when the design check passes.
export function buildDesign(filmId: string, source: DesignSource = "agent", options: BuildDesignOptions = {}): DesignBuildStatus {
  const at = new Date().toISOString();
  let ledger: PlanItem[] | undefined;
  const pkg = resolvePackageDir(filmId);
  // The record names only a request explicitly supplied by its caller and still open for this film.
  const inputHash = designInputHash(filmId);
  const previous = readDesignStatus(filmId);
  const carried = previous?.inputHash === inputHash ? previous.requestId ?? null : null;
  const openRequestId = readOpenBuildRequest(filmId)?.requestId;
  const requestId = options.requestId === undefined
    ? carried
    : options.requestId === openRequestId ? options.requestId : null;
  // A check alone leaves the record of the last build as it is.
  const note = (status: DesignBuildStatus) => options.checkOnly ? status : record(filmId, status);
  const fail = (errors: string[], findings: DesignFinding[] = []) =>
    note({ state: "failed", source, at, errors, findings, ...(ledger ? { ledger } : {}), inputHash, requestId });

  const specFile = path.join(pkg, "design", "design.json");
  if (!fs.existsSync(specFile)) return fail([`no design spec at videos/${filmId}/design/design.json`]);
  const stored = readStoredFilm(filmId);
  if (stored?.source !== "package") return fail([`no film at videos/${filmId}/film.json; run the pipeline through narrate and design first`]);

  let rawSpec: unknown;
  try {
    rawSpec = JSON.parse(fs.readFileSync(specFile, "utf8"));
  } catch (err) {
    return fail([`design.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`]);
  }
  const removedError = removedCharacterDesignError(rawSpec);
  if (removedError) return fail([`design.json: ${removedError}`]);
  const parsed = designSpecSchema.safeParse(rawSpec);
  if (!parsed.success) {
    return fail(fieldIssues(parsed.error, rawSpec).map((i) => `design.json ${i.path}: ${i.message}`));
  }
  let spec = parsed.data;

  const missing = [...spec.assets.flatMap((a) => "file" in a && a.file !== undefined ? [a.file] : []), ...(spec.background && "file" in spec.background ? [spec.background.file] : [])].filter(
    (f) => !fs.existsSync(path.join(pkg, f)),
  );
  if (missing.length) return fail(missing.map((f) => `artwork ${f} is named in design.json but does not exist`));
  const drawn = [...spec.assets.flatMap((a) => "file" in a && a.file !== undefined ? [a.file] : []), ...(spec.background && "file" in spec.background ? [spec.background.file] : [])];
  const clashes = [...new Set(drawn)].flatMap((file) => {
    try {
      const ids = repeatedSvgIds(parseSvgDocument(fs.readFileSync(path.join(pkg, file), "utf8")));
      return ids.length ? [`${file} gives more than one part the same id: ${ids.join(", ")}. Give every part of a drawing its own id.`] : [];
    } catch {
      return []; // A drawing that cannot be parsed at all is reported by the compile step below.
    }
  });
  if (clashes.length) return fail(clashes);
  if ((!spec.background || "plain" in spec.background) && !fs.existsSync(path.join(pkg, DEFAULT_BACKGROUND_FILE))) {
    fs.mkdirSync(path.join(pkg, "visuals"), { recursive: true });
    fs.writeFileSync(path.join(pkg, DEFAULT_BACKGROUND_FILE), DEFAULT_BACKGROUND_SVG);
  }

  // Every build starts from the film as it was before its first design, so rebuilding is
  // repeatable and removing an override from design.json really restores the original shot.
  const baseFile = path.join(pkg, "design", "base-film.json");
  if (!fs.existsSync(baseFile) && !options.checkOnly) copyFilmFile(filmId, baseFile);
  let film: Film;
  let buildFilm: Film;
  let baseFilm: Film;
  let keptScore: Film["soundtrack"];
  try {
    const activeFilm = withoutBeatTiming(parseFilm(stored.film));
    baseFilm = startingFilm(filmId, activeFilm);
    film = carryCaptionPlacement(activeFilm, baseFilm, { owner: false });
    const chosen = boundTheme(activeFilm);
    if (!spec.soundtrack && activeFilm.soundtrack?.defaultScore) keptScore = activeFilm.soundtrack;
    buildFilm = {
      // The switch in the Studio lives on the open film, which the saved base may predate.
      ...setBeatCuts(baseFilm, wantsBeatCuts(activeFilm)),
      theme: notedTheme(activeFilm, baseFilm, pkg),
      ...(chosen ? { accent: chosen.accent } : {}),
      soundtrack: baseFilm.soundtrack?.defaultScore ? undefined : baseFilm.soundtrack,
      ...(!spec.soundtrack && activeFilm.soundtrack && !activeFilm.soundtrack.defaultScore ? { soundtrack: activeFilm.soundtrack } : {}),
      ...(!spec.soundtrack && activeFilm.music ? { music: activeFilm.music } : {}),
      captionSize: film.captionSize ?? baseFilm.captionSize,
      captionPlacement: film.captionPlacement,
      shots: baseFilm.shots.map((shot) => ({
        ...shot,
        captionPlacement: film.shots.find((current) => current.id === shot.id)?.captionPlacement ?? shot.captionPlacement,
      })),
    };
    // The design names the colour it was drawn with; a film with a chosen colour shows that one in the accent it has now. In every other film the design's colour stays the design's, and the owner's comes back with their other edits.
    if (chosen && spec.accent && wasAccent(spec.accent, buildFilm)) spec = { ...spec, accent: chosen.accent };
    const background = buildFilm.production?.background;
    if (typeof background === "object") {
      if (spec.background && (!("plain" in spec.background) || spec.background.plain !== background.plain)) {
        return fail(["design background disagrees with the plain ground in the production controls"]);
      }
      spec = { ...spec, background };
    } else if (background === "textured" && spec.background && "plain" in spec.background) {
      return fail(["design declares a plain ground, but production requires a textured ground"]);
    }
  } catch (error) { return fail([error instanceof Error ? error.message : String(error)]); }
  const wordsFile = path.join(pkg, "voiceover_words.json");
  const words = buildFilm.production?.voice !== "off" ? readTimedWords(wordsFile) : [];

  // Legacy packages without a plan still build; new production runs always require one first.
  let lookPlan: LookPlan | undefined;
  const lookFindings: DesignFinding[] = [];
  if (fs.existsSync(path.join(designDir(filmId), "look.json"))) {
    const look = readCheckedLookPlan(buildFilm);
    if (!look.plan) return fail(look.errors, (look.warnings ?? []).map((message): DesignFinding => ({ rule: "look", severity: "warning", where: "design/look.json", message })));
    lookPlan = look.plan;
    lookFindings.push(...(look.warnings ?? []).map((message): DesignFinding => ({ rule: "look", severity: "warning", where: "design/look.json", message })));
  }

  // Pictures come from the cache by fingerprint and must be the pinned, approved files; nothing is generated here.
  const pictures = "pictures" in spec && spec.pictures ? resolvePinnedPictures(pkg, spec.pictures, `videos/${filmId}`) : { sources: {}, errors: [] };
  if (pictures.errors.length) return fail(pictures.errors);
  const cues = cuesOfFilm(buildFilm, words);
  let prepared: ReturnType<typeof prepareExhibitDesign>;
  try {
    prepared = prepareExhibitDesign(pkg, filmId, spec, cues, buildFilm.fps);
  } catch (error) {
    return fail([error instanceof Error ? error.message : String(error)]);
  }
  const compiled = compileDesign(buildFilm, prepared.spec, words, source, {
    pictures: { ...pictures.sources, ...prepared.sources },
  });
  if (!compiled.film) return fail(compiled.errors);
  if (lookPlan) {
    try {
      const binding = bindDesignLook(buildFilm, prepared.spec, words, pkg, lookPlan);
      ledger = binding.ledger;
      if (binding.errors.length) return fail(binding.errors);
    } catch (err) {
      return fail([`look/design check: ${err instanceof Error ? err.message : String(err)}`]);
    }
  }
  // Re-apply active clip pins (`clips/<shot>/pin.json`) on shots whose blocks design.json does not override,
  // so `aideos design build` preserves takes pinned via `aideos clips pin` / `aideos_pin_take`.
  const clipPins = activeClipPins(pkg, filmId);
  const pinNotes: string[] = [];
  let builtFilm = compiled.film;
  for (const pin of clipPins.active) {
    if (!builtFilm.shots.some((s) => s.id === pin.shot)) continue;
    if (spec.shots?.[pin.shot]?.blocks !== undefined) continue;
    builtFilm = withFootage(builtFilm, pin.shot, pin.master, "");
  }
  for (const skipped of clipPins.skipped) {
    if (!builtFilm.shots.some((s) => s.id === skipped.shot)) continue;
    if (spec.shots?.[skipped.shot]?.blocks !== undefined) continue;
    pinNotes.push(`skipped pinned take ${skipped.take} on shot "${skipped.shot}": ${skipped.reason}`);
  }
  try {
    builtFilm = parseFilm(builtFilm);
  } catch (error) {
    return fail([`pinned clip take: ${error instanceof Error ? error.message : String(error)}`]);
  }

  let cameraTargets: DesignCheckContext["cameraTargets"];
  try {
    const authoredPoses = (spec.camera ?? []).map((pose) => ({ frame: resolveCue(pose.at, cues), focus: pose.focus }));
    cameraTargets = cameraTargetsFor(lookPlan?.film.camera ?? [], authoredPoses, cues, buildFilm.fps);
  } catch (err) {
    return fail([`camera cue resolution: ${err instanceof Error ? err.message : String(err)}`]);
  }
  const captionPlacementSourceFor = (target: Film) => (scope: string, format: "long" | "reel"): string => {
    const baseEntry = scope === "film"
      ? baseFilm.captionPlacement?.[format]
      : baseFilm.shots.find((s) => `shot ${s.id}` === scope)?.captionPlacement?.[format];
    const targetEntry = scope === "film"
      ? target.captionPlacement?.[format]
      : target.shots.find((s) => `shot ${s.id}` === scope)?.captionPlacement?.[format];
    return baseEntry && targetEntry && JSON.stringify(baseEntry) === JSON.stringify(targetEntry)
      ? `videos/${filmId}/design/base-film.json`
      : filmDisplayPath(filmId);
  };
  const checkContext: DesignCheckContext = {
    ...(builtFilm.production?.voice === "off" ? {} : narratorContext(pkg)),
    ...(cameraTargets.length ? { cameraTargets } : {}),
    ...(lookPlan ? { lookPlan } : {}),
    captionPlacementSource: captionPlacementSourceFor(builtFilm),
  };
  const report = checkFilmDesign(builtFilm, checkContext);
  if (!report.ok) return fail([], report.findings);
  if (ledger) {
    const failures = new Map<string, string>();
    for (const item of ledger) {
      if (item.kind !== "change") continue;
      const finding = report.findings.find((entry) => entry.rule === "carry-over" && entry.where.includes(item.subject));
      if (finding) failures.set(item.id, finding.message);
    }
    ledger = realizeLookContract(ledger, failures);
    const errors = contractErrors(ledger);
    if (errors.length) return fail(errors, report.findings);
  }

  // The end card's spoken line comes from the narration, not the design (base-film.json may predate
  // it), so a rebuild keeps the line the current film carries.
  const endCardVoice = stored.film.endCardVoice;
  const finalFilm = endCardVoice && builtFilm.production?.cta !== "off" && builtFilm.production?.voice !== "off"
    ? { ...builtFilm, endCardVoice } as typeof builtFilm : builtFilm;

  // A film.json no tool wrote is a hand edit (for example a fix made in an all-check round). The rebuild starts from the
  // base film, so it would drop that edit without a word.
  if (filmEditState(pkg) === "hand-edited") {
    let lost: string[];
    try {
      // Both as they would be stored: what AIDeos measures in the narration and how the effects play is no edit.
      const [before, after] = [stored.film, finalFilm].map((film) => JSON.parse(JSON.stringify(asStored(film, stored.film))));
      lost = filmDifferences(before, after);
    } catch {
      lost = ["the film (it could not be compared)"];
    }
    if (lost.length > 0) {
      return fail([
        `film.json was edited by hand after the last tool write, and this rebuild (which starts from design/base-film.json) would drop: ${lost.slice(0, 12).join(", ")}${lost.length > 12 ? `, and ${lost.length - 12} more` : ""}. ` +
          `Move the fix into design/design.json (or the builder script), or restore film.json from design/base-film.json before running aideos design build ${filmId} to knowingly start over.`,
      ]);
    }
  }

  // The rebuild made the film from its script and design alone. Whatever anybody changed in it since the last build goes back in.
  const remade = withEdits(filmId, stored.film, finalFilm, { sameInputs: previous?.state === "passed" && previous.inputHash === inputHash, replace: new Set(options.replace) });
  if (remade.clashes.length > 0) {
    const status = fail([
      `the film was edited since the last design build, and this build changes the same thing: ${describeClashes(remade.clashes).join("; ")}. ` +
        `Nothing was written, so the edit is safe. ${clashAdvice(remade.clashes, "Put the film's version into design/design.json, or put that part of the design back as it was, and build again.")}`,
    ], report.findings);
    return note({ ...status, clashes: remade.clashes.map(({ part, replaceable }) => ({ part, ...(replaceable ? { replaceable } : {}) })) });
  }
  const notes = [...unsureNotes(filmId, remade), ...pinNotes, ...missingSounds(spec)];
  if (remade.kept.length > 0) {
    // An edit may break a rule on its own, and that is its maker's choice. Only a fault that the edits and this design make together stops the build.
    const faults = (film: Film) => checkFilmDesign(film, { ...checkContext, captionPlacementSource: captionPlacementSourceFor(film) }).findings.filter((finding) => finding.severity === "error");
    const known = new Set(faults(stored.film).map((finding) => `${finding.rule}|${finding.where}`));
    const together = faults(remade.film).filter((finding) => !known.has(`${finding.rule}|${finding.where}`));
    if (together.length > 0) {
      return fail([`the design passes its check, but not together with what was edited in the film since the last build (${remade.kept.join(", ")}). Nothing was written.`], together);
    }
  }
  if (options.checkOnly) return { state: "passed", source, at, errors: [], findings: report.findings, inputHash, requestId };
  // The music and effects AIDeos chose itself stay in the film, with the levels somebody set, until they are scored again for the new timing (prepareDefaultSoundtrack).
  const outFilm = keptScore && !remade.film.soundtrack?.sections.length ? { ...remade.film, soundtrack: keptScore } : remade.film;
  if (remade.replaced.length > 0) copyFilmFile(filmId, path.join(pkg, BEFORE_REBUILD));
  try {
    writeFilm(filmId, outFilm, { owner: false, protectHandEdits: true, baseRev: stored.rev, uneditedFilm: finalFilm });
  } catch (error) {
    if (error instanceof StaleFilmError) return fail([error.message]);
    throw error;
  }
  // The browser bundle reads artwork through the generated source map, so refresh it.
  buildSvgSources();

  // Write description credits for public/YouTube upload
  const credits = builtFilm.soundtrack?.credits ?? [];
  const creditsText = Array.isArray(credits) ? credits.join("\n") : String(credits);
  const rendersDir = path.join(pkg, "renders");
  fs.mkdirSync(rendersDir, { recursive: true });
  fs.writeFileSync(path.join(rendersDir, "description-credits.txt"), creditsText ? `${creditsText}\n` : "");

  // If a derived reel film exists, resolve and complete its soundtrack through the same path as buildReel.
  if (spec.soundtrack) {
    try {
      const reelFilm = readReelFilm(filmId);
      // Cuts on the beat fit the music they were moved to, so such a reel is left alone; a changed design makes it stale and the reel stage builds it again.
      if (reelFilm && !reelFilm.beatTiming) {
        const reelSoundtrack = resolveReelSpecSoundtrack(pkg, reelFilm, spec.soundtrack);
        const known = readUneditedReel(filmId), made = { ...(known ?? reelFilm), soundtrack: reelSoundtrack };
        // Music somebody chose for the Short alone stays; when the design changes it too, the Short is left as it is and its own build says so.
        const { film: edited, rev } = known ? withShortEdits(filmId, made) : { film: made, rev: undefined };
        const scored = fillDefaultSoundtrack(withoutBeatTiming(edited), "reel");
        writeReelFilm(filmId, scored, known ? { baseRev: rev, unedited: made } : {});
      }
    } catch {
      // Don't fail the long design build if reel is mid-edit
    }
  }

  return record(filmId, { state: "passed", source, at, errors: [], findings: [...lookFindings, ...report.findings], ...(ledger ? { ledger } : {}), inputHash, requestId, ...(remade.kept.length ? { kept: remade.kept } : {}), ...(notes.length ? { notes } : {}) });
}

// Formats a build status for the terminal (and for an agent to read and act on).
export function formatBuildStatus(filmId: string, status: DesignBuildStatus): string {
  const lines = [`${status.state === "passed" ? "PASS" : "FAIL"} design build ${filmId} (${status.source})`];
  for (const e of status.errors) lines.push(`  error ${e}`);
  for (const f of status.findings) lines.push(`  ${f.severity === "error" ? "error" : "warn "} [${f.rule}] ${f.where}: ${f.message}`);
  if (status.kept?.length) lines.push(`  kept  what was edited in the film since the last build: ${status.kept.join(", ")}`);
  for (const note of status.notes ?? []) lines.push(`  note  ${note}`);
  if (status.state === "passed") lines.push(`  wrote film.json in videos/${filmId}`);
  return lines.join("\n");
}
