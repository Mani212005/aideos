/**
 * File Description: Behavioural tests of the Render IR emitter through its public interface: the emitted document validates and spans the delivered video; every element track reproduces the scene compiler's state at every frame, holding the story's last frame through the end card; the end card's slow push scales the stage and the text cards together; text cards appear with their shots and keep the last one under the end card; headline words enter in order, wrap inside the stage and the accent word's underline draws from the left; a counter shows each value once and lands on its target; the narration follows the soundtrack's head and tail ramps; a music section that starts after frame 0 keys its envelope in film frames; a library effect's envelope ducks under the measured speech; and a film the native renderer cannot draw is refused with every reason.
 * Film-only native support checks are compared with IR validation for picture properties and asset IDs, and reject malformed animation timelines.
 * Inputs and outputs: the synthetic scene film in backend/testSupport/nativeSceneFilm.ts and a fake measurer -> asserted IR values.
 * Used by: npm test (Node test runner).
 */

import "../testSupport/fixtureVideosDir";
import { test } from "node:test";
import assert from "node:assert/strict";
import { compileScene } from "../../src/dl/scene/compile";
import type { Scene } from "../../src/dl/scene/types";
import { buildTimeline } from "../../src/dl/camera";
import { voiceLevel } from "../../src/dl/audio/ducking";
import { buildVoiceTimeline } from "../../src/dl/audio/voiceActivity";
import { dbGain, effectDuckGain, effectGain, soundtrackItem, mixSections, sectionEnvelope, speechGain } from "../../src/dl/audio/sectionMixer";
import { effectHeardAt } from "../exportGate/sound";
import { keepEffectRules, normalizeFilmSoundtrack } from "../../src/dl/schema";
import { CONVERTED_LAYER_IDS, convertFilmToLayeredFilm, convertLayeredFilmToFilm, defaultTimelineLayers } from "../../src/dl/convertFilm";
import { quantize, SVG_ANIMATABLE_PROPERTIES } from "../../src/dl/scene/svgAnimation";
import { DOT_RESOURCE_HASH } from "../../src/dl/scene/rigs/registry";
import { emitRenderIr, nativeSupport, NativeUnsupportedError, type NativeFormat } from "./emit";
import { sampleTrack } from "./emitTracks";
import type { Keyframe, Node, RenderIr } from "./schema";
import { fakeMeasurer, nativeSceneFilm, NATIVE_SVG_SOURCES } from "../testSupport/nativeSceneFilm";
import type { Film } from "../../src/dl/schema";
import { captionWordsForFilm } from "../../src/dl/captionsParser";
import { deliveryTimeline } from "../../src/dl/delivery";
import { validateRenderIr } from "./validate";

/** Emits one format of a film with the fake measurer and identity path resolution. */
function emit(film: Film, format: NativeFormat = "long"): RenderIr {
  return emitRenderIr({ film, format, svgSources: NATIVE_SVG_SOURCES, measure: fakeMeasurer(), resolvePath: (p) => `/repo/${p}` }).ir;
}

/** Every node of a tree, depth first. */
function nodes(list: Node[]): Node[] {
  return list.flatMap((n) => (n.kind === "group" ? [n, ...nodes(n.children)] : [n]));
}

/** The node with an id, or a failed assertion. */
function byId(ir: RenderIr, id: string): Node {
  const found = nodes([...ir.stage, ...ir.overlay]).find((n) => n.id === id);
  assert.ok(found, `no node ${id}`);
  return found;
}

/** A node track's value at a frame (the node's static value when no track drives it). */
function trackAt(n: Node, property: string, frame: number, fallback: number): number {
  const t = "tracks" in n ? n.tracks.find((k) => k.property === property) : undefined;
  return t ? sampleTrack(t.keyframes as Keyframe[], frame) : fallback;
}

test("the emitted document validates and spans the story plus the end card", () => {
  const film = nativeSceneFilm();
  for (const format of ["long", "reel"] as const) {
    const ir = emit(film, format);
    const delivery = deliveryTimeline(film, format);
    assert.equal(ir.film.durationFrames, delivery.totalFrames);
    assert.deepEqual(Object.keys(ir.formats), [format]);
    const rail = byId(ir, "rail");
    assert.deepEqual(rail.visible, { fromFrame: 0, toFrame: delivery.card!.from }, "the rail leaves with the story");
    assert.equal(rail.kind === "rail" && rail.progressFrames, delivery.storyFrames, "the reel bar fills over the story");
    const endCard = byId(ir, "end-card");
    assert.deepEqual(endCard.visible, { fromFrame: delivery.card!.from, toFrame: delivery.totalFrames });
    assert.equal(endCard.kind, "endCard");
    if (endCard.kind === "endCard") {
      assert.deepEqual([endCard.monoFont, endCard.chipFont, endCard.surface, endCard.hairline, endCard.muted], ["mono-400", "mono-700", "#141416", "#F5F5F51A", "#8A8A8E"], "the theme's own end card faces and colours");
    }
    if (rail.kind === "rail") {
      assert.deepEqual(rail.chapters.map((c) => [c.title, c.startFrame]), [["Arrival", 0], ["Count", 180]], "one rail chapter per film chapter, from its first cut");
    }
  }
});

test("showRail false leaves out the chapter rail node and nothing else, as Film.tsx drops the rail for Remotion's showRail prop", () => {
  const film = nativeSceneFilm({ captions: "auto", subtitles: true });
  for (const format of ["long", "reel"] as const) {
    const input = { film, format, svgSources: NATIVE_SVG_SOURCES, measure: fakeMeasurer(), resolvePath: (p: string) => `/repo/${p}` };
    const byDefault = emitRenderIr(input).ir;
    assert.deepEqual(emitRenderIr({ ...input, showRail: true }).ir, byDefault, "the rail shows by default");
    assert.equal(byDefault.overlay.filter((n) => n.kind === "rail").length, 1);
    const railOff = emitRenderIr({ ...input, showRail: false }).ir;
    assert.equal(nodes(railOff.overlay).filter((n) => n.kind === "rail").length, 0, `no rail in the ${format} document`);
    assert.deepEqual(railOff, { ...byDefault, overlay: byDefault.overlay.filter((n) => n.kind !== "rail") }, "the same document, the same schema version, less the rail");
  }
});

test("element tracks reproduce the scene compiler at every frame and hold the story's last frame", () => {
  const film = nativeSceneFilm();
  const scene = film.scene as unknown as Scene;
  const compiled = compileScene(scene, { clockMs: 0 });
  const ir = emit(film);
  const storyLast = deliveryTimeline(film, "long").storyFrames - 1;
  const node = byId(ir, "asset-probe");
  assert.equal(node.kind, "svg");
  if (node.kind !== "svg") return;
  const slots: Array<[string, string]> = [];
  for (const t of node.elementTracks) slots.push([t.target, t.property]);
  assert.ok(slots.length >= 9, "every driven slot has a track");
  let compared = 0;
  for (let f = 0; f < ir.film.durationFrames; f++) {
    const states = compiled.frames[Math.min(f, storyLast)].entities.find((e) => e.entityId === "probe")!.elementStates!;
    for (const t of node.elementTracks) {
      const raw: number = sampleTrack(t.keyframes, f);
      const value = t.property === "opacity" || t.property === "drawOn" ? quantize(Math.min(1, Math.max(0, raw))) : quantize(raw);
      const expected: number = (states[t.target] as unknown as Record<string, number>)[t.property];
      assert.equal(value, expected, `${t.target}.${t.property} at frame ${f}`);
      compared++;
    }
  }
  assert.ok(compared > 1000);
  const origins = new Map(node.elementTracks.filter((t) => t.origin).map((t) => [t.target, t.origin]));
  assert.deepEqual(origins.get("bar"), { x: 100, y: 100 });
  assert.deepEqual(origins.get("arm"), { x: 20, y: 0 });
  assert.ok(node.elementTracks.every((t) => t.origin === undefined || ["scaleX", "scaleY", "rotate"].includes(t.property)), "only scale and rotate carry an origin");
  const dot = node.elementTracks.find((t) => t.target === "dot" && t.property === "translateX")!;
  assert.ok(dot.keyframes.length < 10, `adjacent clips stay sparse (${dot.keyframes.length} keyframes)`);
});

test("the end card's slow push scales the stage and the text cards together about the frame centre", () => {
  const film = nativeSceneFilm();
  const ir = emit(film);
  const card = deliveryTimeline(film, "long").card!;
  const zoom = ir.camera!.zoom;
  const overlay = byId(ir, "story-overlay");
  for (const f of [0, card.from - 1]) {
    assert.equal(sampleTrack(zoom, f), 1);
    assert.equal(trackAt(overlay, "scale", f, 1), 1);
  }
  const end = ir.film.durationFrames - 1;
  const push = 1 + 0.01 * Math.min(1, (end - card.from) / card.durationInFrames);
  assert.ok(Math.abs(sampleTrack(zoom, end) - push) < 1e-12);
  assert.ok(Math.abs(trackAt(overlay, "scale", end, 1) - push) < 1e-12);
  assert.ok(Math.abs(trackAt(overlay, "x", end, 0) - 960 * (1 - push)) < 1e-9, "scaled about the frame centre");
  assert.ok(Math.abs(trackAt(overlay, "y", end, 0) - 540 * (1 - push)) < 1e-9);
});

test("text cards appear with their shots and the last one stays under the end card", () => {
  const film = nativeSceneFilm();
  const ir = emit(film);
  const timeline = buildTimeline(film);
  const cards = (byId(ir, "story-overlay") as Extract<Node, { kind: "group" }>).children;
  assert.deepEqual(cards.map((c) => c.id), ["card-0", "card-2", "card-3"], "only frame shots with blocks get a card");
  assert.deepEqual(cards[0].visible, { fromFrame: timeline[0].from, toFrame: timeline[0].to });
  assert.deepEqual(cards[2].visible, { fromFrame: timeline[3].from, toFrame: ir.film.durationFrames });
});

test("headline words enter in order, wrap inside the stage, and the accent underline draws from the left", () => {
  const ir = emit(nativeSceneFilm());
  const word = (i: number, suffix = "") => byId(ir, `card-0-b0-w${i}${suffix}`) as Extract<Node, { kind: "text" }>;
  const [hello, core, tail] = [word(0), word(1, "-core"), word(2)];
  assert.equal(core.text, "native", "the accent word's core");
  assert.equal(hello.text, "Hello,", "punctuation stays with its word");
  assert.equal(core.color, "#635BFF");
  assert.equal(tail.color, "#F5F5F5");
  // Each word fades in from 0 and lands 70 ms after the previous one.
  assert.equal(trackAt(hello, "opacity", 0, 1), 0);
  assert.equal(trackAt(hello, "opacity", 30, 1), 1);
  assert.ok(trackAt(hello, "opacity", 5, 1) > trackAt(core, "opacity", 5, 1), "the first word leads");
  assert.ok(trackAt(hello, "y", 1, 0) > 0 && trackAt(hello, "y", 30, 1) === 0, "words rise into place");
  const underline = byId(ir, "card-0-b0-w1-underline");
  assert.equal(trackAt(underline, "scaleX", 7, 1), 0, "the underline waits for its word");
  assert.equal(trackAt(underline, "scaleX", 29, 0), 1);
  const mid = trackAt(underline, "scaleX", 12, 1);
  assert.equal(underline.kind, "rect");
  const box = (underline as Extract<Node, { kind: "rect" }>).placement.long!;
  assert.ok(mid > 0 && mid < 1);
  assert.ok(Math.abs(trackAt(underline, "x", 12, 0) - ((mid - 1) * box.w) / 2) < 1e-9, "the left edge stays put while it grows");
  // The closing line is wider than the stage, so it wraps: as in TextReveal (rows flex-start in a block centred in the
  // stage), every row starts at the stage's left edge.
  const closing = nodes(ir.overlay).filter((n): n is Extract<Node, { kind: "text" }> => n.kind === "text" && n.id.startsWith("card-3-"));
  const rows = [...new Set(closing.map((n) => n.placement.long!.y))];
  assert.ok(rows.length >= 2, "the long line wraps");
  for (const y of rows) {
    const row = closing.filter((n) => n.placement.long!.y === y);
    const left = Math.min(...row.map((n) => n.placement.long!.x));
    const right = Math.max(...row.map((n) => n.placement.long!.x + n.placement.long!.w - n.placement.long!.fontSize));
    assert.ok(left >= 96 && right <= 1920 - 96 + 1e-6, "rows stay inside the stage margins");
    assert.ok(Math.abs(left - 96) < 1e-6, "every row starts at the stage's left edge");
  }
});

test("a counter shows each value once, contiguously, and lands on its target", () => {
  const film = nativeSceneFilm();
  const ir = emit(film);
  const counter = byId(ir, "card-2-b0") as Extract<Node, { kind: "group" }>;
  const timeline = buildTimeline(film);
  const groups = counter.children;
  assert.equal(groups[0].visible!.fromFrame, timeline[2].from);
  for (let i = 1; i < groups.length; i++) assert.equal(groups[i].visible!.fromFrame, groups[i - 1].visible!.toFrame, "values follow one another");
  assert.equal(groups[groups.length - 1].visible!.toFrame, timeline[2].to);
  const values = groups.map((g) => Number(((g as Extract<Node, { kind: "group" }>).children[0] as Extract<Node, { kind: "text" }>).text));
  assert.deepEqual(values, [...values].sort((a, b) => a - b), "the count only rises");
  assert.equal(values[values.length - 1], 22);
  const last = (groups[groups.length - 1] as Extract<Node, { kind: "group" }>).children.map((c) => (c as Extract<Node, { kind: "text" }>).text);
  assert.deepEqual(last, ["22", "TRANSMITTER POWER", "watts"]);
});

test("the narration follows the soundtrack's head and tail ramps", () => {
  const film = nativeSceneFilm({ voiceover: { src: "videos/native-probe/voiceover.wav", volume: 0.8 } });
  const result = emitRenderIr({ film, format: "long", svgSources: NATIVE_SVG_SOURCES, measure: fakeMeasurer(), resolvePath: (p) => `/repo/${p}` });
  const story = deliveryTimeline(film, "long").storyFrames;
  const [clip] = result.ir.audio;
  assert.equal(clip.gain, 1);
  for (const f of [0, 3, 6, 50, story - 12, story - 5, story]) {
    assert.ok(Math.abs(sampleTrack(clip.gainEnvelope, f) - voiceLevel(f, 0.8, story)) < 1e-12, `frame ${f}`);
  }
  assert.ok(result.files.some((f) => f.path === "audio/voiceover.wav" && "from" in f && f.from === "/repo/videos/native-probe/voiceover.wav"));
});

test("a music section that starts after frame 0 keys its gain envelope in film frames", () => {
  const film = nativeSceneFilm({
    soundtrack: {
      sections: [{ item: "mk-556", from: 0, to: 6 }, { item: "mk-615", from: 6, to: 12.5 }],
      speech: [{ startSec: 1, endSec: 4 }, { startSec: 7, endSec: 10 }],
    },
  });
  assert.deepEqual(nativeSupport(film, "long"), []);
  const ir = emit(film);
  const delivery = deliveryTimeline(film, "long");
  const soundtrack = normalizeFilmSoundtrack(film);
  const story = delivery.storyFrames;
  const voice = buildVoiceTimeline(soundtrack.speech.map((i) => ({ startSec: i.startSec, endSec: Math.min(i.endSec, story / film.fps) })));
  const sections = mixSections(soundtrack, delivery);
  assert.equal(sections.length, 2);
  const late = sections[1];
  assert.ok(late.from > 0);
  const clip = ir.audio.find((c) => c.id === "music-1");
  assert.ok(clip);
  assert.equal(clip.startFrame, late.from);
  assert.equal(clip.gainEnvelope[0].frame, late.from);
  assert.equal(clip.gainEnvelope[clip.gainEnvelope.length - 1].frame, late.from + late.durationInFrames);
  for (let f = late.from; f < late.from + late.durationInFrames; f++) {
    const expected = late.gain * sectionEnvelope(late, f - late.from) *
      (late.duck ? speechGain(f / film.fps, voice, soundtrack.mix, story / film.fps) : dbGain(soundtrack.mix.musicOnlyGainDb));
    assert.ok(Math.abs(sampleTrack(clip.gainEnvelope, f) - Math.min(4, expected)) < 1e-9, `film frame ${f}`);
  }
});

test("a transition effect's gain envelope ducks under the measured speech, as the Remotion mixer plays it", () => {
  const film = nativeSceneFilm({
    soundtrack: {
      sections: [{ item: "mk-556", from: 0, to: 6 }, { item: "mk-615", from: 6, to: 12.5 }],
      speech: [{ startSec: 1, endSec: 4 }, { startSec: 7, endSec: 10 }],
      // One cut inside a phrase that runs into the gap, one in the gap that runs into the next phrase.
      sfx: [{ item: "sweep-tech", timeSec: 3, gainDb: 0, event: "chapter-cut" }, { item: "sweep-tech", timeSec: 5, gainDb: 0, event: "chapter-cut" },
        // A UI cue cued to a spoken word is not a transition, so it keeps its capped level under the speech.
        { item: "ui-select", timeSec: 2, gainDb: 0, event: "element-enter" }],
    },
  });
  const ir = emit(film);
  const soundtrack = normalizeFilmSoundtrack(film);
  const story = deliveryTimeline(film, "long").storyFrames;
  const voice = buildVoiceTimeline(soundtrack.speech.map((i) => ({ startSec: i.startSec, endSec: Math.min(i.endSec, story / film.fps) })));
  const g = effectGain(soundtrack.sfx[0], soundtrack.mix, (soundtrack.narrationPeakDb ?? -1) + 20 * Math.log10(film.voiceover?.volume ?? 1));
  const at = (id: string, sec: number) => {
    const clip = ir.audio.find((c) => c.id === id);
    assert.ok(clip, id);
    return sampleTrack(clip.gainEnvelope, Math.round(sec * film.fps));
  };
  const ducked = g * dbGain(soundtrack.mix.duckDb);
  assert.ok(Math.abs(at("sfx-0", 3.5) - ducked) < 1e-9, "an effect inside a phrase sits at the speech duck");
  assert.ok(Math.abs(at("sfx-0", 5) - g) < 1e-9 && Math.abs(at("sfx-1", 6) - g) < 1e-9, "in a gap the effect keeps its capped level");
  assert.ok(Math.abs(at("sfx-1", 7.2) - ducked) < 1e-9, "the next line ducks the effect that started in the gap");
  const uiGain = effectGain(soundtrack.sfx[2], soundtrack.mix, (soundtrack.narrationPeakDb ?? -1) + 20 * Math.log10(film.voiceover?.volume ?? 1));
  assert.ok(Math.abs(at("sfx-2", 2.5) - uiGain) < 1e-9, "a UI cue under speech is not ducked");
  for (const id of ["sfx-0", "sfx-1", "sfx-2"]) {
    const clip = ir.audio.find((c) => c.id === id)!;
    const sfx = soundtrack.sfx[Number(id.slice(4))];
    const gain = id === "sfx-2" ? uiGain : g;
    for (let f = clip.startFrame; f < clip.startFrame + clip.durationFrames; f++) {
      const expected = Math.min(4, gain * effectDuckGain(sfx, f / film.fps, voice, soundtrack.mix));
      assert.ok(Math.abs(sampleTrack(clip.gainEnvelope, f) - expected) < 1e-9, `${id} film frame ${f}`);
    }
  }
});

// Captain's round-2 fault list of 2026-12-25: "late effects". paper-slide holds 0.14 s of near silence before its paper is heard.
test("a recorded effect is heard on the frame of its change, not after the silence at the start of its file", () => {
  const cue = { item: "paper-slide", timeSec: 3, gainDb: 0, event: "element-enter" } as const;
  const soundtrack = { sections: [{ item: "mk-556", from: 0, to: 12.5 }], speech: [], sfx: [cue, { ...cue, timeSec: 5, src: "videos/own/paper.wav" }] };
  const audio = emit(nativeSceneFilm({ soundtrack })).audio;
  const [library, own] = ["sfx-0", "sfx-1"].map((id) => audio.find((clip) => clip.id === id)!);
  assert.equal(library.startFrame, 90);
  assert.ok(library.sourceStartMs >= 100 && library.sourceStartMs <= 180, `the file starts playing at ${library.sourceStartMs} ms, so its paper is heard late`);
  assert.equal(own.sourceStartMs, 0, "a file the film brings itself plays from its start");
});

test("the measurer is asked once, for exactly the vendored fonts", () => {
  const seen: Parameters<ReturnType<typeof fakeMeasurer>>[0][] = [];
  emitRenderIr({ film: nativeSceneFilm(), format: "reel", svgSources: NATIVE_SVG_SOURCES, measure: fakeMeasurer(seen), resolvePath: (p) => `/repo/${p}` });
  assert.equal(seen.length, 1);
  assert.deepEqual([...new Set(seen[0].fonts.map((f) => f.path))].sort(), ["/repo/native/fonts/Geist-latin.ttf", "/repo/native/fonts/JetBrainsMono-latin.ttf"]);
  assert.ok(seen[0].runs.some((r) => r.text === "native"));
});

test("a film the native renderer cannot draw is refused with every reason", () => {
  const base = nativeSceneFilm();
  assert.deepEqual(nativeSupport(base, "long"), []);
  const unsupported: Film = {
    ...nativeSceneFilm({
      captions: "auto",
      subtitles: true,
      voiceover: { src: "videos/native-probe/voiceover.wav", volume: 1, words: [] },
    }),
    // Even when an unparsed film bypasses filmSchema with a source-less AnalogyInset on an inset stage, nativeSupport refuses both.
    shots: [{ ...base.shots[0], stage: "inset", blocks: [{ c: "AnalogyInset", caption: "A picture", fullScreenHero: true }] }, ...base.shots.slice(1)],
  };
  const reasons = nativeSupport(unsupported, "long");
  assert.ok(reasons.some((r) => r.includes('stage "inset"')), reasons.join("\n"));
  assert.ok(reasons.some((r) => r.includes("AnalogyInset")), reasons.join("\n"));
  assert.throws(
    () => emitRenderIr({ film: unsupported, format: "long", svgSources: NATIVE_SVG_SOURCES, measure: fakeMeasurer(), resolvePath: (p) => p }),
    (e: unknown) => e instanceof NativeUnsupportedError && e.reasons.length === reasons.length,
  );
  // Since Phase 2 step P2.2c a node-graph film (no scene) is drawn natively with the flat camera, and since P2.3 through a CSS 3D angle too.
  const nodeGraph = nativeSceneFilm();
  delete (nodeGraph as { scene?: unknown }).scene;
  assert.deepEqual(nativeSupport(nodeGraph, "reel"), []);
  const perspective = { ...nodeGraph, theme: { ...nodeGraph.theme, cameraAngle: "isometric" } } as typeof nodeGraph;
  assert.deepEqual(nativeSupport(perspective, "reel"), []);
  // The textures are measured over node-graph films (P2.4a, P2.4b) and vector scene films (P2.4c): the same film on the blueprint theme is drawn with each canvas.
  const blueprintScene = nativeSceneFilm({ theme: { ...base.theme, background: "blueprint" } });
  assert.deepEqual(nativeSupport(blueprintScene, "long"), []);
  const blueprintGraph = nativeSceneFilm({ theme: { ...base.theme, background: "blueprint" } });
  delete (blueprintGraph as { scene?: unknown }).scene;
  assert.deepEqual(nativeSupport(blueprintGraph, "long"), []);
  const three = nativeSceneFilm();
  (three.scene as { renderer?: string }).renderer = "three";
  assert.ok(nativeSupport(three, "long").some((r) => r.includes("Three stage with no 3D prop objects")));
});

// A drawn film with a title the owner laid over it showed "Preview failed: the emitted Render IR is invalid" and could not be exported (seen in the Studio, 2026-12-26).
test("a title over a drawn film is emitted as a document that the renderer reads", () => {
  const film = nativeSceneFilm({ overlayClips: [{ id: "clip-title", kind: "text", position: 0, start: 0, end: 1, opacity: 1, payload: { text: "Wait for it", size: "headline" } }] });
  for (const format of ["long", "reel"] as const) {
    assert.deepEqual(nativeSupport(film, format), []);
    emitRenderIr({ film, format, svgSources: NATIVE_SVG_SOURCES, measure: fakeMeasurer(), resolvePath: (p) => `/repo/${p}`, probeImage: () => { throw new Error("a title has no picture"); } });
  }
});

// Builds the measured inset form (scene film, counter shot 2 as an inset on a cut, or the shot at `index`) and applies one change to the inset shot.
function insetFilm(change: (shot: Record<string, unknown>) => void, noScene = false, index = 2) {
  const film = nativeSceneFilm();
  const shots = film.shots.map((s) => ({ ...s })) as unknown as Record<string, unknown>[];
  shots[index].stage = "inset";
  change(shots[index]);
  const out = { ...film, shots: shots as unknown as typeof film.shots };
  if (noScene) delete (out as { scene?: unknown }).scene;
  return out;
}

test("an inset panel is drawn natively only in the measured forms, every other form is refused by name (P2.6a, P2.6b)", () => {
  assert.deepEqual(nativeSupport(insetFilm(() => {}), "long"), []);
  const firstReasons = nativeSupport(insetFilm((s) => { s.blocks = [{ c: "StatCounter", to: 22, label: "transmitter power", format: "plain", suffix: " watts" }]; }, false, 0), "long");
  // P2.6b measured the first-shot inset (drawn still, as a cut) behind the inset_panel journey: it is native.
  assert.deepEqual(firstReasons, []);
  const emptyReasons = nativeSupport(insetFilm((s) => { s.blocks = []; }), "long");
  assert.ok(emptyReasons.some((r) => r.includes('stage "inset"') && r.includes("no block")), emptyReasons.join("\n"));
  const graphReasons = nativeSupport(insetFilm(() => {}, true), "long");
  assert.ok(graphReasons.some((r) => r.includes('stage "inset"') && r.includes("node-graph film")), graphReasons.join("\n"));
  // P2.6b measured an inset that opens on a camera move (its open and close fade) behind the inset_panel journey: it is native.
  // The probe's "closing" shot already opens on a pan (a pan shot cannot start the "Count" chapter): it takes the counter.
  const moved = nativeSceneFilm();
  const movedShots = moved.shots.map((s) => ({ ...s })) as unknown as Record<string, unknown>[];
  movedShots[3] = { ...movedShots[3], stage: "inset", blocks: movedShots[2].blocks };
  movedShots[2] = { ...movedShots[2], stage: "none", blocks: [] };
  assert.equal(movedShots[3].move, "pan");
  assert.deepEqual(nativeSupport({ ...moved, shots: movedShots as unknown as typeof moved.shots }, "long"), []);
});

// Replaces the inset probe shot's blocks (and optionally its stage) with the given blocks.
function stackFilm(blocks: unknown[], stage: "inset" | "frame" = "inset") {
  return insetFilm((s) => { s.blocks = blocks; s.stage = stage; });
}

const NAMED_LAYERS = ["Cache", { label: "Router", dim: "x4" }, "Queue", { label: "Model", dim: "8 GPU" }, "Reply"];

test("a named LayerStack that is too tall for its inset is refused by its reason, and one under a headline on the frame stage is drawn since slice 5b (P2.5c)", () => {
  for (const format of ["long", "reel"] as const) {
    assert.deepEqual(nativeSupport(stackFilm([{ c: "LayerStack", bottomLabel: "Request", topLabel: "Reply", layers: NAMED_LAYERS }]), format), [], `${format}: fixture inset shape`);
    assert.deepEqual(nativeSupport(stackFilm([{ c: "TextReveal", text: "Eight layers deep", size: "headline", accentWord: "layers" }, { c: "LayerStack", count: 8, bottomLabel: "Input", topLabel: "Output" }], "frame"), format), [], `${format}: fixture headline shape`);
    const tall = nativeSupport(stackFilm([{ c: "LayerStack", layers: Array.from({ length: 24 }, (_, i) => `L${i}`) }]), format);
    assert.ok(tall.some((r) => r.includes("24 named bars") && r.includes("clips the overflow")), `${format}: ${tall.join("; ")}`);
    const named = nativeSupport(stackFilm([{ c: "TextReveal", text: "Five layers", size: "headline", accentWord: "layers" }, { c: "LayerStack", layers: NAMED_LAYERS }], "frame"), format);
    // Slice 5b measured a named stack under a headline (multi_block.journey.ts): its share of the column is checked when the column is laid out.
    assert.deepEqual(named, [], `${format}: ${named.join("; ")}`);
  }
});

test("picture animation support agrees with the emitted IR validator for every scene property", () => {
  const film = nativeSceneFilm();
  const asset = film.scene!.props[0];
  delete asset.svgSource;
  asset.raster = { src: "backend/testSupport/fixtures/picture.png", width: 100, height: 100, sha256: "a".repeat(64) };
  asset.animation = { timelineId: "picture-motion", clips: [{ clipId: "motion", targets: [asset.assetId], property: "translateX", from: 1, to: 1, startFrame: 0, durationFrames: 20 }] };
  for (const format of ["long", "reel"] as const) {
    const baseline = emit(film, format);
    for (const property of SVG_ANIMATABLE_PROPERTIES) {
      const candidate = structuredClone(baseline);
      const picture = nodes(candidate.stage).find((node) => node.kind === "image");
      assert.ok(picture && picture.kind === "image");
      picture.elementTracks[0].property = property;
      // Uniform `scale` is allowed in the film and expanded by emitTracks into scaleX + scaleY in /15 IR.
      const expected = property === "scale" ? true : validateRenderIr(candidate).ok;
      if (property === "scale") assert.equal(validateRenderIr(candidate).ok, false, "/15 narrows out uniform scale on image elementTracks");
      asset.animation.clips[0].property = property;
      const reasons = nativeSupport(film, format);
      assert.equal(reasons.length === 0, expected, `${format}: ${property}`);
      if (!expected) assert.ok(reasons.some((reason) => reason.includes(property)), `${format}: ${property}: ${reasons.join("; ")}`);
      asset.animation.clips[0].property = "translateX";
    }
  }
});

test("asset id support agrees with validation of generated asset and node ids", () => {
  const film = nativeSceneFilm();
  const baseline = emit(film);
  for (const id of ["plain", "a-b_1.2", "space here", "slash/here", "accent-é"]) {
    const candidate = structuredClone(baseline);
    const svg = candidate.assets.find((asset) => asset.id === "svg-probe");
    const node = nodes(candidate.stage).find((item) => item.id === "asset-probe");
    assert.ok(svg && node && node.kind === "svg");
    svg.id = `svg-${id}`;
    node.id = `asset-${id}`;
    node.asset = svg.id;
    film.scene!.props[0].assetId = id;
    const reasons = nativeSupport(film, "long");
    const accepted = validateRenderIr(candidate).ok;
    assert.equal(reasons.length === 0, accepted, id);
    if (!accepted) assert.ok(reasons.some((reason) => reason.includes(id) && reason.includes("cannot be used")), `${id}: ${reasons.join("; ")}`);
  }
});

test("an asset id shared by two assets is refused before emission, as IR validation would reject it", () => {
  const film = nativeSceneFilm();
  const scene = film.scene!;
  assert.deepEqual(nativeSupport(film, "long"), []);
  const duplicate = structuredClone(scene.props[0]);
  scene.props.push(duplicate);
  const reasons = nativeSupport(film, "long");
  assert.ok(reasons.some((reason) => reason.includes(duplicate.assetId) && reason.includes("more than one asset")), reasons.join("; "));
  assert.throws(() => emit(film), (error: unknown) => error instanceof NativeUnsupportedError && error.reasons.includes(reasons[0]));
});

test("film-only timeline validation reports malformed clips before emission", () => {
  const film = nativeSceneFilm();
  const asset = film.scene!.props[0];
  asset.animation!.clips[0].durationFrames = film.scene!.durationFrames + 1;
  const reasons = nativeSupport(film, "long");
  assert.ok(reasons.some((reason) => reason.includes("dot-in") && reason.includes("past the scene length")), reasons.join("; "));
  assert.throws(() => emit(film), (error: unknown) => error instanceof NativeUnsupportedError && error.reasons.includes(reasons[0]));
});

test("a picture clip targeting a different element is refused before emission", () => {
  const film = nativeSceneFilm();
  const asset = film.scene!.props[0];
  delete asset.svgSource;
  asset.raster = { src: "backend/testSupport/fixtures/picture.png", width: 100, height: 100, sha256: "a".repeat(64) };
  asset.animation = { timelineId: "picture-motion", clips: [{ clipId: "bad-target", targets: ["missing"], property: "opacity", from: 0, to: 1, startFrame: 0, durationFrames: 20 }] };
  const reasons = nativeSupport(film, "reel");
  assert.ok(reasons.some((reason) => reason.includes("bad-target") && reason.includes('Target element id "missing"')), reasons.join("; "));
});

test("burned-in captions are emitted as the film's words with its per-shot placement, so a captioned film is no longer refused", () => {
  const base = nativeSceneFilm({ captions: "auto", subtitles: true });
  for (const format of ["long", "reel"] as const) {
    assert.deepEqual(nativeSupport(base, format), []);
    const ir = emit(base, format);
    const node = byId(ir, "captions");
    assert.equal(node.kind, "captions");
    if (node.kind !== "captions") return;
    const spoken = captionWordsForFilm(base);
    assert.ok(spoken.length > 0);
    const total = deliveryTimeline(base, format).totalFrames;
    assert.deepEqual(node.words, spoken.filter((w) => w.startFrame < total).map((w) => ({ text: w.text, startFrame: w.startFrame, endFrame: Math.min(total, w.endFrame) })));
    assert.equal(node.font, "geist-600");
    assert.equal(node.color, "#FFFFFF");
    assert.equal(node.highlightColor, "#635BFF");
    const size = Math.round(1080 * 0.042);
    assert.equal(node.placement[format]?.fontSize, size);
    // Captain's reel caption safe-zone rule: widescreen defaults to (0.5, 0.78), 9:16 reel defaults to (0.45, 0.5).
    const expectedSpan = format === "reel" ? { fromFrame: 0, x: 0.45, y: 0.5 } : { fromFrame: 0, x: 0.5, y: 0.78 };
    assert.deepEqual(node.placement[format]?.spans, [expectedSpan]);
    // Captions draw above the rail and the end card and under the edge hairline, as Film.tsx orders them.
    const order = ir.overlay.map((n) => n.id);
    assert.ok(order.indexOf("captions") > order.indexOf("rail"));
    assert.equal(order[order.length - 1], "edge-hairline");
  }
});

test("a shot's own caption placement becomes a span from that shot's first frame, and only changes make spans", () => {
  const base = nativeSceneFilm({ captions: "auto", subtitles: true });
  const film = nativeSceneFilm({
    captions: "auto",
    subtitles: true,
    captionPlacement: { long: { x: 0.5, y: 0.7, locked: false } },
    shots: base.shots.map((s, i) => (i === 2 ? { ...s, captionPlacement: { long: { x: 0.3, y: 0.2, w: 0.5, locked: true } } } : s)),
  });
  const timeline = buildTimeline(film);
  const node = byId(emit(film, "long"), "captions");
  assert.equal(node.kind, "captions");
  if (node.kind !== "captions") return;
  const spans = node.placement.long?.spans ?? [];
  assert.equal(spans.length, 3);
  assert.deepEqual(spans[0], { fromFrame: 0, x: 0.5, y: 0.7 });
  assert.equal(spans[1].fromFrame, timeline[2].from);
  assert.equal(spans[1].x, 0.3);
  assert.equal(spans[1].y, 0.2);
  assert.ok(typeof spans[1].w === "number");
  assert.equal(spans[2].fromFrame, timeline[3].from);
  assert.deepEqual({ x: spans[2].x, y: spans[2].y }, { x: 0.5, y: 0.7 });
});

test("captions off or subtitles false emit no captions node", () => {
  assert.equal(nodes(emit(nativeSceneFilm()).overlay).some((n) => n.kind === "captions"), false);
  assert.equal(nodes(emit(nativeSceneFilm({ captions: "off", subtitles: true })).overlay).some((n) => n.kind === "captions"), false);
  assert.equal(nodes(emit(nativeSceneFilm({ captions: "auto", subtitles: false })).overlay).some((n) => n.kind === "captions"), false);
  const prodOff = nativeSceneFilm({ captions: "bottom", subtitles: true, production: { captions: "off" } });
  assert.deepEqual(captionWordsForFilm(prodOff), []);
  assert.equal(nodes(emit(prodOff).overlay).some((n) => n.kind === "captions"), false);
  assert.equal(nativeSceneFilm({ captions: "kinetic" }).captions, "bottom");
  assert.equal(nativeSceneFilm({ captions: "auto" }).captions, "bottom");
});

test("scene art may set words in any typeface that ships, and the export brings that font along", () => {
  const fontFiles = (family: string): string[] => {
    const svgSources = Object.fromEntries(Object.entries(NATIVE_SVG_SOURCES).map(([file, svg]) => [file, svg.replace("</svg>", `<text id="set-words" font-family="${family}">well</text></svg>`)]));
    return emitRenderIr({ film: nativeSceneFilm(), format: "long", svgSources, measure: fakeMeasurer(), resolvePath: (p) => p }).files.map((file) => file.path).filter((file) => file.startsWith("fonts/"));
  };
  assert.deepEqual(fontFiles("Geist, Source Serif 4"), ["fonts/Geist-latin.ttf", "fonts/JetBrainsMono-latin.ttf"], "only the first name of a list counts");
  assert.deepEqual(fontFiles("Geist"), ["fonts/Geist-latin.ttf", "fonts/JetBrainsMono-latin.ttf"]);
  assert.deepEqual(fontFiles("Source Serif 4"), ["fonts/Geist-latin.ttf", "fonts/JetBrainsMono-latin.ttf", "fonts/SourceSerif4-Italic-latin.ttf"]);
});

test("a new transition stays audible below continuous synthetic speech without remixing saved effects", () => {
  const film = nativeSceneFilm({
    voiceover: { src: "synthetic.wav", volume: 1 },
    soundtrack: {
      sections: [{ item: "mk-556", from: 0, to: 12.5 }],
      narrationPeakDb: -4,
      speech: [{ startSec: 0, endSec: 12 }],
      sfx: [{ item: "sweep-tech", timeSec: 3, gainDb: 0, event: "chapter-cut" }],
    },
  });
  const toneDb = (peak: number) => {
    const samples = Array.from({ length: 4800 }, (_, i) => peak * Math.sin(2 * Math.PI * 220 * i / 48000));
    return 10 * Math.log10(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
  };
  const voice = toneDb(dbGain(-4));
  const level = (score: Film) => {
    const clip = emit(score).audio.find((c) => c.id === "sfx-0")!;
    return toneDb(sampleTrack(clip.gainEnvelope, clip.startFrame) * dbGain(soundtrackItem("sweep-tech").loudness.truePeakDb));
  };
  const old = level(film);
  assert.equal(level(keepEffectRules(film, film)), old);
  const current = level(keepEffectRules(film, nativeSceneFilm()));
  assert.ok(current <= voice - 7.99);
  const windows = (db: number) => Array(500).fill(db);
  assert.ok(effectHeardAt({ voiceDb: windows(voice), musicDb: windows(voice - 18), effectsDb: windows(current) }, 3),
    `transition ${current.toFixed(1)} dB, voice ${voice.toFixed(1)} dB`);
  assert.ok(Math.abs(current - old - 18) < 0.01);
});

test("film caption size fits two lines in either format and usual preserves the original picture", () => {
  const film = nativeSceneFilm({ captions: "auto", subtitles: true });
  for (const format of ["long", "reel"] as const) {
    const legacy = emit(film, format);
    assert.deepEqual(emit({ ...film, captionSize: "usual" }, format), legacy);
    assert.ok(!("fitWords" in byId(legacy, "captions")));
    for (const [captionSize, size] of [["small", 36], ["large", 65]] as const) {
      const node = byId(emit({ ...film, captionSize }, format), "captions");
      assert.equal(node.kind, "captions");
      if (node.kind !== "captions") return;
      const placement = node.placement[format]!;
      assert.equal(node.fitWords, true);
      assert.equal(placement.fontSize, size);
      const bottom = format === "reel" ? 1920 * 0.6 : 1080 - 96;
      assert.ok(placement.spans[0].y * (format === "reel" ? 1920 : 1080) + 26 + 2 * (size * 1.35 + 8) <= bottom);
    }
  }
});

test("scene films emit film.videoClips with crop, trim, speed, opacity, synced sound, and PR 1030 effects", () => {
  const probe1620 = {
    sha256: "a".repeat(64),
    width: 1620,
    height: 1080,
    pts: Array.from({ length: 300 }, (_, i) => i * 512),
    timeBase: [1, 30 * 512] as [number, number],
    color: { matrix: "bt709" as const, range: "limited" as const },
    sound: true,
  };
  const base = nativeSceneFilm({ captions: "auto", subtitles: true });
  const film: Film = {
    ...base,
    scene: {
      ...base.scene!,
      camera: {
        keyframes: [
          { frame: 0, center: { x: 960, y: 960 }, zoom: 1, rotation: 0 },
          { frame: 60, center: { x: 960, y: 960 }, zoom: 1, rotation: 12, easing: "linear" },
          { frame: 120, center: { x: 960, y: 960 }, zoom: 1, rotation: 0, easing: "linear" },
        ],
      },
    },
    effects: {
      shutter: { samples: 4, angle: 180 },
      transition: { kind: "fade", direction: "in", startFrame: 0, durationFrames: 15, color: "#000000" },
      titles: [{
        text: "INTRO",
        fromFrame: 0,
        toFrame: 60,
        x: 0.5,
        y: 0.25,
        size: 0.08,
        color: "#FFFFFF",
        glyphTracks: [{ glyph: 0, property: "opacity", keyframes: [{ frame: 0, value: 0, ease: "linear" }, { frame: 15, value: 1 }] }],
      }],
    },
    videoClips: [
      {
        id: "intro-speaker",
        src: "videos/demo/footage/speaker.mp4",
        position: 0,
        start: 1,
        end: 3,
        speed: 1.5,
        opacity: 1,
        volume: 0.9,
      },
      {
        id: "pip-mid",
        src: "videos/demo/footage/speaker.mp4",
        position: 4,
        start: 0,
        end: 2,
        opacity: 0.65,
        volume: 0,
        muted: true,
        fit: "contain",
        crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
        frame: { x: 0.6, y: 0.1, w: 0.35, h: 0.35 },
      },
      {
        id: "hidden-clip",
        src: "videos/demo/footage/speaker.mp4",
        position: 1,
        start: 0,
        end: 1,
        opacity: 0,
        volume: 0,
      },
    ],
  };

  for (const format of ["long", "reel"] as const) {
    const res = emitRenderIr({
      film,
      format,
      svgSources: NATIVE_SVG_SOURCES,
      measure: fakeMeasurer(),
      resolvePath: (p) => `/repo/${p}`,
      probeFootage: () => probe1620,
    });
    const ir = res.ir;
    assert.equal(validateRenderIr(ir).ok, true, `${format} IR must validate`);
    assert.equal(ir.schema, "aideos.render/15", `${format} clipped video clips emit /15`);
    assert.equal(ir.transition, undefined, "stage transition is lifted over video clips to avoid double-blending");

    // Paint order: video-clips -> effect-transition -> story-overlay -> effect-title-0 -> chrome (rail, end-card, captions).
    const topIds = ir.overlay.map((n) => n.id);
    assert.ok(topIds.indexOf("video-clips") < topIds.indexOf("effect-transition"));
    assert.ok(topIds.indexOf("effect-transition") < topIds.indexOf("story-overlay"));
    assert.ok(topIds.indexOf("story-overlay") < topIds.indexOf("effect-title-0"));
    assert.ok(topIds.indexOf("effect-title-0") < topIds.indexOf("rail"));
    assert.ok(topIds.indexOf("rail") < topIds.indexOf("captions"));

    // Camera roll from PR 1030 rotates the video-clips group about frame centre.
    const group = byId(ir, "video-clips");
    assert.equal(group.kind, "group");
    assert.ok(Math.abs(trackAt(group, "rotation", 60, 0) - 12) < 1e-4);

    // Clip 0: 1620x1080 cover crop without stretching, trim start=1s speed=1.5x over [0, 60).
    const c0 = byId(ir, "video-clip-0");
    assert.equal(c0.kind, "group");
    assert.deepEqual(c0.visible, { fromFrame: 0, toFrame: 60 });
    if (c0.kind === "group") {
      assert.deepEqual(c0.clip?.[format], format === "long" ? { x: 0, y: 0, w: 1920, h: 1080 } : { x: 0, y: 0, w: 1080, h: 1920 });
    }
    const v0 = byId(ir, "video-clip-0-video");
    assert.equal(v0.kind, "video");
    if (v0.kind === "video") {
      assert.deepEqual(
        v0.placement[format],
        format === "long" ? { x: 0, y: -100, w: 1920, h: 1280 } : { x: -900, y: 0, w: 2880, h: 1920 },
      );
      assert.equal(sampleTrack(v0.frames as Keyframe[], 0), 30, "start=1s at 30fps begins at source frame 30");
      assert.equal(sampleTrack(v0.frames as Keyframe[], 20), 60, "20 film frames at 1.5x advances 30 source frames");
    }

    // Clip 1: PiP frame box + crop + contain + opacity, positioned at 4s ([120, 180)).
    const c1 = byId(ir, "video-clip-1");
    assert.equal(c1.kind, "group");
    assert.deepEqual(c1.visible, { fromFrame: 120, toFrame: 180 });
    assert.equal(c1.opacity, 0.65);

    // Clip 2: opacity 0 is skipped visually.
    assert.equal(nodes(ir.overlay).some((n) => n.id === "video-clip-2"), false);

    // Video asset deduplicated across clips.
    assert.equal(ir.assets.filter((a) => a.kind === "video").length, 1);

    // Audio is in step with clip 0 (startFrame 0, 60 frames, retimed sourceStartMs = 1000 / 1.5, gain 0.9) and muted clip 1 is silent.
    const a0 = ir.audio.find((a) => a.id === "footage-clip-0");
    assert.ok(a0);
    assert.equal(a0.startFrame, 0);
    assert.equal(a0.durationFrames, 60);
    assert.ok(Math.abs(a0.sourceStartMs - 1000 / 1.5) < 1e-4);
    assert.equal(ir.audio.find((a) => a.id === "footage-clip-1"), undefined);
  }
});

test("Card without tag omits the tag chip and CodeBlock normalizes tabs, CRLF and trailing newlines", () => {
  const base = nativeSceneFilm();
  const film: Film = {
    ...base,
    shots: [
      {
        ...base.shots[0],
        stage: "frame",
        blocks: [
          { c: "Card", title: "Worker E", body: "Tag is optional", state: "active" },
          { c: "CodeBlock", code: "fn main() {\r\n\tprintln!(\"hi\");\n}\n\n", language: "rust", caption: "main.rs" },
        ],
      },
      ...base.shots.slice(1),
    ],
  };
  assert.deepEqual(nativeSupport(film, "long"), []);
  const ir = emit(film, "long");
  const all = nodes(ir.overlay);
  assert.equal(all.some((n) => n.id.includes("chip")), false, "tagless Card omits chip nodes");
  const titleNode = all.find((n) => n.id === "card-0-b0-title");
  assert.ok(titleNode && titleNode.kind === "text" && titleNode.text === "Worker E");
  const codeLines = all.filter((n) => n.kind === "text" && /^card-0-b1-l\d+$/.test(n.id)).map((n) => (n.kind === "text" ? n.text : ""));
  assert.deepEqual(codeLines, ["fn main() {", "  println!(\"hi\");", "}"]);
});

test("Divider emits a visible horizontal rule that draws from left to right in both formats", () => {
  const base = nativeSceneFilm();
  const film: Film = {
    ...base,
    shots: [
      {
        ...base.shots[0],
        stage: "frame",
        blocks: [
          { c: "TextReveal", text: "A rule under the headline", size: "headline", accentWord: "rule" },
          { c: "Divider" },
          { c: "IconLabel", text: "Details below the line" },
        ],
      },
      ...base.shots.slice(1),
    ],
  };
  for (const format of ["long", "reel"] as const) {
    assert.deepEqual(nativeSupport(film, format), []);
    const ir = emit(film, format);
    const rule = nodes(ir.overlay).find((n) => n.id === "card-0-b1-rule");
    assert.ok(rule && rule.kind === "rect", `expected Divider rect node in ${format}`);
    assert.ok(rule.placement[format]!.w > 0 && rule.placement[format]!.h >= 2);
    assert.ok(rule.tracks.some((t) => t.property === "scaleX"), "Divider draws horizontally via scaleX");
    assert.ok(rule.tracks.some((t) => t.property === "opacity"), "Divider fades in via opacity");
  }
});

test("paper-white, parchment and charcoal emit deterministic PNG paper grain on both scene and node-graph films", () => {
  const baseScene = nativeSceneFilm();
  const baseGraph: Film = { ...baseScene, scene: undefined, shots: baseScene.shots.map((s) => ({ ...s, stage: "none" as const, blocks: [] })) };
  for (const bg of ["paper-white", "parchment", "charcoal"] as const) {
    const sceneRes = emitRenderIr({ film: { ...baseScene, theme: { ...baseScene.theme, background: bg } }, format: "long", svgSources: NATIVE_SVG_SOURCES, measure: fakeMeasurer(), resolvePath: (p) => p });
    assert.equal(sceneRes.ir.schema, "aideos.render/15");
    assert.equal(sceneRes.ir.overlay[0]?.id, "theme-texture-hold", `scene film on ${bg} places paper grain at base of overlay`);
    const sceneGrainAsset = sceneRes.ir.assets.find((a) => a.id === "img-theme-texture");
    assert.ok(sceneGrainAsset && sceneGrainAsset.kind === "image");
    const sceneGrainFile = sceneRes.files.find((f) => f.path === sceneGrainAsset.path);
    assert.ok(sceneGrainFile && "bytes" in sceneGrainFile && sceneGrainFile.bytes.length > 1000);

    const graphRes = emitRenderIr({ film: { ...baseGraph, theme: { ...baseGraph.theme, background: bg } }, format: "long", svgSources: {}, measure: fakeMeasurer(), resolvePath: (p) => p });
    assert.equal(graphRes.ir.underlay?.[0]?.id, "theme-texture-hold", `node-graph film on ${bg} places paper grain in underlay`);
    const graphGrainAsset = graphRes.ir.assets.find((a) => a.id === "img-theme-texture");
    assert.ok(graphGrainAsset && graphGrainAsset.kind === "image");
    assert.equal(graphGrainAsset.sha256, sceneGrainAsset.sha256, "same deterministic grain PNG on scene and node-graph films");
  }
  const darkScene = emit(nativeSceneFilm({ theme: { background: "smooth-dark", accent: "#635BFF" } }));
  assert.equal(nodes(darkScene.overlay).some((n) => n.id === "theme-texture"), false, "smooth-dark emits no paper grain");
});

test("hidden and muted lanes control stage, cards, overlays, captions and audio in emitted IR", () => {
  const base = nativeSceneFilm({
    captions: "auto",
    subtitles: true,
    voiceover: { src: "voice.wav", volume: 1 },
    endCardVoice: { src: "cta.wav", durationSec: 2, text: "Subscribe", fingerprint: "fp-1", words: [{ word: "Subscribe", start: 0, end: 1 }] },
    soundtrack: {
      sections: [{ item: "mk-556", from: 0, to: 12.5 }],
      narrationPeakDb: -4,
      speech: [{ startSec: 0, endSec: 12 }],
      sfx: [{ item: "sweep-tech", timeSec: 3, gainDb: 0, event: "chapter-cut" }],
    },
    audioClips: [
      { id: "clip-ext-0", src: "ext.wav", position: 1, start: 0, end: 2, volume: 1, channel: "external" },
    ],
    overlayClips: [
      { id: "ov-text-1", kind: "text", position: 1, start: 0, end: 3, opacity: 1, payload: { text: "Hello", size: "headline" } },
    ],
  });
  const emitWithOverlay = (film: Film) =>
    emitRenderIr({
      film,
      format: "long",
      svgSources: NATIVE_SVG_SOURCES,
      measure: fakeMeasurer(),
      resolvePath: (p) => p,
      probeImage: () => ({ sha256: "0".repeat(64), facts: { ok: false, reason: "unused" } }),
    }).ir;

  // Baseline has stage, cards, overlay clip, captions, and all audio buses.
  const full = emitWithOverlay(base);
  assert.ok(full.stage.length > 0);
  assert.ok(nodes(full.overlay).some((n) => n.id === "story-overlay"));
  assert.ok(nodes(full.overlay).some((n) => n.id === "overlay-clips"));
  assert.ok(nodes(full.overlay).some((n) => n.kind === "captions"));
  assert.ok(full.audio.some((a) => a.id === "voiceover"));
  assert.ok(full.audio.some((a) => a.id === "end-card-voice"));
  assert.ok(full.audio.some((a) => a.id.startsWith("music-")));
  assert.ok(full.audio.some((a) => a.id.startsWith("sfx-")));
  assert.ok(full.audio.some((a) => a.id.startsWith("external-clip-")));

  // Hiding the Scenes lane removes stage art and shot cards, while keeping overlays and captions.
  const hiddenScenes = emitWithOverlay({
    ...base,
    layers: defaultTimelineLayers().map((l) => (l.id === CONVERTED_LAYER_IDS.animation ? { ...l, hidden: true } : l)),
  });
  assert.equal(hiddenScenes.stage.length, 0);
  assert.equal(nodes(hiddenScenes.overlay).some((n) => n.id === "story-overlay"), false);
  assert.ok(nodes(hiddenScenes.overlay).some((n) => n.id === "overlay-clips"));
  assert.ok(nodes(hiddenScenes.overlay).some((n) => n.kind === "captions"));

  // Hiding the Subtitles lane omits burned-in captions.
  const hiddenSubs = emitWithOverlay({
    ...base,
    layers: defaultTimelineLayers().map((l) => (l.id === CONVERTED_LAYER_IDS.subtitles ? { ...l, hidden: true } : l)),
  });
  assert.equal(nodes(hiddenSubs.overlay).some((n) => n.kind === "captions"), false);

  // Hiding an on-demand lane (Text Overlays) survives LayeredFilm round-trip and omits overlay clips.
  const layered = convertFilmToLayeredFilm(base);
  const hiddenOverlayFilm = convertLayeredFilmToFilm(
    {
      ...layered,
      layers: layered.layers.map((l) => (l.id === CONVERTED_LAYER_IDS.text ? { ...l, hidden: true } : l)),
    },
    base,
  );
  assert.equal(hiddenOverlayFilm.layers?.find((l) => l.id === CONVERTED_LAYER_IDS.text)?.hidden, true);
  const hiddenOverlayIr = emitWithOverlay(hiddenOverlayFilm);
  assert.equal(nodes(hiddenOverlayIr.overlay).some((n) => n.id === "overlay-clips"), false);

  // Muting audio lanes omits their respective IR audio clips.
  const mutedAllAudio = convertLayeredFilmToFilm(
    {
      ...layered,
      layers: layered.layers.map((l) =>
        l.id === CONVERTED_LAYER_IDS.voiceover ||
        l.id === CONVERTED_LAYER_IDS.music ||
        l.id === CONVERTED_LAYER_IDS.sfx ||
        l.id === CONVERTED_LAYER_IDS.footage
          ? { ...l, muted: true }
          : l,
      ),
    },
    base,
  );
  const silentIr = emitWithOverlay(mutedAllAudio);
  assert.deepEqual(silentIr.audio, []);

  // Partial shot hiding hides only the shots on the hidden custom lane and tracks stage opacity to 0 during them.
  const customHidden = "layer-hidden-shot";
  const partialShots = base.shots.map((s, i) => (i === 0 ? { ...s, layerId: customHidden } : s));
  const partialIr = emitWithOverlay({
    ...base,
    shots: partialShots,
    layers: [
      ...defaultTimelineLayers(),
      { id: customHidden, number: 12, label: "Hidden Shot", locked: false, hidden: true, muted: false, height: 56 },
    ],
  });
  const tl = buildTimeline({ ...base, shots: partialShots });
  assert.equal(nodes(partialIr.overlay).some((n) => n.id === "card-0"), false);
  assert.ok(nodes(partialIr.overlay).some((n) => n.id === "card-2"));
  const visGroup = partialIr.stage[0];
  assert.equal(visGroup.kind, "group");
  if (visGroup.kind === "group") {
    const opTrack = visGroup.tracks.find((t) => t.property === "opacity")!;
    assert.equal(sampleTrack(opTrack.keyframes, tl[0].from), 0);
    assert.equal(sampleTrack(opTrack.keyframes, tl[1].from), 1);
    assert.equal(sampleTrack(opTrack.keyframes, tl[2].from), 1);
  }
});

test("node-graph films emit film.videoClips above the canvas while keeping their underlay texture", () => {
  const probe1620 = {
    sha256: "b".repeat(64),
    width: 1620,
    height: 1080,
    pts: Array.from({ length: 180 }, (_, i) => i * 512),
    timeBase: [1, 30 * 512] as [number, number],
    color: { matrix: "bt709" as const, range: "limited" as const },
    sound: true,
  };
  const base = nativeSceneFilm({ captions: "auto", subtitles: true });
  const nodeGraphBase: Film = { ...base, theme: { ...base.theme, background: "blueprint" } };
  delete (nodeGraphBase as { scene?: unknown }).scene;
  const film: Film = {
    ...nodeGraphBase,
    videoClips: [
      {
        id: "ng-intro",
        src: "videos/demo/footage/speaker.mp4",
        position: 0,
        start: 0,
        end: 2.5,
        opacity: 1,
        volume: 0.85,
      },
    ],
  };

  for (const format of ["long", "reel"] as const) {
    assert.deepEqual(nativeSupport(film, format), [], `${format} node-graph film with videoClips must be supported`);
    const res = emitRenderIr({
      film,
      format,
      svgSources: NATIVE_SVG_SOURCES,
      measure: fakeMeasurer(),
      resolvePath: (p) => `/repo/${p}`,
      probeFootage: () => probe1620,
    });
    const ir = res.ir;
    assert.equal(validateRenderIr(ir).ok, true, `${format} IR must validate`);
    assert.equal(ir.schema, "aideos.render/15");
    assert.ok((ir.underlay?.length ?? 0) > 0, `${format} node-graph blueprint texture stays in underlay`);
    const topIds = ir.overlay.map((n) => n.id);
    assert.ok(topIds.includes("video-clips"), `${format} emits video-clips group`);
    assert.ok(topIds.indexOf("video-clips") < topIds.indexOf("story-overlay"));
    assert.ok(topIds.indexOf("story-overlay") < topIds.indexOf("rail"));
    assert.ok(ir.audio.some((a) => a.id === "footage-clip-0"), `${format} mixes clip audio`);
  }
});

test("lower-third, kicker and body text overlay clips emit valid native IR in both formats", () => {
  const film = nativeSceneFilm({
    overlayClips: [
      { id: "clip-lt", kind: "text", position: 0, start: 0, end: 3, opacity: 1, payload: { text: "Ada Lovelace", subtitle: "Chief Systems Architect", size: "kicker", position: "bottom", lowerThird: true, accentWord: "Lovelace" } },
      { id: "clip-kicker", kind: "text", position: 3, start: 0, end: 2.5, opacity: 1, payload: { text: "Chapter 01", size: "kicker", x: 0.5, y: 0.15 } },
      { id: "clip-body", kind: "text", position: 5.5, start: 0, end: 3, opacity: 1, payload: { text: "Small text overlays now render natively in preview and export.", size: "body", position: "center", accentWord: "natively" } },
    ],
  });
  for (const format of ["long", "reel"] as const) {
    assert.deepEqual(nativeSupport(film, format), []);
    const { ir } = emitRenderIr({
      film,
      format,
      svgSources: NATIVE_SVG_SOURCES,
      measure: fakeMeasurer(),
      resolvePath: (p) => p,
      probeImage: () => ({ sha256: "0".repeat(64), facts: { ok: false, reason: "unused" } }),
    });
    const all = nodes(ir.overlay);
    // Lower-third card has backdrop, left accent bar, accented title word (56px at 1080p) and subtitle (33.6px at 1080p)
    const ltBg = all.find((n) => n.id === "overlay-clip-0-bg");
    assert.ok(ltBg && ltBg.kind === "rect");
    assert.ok(all.some((n) => n.id === "overlay-clip-0-bar" && n.kind === "rect"));
    // Lower-third card must sit strictly above the chapter rail's bottom scrim in both formats.
    const rail = all.find((n) => n.id === "rail");
    assert.ok(rail && rail.kind === "rail");
    const bgBox = ltBg.placement[format]!;
    const railBox = rail.placement[format]!;
    const frameH = format === "long" ? 1080 : 1920;
    assert.ok(bgBox.y + bgBox.h <= frameH - railBox.scrimHeight, `${format}: lower-third bottom (${bgBox.y + bgBox.h}) must clear rail scrim (${frameH - railBox.scrimHeight})`);
    const ltTitle = all.find((n) => n.id === "overlay-clip-0-title-w1-core");
    assert.ok(ltTitle && ltTitle.kind === "text" && ltTitle.color === "#635BFF");
    const ltSub = all.find((n) => n.id === "overlay-clip-0-sub-w0");
    assert.ok(ltSub && ltSub.kind === "text");
    // Kicker has accent mark and uppercase mono text (33.6px at 1080p)
    assert.ok(all.some((n) => n.id === "overlay-clip-1-mark" && n.kind === "rect"));
    const kickerWord = all.find((n) => n.id === "overlay-clip-1-kicker-w0");
    assert.ok(kickerWord && kickerWord.kind === "text" && kickerWord.text === "CHAPTER");
    // Body has body-scale text with accent word (38.64px at 1080p)
    const bodyWord = all.find((n) => n.id === "overlay-clip-2-body-w5-core");
    assert.ok(bodyWord && bodyWord.kind === "text" && bodyWord.color === "#635BFF");
    if (format === "long") {
      assert.equal(ltTitle.placement.long?.fontSize, 56);
      assert.ok(Math.abs((ltSub.placement.long?.fontSize ?? 0) - 33.6) < 0.01);
      assert.ok(Math.abs((kickerWord.placement.long?.fontSize ?? 0) - 33.6) < 0.01);
      assert.ok(Math.abs((bodyWord.placement.long?.fontSize ?? 0) - 38.64) < 0.01);
    }
  }
});

test("hidden and muted lanes work with node-graph video clips, paper grain, lower-third/kicker/body overlays and Divider", () => {
  const probe1620 = {
    sha256: "c".repeat(64),
    width: 1620,
    height: 1080,
    pts: Array.from({ length: 180 }, (_, i) => i * 512),
    timeBase: [1, 30 * 512] as [number, number],
    color: { matrix: "bt709" as const, range: "limited" as const },
    sound: true,
  };
  const fakeImg = () => ({ sha256: "0".repeat(64), facts: { ok: false as const, reason: "unused" } });

  // 1. Node-graph film on paper-white with uploaded video clip: grain sits in underlay, hidden video lane hides clip, muted video lane mutes clip audio.
  const baseScene = nativeSceneFilm();
  const nodeGraphFilm: Film = {
    ...baseScene,
    scene: undefined,
    theme: { ...baseScene.theme, background: "paper-white" },
    videoClips: [
      { id: "ng-clip", src: "videos/demo/footage/clip.mp4", position: 0, start: 0, end: 2, opacity: 1, volume: 0.9 },
    ],
  };
  const ngVisible = emitRenderIr({ film: nodeGraphFilm, format: "long", svgSources: {}, measure: fakeMeasurer(), resolvePath: (p) => p, probeFootage: () => probe1620 }).ir;
  assert.equal(ngVisible.underlay?.[0]?.id, "theme-texture-hold");
  assert.ok(ngVisible.overlay.some((n) => n.id === "video-clips"));
  assert.ok(ngVisible.audio.some((a) => a.id === "footage-clip-0"));

  const ngLayered = convertFilmToLayeredFilm(nodeGraphFilm);
  const ngHiddenVideo = emitRenderIr({
    film: convertLayeredFilmToFilm(
      { ...ngLayered, layers: ngLayered.layers.map((l) => (l.id === CONVERTED_LAYER_IDS.video ? { ...l, hidden: true } : l)) },
      nodeGraphFilm,
    ),
    format: "long",
    svgSources: {},
    measure: fakeMeasurer(),
    resolvePath: (p) => p,
    probeFootage: () => probe1620,
  }).ir;
  assert.equal(ngHiddenVideo.underlay?.[0]?.id, "theme-texture-hold", "paper grain stays in underlay when video lane is hidden");
  assert.equal(ngHiddenVideo.overlay.some((n) => n.id === "video-clips"), false, "hidden video lane hides clip on node-graph film");
  assert.ok(ngHiddenVideo.audio.some((a) => a.id === "footage-clip-0"), "hiding video lane keeps clip audio until muted");

  const ngMutedVideo = emitRenderIr({
    film: convertLayeredFilmToFilm(
      { ...ngLayered, layers: ngLayered.layers.map((l) => (l.id === CONVERTED_LAYER_IDS.video ? { ...l, muted: true } : l)) },
      nodeGraphFilm,
    ),
    format: "long",
    svgSources: {},
    measure: fakeMeasurer(),
    resolvePath: (p) => p,
    probeFootage: () => probe1620,
  }).ir;
  assert.ok(ngMutedVideo.overlay.some((n) => n.id === "video-clips"), "muting video lane keeps picture");
  assert.equal(ngMutedVideo.audio.some((a) => a.id === "footage-clip-0"), false, "muted video lane mutes clip audio");

  // 2. Scene film on paper-white combining paper grain, uploaded clip, Divider card, and lower-third/kicker/body overlays.
  const combined: Film = {
    ...baseScene,
    theme: { ...baseScene.theme, background: "paper-white" },
    shots: [
      {
        ...baseScene.shots[0],
        stage: "frame",
        blocks: [
          { c: "TextReveal", text: "Combined scene", size: "headline" },
          { c: "Divider" },
          { c: "IconLabel", text: "Under rule" },
        ],
      },
      ...baseScene.shots.slice(1),
    ],
    videoClips: [
      { id: "sc-clip", src: "videos/demo/footage/clip.mp4", position: 0, start: 0, end: 2, opacity: 1, volume: 0.8 },
    ],
    overlayClips: [
      { id: "lt-1", kind: "text", position: 0, start: 0, end: 2, opacity: 1, payload: { text: "Grace Hopper", subtitle: "Rear Admiral", size: "kicker", position: "bottom", lowerThird: true } },
      { id: "k-1", kind: "text", position: 2, start: 0, end: 1.5, opacity: 1, payload: { text: "Part 1", size: "kicker", position: "top" } },
      { id: "b-1", kind: "text", position: 3.5, start: 0, end: 1.5, opacity: 1, payload: { text: "Body overlay line", size: "body", position: "center" } },
    ],
  };
  const combinedIr = emitRenderIr({ film: combined, format: "long", svgSources: NATIVE_SVG_SOURCES, measure: fakeMeasurer(), resolvePath: (p) => p, probeFootage: () => probe1620, probeImage: fakeImg }).ir;
  const topIds = combinedIr.overlay.map((n) => n.id);
  assert.equal(topIds[0], "theme-texture-hold", "paper grain sits at overlay[0], under clips and cards");
  assert.ok(topIds.indexOf("theme-texture-hold") < topIds.indexOf("video-clips"));
  assert.ok(topIds.indexOf("video-clips") < topIds.indexOf("story-overlay"));
  assert.ok(topIds.indexOf("story-overlay") < topIds.indexOf("overlay-clips"));
  assert.ok(topIds.indexOf("overlay-clips") < topIds.indexOf("rail"));
  assert.ok(nodes(combinedIr.overlay).some((n) => n.id === "card-0-b1-rule"), "Divider rule stays intact");
  assert.ok(nodes(combinedIr.overlay).some((n) => n.id === "overlay-clip-0-bg"), "lower-third emits");

  // 3. Hiding the Text Overlays lane hides lower-third, kicker and body overlays while keeping paper grain, video clip and Divider.
  const hiddenTextIr = emitRenderIr({
    film: {
      ...combined,
      layers: [
        ...defaultTimelineLayers(),
        { id: CONVERTED_LAYER_IDS.text, number: 9, label: "Text Overlays", locked: false, hidden: true, muted: false, height: 56 },
      ],
    },
    format: "long",
    svgSources: NATIVE_SVG_SOURCES,
    measure: fakeMeasurer(),
    resolvePath: (p) => p,
    probeFootage: () => probe1620,
    probeImage: fakeImg,
  }).ir;
  assert.equal(hiddenTextIr.overlay[0]?.id, "theme-texture-hold");
  assert.ok(hiddenTextIr.overlay.some((n) => n.id === "video-clips"));
  assert.ok(nodes(hiddenTextIr.overlay).some((n) => n.id === "card-0-b1-rule"));
  assert.equal(hiddenTextIr.overlay.some((n) => n.id === "overlay-clips"), false, "hidden text lane hides lower-third, kicker and body overlays");
});

test("hidden shot lanes hide stage3d objects across all-hidden, contiguous and disjoint hidden shots", () => {
  const base = nativeSceneFilm({ theme: { background: "smooth-dark", accent: "#635BFF" } });
  const make3dFilm = (look: "cel" | "dots" | "lit", shots: Film["shots"], layers?: Film["layers"]): Film => ({
    ...base,
    shots,
    ...(layers ? { layers } : {}),
    scene: {
      ...base.scene!,
      renderer: "three",
      treatment: look === "dots" ? "dots-v1" : "cel-v1",
      ...(look === "dots" ? { treatmentResourceHash: DOT_RESOURCE_HASH } : {}),
      ...(look === "lit" ? { lit: { backdropDepth: 160, softness: 14, shadowStrength: 0.45, exposure: 1 } } : {}),
      props: [],
      stageObjects: [
        { id: "hero-cube", shape: "box", size: [260, 260, 260], color: "#4A78B8", position: { x: 960, y: 960, z: 0 }, rotation: { x: 20, y: 30, z: 0 } },
      ],
    },
  });

  const hiddenLane = "layer-hidden-3d";
  const withHiddenLayer = [
    ...defaultTimelineLayers(),
    { id: hiddenLane, number: 12, label: "Hidden 3D Shot", locked: false, hidden: true, muted: false, height: 56 },
  ];

  // 1. All shots hidden removes the stage3d node and stage artwork completely.
  const allHidden = emit(
    make3dFilm("cel", base.shots, defaultTimelineLayers().map((l) => (l.id === CONVERTED_LAYER_IDS.animation ? { ...l, hidden: true } : l))),
  );
  assert.deepEqual(allHidden.stage, []);

  // 2. Contiguous leading hidden shot sets stage3d.visible to start at the first visible shot.
  const leadHiddenShots = base.shots.map((s, i) => (i === 0 ? { ...s, layerId: hiddenLane } : s));
  const tlLead = buildTimeline({ ...base, shots: leadHiddenShots });
  const leadIr = emit(make3dFilm("lit", leadHiddenShots, withHiddenLayer));
  const leadStage3d = leadIr.stage.find((n) => n.kind === "stage3d");
  assert.ok(leadStage3d && leadStage3d.kind === "stage3d");
  assert.deepEqual(leadStage3d.visible, { fromFrame: tlLead[1].from, toFrame: leadIr.film.durationFrames });
  assert.equal(leadStage3d.channels.length, 0, "contiguous visibility uses stage3d.visible without altering channels");

  // 3. Disjoint middle hidden shot (shot 0 visible, shot 1 hidden, shot 2 visible) hides 3D objects on shot 1 frames in cel, dots and lit.
  const midHiddenShots = base.shots.map((s, i) => (i === 1 ? { ...s, layerId: hiddenLane } : s));
  const tlMid = buildTimeline({ ...base, shots: midHiddenShots });
  for (const look of ["cel", "dots", "lit"] as const) {
    const midIr = emit(make3dFilm(look, midHiddenShots, withHiddenLayer));
    assert.ok(validateRenderIr(midIr).ok);
    const stage3d = midIr.stage.find((n) => n.kind === "stage3d");
    assert.ok(stage3d && stage3d.kind === "stage3d");
    const rootChannel = stage3d.channels.find((c) => c.node === "hero-cube.group.root");
    assert.ok(rootChannel && rootChannel.scale && rootChannel.position, `${look}: disjoint hidden shot emits root transform channels`);
    const visFrame = tlMid[0].from;
    const hidFrame = tlMid[1].from;
    const visAgainFrame = tlMid[2].from;
    assert.ok(rootChannel.scale[visFrame] > 1, `${look}: visible shot 0 keeps object scale`);
    assert.ok(rootChannel.scale[hidFrame] < 1e-6, `${look}: hidden shot 1 collapses object scale`);
    assert.ok(rootChannel.position[hidFrame * 3 + 2] < -10_000, `${look}: hidden shot 1 moves object behind far and backdrop planes`);
    assert.ok(rootChannel.scale[visAgainFrame] > 1, `${look}: visible shot 2 restores object scale`);
    const meshAsset = midIr.assets.find((a) => a.kind === "mesh");
    assert.ok(meshAsset && meshAsset.kind === "mesh");
    assert.ok(meshAsset.parts.some((p) => p.kind === "triangles"), `${look}: triangle mesh parts emit explicit kind: triangles`);
    assert.match(meshAsset.sha256 ?? "", /^[0-9a-f]{64}$/, `${look}: mesh asset pins exact staged bytes with sha256`);
  }
});

test("emitRenderIr pins real sha256 for svg, font, audio and mesh assets matching staged bytes", () => {
  const film = nativeSceneFilm({
    voiceover: { src: "audio/vo.wav", volume: 1 },
  });
  const fakeFileHashes: Record<string, string> = {
    "/repo/native/fonts/Geist-latin.ttf": "1".repeat(64),
    "/repo/native/fonts/JetBrainsMono-latin.ttf": "2".repeat(64),
    "/repo/audio/vo.wav": "3".repeat(64),
  };
  const res = emitRenderIr({
    film,
    format: "long",
    svgSources: NATIVE_SVG_SOURCES,
    measure: fakeMeasurer(),
    resolvePath: (p) => `/repo/${p}`,
    hashFile: (filePath) => fakeFileHashes[filePath] ?? "f".repeat(64),
  });
  assert.equal(res.ir.schema, "aideos.render/15");
  for (const kind of ["svg", "font", "audio"] as const) {
    const assets = res.ir.assets.filter((a) => a.kind === kind);
    assert.ok(assets.length > 0, `expected at least one ${kind} asset`);
    for (const asset of assets) {
      assert.match(asset.sha256 ?? "", /^[0-9a-f]{64}$/, `${kind} asset ${asset.id} must carry a 64-hex sha256`);
    }
  }
});

test("a drawing that uses a part name twice is still emitted, with the name on its first part only", () => {
  const film = nativeSceneFilm();
  const [source, drawing] = Object.entries(NATIVE_SVG_SOURCES)[0];
  const svgSources = { ...NATIVE_SVG_SOURCES, [source]: drawing.replace("</svg>", '<g id="bar"/><g id="bar"><circle id="dot" r="1"/></g></svg>') };
  const emitted = emitRenderIr({ film, format: "long", svgSources, measure: fakeMeasurer(), resolvePath: (p) => `/repo/${p}` });
  const asset = emitted.ir.assets.find((a) => a.kind === "svg" && a.id === "svg-probe");
  assert.ok(asset && asset.kind === "svg");
  assert.equal(new Set(asset.elementIds).size, asset.elementIds.length);
  const shipped = emitted.files.find((f) => f.path === asset.path);
  assert.ok(shipped && "text" in shipped);
  assert.equal(shipped.text.match(/id="bar"/g)?.length, 1);
  assert.equal(shipped.text.match(/id="dot"/g)?.length, 1);
});
