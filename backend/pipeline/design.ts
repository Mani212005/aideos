/**
 * File Description: The design stage. Turns a parsed screenplay plus the measured narration timing
 * spine into a validated Film: one shot per narration beat, accepted look treatments on a scene,
 * named devices checked against the narration, and template pacing when explicitly requested.
 * Inputs and outputs: parsed screenplay and narration audio spine -> compiled, validated Film manifest.
 * Used by: backend/pipeline/run.ts, backend/pipeline/pipeline.test.ts.
 *
 * Shots map one-to-one onto narration beats on purpose: that is the only mapping under which a
 * shot's screen time can be its narration's measured duration, which is what keeps picture and
 * voice locked together instead of merely close.
 *
 * Each device-eligible beat's visual strategy is chosen through the shared Jev decision client
 * (backend/jev.ts). A StatCounter is read straight from the narration (backend/shotVisualCues.ts);
 * every other chart's contents are written by a text model from the beat's own words and checked
 * for honesty (backend/pipeline/deviceData.ts). A chart with no checked data is never drawn: the
 * beat keeps its text card rather than showing stand-in numbers.
 */

import { DEFAULT_FPS } from "../../src/dl/defaults";

import type { LookPlan, LookShot } from "../lookPlan/schema";
import type { BackgroundPreset, Block, CanvasEdge, CanvasNode, Film, Shot } from "../../src/dl/schema";
import { blockSchema, DEVICE_BLOCKS, parseFilm } from "../../src/dl/schema";
import { DEFAULT_PROJECT_ACCENT } from "../../src/projectTheme";
import { parseClaudeScript, buildBlocksForPrimitive, type ScriptSegment } from "../scriptIntake";
import { generateRelationshipAwareCanvas, type ConceptEntity } from "../ideation/graphLayout";
import type { SegmentAudioInfo } from "../audio";
import { stripSpokenMarkup } from "../narrationPronunciation";
import { shotDurationsOnMillisecondGrid } from "../pcm";
import { productionCaptionsOff, type ProductionControls } from "../../src/dl/productionControls";
import { slugify } from "./filmStore";
import {
  selectShotVisual,
  prefetchShotVisualAnswers,
  resolveShotVisual,
  SHOT_COMPLEX_VISUALS,
  type JevDecisionOptions,
  type ShotVisualResult,
  type ShotVisualState,
} from "../jev";
import type { ShotVisual } from "../shotVisualTypes";
import { narrationSupportsVisual, readQuantity } from "../shotVisualCues";
import { authorDeviceData, AUTHORED_DEVICES, type AuthoredDevices, type DeviceLlmCaller, type DeviceReport } from "./deviceData";
import { DEFAULT_BACKGROUND_FILE } from "../designSpec/spec";

/** One narration beat with the visual and on-screen directions that surround it. */
export interface NarrationBeat {
  /** Index of the screenplay section this beat belongs to. */
  sectionIndex: number;
  sectionId: string;
  sectionTitle: string;
  narration: string;
  visual?: string;
  onscreen: string[];
  /** True when the section's directions ask for generated footage. */
  wantsFootage: boolean;
}

/**
 * Slack between a shot and the clip that covers it.
 *
 * Generators quantise clip length - Wan2.1 snaps to 4k+1 frames at 16fps - so asking for exactly
 * the shot's duration reliably returns something a fraction of a second shorter, and the tail of
 * the shot renders black. Asking for a second more absorbs the quantisation with room to spare.
 */
export const FOOTAGE_HEADROOM_SEC = 1;

/** Marker a screenplay uses to request GPU B-roll for a beat. */
const FOOTAGE_MARKER = /\b(b-?roll|footage|live action|generated video|cinematic plate)\b/i;

/**
 * Flattens a screenplay into narration beats in document order.
 *
 * The order has to match backend/audio.ts's segmentation exactly, because beat i of this list is
 * what segment i of the synthesized narration speaks. Beats that carry no narration are dropped
 * for the same reason: they have no audio, so they cannot own screen time.
 */
export function flattenScreenplay(segments: ScriptSegment[], voiceOff = false): NarrationBeat[] {
  const beats: NarrationBeat[] = [];

  segments.forEach((segment, sectionIndex) => {
    if (voiceOff) {
      beats.push({
        sectionIndex,
        sectionId: segment.id,
        sectionTitle: segment.title,
        narration: "",
        visual: segment.beats.filter((beat) => beat.type === "visual").map((beat) => beat.text).join("\n"),
        onscreen: segment.beats.filter((beat) => beat.type === "onscreen").map((beat) => beat.text),
        wantsFootage: false,
      });
      return;
    }
    let pendingVisual: string | undefined;
    // A visual direction applies to the beat it introduces, not to every beat after it.
    // Without this the footage marker leaks down the section and flags shots the writer
    // never asked to cover, which is how B-roll ends up on the wrong words.
    let visualIsFresh = false;
    let pendingOnscreen: string[] = [];

    for (const beat of segment.beats) {
      if (beat.type === "visual") {
        pendingVisual = beat.text;
        visualIsFresh = true;
      } else if (beat.type === "onscreen") {
        pendingOnscreen.push(beat.text);
      } else {
        beats.push({
          sectionIndex,
          sectionId: segment.id,
          sectionTitle: segment.title,
          // The film shows the written spelling; a {written|spoken} respelling is for the synthesizer only.
          narration: stripSpokenMarkup(beat.text),
          visual: pendingVisual,
          onscreen: pendingOnscreen,
          wantsFootage: visualIsFresh && Boolean(pendingVisual && FOOTAGE_MARKER.test(pendingVisual)),
        });
        pendingOnscreen = [];
        visualIsFresh = false;
      }
    }
  });

  return beats;
}

/** Trims on-screen copy to what the TextReveal schema accepts without mid-word truncation. */
function fitText(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[,;:.-]+$/, "");
}

/**
 * Picks the one word in a headline that carries the accent.
 *
 * The design language spends accent on meaning, so the choice is the longest content word rather
 * than the first: "a", "the" and "is" are never the point of a line.
 */
function pickAccentWord(text: string): string | undefined {
  const stop = new Set([
    "the", "and", "that", "this", "with", "from", "into", "your", "their", "then", "than",
    "what", "when", "which", "were", "have", "been", "will", "just", "only", "about", "every",
  ]);
  const words = text
    .split(/\s+/)
    .map((w) => w.replace(/[^A-Za-z0-9-]/g, ""))
    .filter((w) => w.length > 3 && !stop.has(w.toLowerCase()));
  if (words.length === 0) return undefined;
  return words.reduce((best, w) => (w.length > best.length ? w : best));
}

/** Builds the blocks a text beat shows: a headline, and a supporting line when one was written. */
function buildTextBlocks(onscreen: string[]): Block[] {
  const blocks: Block[] = [];
  const headline = fitText(onscreen[0] ?? "", 90);
  if (!headline) return blocks;

  const accentWord = pickAccentWord(headline);
  blocks.push({
    c: "TextReveal",
    text: headline,
    size: headline.length <= 34 ? "display" : "headline",
    ...(accentWord ? { accentWord } : {}),
  });

  const support = fitText(onscreen.slice(1).join(" "), 170);
  if (support) blocks.push({ c: "Body", text: support });
  return blocks;
}

/** Options that let a caller steer pacing without reaching into the compiler. */
export interface DesignOptions {
  title: string;
  slug?: string;
  fps?: 24 | 30 | 60;
  /** Longest a generated B-roll clip may run, which bounds which beats can carry footage. */
  maxFootageSec?: number;
  /** Upper bound on how many beats get flagged for footage. */
  maxFootageShots?: number;
  music?: { src: string; volume?: number; duckUnderVoiceover?: boolean };
  production?: ProductionControls;
  /** Writes chart contents from the narration. Without one, only a StatCounter can be drawn. */
  deviceCaller?: DeviceLlmCaller | null;
  /** Accepted look controls treatments instead of automatic visual selection. */
  lookPlan?: LookPlan;
  /** The theme and accent the user chose for the project; binding, so a recompile never replaces it. */
  theme?: { background: string; accent: string };
  /** Bootstrap only: compile timing and copy without asking Jev or a chart model. */
  textOnly?: boolean;
}

/** Beats flagged for footage, in the order the B-roll stage should render them. */
export interface FootageRequest {
  shotId: string;
  prompt: string;
  seconds: number;
}

/** What the design stage produces: the film plus the footage jobs it asks for. */
export interface DesignResult {
  film: Film;
  footage: FootageRequest[];
}

/** What the Jev-driven compile produces: the film, its footage jobs, and each Jev decision it asked for. */
export interface AsyncDesignResult extends DesignResult {
  shotVisuals: Map<string, ShotVisualResult>;
  /** For every beat Jev gave a chart, whether its data was authored or why it was refused. */
  deviceReports: Map<string, DeviceReport>;
}

/**
 * Chooses which beats carry generated footage.
 *
 * A beat qualifies only if its narration fits inside one clip - a clip shorter than its shot
 * leaves the frame black for the remainder, which is worse than no B-roll at all. Beats the
 * screenplay explicitly asked for come first; the rest of the budget goes to the longest
 * remaining beats that still fit, spread across the film rather than bunched together.
 */
function chooseFootageBeats(
  beats: NarrationBeat[],
  durations: number[],
  maxFootageSec: number,
  maxFootageShots: number,
): number[] {
  const eligible = beats
    .map((beat, i) => ({ beat, i, dur: durations[i] }))
    .filter(({ dur }) => dur > 2 && dur + FOOTAGE_HEADROOM_SEC <= maxFootageSec);

  const requested = eligible.filter(({ beat }) => beat.wantsFootage).map(({ i }) => i);
  const filteredRequested: number[] = [];
  for (const i of requested) {
    if (filteredRequested.length === 0 || i - filteredRequested[filteredRequested.length - 1] > 1) {
      filteredRequested.push(i);
    }
  }

  if (filteredRequested.length >= maxFootageShots) return filteredRequested.slice(0, maxFootageShots).sort((a, b) => a - b);

  const chosen = new Set(filteredRequested);
  const spacing = Math.max(2, Math.floor(beats.length / Math.max(1, maxFootageShots)));
  for (const { i } of eligible) {
    if (chosen.size >= maxFootageShots) break;
    if (chosen.has(i)) continue;
    // Keep footage beats apart so the film does not turn into back-to-back video clips or back-to-back AnalogyInsets.
    if ([...chosen].some((other) => Math.abs(other - i) < spacing)) continue;
    chosen.add(i);
  }
  return [...chosen].sort((a, b) => a - b);
}

/**
 * Lays the argument out as a serpentine grid rather than one long row.
 *
 * A single row of eight nodes is a 6:1 strip: framing all of it fills a third of a 16:9 frame and
 * almost nothing of a 9:16 one. Wrapping every third node keeps the map's bounding box near 16:9,
 * so a wide shot reads in the long form and still fills a useful band of the reel. Rows alternate
 * direction so the reading order stays continuous, which is what the connecting edges draw.
 */
function layoutCanvas(concepts: ConceptEntity[]): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  if (concepts.length <= 2) return generateRelationshipAwareCanvas(concepts);

  const columns = concepts.length <= 4 ? 2 : 3;
  // Sized for what a node actually holds: a category tag, a title that may wrap to two
  // lines at this width, and a sub-label under it.
  const nodeWidth = 280;
  const nodeHeight = 124;
  const gapX = 150;
  const gapY = 150;

  const nodes: CanvasNode[] = concepts.map((concept, i) => {
    const row = Math.floor(i / columns);
    const indexInRow = i % columns;
    const column = row % 2 === 0 ? indexInRow : columns - 1 - indexInRow;
    return {
      id: concept.id,
      label: concept.label.slice(0, 28),
      ...(concept.sub ? { sub: concept.sub.slice(0, 34) } : {}),
      x: 160 + column * (nodeWidth + gapX),
      y: 200 + row * (nodeHeight + gapY),
      w: nodeWidth,
      h: nodeHeight,
    };
  });

  const edges: CanvasEdge[] = nodes.slice(1).map((node, i) => ({ from: nodes[i].id, to: node.id, dashed: false }));
  return { nodes, edges };
}

/**
 * The group of nodes a spine shot pulls back to take in.
 */
function spineLook(nodes: CanvasNode[], index: number, reach: number): string[] {
  const picked: CanvasNode[] = [];
  for (let offset = -reach; offset <= reach; offset++) {
    picked.push(nodes[Math.min(nodes.length - 1, Math.max(0, index + offset))]);
  }

  const spansRows = new Set(picked.map((n) => n.y)).size > 1;
  if (!spansRows) {
    const otherRow = nodes.find((n) => n.y !== nodes[index].y && Math.abs(n.x - nodes[index].x) < nodes[index].w);
    if (otherRow) picked.push(otherRow);
  }

  return [...new Set(picked.map((n) => n.id))];
}


// Maps planned primitive names outside Jev's chart set to its text report discriminator.
function choiceKindForReport(name?: string): ShotVisual {
  return (["StatCounter", ...AUTHORED_DEVICES] as readonly string[]).includes(name ?? "") ? name as ShotVisual : "Text";
}

// Builds one device block for a shot visual, or null when the narration does not carry its data.
// A StatCounter is read from the narration; any other chart must come with authored, checked data.
function chooseDeviceForVisual(visual: ShotVisual, narration: string, authored?: Block): Block | null {
  if (!narrationSupportsVisual(visual, narration)) return null;
  if (visual === "StatCounter") {
    const quantity = readQuantity(narration);
    if (!quantity) return null;
    return {
      c: "StatCounter",
      to: quantity.value,
      label: fitText(quantity.label, 44),
      format: quantity.value >= 1000 ? "compact" : "plain",
      ...(quantity.suffix ? { suffix: quantity.suffix } : {}),
    };
  }
  return authored?.c === visual ? authored : null;
}

// Builds the plan's named device through the existing narration and block-schema honesty checks.
function buildPlannedDevice(name: string | undefined, beat: NarrationBeat, authored?: Block): Block[] {
  const primitive = name === "CodeBlock" || name === "ProgressBar" ? name : undefined;
  const device = primitive
    ? buildBlocksForPrimitive(primitive, {
      narration: beat.narration, visual: beat.visual,
      onscreen: primitive === "ProgressBar" ? [] : beat.onscreen,
    }, beat.sectionTitle).find((b) => b.c === primitive)
    : chooseDeviceForVisual(choiceKindForReport(name), beat.narration, authored);
  const parsed = device && blockSchema.safeParse(device);
  return parsed?.success ? [parsed.data] : [];
}

/**
 * Builds schema-valid blocks for one shot visual: a headline plus the device, or text alone.
 *
 * A device is the second half of a composed frame, not the whole of one. Without a headline to
 * sit under, a single small device floats alone in a full-frame panel and reads as an empty
 * station, so a beat with no on-screen copy never carries one. A device the narration does not
 * ground, or a chart with no authored data, is refused the same way, so a visual never puts data
 * on screen the voice never said.
 */
export function buildBlocksForShotVisual(visual: ShotVisual, narration: string, onscreen: string[], authored?: Block): Block[] {
  const textBlocks = buildTextBlocks(onscreen);
  if (visual === "Text" || textBlocks.length === 0) return textBlocks;
  const device = chooseDeviceForVisual(visual, narration, authored);
  const parsed = device ? blockSchema.safeParse(device) : null;
  return parsed?.success ? [textBlocks[0], parsed.data] : textBlocks;
}

/**
 * Compiles a screenplay and its measured narration into a validated film.
 *
 * A look plan owns shot treatments and device names. Jev's gated alternatives are kept only for
 * device shots, and every device still needs honest data. Explicit template films retain the
 * node-graph runsheet rotation, with text beats and canvas returns placed before their deadlines.
 */
export async function compileFilmFromScreenplayAsync(
  script: string,
  narration: SegmentAudioInfo[],
  shotDurations: number[],
  options: DesignOptions,
  jevOptions?: JevDecisionOptions,
): Promise<AsyncDesignResult> {
  const sections = parseClaudeScript(script);
  const voiceOff = options.production?.voice === "off";
  const beats = flattenScreenplay(sections, voiceOff);

  if (voiceOff && beats.length !== shotDurations.length) {
    throw new Error(`shot timing lists ${shotDurations.length} durations for ${beats.length} screenplay sections`);
  }
  if (!voiceOff && beats.length !== narration.length) {
    throw new Error(
      `screenplay has ${beats.length} narration beat(s) but ${narration.length} were synthesized; ` +
        "the design stage cannot map shots onto audio that does not correspond to it",
    );
  }

  // The film's shot lengths, on the millisecond grid of the narration's own offsets so they never run behind its words.
  const gridDurations = voiceOff ? shotDurations : shotDurationsOnMillisecondGrid(narration.map((segment) => segment.startOffset), shotDurations);

  const slug = options.slug ?? slugify(options.title);
  const fps = options.fps ?? DEFAULT_FPS;
  const maxFootageSec = options.maxFootageSec ?? 8;
  const maxFootageShots = options.maxFootageShots ?? 4;

  const MAX_CHAPTERS = 12;
  const MAX_NODES = 24;

  const usedSections = [...new Set(beats.map((b) => b.sectionIndex))].sort((a, b) => a - b);

  // Chapter clustering to guarantee chapters <= 12
  let chapterNames: string[];
  const chapterIndexBySection = new Map<number, number>();

  if (usedSections.length <= MAX_CHAPTERS) {
    chapterNames = usedSections.map((sIdx, i) => fitText(sections[sIdx]?.title || `Chapter ${i + 1}`, 30));
    usedSections.forEach((sIdx, i) => chapterIndexBySection.set(sIdx, i));
  } else {
    chapterNames = [];
    for (let c = 0; c < MAX_CHAPTERS; c++) {
      const startIdx = Math.floor((c * usedSections.length) / MAX_CHAPTERS);
      const sIdx = usedSections[startIdx];
      chapterNames.push(fitText(sections[sIdx]?.title || `Part ${c + 1}`, 30));
    }
    usedSections.forEach((sIdx, i) => {
      const cIdx = Math.min(MAX_CHAPTERS - 1, Math.floor((i * MAX_CHAPTERS) / usedSections.length));
      chapterIndexBySection.set(sIdx, cIdx);
    });
  }

  // Ensure unique chapter strings
  const uniqueChapters: string[] = [];
  chapterNames.forEach((name, i) => {
    let clean = name || `Chapter ${i + 1}`;
    if (uniqueChapters.includes(clean)) {
      clean = `${clean.slice(0, 26)} ${i + 1}`;
    }
    uniqueChapters.push(clean.slice(0, 30));
  });

  // Canvas nodes clustering to guarantee 2 <= nodes <= 24
  let concepts: ConceptEntity[];
  const nodeIdBySection = new Map<number, string>();

  if (usedSections.length <= MAX_NODES) {
    concepts = usedSections.map((sectionIndex, i) => {
      const section = sections[sectionIndex];
      const firstBeat = beats.find((b) => b.sectionIndex === sectionIndex);
      return {
        id: section.id || `section-${i + 1}`,
        label: fitText(section.title || `Part ${i + 1}`, 28),
        sub: firstBeat?.onscreen[0] ? fitText(firstBeat.onscreen[0], 34) : undefined,
        chapterIndex: chapterIndexBySection.get(sectionIndex) ?? 0,
        relationship: "sequential" as const,
      };
    });
    if (concepts.length === 1) {
      concepts.push({
        id: "summary-node",
        label: "Summary",
        sub: "Key Takeaways",
        chapterIndex: 0,
        relationship: "sequential" as const,
      });
    }
    usedSections.forEach((sIdx, i) => nodeIdBySection.set(sIdx, concepts[i].id));
  } else {
    concepts = [];
    for (let n = 0; n < MAX_NODES; n++) {
      const startIdx = Math.floor((n * usedSections.length) / MAX_NODES);
      const sIdx = usedSections[startIdx];
      const section = sections[sIdx];
      const firstBeat = beats.find((b) => b.sectionIndex === sIdx);
      concepts.push({
        id: `node-${n + 1}`,
        label: fitText(section?.title || `Node ${n + 1}`, 28),
        sub: firstBeat?.onscreen[0] ? fitText(firstBeat.onscreen[0], 34) : undefined,
        chapterIndex: chapterIndexBySection.get(sIdx) ?? 0,
        relationship: "sequential" as const,
      });
    }
    usedSections.forEach((sIdx, i) => {
      const nIdx = Math.min(MAX_NODES - 1, Math.floor((i * MAX_NODES) / usedSections.length));
      nodeIdBySection.set(sIdx, concepts[nIdx].id);
    });
  }

  const { nodes, edges } = layoutCanvas(concepts);
  const nodeIds = nodes.map((n) => n.id);

  const footageIndices = new Set(options.lookPlan || options.textOnly ? [] : chooseFootageBeats(beats, shotDurations, maxFootageSec, maxFootageShots));
  const plannedShots = new Map<string, LookShot>(options.lookPlan?.shots.map((s): [string, LookShot] => [s.id, s]));

  const shots: Shot[] = [];
  const footage: FootageRequest[] = [];
  const shotVisuals = new Map<string, ShotVisualResult>();
  let sinceTextBeat = 0;
  let sinceCanvas = 0;
  let lastChapterIdx = -1;
  let lastDeviceKind: string | null = null;
  let consecutiveSpine = 0;
  let devicesUsed = 0;
  const maxDevices = Math.max(2, Math.round(beats.length / 4));
  const activeVisuals: string[] = [];

  // Every beat that could hold a device is asked about up front in one batched Jev request.
  // Whether a candidate is finally used still depends on the running device budget below, so a
  // few answers may go unused; that is cheaper than one round-trip per beat.
  const candidateStates = new Map<number, ShotVisualState>();
  beats.forEach((beat, i) => {
    const dur = shotDurations[i];
    if (options.textOnly) return;
    if (options.lookPlan) {
      const planned = plannedShots.get(`beat-${String(i + 1).padStart(2, "0")}`);
      if (planned?.treatment !== "device") return;
    }
    if (!options.lookPlan && (footageIndices.has(i) || buildTextBlocks(beat.onscreen).length === 0 || dur < 4 || dur > 25)) return;
    candidateStates.set(i, {
      visual: beat.visual,
      narration: beat.narration,
      onscreen: beat.onscreen,
      sceneTitle: beat.sectionTitle,
      durationSec: dur,
      wantsFootage: false,
    });
  });
  const candidateOrder = [...candidateStates.keys()];
  const prefetched = await prefetchShotVisualAnswers(
    candidateOrder.map((i) => candidateStates.get(i)!),
    jevOptions,
  );

  // Chart contents for the same candidates, also in one request: every chart kind the beat's
  // narration could support, since the final pick depends on the running rotation below.
  const beatShotId = (i: number) => `beat-${String(i + 1).padStart(2, "0")}`;
  const deviceRequests = candidateOrder
    .map((i) => ({
      key: beatShotId(i),
      narration: beats[i].narration,
      onscreen: beats[i].onscreen,
      sceneTitle: beats[i].sectionTitle,
      kinds: AUTHORED_DEVICES.filter((v) => (!options.lookPlan || plannedShots.get(beatShotId(i))?.device === v) && narrationSupportsVisual(v, beats[i].narration)),
    }))
    .filter((r) => r.kinds.length > 0);
  const authoredDevices: AuthoredDevices =
    options.deviceCaller && deviceRequests.length
      ? await authorDeviceData(deviceRequests, options.deviceCaller)
      : { blocks: new Map(), refusals: new Map() };
  const deviceReports = new Map<string, DeviceReport>();

  for (let i = 0; i < beats.length; i++) {
    const beat = beats[i];
    const dur = shotDurations[i];
    const chapterIdx = chapterIndexBySection.get(beat.sectionIndex) ?? 0;
    const isChapterStart = chapterIdx !== lastChapterIdx;
    lastChapterIdx = chapterIdx;

    const nodeId = nodeIdBySection.get(beat.sectionIndex) ?? nodeIds[0];
    const nodeIndex = Math.max(0, nodeIds.indexOf(nodeId));

    const textBlocks = buildTextBlocks(beat.onscreen);
    const wantsFootage = footageIndices.has(i);
    const shotId = beatShotId(i);

    // Runsheet timing boundaries: 70s threshold leaves room before the 90s schema limit.
    const textBeatDue = sinceTextBeat + dur > 70;
    const canvasDue = sinceCanvas + dur > 70;

    const planned = plannedShots.get(shotId);
    if (options.lookPlan && !planned) throw new Error(`look plan has no treatment for ${shotId}`);
    const deviceEligible = !options.textOnly && (options.lookPlan ? planned?.treatment === "device" :
      !wantsFootage && textBlocks.length > 0 && dur >= 4 && dur <= 25 && devicesUsed < maxDevices && !canvasDue);

    let deviceBlocks: Block[] | null = null;
    if (deviceEligible) {
      const state: ShotVisualState = {
        visual: beat.visual,
        narration: beat.narration,
        onscreen: beat.onscreen,
        activeVisuals: [...activeVisuals],
        sceneTitle: beat.sectionTitle,
        durationSec: dur,
        wantsFootage,
      };
      const slot = prefetched ? candidateOrder.indexOf(i) : -1;
      const namedVisual = planned?.device;
      const selected = prefetched && slot >= 0
        ? resolveShotVisual(prefetched[slot], state, jevOptions)
        : await selectShotVisual(state, jevOptions);
      // Keep Jev's gated runner-ups for inspection, while the accepted plan owns the device shown.
      const decision: ShotVisualResult = options.lookPlan
        ? { ...selected, rawChoice: namedVisual, visual: choiceKindForReport(namedVisual), source: "heuristic-fallback", fallbackReason: "device named by look plan" }
        : selected;
      shotVisuals.set(shotId, decision);
      const choice = decision.visual;
      const repeatsLast = lastDeviceKind !== null && choice.toLowerCase() === lastDeviceKind.toLowerCase();
      const data = authoredDevices.blocks.get(`${shotId}:${choice}`);
      const authored = options.lookPlan
        ? buildPlannedDevice(namedVisual, beat, data)
        : repeatsLast ? [] : buildBlocksForShotVisual(choice, beat.narration, beat.onscreen, data);
      if (AUTHORED_DEVICES.includes(choice)) {
        const refusal = authoredDevices.refusals.get(`${shotId}:${choice}`);
        deviceReports.set(shotId, repeatsLast
          ? { kind: choice, state: "refused", reason: "same chart kind as the shot before" }
          : data
          ? { kind: choice, state: "authored" }
          : refusal
            ? { kind: choice, state: "refused", reason: refusal }
            : { kind: choice, state: "not-authored", reason: options.deviceCaller ? "the narration has no cue for this chart" : "no chart data model is configured" });
      }
      if (authored.some((b) => (SHOT_COMPLEX_VISUALS as readonly string[]).includes(b.c) || (options.lookPlan && (b.c === "CodeBlock" || b.c === "ProgressBar")))) {
        deviceBlocks = authored;
        devicesUsed += 1;
        activeVisuals.push(choice);
        if (activeVisuals.length > 8) activeVisuals.shift();
      }
    }

    let stage: Shot["stage"];
    let blocks: Block[];

    if (planned) {
      stage = planned.treatment === "scene" ? "none" : "frame";
      blocks = planned.treatment === "scene" ? [] : textBlocks;
      if (planned.treatment === "device") {
        if (deviceBlocks) {
          stage = "inset";
          blocks = deviceBlocks;
        } else {
          const reason = deviceReports.get(shotId)?.reason ?? "the named device has no honest narrated data";
          deviceReports.set(shotId, { kind: choiceKindForReport(planned.device), state: "refused", reason: `${reason}; using scene+card` });
        }
      }
      if (!blocks.length) stage = "none";
    } else if (wantsFootage) {
      stage = "frame";
      blocks = [
        {
          c: "AnalogyInset",
          caption: fitText(beat.onscreen[0] || beat.sectionTitle, 80) || "B-roll",
          fullScreenHero: true,
        },
      ];
    } else if (deviceBlocks) {
      stage = "anchor";
      blocks = deviceBlocks;
    } else if (textBlocks.length > 0 && (isChapterStart || textBeatDue || !canvasDue)) {
      stage = "frame";
      blocks = textBlocks;
    } else {
      stage = "none";
      blocks = [];
    }

    // Mirror the schema's device rotation: only a DEVICE_BLOCKS entry sets it, a frame or spine
    // shot resets it, and an anchor shot without one (StatCounter) leaves it alone.
    // A footage AnalogyInset may follow any beat, so a device-less anchor right after one is
    // staged as a frame to reset the rotation instead of chaining AnalogyInset into itself.
    const schemaDevice = blocks.find((b) => (DEVICE_BLOCKS as readonly string[]).includes(b.c))?.c ?? null;
    if (!schemaDevice && stage === "anchor" && lastDeviceKind === "AnalogyInset") stage = "frame";
    lastDeviceKind = schemaDevice ?? (stage === "anchor" ? lastDeviceKind : null);

    consecutiveSpine = stage === "none" ? consecutiveSpine + 1 : 0;
    const look: Shot["look"] =
      stage === "none" ? spineLook(nodes, nodeIndex, Math.min(3, consecutiveSpine)) : nodeId;
    const zoom =
      stage === "none" ? Math.max(0.6, 1 - 0.1 * consecutiveSpine) : stage === "anchor" ? 1.05 : 1;
    const move: Shot["move"] = i === 0 || isChapterStart ? "cut" : stage === "none" ? "zoom-out" : "pan";

    shots.push({
      id: shotId,
      ch: uniqueChapters[chapterIdx],
      dur: gridDurations[i],
      stage,
      look,
      move,
      drift: true,
      zoom,
      scriptText: beat.narration,
      ...(beat.visual ? { visualDirection: beat.visual } : {}),
      ...(wantsFootage ? { needsFootage: true } : {}),
      blocks,
    });

    if (wantsFootage) {
      footage.push({
        shotId,
        prompt: beat.visual || beat.narration,
        seconds: Math.min(maxFootageSec, Math.max(3, dur + FOOTAGE_HEADROOM_SEC)),
      });
    }

    sinceTextBeat = stage === "frame" ? 0 : sinceTextBeat + dur;
    sinceCanvas = stage === "none" ? 0 : sinceCanvas + dur;
  }

  const sumSec = gridDurations.reduce((a, b) => a + b, 0);
  const totalSec = voiceOff ? sumSec : Number(sumSec.toFixed(3));
  // Planned films start on a scene, even while their artwork is still waiting for the designer.
  const scene = options.lookPlan ? {
    schemaVersion: "1.0.0", sceneId: slug, fps, durationFrames: Math.round(totalSec * fps),
    audioSource: voiceOff ? "none" : `videos/${slug}/voiceover.wav`, audioDurationMs: Math.round(totalSec * 1000),
    sceneSize: { w: 1920, h: 1920 },
    background: { assetId: "background", svgSource: `videos/${slug}/${DEFAULT_BACKGROUND_FILE}`,
      position: { x: 960, y: 960 }, scale: 4.8, rotation: 0, opacity: 1 },
    props: [], actors: [],
  } : undefined;
  // The user's chosen accent wins over the look plan's, which wins over the default theme's accent.
  const accent = options.theme?.accent ?? options.lookPlan?.film?.palette?.accent ?? DEFAULT_PROJECT_ACCENT;
  const film = parseFilm({
    id: slug,
    title: options.title,
    fps,
    accent,
    theme: { background: (options.theme?.background ?? "smooth-dark") as BackgroundPreset, fontFamily: "geist", accent, ...(options.theme ? { accentChosen: true } : {}) },
    chapters: uniqueChapters,
    canvas: { nodes, edges },
    ...(scene ? { scene } : {}),
    shots,
    ...(!voiceOff ? { voiceover: { src: `videos/${slug}/voiceover.wav`, volume: 1, durationSec: totalSec } } : {}),
    ...(options.production ? { production: options.production } : {}),
    ...(typeof options.production?.background === "object" ? { plainGround: { reason: options.production.background.plain } } : {}),
    captions: productionCaptionsOff(options.production) ? "off" : "bottom",
    ...(options.music ? { music: options.music } : {}),
  });

  return { film, footage, shotVisuals, deviceReports };
}
