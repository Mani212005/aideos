/**
 * File Description: Builds a separate reel narration and retimes the shared picture with checked shot drops.
 * Inputs and outputs: long package and checked cut -> reel narration, derived film, design findings and build status.
 * Used by: the production reel stage and aideos reel build.
 */
import fs from "node:fs";
import path from "node:path";
import { parseFilm, type Film, type OverlayClip, type VideoClip } from "../../src/dl/schema";
import { buildTimeline } from "../../src/dl/camera";
import { carryCaptionPlacement } from "../../src/dl/captionPlacement";
import { deliveryTimeline, DELIVERY_CONFIG } from "../../src/dl/delivery";
import { keptOwnNarration, produceAudioPipeline, type ProduceAudioResult } from "../audio";
import { filmNarrationVoice, pacedVoice, voiceOptions, type LineSynthesizer } from "../endCard/voice";
import { checkFilmDesign, narratorContext, type DesignFinding } from "../designCheck/designCheck";
import { CAMERA_PAN_ACCEL_CEILING, CAMERA_PAN_CEILING, CAMERA_ZOOM_STEP_CEILING } from "../../src/dl/scene/cameraTrack";
import { checkDesignAgainstLook } from "../designSpec/build";
import { compileDesign } from "../designSpec/compile";
import type { TimedWord } from "../pcm";
import { resolveCue } from "../designSpec/cues";
import { resolveSoundtrack } from "../designSpec/soundtrack";
import { prepareDefaultSoundtrack } from "../defaultSoundtrack";
import { applyBeatTiming } from "../beatTiming/apply";
import { setBeatCuts, wantsBeatCuts, withoutBeatTiming } from "../beatTiming/record";
import { designSpecSchema, type DesignSpec } from "../designSpec/spec";
import { resolvePinnedPictures } from "../pictures/cache";
import { prepareExhibitDesign } from "../designSpec/exhibits";
import { lookPlanSchema, type LookPlan } from "../lookPlan/schema";
import { createCues, narrationTimingForFilm } from "../sceneKit/timing";
import { ProductionError } from "../pipeline/types";
import { VcdUnavailableError } from "../vcdClient";
import { voiceTrouble } from "../voiceTrouble";
import { writeJsonAtomic } from "../fsAtomic";
import { renumberReelChapters } from "./chapters";
import { lookPlanForKeptShots } from "./keptLook";
import { loadReelContext, readReelCut, reelPackageDir } from "./brief";
import { checkReelCut, formatReelReport } from "./check";
import { reelCutSchema, type ReelCut } from "./schema";
import { spliceOptionsFor, type CameraGlideLimits } from "./splice";
import { assertReelCap, reelBudgetFor, reelSourceFingerprint, ShortClashError, withShortEdits, writeReelFilm } from "./store";
import { withLongEdits } from "../filmEdits";
import { readUneditedFilm } from "../pipeline/filmStore";

/** The design check's own camera limits, handed to the splice so a stretched glide is planned against the rule that will judge it. */
const GLIDE_LIMITS: CameraGlideLimits = { panWidthsPerSec: CAMERA_PAN_CEILING, panAccelWidthsPerSec2: CAMERA_PAN_ACCEL_CEILING, zoomStepPerFrame: CAMERA_ZOOM_STEP_CEILING };

export interface ReelBuildStatus {
  state: "passed" | "failed";
  mode: "identity" | "cut";
  fingerprint: string;
  at: string;
  measuredSec?: number;
  errors: string[];
  findings: DesignFinding[];
  /** Why the Short cannot be exported until somebody chose between two versions, in one sentence. */
  stop?: string;
}

type KeptTimelineInterval = { sourceStart: number; sourceEnd: number; reelStart: number };
type MappedClip<T> = { clip: T; sourceStart: number; sourceEnd: number };

// Maps a standalone clip through each kept contiguous portion, trimming against reel shot bounds.
function retimeStandaloneClip<T extends VideoClip | OverlayClip>(clip: T, intervals: KeptTimelineInterval[]): MappedClip<T>[] {
  const clipStart = clip.position;
  const clipEnd = clip.position + (clip.end - clip.start);
  const portions: Array<{ sourceStart: number; sourceEnd: number; reelStart: number; reelEnd: number }> = [];
  for (const interval of intervals) {
    const sourceStart = Math.max(clipStart, interval.sourceStart);
    const keptEnd = Math.min(clipEnd, interval.sourceEnd);
    if (keptEnd <= sourceStart) continue;
    const reelStart = interval.reelStart + sourceStart - interval.sourceStart;
    const reelEnd = interval.reelStart + keptEnd - interval.sourceStart;
    const previous = portions[portions.length - 1];
    if (previous && sourceStart <= previous.sourceEnd + 1e-6 && reelStart <= previous.reelEnd + 1e-6) {
      previous.sourceEnd = keptEnd;
      previous.reelEnd = reelEnd;
    } else {
      portions.push({ sourceStart, sourceEnd: keptEnd, reelStart, reelEnd });
    }
  }
  return portions.flatMap((portion, index) => {
    if (portion.reelEnd <= portion.reelStart) return [];
    const trimStart = clip.start + portion.sourceStart - clipStart;
    const suffix = index === 0 ? "" : `-reel-${index + 1}`;
    return [{
      clip: { ...clip, id: `${clip.id}${suffix}`, position: portion.reelStart, start: trimStart, end: trimStart + portion.reelEnd - portion.reelStart },
      sourceStart: portion.sourceStart,
      sourceEnd: portion.sourceEnd,
    }];
  });
}

// Retimes standalone clips through every kept portion on the same map used for collapsed scene cues.
function retimeStandaloneClips<T extends VideoClip | OverlayClip>(clips: T[] | undefined, intervals: KeptTimelineInterval[]): T[] | undefined {
  if (!clips?.length) return clips;
  return clips.flatMap((clip) => retimeStandaloneClip(clip, intervals).map(({ clip: retimed }) => retimed));
}

// Keeps linked imported audio in sync with each retimed video portion, including matching splits.
function retimeVideoAndLinkedAudio(long: Film, intervals: KeptTimelineInterval[]): { videoClips: VideoClip[] | undefined; audioClips: Film["audioClips"] } {
  if (!long.videoClips?.length) return { videoClips: long.videoClips, audioClips: long.audioClips };
  const pairedAudio = new Map<string, NonNullable<Film["audioClips"]>[number]>();
  for (const audio of long.audioClips ?? []) {
    if (audio.linkedClipId) pairedAudio.set(audio.linkedClipId, audio);
  }
  const videoClips: VideoClip[] = [];
  const linkedAudioByVideo = new Map<string, NonNullable<Film["audioClips"]>>();
  for (const sourceVideo of long.videoClips) {
    const sourceAudio = pairedAudio.get(sourceVideo.id);
    const portions = retimeStandaloneClip(sourceVideo, intervals);
    const paired = portions.map(({ clip, sourceStart, sourceEnd }, index) => {
      if (!sourceAudio || sourceAudio.id !== sourceVideo.linkedClipId) return clip;
      const sourceOffset = clip.start - sourceVideo.start;
      const duration = Math.min(sourceEnd - sourceStart, sourceAudio.end - sourceAudio.start - sourceOffset);
      if (duration <= 0) {
        const { linkedClipId: _linkedClipId, ...unlinked } = clip;
        return unlinked;
      }
      const suffix = index === 0 ? "" : `-reel-${index + 1}`;
      const audio = {
        ...sourceAudio,
        id: `${sourceAudio.id}${suffix}`,
        linkedClipId: clip.id,
        position: clip.position,
        start: sourceAudio.start + sourceOffset,
        end: sourceAudio.start + sourceOffset + duration,
      };
      linkedAudioByVideo.set(sourceVideo.id, [...(linkedAudioByVideo.get(sourceVideo.id) ?? []), audio]);
      return { ...clip, linkedClipId: audio.id };
    });
    videoClips.push(...paired);
  }
  const audioClips = long.audioClips?.flatMap((audio) => {
    const sourceVideoId = audio.linkedClipId;
    const sourceVideo = long.videoClips?.find((video) => video.id === sourceVideoId);
    if (!sourceVideo || sourceVideo.linkedClipId !== audio.id) return [audio];
    return linkedAudioByVideo.get(sourceVideo.id) ?? [];
  });
  return { videoClips, audioClips };
}

// Records the build outcome so a failed or stale reel can never be rendered as a passing one.
export function recordReelStatus(slug: string, status: ReelBuildStatus): void {
  writeJsonAtomic(path.join(reelPackageDir(slug), "reel", "status.json"), status);
}

// Puts the footage a shot of the long film already carries (its assembled inset clips) into the same shot of the reel.
function withLongFootage<S extends { blocks: Array<{ c: string; src?: unknown }> }>(shot: S, longShot: S | undefined): S {
  const footage = longShot?.blocks.filter((b) => b.c === "AnalogyInset" && b.src) ?? [];
  return footage.length ? { ...shot, blocks: [...shot.blocks.filter((b) => b.c !== "AnalogyInset"), ...footage] } : shot;
}

// Carries only kept owner placements, leaving dropped-shot exceptions on the authoritative long film.
export function compileReel(input: {
  long: Film; base: Film; cut: ReelCut; narration: ProduceAudioResult;
  spec?: DesignSpec; look?: LookPlan; pkg: string;
}): { film?: Film; errors: string[]; findings: DesignFinding[] } {
  const { long, base, cut, narration, spec, look, pkg } = input;
  const kept = cut.shots.flatMap((entry) => "drop" in entry ? [] : [entry]);
  const keptIds = new Set(kept.map((s) => s.id));
  // A cut reel answers only for the planned states and poses its kept shots carry.
  const keptLook = look && lookPlanForKeptShots(look, new Set(cut.shots.flatMap((entry) => "drop" in entry ? [entry.id] : [])));
  if (kept.length !== narration.shotDurations.length) throw new Error("reel narration does not cover every kept shot");
  const shots = kept.map((entry, index) => {
    const source = base.shots.find((s) => s.id === entry.id);
    const current = long.shots.find((s) => s.id === entry.id);
    if (!source || !current) throw new Error(`reel shot ${entry.id} is missing from the long or base film`);
    // Current footage is shared picture data, even when the undesigned base predates assembly.
    return withLongFootage({ ...source, dur: narration.shotDurations[index], start: undefined, end: undefined, position: undefined, startSec: undefined, scriptText: entry.narration }, current);
  });
  let reel = carryCaptionPlacement({ ...long, shots: long.shots.filter((s) => keptIds.has(s.id)) }, {
    ...base, shots, captions: long.captions === "off" ? "off" : narration.captionsVttContent,
    voiceover: { volume: long.voiceover?.volume ?? 1, speed: long.voiceover?.speed, src: `videos/${long.id}/reel/voiceover.wav`, durationSec: narration.totalAudioDuration },
    endCardVoice: long.endCardVoice,
    soundtrack: long.soundtrack?.defaultScore ? undefined : long.soundtrack,
    music: long.music,
  }, { owner: false });
  const collapsed = new Map<string, number>();
  const sourceTimeline = new Map(buildTimeline(long).map((timed) => [timed.shot.id, timed]));
  const keptIntervals: KeptTimelineInterval[] = [];
  let seconds = 0;
  for (const entry of cut.shots) {
    if ("drop" in entry) collapsed.set(entry.id, Math.round(seconds * long.fps));
    else {
      const current = sourceTimeline.get(entry.id);
      if (!current) throw new Error(`reel shot ${entry.id} is missing from the long timeline`);
      const duration = shots.find((s) => s.id === entry.id)!.dur;
      const sourceStart = current.from / long.fps;
      keptIntervals.push({ sourceStart, sourceEnd: Math.min(current.to / long.fps, sourceStart + duration), reelStart: seconds });
      seconds += duration;
    }
  }
  if (long.videoClips?.length || long.overlayClips?.length) {
    const mapped = retimeVideoAndLinkedAudio(long, keptIntervals);
    reel = {
      ...reel,
      videoClips: mapped.videoClips,
      overlayClips: retimeStandaloneClips(long.overlayClips, keptIntervals),
      audioClips: mapped.audioClips,
    };
  }
  const words: TimedWord[] = narration.words;
  let collapsedClips: NonNullable<ReturnType<typeof compileDesign>["collapsedClips"]> = [];
  if (long.scene) {
    if (!spec) return { errors: ["scene reel needs the shared design/design.json to re-resolve its narration cues"], findings: [] };
    // The reel draws the same pinned pictures as the long: same cache, same pin check, same refusals (never generated here).
    const pictures = "pictures" in spec && spec.pictures ? resolvePinnedPictures(pkg, spec.pictures, `videos/${long.id}`) : { sources: {}, errors: [] };
    if (pictures.errors.length) return { errors: pictures.errors, findings: [] };
    let prepared: ReturnType<typeof prepareExhibitDesign>;
    try {
      prepared = prepareExhibitDesign(pkg, long.id, spec, createCues(narrationTimingForFilm(reel, words), reel.fps, { collapsed }), reel.fps);
    } catch (error) {
      return { errors: [error instanceof Error ? error.message : String(error)], findings: [] };
    }
    const compiled = compileDesign(reel, prepared.spec, words, long.design?.source === "server-model" ? "server-model" : "agent", {
      pictures: { ...pictures.sources, ...prepared.sources }, collapsed, format: "reel", splice: spliceOptionsFor(cut.splice, GLIDE_LIMITS),
    });
    if (!compiled.film) return { errors: compiled.errors, findings: [] };
    reel = compiled.film;
    collapsedClips = compiled.collapsedClips ?? [];
    // Shared shot overrides must retain footage already assembled onto the long film.
    reel = { ...reel, shots: reel.shots.map((shot) => withLongFootage(shot, long.shots.find((s) => s.id === shot.id))) };
    if (keptLook) {
      const errors = checkDesignAgainstLook(reel, prepared.spec, words, pkg, keptLook, { collapsed });
      if (errors.length) return { errors, findings: [] };
    }
  } else if (spec?.soundtrack) {
    const cues = createCues(narrationTimingForFilm(reel, words), reel.fps, { collapsed });
    reel = { ...reel, soundtrack: resolveSoundtrack(spec.soundtrack, cues, reel, "reel") };
  }
  // The rail counts chapters by move cut: renumber so a dropped chapter or opening shot cannot shift or empty it.
  reel = renumberReelChapters(long, reel);
  const cues = createCues(narrationTimingForFilm(reel, words), reel.fps, { collapsed });
  const authored = spec?.camera?.map((pose) => ({ frame: resolveCue(pose.at, cues), focus: pose.focus })) ?? [];
  const cameraTargets = (keptLook?.film.camera ?? []).map((pose) => {
    const frame = resolveCue(pose.at, cues);
    const closest = authored.reduce<typeof authored[number] | undefined>((best, candidate) =>
      !best || Math.abs(candidate.frame - frame) < Math.abs(best.frame - frame) ? candidate : best, undefined);
    return { frame, focus: pose.focus, authoredFocus: closest?.focus };
  });
  const activeLook = look ? { ...look, shots: look.shots.filter((s) => keptIds.has(s.id)) } : undefined;
  // A reel joined from the owner's recordings identifies its own narrator.
  const { narration: narrator, allowOtherVoice } = narratorContext(pkg);
  const report = checkFilmDesign(reel, { ...(narrator ? { narration: { ...narrator, ownRecording: false }, allowOtherVoice } : {}), formats: ["reel"], collapsedClips, cameraTargets, lookPlan: activeLook });
  return { film: report.ok ? reel : undefined, errors: [], findings: report.findings };
}

// Validates, narrates with the long's recorded voice, compiles and measures one candidate without trimming.
export async function buildReel(slug: string, options: { synthesize?: LineSynthesizer; onProgress?: (message: string) => void } = {}): Promise<Film> {
  const pkg = reelPackageDir(slug);
  // The reel has its own music and its own cuts, so it starts from the long film before its cuts met the beat.
  const long = withoutBeatTiming(parseFilm(JSON.parse(fs.readFileSync(path.join(pkg, "film.json"), "utf8"))));
  const delivered = deliveryTimeline(long, "reel");
  const mode = delivered.totalFrames / long.fps <= DELIVERY_CONFIG.reel.maxSec ? "identity" : "cut";
  const status: ReelBuildStatus = { state: "failed", mode, fingerprint: reelSourceFingerprint(slug), at: new Date().toISOString(), errors: [], findings: [] };
  // Puts in what was changed in the Short alone, then its music and its cuts on the beat, and writes it.
  const finish = async (made: Film, withMusic: (film: Film, format: "reel") => Promise<Film>): Promise<Film> => {
    const { film: edited, rev, notes } = withShortEdits(slug, made);
    for (const note of notes) options.onProgress?.(note);
    const film = writeReelFilm(slug, await withMusic(edited, "reel"), { baseRev: rev, unedited: made });
    recordReelStatus(slug, { ...status, state: "passed", measuredSec: deliveryTimeline(film, "reel").totalFrames / film.fps });
    return film;
  };
  try {
    if (mode === "identity") {
      // With music the owner chose, such a Short plays the long film itself (reelForRender); only the timing of its cuts is its own.
      if (long.soundtrack?.sections.length && !long.soundtrack.defaultScore && wantsBeatCuts(long)) {
        return await finish(long, applyBeatTiming);
      }
      let reelFilm = long;
      const specFile = path.join(pkg, "design/design.json");
      if (fs.existsSync(specFile)) {
        try {
          const spec = designSpecSchema.parse(JSON.parse(fs.readFileSync(specFile, "utf8")));
          if (spec.soundtrack) {
            const wordsFile = path.join(pkg, "voiceover_words.json");
            const words: TimedWord[] = fs.existsSync(wordsFile) ? (JSON.parse(fs.readFileSync(wordsFile, "utf8")).words ?? []) : [];
            const cues = createCues(narrationTimingForFilm(long, words), long.fps);
            reelFilm = { ...long, soundtrack: resolveSoundtrack(spec.soundtrack, cues, long, "reel") };
          }
        } catch {
          // Keep long soundtrack fallback on read/parse error
        }
      }
      return await finish(reelFilm, prepareDefaultSoundtrack);
    }
    const raw = readReelCut(slug);
    const report = checkReelCut(raw, loadReelContext(slug), reelBudgetFor(long));
    if (!report.ok) throw new Error(formatReelReport(report));
    const cut = reelCutSchema.parse(raw);
    const own = await keptOwnNarration(pkg, cut.shots.flatMap((entry) => ("drop" in entry ? [] : [entry.narration])), "short");
    const known = filmNarrationVoice(long, pkg);
    const voice = known && pacedVoice(known, long.production);
    if (!own && !voice) throw new Error("The Short speaks its own shorter text, and the voice of this film cannot be used for that. Choose another voice on the Words page, generate the voiceover again, then make the Short.");
    // Numbered headings: a shot is often named by its opening words, and a heading like that counts as one the narrator would read aloud.
    const script = cut.shots.flatMap((entry) => "drop" in entry ? [] : [entry.narration]).map((words, index) => `## Scene ${index + 1}\n[NARRATION]\n${words}\n`).join("\n");
    options.onProgress?.(own ? "cutting the reel's narration from the owner's recording" : "narrating the reel in the long cut's voice and speed");
    const dir = path.join(pkg, "reel");
    fs.mkdirSync(dir, { recursive: true });
    const narration = own ?? await (options.synthesize ?? produceAudioPipeline)(script, dir, voiceOptions(voice!));
    fs.writeFileSync(path.join(dir, "narration.json"), JSON.stringify(narration, null, 2) + "\n");
    const measuredShots = cut.shots.flatMap((entry) => "drop" in entry ? [] : [entry]);
    assertReelCap({ ...long, scene: undefined, shots: measuredShots.map((entry, index) => ({
      ...long.shots.find((s) => s.id === entry.id)!, dur: narration.shotDurations[index], start: undefined, end: undefined, position: undefined, startSec: undefined, scriptText: entry.narration,
    })), voiceover: { volume: long.voiceover?.volume ?? 1, src: `videos/${slug}/reel/voiceover.wav`, durationSec: narration.totalAudioDuration } });
    const baseFile = path.join(pkg, "design/base-film.json");
    const base = fs.existsSync(baseFile) ? parseFilm(JSON.parse(fs.readFileSync(baseFile, "utf8"))) : long;
    const specFile = path.join(pkg, "design/design.json"), lookFile = path.join(pkg, "design/look.json");
    const compiled = compileReel({ long, base, cut, narration, pkg,
      spec: fs.existsSync(specFile) ? designSpecSchema.parse(JSON.parse(fs.readFileSync(specFile, "utf8"))) : undefined,
      look: fs.existsSync(lookFile) ? lookPlanSchema.parse(JSON.parse(fs.readFileSync(lookFile, "utf8"))) : undefined,
    });
    status.findings = compiled.findings;
    if (!compiled.film) throw new Error([...compiled.errors, ...compiled.findings.filter((f) => f.severity === "error").map((f) => `${f.rule}: ${f.where}: ${f.message}`)].join("\n"));
    assertReelCap(compiled.film);
    // The Short is made from the script and the design, so what the owner changed in the long film is put in here.
    const unedited = readUneditedFilm(slug), made = setBeatCuts(compiled.film, wantsBeatCuts(long));
    return await finish(unedited ? withLongEdits(unedited, long, made) : made, prepareDefaultSoundtrack);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    status.errors = [error instanceof VcdUnavailableError ? voiceTrouble(error.code) : message];
    recordReelStatus(slug, { ...status, ...(error instanceof ShortClashError ? { stop: error.stop } : {}) });
    throw error instanceof ProductionError ? error : new ProductionError("reel", message, error);
  }
}
