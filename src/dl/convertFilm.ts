/**
 * File Description: Lossless Bidirectional Converter between Film and LayeredFilm (Phase L-1 and Phase 0).
 * Forward conversion lays a Film out onto z-ordered layers; reverse conversion folds a LayeredFilm
 * back into the canonical Film manifest. The reverse direction accepts the originating Film as a
 * base so every field the layer model does not represent (captions, voiceover metadata, per-shot
 * footage flags, schema version) survives a round trip untouched. Audio clips that
 * the legacy `voiceover`, `music` and `sfx` summary fields cannot fully describe (because they were
 * moved, trimmed, split or imported) are written out to `audioClips`, and imported video clips or
 * standalone overlays are written out to `videoClips` and `overlayClips`, which forward conversion
 * then treats as the authority for those channels.
 * Inputs and outputs: Film or LayeredFilm data structures -> bidirectional converted Film or LayeredFilm.
 * Used by: editor/src/state/useLayeredTimeline.ts, editor/vite.config.ts, backend/editPlanner/interpreter.ts, backend/mcp/server.ts, backend/timeline/layerAssetCheck.ts.
 */

import { DEFAULT_FPS } from "./defaults";

import { keepEffectRules, type Film, type Shot, type AudioClip, type VideoClip, type OverlayClip, type Soundtrack } from "./schema";
import { soundtrackItem, soundtrackItemSrc } from "./audio/sectionMixer";
import { findRealSoundEffect } from "./audio/foleyLibrary";
import { soundtrackMixDefault } from "./schema";
import {
  EFFECTS_LANE_ID,
  type LayeredFilm,
  type Layer,
  type Clip,
  type AnimationPayload,
  type AudioPayload,
  type VideoPayload,
} from "./layeredSchema";
import { computeShotStartTimes } from "./shotTiming";
import { followCut } from "./scene/followCut";
import { generateWordsFromFilm } from "./captionsParser";
import { DEFAULT_PROJECT_ACCENT } from "../projectTheme";

/** Ids that forward conversion synthesizes from the legacy summary fields. */
const SPINE_CLIP_ID = "clip-voiceover-spine";
const MUSIC_CLIP_ID = "clip-music-main";

/** Fixed synthetic duration used for an sfx cue, which the Film schema does not store. */
const SFX_CLIP_DURATION = 1;

/** Layer ids used by the forward conversion, kept stable so films reopen with the same lanes. */
export const CONVERTED_LAYER_IDS = {
  voiceover: "layer-audio-spine",
  music: "layer-audio-music",
  sfx: EFFECTS_LANE_ID,
  footage: "layer-audio-footage",
  animation: "layer-animation-main",
  subtitles: "layer-subtitles-main",
  video: "layer-video",
  text: "layer-text-overlay",
  image: "layer-image-overlay",
} as const;

/** Default lane settings added only when a clip needs them. */
const ON_DEMAND_LAYERS = {
  [CONVERTED_LAYER_IDS.footage]: { number: 5, label: "Footage Audio", height: 48 },
  [CONVERTED_LAYER_IDS.video]: { number: 15, label: "Video Footage", height: 72 },
  [CONVERTED_LAYER_IDS.text]: { number: 16, label: "Text Overlays", height: 48 },
  [CONVERTED_LAYER_IDS.image]: { number: 17, label: "Image Overlays", height: 56 },
};
type OnDemandLayerId = keyof typeof ON_DEMAND_LAYERS;
const ON_DEMAND_LAYER_IDS = Object.keys(ON_DEMAND_LAYERS) as OnDemandLayerId[];

/** Creates a fresh lane so edits can change its number and flags. */
export function defaultOnDemandLayer(id: OnDemandLayerId): Layer {
  const { number, label, height } = ON_DEMAND_LAYERS[id];
  return { id, number, label, locked: false, hidden: false, muted: false, height };
}

/** Resolve which audio lane a channel belongs on. */
export function layerIdForChannel(channel: AudioClip["channel"] | undefined): string {
  if (channel === "music") return CONVERTED_LAYER_IDS.music;
  if (channel === "sfx") return CONVERTED_LAYER_IDS.sfx;
  if (channel === "external") return CONVERTED_LAYER_IDS.footage;
  return CONVERTED_LAYER_IDS.voiceover;
}

/** Resolve which lane an overlay clip belongs on by default. */
export function layerIdForOverlayKind(kind: OverlayClip["kind"]): string {
  if (kind === "image") return CONVERTED_LAYER_IDS.image;
  if (kind === "subtitle") return CONVERTED_LAYER_IDS.subtitles;
  return CONVERTED_LAYER_IDS.text;
}

/** Lane visibility and mute flags read from `film.layers` by preview and export alike. */
export interface FilmLaneState {
  hiddenIds: ReadonlySet<string>;
  mutedIds: ReadonlySet<string>;
  isHidden: (layerId: string) => boolean;
  isMuted: (layerId: string) => boolean;
}

/** Returns the hidden and muted lane ids declared on a film (empty sets when no layers are saved). */
export function filmLaneState(film: Pick<Film, "layers">): FilmLaneState {
  const hiddenIds = new Set<string>();
  const mutedIds = new Set<string>();
  for (const layer of film.layers ?? []) {
    if (layer.hidden) hiddenIds.add(layer.id);
    if (layer.muted) mutedIds.add(layer.id);
  }
  return {
    hiddenIds,
    mutedIds,
    isHidden: (layerId) => hiddenIds.has(layerId),
    isMuted: (layerId) => mutedIds.has(layerId),
  };
}

/** A subtitle clip whose id matches the pattern forward-conversion synthesizes from voiceover words. */
export function isDerivedSubtitleId(id: string): boolean {
  return /^clip-sub-\d+-/.test(id);
}

/** A layered clip that round-trips through `overlayClips`: text, image and standalone subtitle clips. */
type OverlaySourceClip = Extract<Clip, { kind: OverlayClip["kind"] }>;

/** Writes one layered text, image or subtitle clip back as an overlay clip, keeping its kind and payload paired. */
function toOverlayClip(c: OverlaySourceClip): OverlayClip {
  const base = {
    id: c.id,
    position: c.position,
    start: c.start,
    end: c.end,
    opacity: c.opacity ?? 1,
    layerId: c.layerId === layerIdForOverlayKind(c.kind) ? undefined : c.layerId,
  };
  switch (c.kind) {
    case "text":
      return { ...base, kind: "text", payload: c.payload };
    case "image":
      return { ...base, kind: "image", payload: c.payload };
    case "subtitle":
      return { ...base, kind: "subtitle", payload: c.payload };
  }
}

/** The lane set a film starts with before the user adds, renames or reorders any lane. */
export function defaultTimelineLayers(): Layer[] {
  return [
    { id: CONVERTED_LAYER_IDS.voiceover, number: 0, label: "Voiceover", locked: false, hidden: false, muted: false, height: 52 },
    { id: CONVERTED_LAYER_IDS.music, number: 2, label: "Music", locked: false, hidden: false, muted: false, height: 48 },
    { id: CONVERTED_LAYER_IDS.sfx, number: 4, label: "Sound Effects", locked: false, hidden: false, muted: false, height: 48 },
    { id: CONVERTED_LAYER_IDS.animation, number: 10, label: "Scenes", locked: false, hidden: false, muted: false, height: 76 },
    { id: CONVERTED_LAYER_IDS.subtitles, number: 20, label: "Subtitles", locked: false, hidden: false, muted: false, height: 48 },
  ];
}

// The library file a soundtrack item plays: its pinned copy when it has a checksum, else the item's name.
function librarySrc(entry: { item: string; sha256?: string }): string {
  return entry.sha256 ? soundtrackItemSrc(soundtrackItem(entry.item, entry.sha256)) : entry.item;
}

// The file a soundtrack effect plays.
function effectSrc(effect: Soundtrack["sfx"][number]): string {
  return effect.src || librarySrc(effect);
}

/**
 * Converts a legacy/generated Film manifest into an OpenShot-grade LayeredFilm.
 * When the film carries its own `layers` list that list is used verbatim, with any lane a clip
 * still needs appended, so user-created lanes survive a reload.
 */
export function convertFilmToLayeredFilm(film: Film): LayeredFilm {
  const fps = film.fps || DEFAULT_FPS;
  const startTimes = computeShotStartTimes(film.shots);

  const layers: Layer[] =
    film.layers && film.layers.length > 0
      ? (JSON.parse(JSON.stringify(film.layers)) as Layer[])
      : defaultTimelineLayers();

  /** Guarantee a lane exists before a clip is routed onto it, appending a default when missing. */
  const ensureLayer = (layerId: string): string => {
    if (layers.some((l) => l.id === layerId)) return layerId;
    const fallback = [...defaultTimelineLayers(), ...ON_DEMAND_LAYER_IDS.map(defaultOnDemandLayer)]
      .find((l) => l.id === layerId);
    if (fallback) {
      layers.push(fallback);
      return layerId;
    }
    // A lane referenced by a clip but missing from the manifest falls back to the scenes lane.
    return ensureLayer(CONVERTED_LAYER_IDS.animation);
  };

  const clips: Clip[] = [];
  const declaredChannels = new Set<string>();

  // 1. Audio clips. When the film carries an explicit audioClips list, that list is the authority
  //    for every channel it mentions and the legacy summary fields for those channels are skipped.
  if (film.audioClips && film.audioClips.length > 0) {
    for (const ac of film.audioClips) {
      const channel = ac.channel || "voiceover";
      declaredChannels.add(channel);
      const layerId = ensureLayer(ac.layerId ?? layerIdForChannel(channel));
      clips.push({
        id: ac.id,
        layerId,
        position: ac.position,
        start: ac.start ?? 0,
        end: ac.end,
        // Without the length of the recording, a voice that was only made shorter would look untouched and play in full after the next edit.
        ...(ac.id === SPINE_CLIP_ID && film.voiceover?.src === ac.src ? { sourceDuration: film.voiceover.durationSec } : {}),
        kind: "audio",
        payload: {
          src: ac.src,
          channel,
          speed: ac.speed,
          retimedSrc: ac.retimedSrc,
        },
        linkedClipId: ac.linkedClipId ?? null,
        volume: Math.min(2, Math.max(0, ac.volume ?? 1)),
        opacity: 1,
      });
    }
  }

  if (!declaredChannels.has("voiceover") && film.voiceover?.src) {
    const totalVoDur =
      film.voiceover.durationSec && film.voiceover.durationSec > 0
        ? film.voiceover.durationSec
        : film.shots.reduce((acc, s) => acc + (s.dur || 3), 0);
    clips.push({
      id: SPINE_CLIP_ID,
      layerId: ensureLayer(CONVERTED_LAYER_IDS.voiceover),
      position: 0,
      start: 0,
      end: totalVoDur,
      sourceDuration: film.voiceover.durationSec,
      kind: "audio",
      payload: { src: film.voiceover.src, channel: "voiceover" },
      volume: Math.min(2, Math.max(0, film.voiceover.volume ?? 1)),
      opacity: 1,
    });
  }

  // 1a. Background music sections from soundtrack.
  const hasSoundtrackSections = Boolean(film.soundtrack?.sections && film.soundtrack.sections.length > 0);
  if (hasSoundtrackSections && film.soundtrack) {
    film.soundtrack.sections.forEach((sec, idx) => {
      const sectionClipId = `clip-music-section-${idx}`;
      if (!film.audioClips?.some((ac) => ac.id === sectionClipId)) {
        const fromSec = sec.from;
        const toSec = sec.to;
        const offsetSec = sec.offsetSec ?? 0;
        clips.push({
          id: sectionClipId,
          layerId: ensureLayer(CONVERTED_LAYER_IDS.music),
          position: fromSec,
          start: offsetSec,
          end: offsetSec + Math.max(0.01, toSec - fromSec),
          kind: "audio",
          payload: {
            src: sec.src || librarySrc(sec),
            channel: "music",
            duckUnderVoiceover: sec.duckUnderVoiceover ?? true,
            role: sec.role,
            itemId: sec.item,
            crossfadeSec: sec.crossfadeSec,
          },
          volume: Math.min(2, Math.max(0, sec.volume ?? 1)),
          opacity: 1,
        });
      }
    });
  }

  // Synthesize background music unless already present as the synthetic clip id, preserving additional music clips.
  const hasMusicClip = film.audioClips?.some((ac) => ac.id === MUSIC_CLIP_ID);
  if (!hasMusicClip && !hasSoundtrackSections && film.music?.src) {
    const totalDur = film.shots.reduce((acc, s) => acc + (s.dur || 3), 0);
    clips.push({
      id: MUSIC_CLIP_ID,
      layerId: ensureLayer(CONVERTED_LAYER_IDS.music),
      position: 0,
      start: 0,
      end: totalDur,
      kind: "audio",
      payload: {
        src: film.music.src,
        channel: "music",
        duckUnderVoiceover: film.music.duckUnderVoiceover ?? true,
      },
      volume: Math.min(2, Math.max(0, film.music.volume ?? 1)),
      opacity: 1,
    });
  }

  // 1b. Sound effects from soundtrack.
  const hasSoundtrackSfx = Boolean(film.soundtrack?.sfx && film.soundtrack.sfx.length > 0);
  if (hasSoundtrackSfx && film.soundtrack) {
    film.soundtrack.sfx.forEach((sfx, idx) => {
      const sfxId = `clip-soundtrack-sfx-${idx}`;
      if (!film.audioClips?.some((ac) => ac.id === sfxId)) {
        clips.push({
          id: sfxId,
          layerId: ensureLayer(CONVERTED_LAYER_IDS.sfx),
          position: sfx.timeSec,
          start: 0,
          end: SFX_CLIP_DURATION,
          kind: "audio",
          payload: {
            src: effectSrc(sfx),
            channel: "sfx",
            event: sfx.event,
            itemId: sfx.item,
            gainDb: sfx.gainDb,
          },
          volume: Math.min(2, Math.max(0, sfx.volume ?? 1)),
          opacity: 1,
        });
      }
    });
  }

  // Synthesize summary sfx unless already present by id in audioClips or soundtrack.
  if (!hasSoundtrackSfx && film.sfx && film.sfx.length > 0) {
    film.sfx.forEach((sfx, idx) => {
      const sfxId = `clip-sfx-${idx}`;
      if (!film.audioClips?.some((ac) => ac.id === sfxId)) {
        clips.push({
          id: sfxId,
          layerId: ensureLayer(CONVERTED_LAYER_IDS.sfx),
          position: sfx.timeSec,
          start: 0,
          end: SFX_CLIP_DURATION,
          kind: "audio",
          payload: { src: sfx.src, channel: "sfx" },
          volume: Math.min(2, Math.max(0, sfx.volume ?? 1)),
          opacity: 1,
        });
      }
    });
  }

  // 1b. Video clips: imported footage pictures. Symmetric with the audioClips branch above.
  if (film.videoClips && film.videoClips.length > 0) {
    for (const vc of film.videoClips) {
      const layerId = ensureLayer(vc.layerId ?? CONVERTED_LAYER_IDS.video);
      clips.push({
        id: vc.id,
        layerId,
        position: vc.position,
        start: vc.start ?? 0,
        end: vc.end,
        sourceDuration: vc.sourceDuration,
        kind: "video",
        payload: {
          src: vc.src,
          width: vc.width,
          height: vc.height,
          ...(vc.fit !== undefined ? { fit: vc.fit } : {}),
          ...(vc.crop !== undefined ? { crop: vc.crop } : {}),
          ...(vc.frame !== undefined ? { frame: vc.frame } : {}),
          speed: vc.speed,
        },
        linkedClipId: vc.linkedClipId ?? null,
        volume: vc.muted ? 0 : Math.min(2, Math.max(0, vc.volume ?? 1)),
        opacity: vc.opacity ?? 1,
      });
    }
  }

  // 1c. Overlay clips: text / image / standalone-subtitle clips the shot list cannot represent.
  if (film.overlayClips && film.overlayClips.length > 0) {
    for (const oc of film.overlayClips) {
      const layerId = ensureLayer(oc.layerId ?? layerIdForOverlayKind(oc.kind));
      // Spreading the clip keeps its kind and payload paired, so the layered clip is the same kind.
      clips.push({ ...oc, layerId, start: oc.start ?? 0, opacity: oc.opacity ?? 1, volume: 1 });
    }
  }

  // 2. Animation clips, one per shot.
  for (let i = 0; i < film.shots.length; i++) {
    const shot = film.shots[i];
    const pos = shot.position ?? shot.startSec ?? startTimes[i] ?? 0;
    const dur = shot.dur || 3;

    clips.push({
      id: `clip-anim-${shot.id}`,
      layerId: ensureLayer(shot.layerId ?? CONVERTED_LAYER_IDS.animation),
      position: pos,
      start: shot.start ?? 0,
      end: (shot.start ?? 0) + dur,
      kind: "animation",
      payload: {
        shotId: shot.id,
        captionPlacement: shot.captionPlacement,
        ch: shot.ch,
        stage: shot.stage,
        look: shot.look,
        move: shot.move,
        cameraAngle: shot.cameraAngle,
        drift: shot.drift ?? false,
        zoom: shot.zoom ?? 1,
        scriptText: shot.scriptText,
        visualDirection: shot.visualDirection,
        blocks: shot.blocks || [],
      },
      opacity: 1,
      volume: 1,
    });
  }

  // 3. Subtitle clips derived from the parsed caption cues (when no explicit overlay subtitles exist).
  const hasExplicitSubtitles = Boolean(film.overlayClips?.some((oc) => oc.kind === "subtitle"));
  if (!hasExplicitSubtitles) {
    const captionWords = generateWordsFromFilm(film);
    for (let i = 0; i < captionWords.length; i++) {
      const cw = captionWords[i];
      const wStartSec = Number((cw.startFrame / fps).toFixed(3));
      const nextStartSec =
        i < captionWords.length - 1
          ? Number((captionWords[i + 1].startFrame / fps).toFixed(3))
          : Number((cw.endFrame / fps).toFixed(3));
      const cueDur = Math.max(
        0.01,
        Number(Math.min(cw.endFrame / fps - wStartSec, nextStartSec - wStartSec).toFixed(3)),
      );

      clips.push({
        id: `clip-sub-${i}-${cw.text.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
        layerId: ensureLayer(CONVERTED_LAYER_IDS.subtitles),
        position: wStartSec,
        start: 0,
        end: cueDur,
        kind: "subtitle",
        payload: { text: cw.text, startFrame: cw.startFrame, endFrame: cw.endFrame },
        opacity: 1,
        volume: 1,
      });
    }
  }

  return {
    id: film.id,
    ...(film.captions !== undefined ? { captions: film.captions } : {}),
    captionSize: film.captionSize,
    captionPlacement: film.captionPlacement,
    title: film.title,
    fps: film.fps,
    accent: film.accent ?? (typeof film.theme === "object" ? film.theme?.accent : undefined) ?? DEFAULT_PROJECT_ACCENT,
    theme: film.theme,
    canvas: film.canvas,
    chapters: film.chapters,
    layers,
    clips,
  };
}

/** True when an audio clip is exactly what forward conversion would synthesize from `voiceover`. */
function isPlainSpine(clip: Clip): boolean {
  const p = clip.payload as AudioPayload | undefined;
  const isDefaultSpeed = !p?.speed || Math.abs(p.speed - 1) < 0.001;
  const isDefaultEnd = clip.sourceDuration === undefined || Math.abs(clip.end - clip.sourceDuration) < 0.001;
  return clip.id === SPINE_CLIP_ID && clip.position === 0 && clip.start === 0 && isDefaultSpeed && isDefaultEnd;
}

/** True when an audio clip is exactly what forward conversion would synthesize from `music`. */
function isPlainMusic(clip: Clip): boolean {
  const isDefaultEnd = clip.sourceDuration === undefined || Math.abs(clip.end - clip.sourceDuration) < 0.001;
  return clip.id === MUSIC_CLIP_ID && clip.position === 0 && clip.start === 0 && isDefaultEnd;
}

/** True when an audio clip is exactly what forward conversion would synthesize from `sfx`. */
function isPlainSfx(clip: Clip): boolean {
  return /^clip-sfx-\d+$/.test(clip.id) && clip.start === 0 && clip.end === SFX_CLIP_DURATION;
}

/**
 * True when a clip id names a soundtrack music section or soundtrack effect, including the pieces a split leaves
 * (each split appends `-a`/`-b` plus four characters). The editor refuses to split or retime these.
 */
export function isSoundtrackClipId(id: string): boolean {
  return /^clip-(?:music-section|soundtrack-sfx)-\d+(?:-[ab][a-z0-9]{4})*$/.test(id);
}

// True when an audio clip represents a synthesized soundtrack section.
function isSoundtrackSectionClip(clip: Clip): boolean {
  return /^clip-music-section-\d+$/.test(clip.id);
}

// True when an audio clip represents a synthesized soundtrack sfx cue.
function isSoundtrackSfxClip(clip: Clip): boolean {
  return /^clip-soundtrack-sfx-\d+$/.test(clip.id);
}

/** True when two layer definitions share every stored property. */
function matchesLayer(a: Layer, b: Layer): boolean {
  return (
    a.number === b.number &&
    a.label === b.label &&
    a.locked === b.locked &&
    a.hidden === b.hidden &&
    a.muted === b.muted &&
    a.height === b.height
  );
}

/** True when a lane list is still exactly the derived default set, ignoring lane order. */
function isDefaultLayerSet(layers: Layer[]): boolean {
  const defaults = defaultTimelineLayers();
  const byId = new Map(defaults.map((l) => [l.id, l]));
  const onDemandById = new Map<string, Layer>(ON_DEMAND_LAYER_IDS.map((id) => [id, defaultOnDemandLayer(id)]));
  // Lanes created on demand (footage audio, video, text/image overlays) count as unchanged only
  // while they keep their default properties; hiding, muting, locking or renaming one persists it.
  let defaultCount = 0;
  for (const l of layers) {
    const onDemand = onDemandById.get(l.id);
    if (onDemand) {
      if (!matchesLayer(l, onDemand)) return false;
      continue;
    }
    const d = byId.get(l.id);
    if (!d || !matchesLayer(l, d)) return false;
    defaultCount += 1;
  }
  return defaultCount === defaults.length;
}

// An unparsed editor snapshot can still carry retired metadata until it reaches the film reader.
type FoldedFilm = Omit<Film, "shots"> & { shots: Array<Shot & { transition?: unknown }> };

/**
 * Converts a LayeredFilm back into a canonical Film manifest.
 * Pass the Film the layered copy was derived from as `base` so fields outside the layer model
 * (captions, voiceover metadata, per-shot footage flags) round trip unchanged.
 */
export function convertLayeredFilmToFilm(layeredFilm: LayeredFilm, base?: Film): FoldedFilm {
  const baseShots = new Map<string, Shot>((base?.shots ?? []).map((s) => [s.id, s]));

  const animClips = layeredFilm.clips
    .filter((c) => c.kind === "animation")
    .sort((a, b) => a.position - b.position);

  const shots: Shot[] = animClips.map((c) => {
    const p = c.payload as AnimationPayload;
    const rawDur = c.end - c.start;
    const shotId = p.shotId || c.id.replace(/^clip-anim-/, "");
    const original = baseShots.get(shotId);
    // Keep the original floating-point dur verbatim when the clip length did not change (avoid 1.1666666666666667 -> 1.167).
    const dur = original !== undefined && Math.abs(rawDur - original.dur) <= 0.0005 ? original.dur : Number(rawDur.toFixed(3));

    return {
      // Fields the layer model does not represent are carried through from the base shot.
      ...(original ?? {}),
      id: shotId,
      // Only shots dragged off the default scene lane need to record where they live, so an
      // ordinary edit does not rewrite every shot in the manifest.
      layerId: c.layerId === CONVERTED_LAYER_IDS.animation ? undefined : c.layerId,
      captionPlacement: p.captionPlacement,
      ch: p.ch,
      position: c.position,
      startSec: c.position,
      start: c.start,
      end: c.end,
      dur,
      stage: p.stage,
      look: p.look,
      move: p.move,
      cameraAngle: p.cameraAngle,
      drift: p.drift,
      zoom: p.zoom,
      scriptText: p.scriptText,
      visualDirection: p.visualDirection,
      blocks: p.blocks,
    };
  });

  const audioClipsList = layeredFilm.clips.filter((c) => c.kind === "audio").sort((a, b) => a.position - b.position);

  /** Read the channel off an audio clip payload, defaulting to the voiceover channel. */
  const channelOf = (c: Clip): AudioClip["channel"] => (c.payload as AudioPayload)?.channel ?? "voiceover";

  const voClips = audioClipsList.filter((c) => channelOf(c) === "voiceover");
  const musicClips = audioClipsList.filter((c) => channelOf(c) === "music");
  const sfxClips = audioClipsList.filter((c) => channelOf(c) === "sfx");

  // Only clips that the summary fields cannot fully describe need an explicit audioClips entry.
  const explicitClips = audioClipsList.filter(
    (c) => !(isPlainSpine(c) || isPlainMusic(c) || isPlainSfx(c) || isSoundtrackSectionClip(c) || isSoundtrackSfxClip(c)),
  );

  const audioClips: AudioClip[] | undefined =
    explicitClips.length > 0
      ? explicitClips.map((c) => {
          const p = c.payload as AudioPayload;
          return {
            id: c.id,
            src: p.src,
            position: c.position,
            start: c.start,
            end: c.end,
            volume: c.volume ?? 1,
            speed: p.speed,
            retimedSrc: p.retimedSrc,
            channel: channelOf(c),
            layerId: c.layerId === layerIdForChannel(channelOf(c)) ? undefined : c.layerId,
            linkedClipId: c.linkedClipId ?? undefined,
          };
        })
      : undefined;

  const videoClipsList = layeredFilm.clips.filter((c) => c.kind === "video").sort((a, b) => a.position - b.position);
  const videoClips: VideoClip[] | undefined =
    videoClipsList.length > 0
      ? videoClipsList.map((c) => {
          const p = c.payload as VideoPayload;
          return {
            id: c.id,
            src: p.src,
            position: c.position,
            start: c.start,
            end: c.end,
            sourceDuration: c.sourceDuration,
            width: p.width,
            height: p.height,
            ...(p.fit !== undefined ? { fit: p.fit } : {}),
            ...(p.crop !== undefined ? { crop: p.crop } : {}),
            ...(p.frame !== undefined ? { frame: p.frame } : {}),
            opacity: c.opacity ?? 1,
            volume: c.volume ?? 1,
            speed: p.speed,
            layerId: c.layerId === CONVERTED_LAYER_IDS.video ? undefined : c.layerId,
            linkedClipId: c.linkedClipId ?? undefined,
          };
        })
      : undefined;

  // Only text/image clips and *non-derived* subtitle clips need an explicit overlayClips entry;
  // a subtitle clip generated from the voiceover words stays derived and is never written out.
  const overlaySourceClips = layeredFilm.clips.filter(
    (c): c is OverlaySourceClip => c.kind === "text" || c.kind === "image" || (c.kind === "subtitle" && !isDerivedSubtitleId(c.id)),
  );
  const overlayClips: OverlayClip[] | undefined =
    overlaySourceClips.length > 0
      ? overlaySourceClips.sort((a, b) => a.position - b.position).map(toOverlayClip)
      : undefined;

  const voiceover = voClips.length > 0
    ? {
        ...(base?.voiceover ?? {}),
        src: (voClips[0].payload as AudioPayload).src,
        volume: voClips[0].volume ?? 1,
      }
    : base?.voiceover;

  const plainMusicClip = musicClips.find(isPlainMusic);
  const music = plainMusicClip
    ? {
        src: (plainMusicClip.payload as AudioPayload).src,
        volume: plainMusicClip.volume ?? 1,
        duckUnderVoiceover: (plainMusicClip.payload as AudioPayload).duckUnderVoiceover ?? true,
      }
    : undefined;

  const effects = sfxClips.filter(isSoundtrackSfxClip);
  const plainSfxClips = sfxClips.filter(isPlainSfx);
  // Once a film carries library sound effects in soundtrack.sfx, carry any legacy film.sfx clips into soundtrack.sfx
  // too so normalizeFilmSoundtrack never silences them.
  const carryLegacyIntoSoundtrack = effects.length > 0 && plainSfxClips.length > 0;
  const sfx = plainSfxClips.length > 0 && !carryLegacyIntoSoundtrack
    ? plainSfxClips.map((c) => ({
        timeSec: c.position,
        src: (c.payload as AudioPayload).src,
        volume: c.volume ?? 1,
      }))
    : undefined;

  // Effects that nobody touched keep what only the scorer writes (`generated`), so AIDeos still knows them as its own.
  const before = base?.soundtrack?.sfx ?? [];
  const effectsUntouched = !carryLegacyIntoSoundtrack && effects.length === before.length && effects.every((c) => {
    const was = before[Number(/^clip-soundtrack-sfx-(\d+)/.exec(c.id)?.[1])], p = c.payload as AudioPayload | undefined;
    return was && c.position === was.timeSec && (c.volume ?? 1) === (was.volume ?? 1) && p?.itemId === was.item && p.src === effectSrc(was) && (p.gainDb ?? 0) === (was.gainDb ?? 0);
  });

  const soundtrack: Soundtrack | undefined = base?.soundtrack || effects.length > 0
    ? {
        ...(base?.soundtrack ?? {
          sections: [],
          speech: [],
          mix: soundtrackMixDefault,
          sfx: [],
          credits: [],
        }),
        sections: base?.soundtrack
          ? musicClips.filter(isSoundtrackSectionClip).map((c) => {
              const p = c.payload as AudioPayload | undefined;
              const dur = c.end - c.start;
              const itemIdentity = p?.itemId || p?.src || c.id;
              const index = Number(/^clip-music-section-(\d+)/.exec(c.id)?.[1]);
              const origSec = base.soundtrack?.sections[index];
              const derivedSrc = origSec ? librarySrc(origSec) : undefined;
              const keepSrc = origSec?.src !== undefined || (p?.src !== undefined && p.src !== derivedSrc);
              const sha256 = origSec?.sha256;
              return {
                role: p?.role || origSec?.role || "explain",
                item: itemIdentity,
                ...(sha256 === undefined ? {} : { sha256 }),
                from: c.position,
                to: c.position + dur,
                offsetSec: c.start,
                // A clip starts where the film says; another start is the owner's own.
                ...(origSec && (origSec.startChosen || Math.abs(c.start - (origSec.offsetSec ?? 0)) > 0.001) ? { startChosen: true } : {}),
                ...(origSec?.beatShiftFrames === undefined ? {} : { beatShiftFrames: origSec.beatShiftFrames }),
                crossfadeSec: p?.crossfadeSec ?? origSec?.crossfadeSec ?? 0,
                ...(keepSrc ? { src: p?.src } : {}),
                volume: c.volume ?? 1,
                duckUnderVoiceover: p?.duckUnderVoiceover ?? origSec?.duckUnderVoiceover ?? true,
              };
            })
          : [],
        sfx: effectsUntouched && base?.soundtrack ? before : [
          ...(carryLegacyIntoSoundtrack
            ? plainSfxClips.map((c) => {
                const src = (c.payload as AudioPayload).src;
                return {
                  item: src,
                  src,
                  timeSec: c.position,
                  gainDb: 0,
                  volume: c.volume ?? 1,
                };
              })
            : []),
          ...effects.map((c) => {
            const p = c.payload as AudioPayload | undefined;
            const itemIdentity = p?.itemId || p?.src || c.id;
            const index = Number(/^clip-soundtrack-sfx-(\d+)/.exec(c.id)?.[1]);
            const candidateOrig = base?.soundtrack?.sfx[index];
            const origSfx = candidateOrig && candidateOrig.item === itemIdentity ? candidateOrig : undefined;
            const foleyItem = findRealSoundEffect(itemIdentity);
            const derivedSrc = origSfx ? librarySrc(origSfx) : foleyItem ? soundtrackItemSrc(foleyItem) : undefined;
            const keepSrc = origSfx?.src !== undefined || (p?.src !== undefined && p.src !== derivedSrc);
            const sha256 = origSfx?.sha256 ?? foleyItem?.sha256;
            const event = p?.event || origSfx?.event;
            return {
              item: itemIdentity,
              ...(sha256 === undefined ? {} : { sha256 }),
              timeSec: c.position,
              gainDb: p?.gainDb ?? origSfx?.gainDb ?? 0,
              ...(event === undefined ? {} : { event }),
              ...(keepSrc ? { src: p?.src } : {}),
              volume: c.volume ?? 1,
            };
          }),
        ].sort((a, b) => a.timeSec - b.timeSec),
      }
    : undefined;

  const film: Film = {
    ...(base ?? {}),
    id: layeredFilm.id,
    ...(layeredFilm.captions !== undefined ? { captions: layeredFilm.captions } : {}),
    captionSize: layeredFilm.captionSize,
    captionPlacement: layeredFilm.captionPlacement,
    title: layeredFilm.title,
    fps: layeredFilm.fps as 24 | 30 | 60,
    accent: layeredFilm.accent,
    theme: layeredFilm.theme,
    canvas: layeredFilm.canvas,
    chapters: layeredFilm.chapters,
    shots,
    // Lanes are only written out once they differ from the derived default set, so untouched
    // films never gain a layers block they did not ask for. When a hidden/muted default lane is
    // shown or unmuted again, drop the stale non-default base layers so the change takes effect.
    ...(isDefaultLayerSet(layeredFilm.layers)
      ? { layers: base?.layers && isDefaultLayerSet(base.layers) ? base.layers : undefined }
      : { layers: layeredFilm.layers }),
    ...(voiceover ? { voiceover } : {}),
    ...(audioClips ? { audioClips } : { audioClips: undefined }),
    ...(videoClips ? { videoClips } : { videoClips: undefined }),
    ...(overlayClips ? { overlayClips } : { overlayClips: undefined }),
    ...(music ? { music } : {}),
    ...(sfx ? { sfx } : {}),
    ...(soundtrack ? { soundtrack } : {}),
  };
  return keepEffectRules(base ? followCut(base, film) : film, base);
}
