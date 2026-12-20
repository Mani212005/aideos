/**
 * File Description: Shot-level Minute Tweaks inspector for Cinema films in Studio, supporting cue offset nudges, ground presets, cut flash, caption text/position edits, SFX gain tweaks, and fast single-shot Metal preview renders with full Studio undo/redo.
 * Inputs and outputs: open Film, active format, currentFrame, and commit callback -> interactive Cinema shot inspector sidebar.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Clapperboard, Film as FilmIcon, Loader2, Play, Sparkles, Volume2, X, Zap } from "lucide-react";
import type { Film } from "../../../../src/dl/schema";
import { rgbTupleToCss } from "../../../../src/dl/cinemaPresets";
import type { Format } from "../../formats";
import { Badge, Button, PanelBody, PanelHeader, cn } from "../ui";

/** Subset of Cinema manifest data manipulated by the browser inspector (kept free of Node imports). */
export interface BrowserCinemaCue {
  kind: "word" | "phrase" | "beat" | "time" | "afterShot" | "shotStart" | "shotEnd";
  word?: string;
  phrase?: string;
  occurrence?: number;
  anchor?: "start" | "end";
  offsetSec?: number;
  sec?: number;
  beat?: number;
  shotId?: string;
}

export interface BrowserCinemaShotManifest {
  id: string;
  startCue: BrowserCinemaCue;
  endCue?: BrowserCinemaCue;
  ground: string;
  cameraIntent: string;
  subject: string;
  flashOnCut: boolean;
  params: Record<string, unknown>;
}

export interface BrowserCinemaAudioCue {
  id: string;
  cue: BrowserCinemaCue;
  kind: string;
  gain: number;
  pan: number;
}

export interface BrowserCinemaCaption {
  id: string;
  startCue: BrowserCinemaCue;
  endCue: BrowserCinemaCue;
  text: string;
  extendTailSec: number;
}

export interface BrowserCinemaManifest {
  schema: "aideos.cinema/1";
  id: string;
  title: string;
  scene: string;
  fps: number;
  width: number;
  height: number;
  palette: Record<string, [number, number, number] | string>;
  shots: BrowserCinemaShotManifest[];
  contacts: Array<{ id: string; shotId: string; cue: BrowserCinemaCue; description: string }>;
  audioCues: BrowserCinemaAudioCue[];
  captions: BrowserCinemaCaption[];
  claims: Array<{ id: string; text: string; value: string; unit?: string; shotId?: string }>;
  score: Record<string, unknown>;
  [key: string]: unknown;
}

/** Resolved inspection payload returned by POST /api/cinema/project. */
export interface CinemaInspectResponse {
  available: boolean;
  slug: string;
  format: Format;
  independent: boolean;
  lookPreset: string | null;
  manifest: BrowserCinemaManifest | null;
  timeline: {
    fps: number;
    width: number;
    height: number;
    frameCount: number;
    durationSec: number;
    shots: Array<{
      id: string;
      index: number;
      ground: string;
      cameraIntent: string;
      subject: string;
      flashOnCut: boolean;
      startSec: number;
      endSec: number;
      durationSec: number;
      startFrame: number;
      endFrame: number;
      startCue: BrowserCinemaCue;
      captionY?: number;
    }>;
    captions: Array<{
      id: string;
      text: string;
      startSec: number;
      endSec: number;
      startFrame: number;
      endFrame: number;
    }>;
    audioCues: Array<{
      id: string;
      kind: string;
      timeSec: number;
      frame: number;
      gain: number;
      pan: number;
    }>;
  } | null;
  hudCheck: {
    passed: boolean;
    captionCollisions: number;
    focalCollisions: number;
  } | null;
}

interface ShotClipResult {
  url: string;
  shotId: string;
  startFrame: number;
  endFrame: number;
  frameCount: number;
  renderMs: number;
  backend: "metal" | "software";
}

export interface CinemaShotInspectorProps {
  film: Film;
  format: Format;
  currentFrame: number;
  readOnly: boolean;
  onSeekFrame: (frame: number) => void;
  onCommit: (nextFilm: Film, label: string) => void;
  onOpenLookScout: () => void;
  onClose: () => void;
}

// Formats a CueRef into a concise readable label for the shot inspector.
function formatCueLabel(cue: BrowserCinemaCue): string {
  switch (cue.kind) {
    case "word": {
      const off = cue.offsetSec ?? 0;
      const offStr = off === 0 ? "" : ` ${off > 0 ? "+" : ""}${off.toFixed(2)}s`;
      return `word "${cue.word ?? ""}"${offStr}`;
    }
    case "phrase":
      return `phrase "${cue.phrase ?? ""}"`;
    case "beat":
      return `beat ${cue.beat ?? 0}`;
    case "time":
      return `time ${(cue.sec ?? 0).toFixed(2)}s`;
    case "afterShot":
      return `after ${cue.shotId ?? ""}`;
    case "shotStart":
      return `start ${cue.shotId ?? ""}`;
    case "shotEnd":
      return `end ${cue.shotId ?? ""}`;
  }
}

// Converts a palette entry (RGB tuple or CSS color) into a safe CSS color string.
function swatchCss(entry: [number, number, number] | string | undefined): string {
  if (!entry) return "var(--nb-sunken-3)";
  if (typeof entry === "string") return entry;
  return rgbTupleToCss(entry);
}

// Commits an updated Cinema manifest into the open Film so Studio's global Undo/Redo tracks every tweak.
function commitCinemaManifest(
  film: Film,
  format: Format,
  nextManifest: BrowserCinemaManifest,
  label: string,
  onCommit: (nextFilm: Film, label: string) => void,
): void {
  const prevCinema = film.cinema ?? {};
  const nextCinema =
    format === "reel"
      ? { ...prevCinema, reelManifest: nextManifest as Record<string, unknown> }
      : { ...prevCinema, manifest: nextManifest as Record<string, unknown> };
  onCommit({ ...film, direction: "cinema", cinema: nextCinema }, label);
}

// Shot-level Minute Tweaks panel for cue-bound Cinema films.
export function CinemaShotInspector({
  film,
  format,
  currentFrame,
  readOnly,
  onSeekFrame,
  onCommit,
  onOpenLookScout,
  onClose,
}: CinemaShotInspectorProps) {
  const [snapshot, setSnapshot] = useState<CinemaInspectResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedShotId, setSelectedShotId] = useState<string>("");
  const [renderingShot, setRenderingShot] = useState(false);
  const [shotClip, setShotClip] = useState<ShotClipResult | null>(null);

  const activeManifestOverride = useMemo(
    () => (format === "reel" ? film.cinema?.reelManifest ?? film.cinema?.manifest : film.cinema?.manifest),
    [film.cinema, format],
  );

  // Loads resolved cue timings and HUD metrics whenever the film, format, or undo state changes.
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    fetch("/api/cinema/project", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug: film.id, format, film, manifest: activeManifestOverride }),
      signal: abort.signal,
    })
      .then(async (res) => {
        const data = (await res.json()) as CinemaInspectResponse & { error?: string };
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
        setSnapshot(data);
        setError(null);
        setLoading(false);
        setSelectedShotId((prev) => {
          const shots = data.timeline?.shots ?? [];
          if (shots.some((s) => s.id === prev)) return prev;
          return shots[0]?.id ?? "";
        });
      })
      .catch((err: unknown) => {
        if (abort.signal.aborted) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
    return () => abort.abort();
  }, [film, format, activeManifestOverride]);

  const manifest = snapshot?.manifest ?? null;
  const timeline = snapshot?.timeline ?? null;

  const selectedResolvedShot = useMemo(
    () => timeline?.shots.find((s) => s.id === selectedShotId) ?? timeline?.shots[0] ?? null,
    [timeline, selectedShotId],
  );

  const selectedManifestShot = useMemo(
    () => manifest?.shots.find((s) => s.id === selectedResolvedShot?.id) ?? null,
    [manifest, selectedResolvedShot],
  );

  // Finds captions overlapping the selected shot's frame span.
  const shotCaptions = useMemo(() => {
    if (!timeline || !selectedResolvedShot) return [];
    return timeline.captions.filter(
      (c) => c.endFrame > selectedResolvedShot.startFrame && c.startFrame < selectedResolvedShot.endFrame,
    );
  }, [timeline, selectedResolvedShot]);

  // Finds audio cues triggered within the selected shot's frame span.
  const shotAudioCues = useMemo(() => {
    if (!timeline || !selectedResolvedShot) return [];
    return timeline.audioCues.filter(
      (a) => a.frame >= selectedResolvedShot.startFrame && a.frame < selectedResolvedShot.endFrame,
    );
  }, [timeline, selectedResolvedShot]);

  // Applies a pure updater to the Cinema manifest and commits it as one Studio undo step.
  const mutateManifest = useCallback(
    (label: string, updater: (draft: BrowserCinemaManifest) => BrowserCinemaManifest) => {
      if (!manifest || readOnly) return;
      const cloned = JSON.parse(JSON.stringify(manifest)) as BrowserCinemaManifest;
      const next = updater(cloned);
      commitCinemaManifest(film, format, next, label, onCommit);
    },
    [manifest, readOnly, film, format, onCommit],
  );

  // Updates the selected shot's cue offset in seconds.
  const updateShotCueOffset = (nextOffsetSec: number) => {
    if (!selectedManifestShot) return;
    const clamped = Number(Math.max(-1.0, Math.min(1.0, nextOffsetSec)).toFixed(2));
    mutateManifest(`Offset shot "${selectedManifestShot.id}" cue (${clamped}s)`, (draft) => {
      const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
      if (!target) return draft;
      if (target.startCue.kind === "time") {
        target.startCue = { ...target.startCue, sec: Math.max(0, clamped) };
      } else {
        target.startCue = { ...target.startCue, offsetSec: clamped };
      }
      return draft;
    });
  };

  // Updates the selected shot's ground color key.
  const updateShotGround = (ground: string) => {
    if (!selectedManifestShot || selectedManifestShot.ground === ground) return;
    mutateManifest(`Set shot "${selectedManifestShot.id}" ground to ${ground}`, (draft) => {
      const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
      if (target) target.ground = ground;
      return draft;
    });
  };

  // Toggles warm optical cut flash for the selected shot.
  const toggleCutFlash = () => {
    if (!selectedManifestShot) return;
    mutateManifest(`Toggle cut flash on "${selectedManifestShot.id}"`, (draft) => {
      const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
      if (target) target.flashOnCut = !target.flashOnCut;
      return draft;
    });
  };

  // Updates the vertical caption position override for the selected shot.
  const updateCaptionY = (y: number) => {
    if (!selectedManifestShot) return;
    mutateManifest(`Move caption height on "${selectedManifestShot.id}"`, (draft) => {
      const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
      if (target) {
        target.params = { ...(target.params ?? {}), captionY: Math.round(y) };
      }
      return draft;
    });
  };

  // Updates the burned-in caption text for one caption phrase.
  const updateCaptionText = (captionId: string, text: string) => {
    if (!text.trim()) return;
    mutateManifest(`Edit Cinema caption "${captionId}"`, (draft) => {
      const cap = draft.captions.find((c) => c.id === captionId);
      if (cap) cap.text = text;
      return draft;
    });
  };

  // Updates gain on one cue-bound tactile SFX accent.
  const updateAudioGain = (cueId: string, gain: number) => {
    const clamped = Number(Math.max(0, Math.min(2, gain)).toFixed(2));
    mutateManifest(`Set SFX "${cueId}" gain to ${clamped}`, (draft) => {
      const cue = draft.audioCues.find((a) => a.id === cueId);
      if (cue) cue.gain = clamped;
      return draft;
    });
  };

  // Renders only the selected shot via the fast Cinema shot endpoint.
  const runSingleShotPreview = async () => {
    if (!selectedResolvedShot || !manifest) return;
    setRenderingShot(true);
    setError(null);
    try {
      const res = await fetch("/api/cinema/shot-render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: film.id,
          format,
          shotId: selectedResolvedShot.id,
          manifest,
        }),
      });
      const data = (await res.json()) as ShotClipResult & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setShotClip(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRenderingShot(false);
    }
  };

  const currentCueOffset =
    selectedManifestShot?.startCue.kind === "time"
      ? selectedManifestShot.startCue.sec ?? 0
      : selectedManifestShot?.startCue.offsetSec ?? 0;

  const isWide = (timeline?.width ?? 1080) > (timeline?.height ?? 1920);
  const captionYVal =
    typeof selectedManifestShot?.params?.captionY === "number"
      ? selectedManifestShot.params.captionY
      : isWide
        ? 929
        : 1122;

  return (
    <aside
      data-testid="cinema-shot-inspector"
      aria-label="Cinema shot tweaks"
      className="flex w-[340px] shrink-0 flex-col overflow-hidden border-l border-line bg-paper"
    >
      <PanelHeader
        icon={<Clapperboard className="h-4 w-4 text-primary" />}
        title="Cinema Shots"
        actions={
          <div className="flex items-center gap-1.5">
            {snapshot?.hudCheck ? (
              <Badge tone={snapshot.hudCheck.passed ? "success" : "danger"}>
                {snapshot.hudCheck.passed ? "HUD Clear" : `${snapshot.hudCheck.captionCollisions} HUD Hit`}
              </Badge>
            ) : null}
            <Button size="xs" tone="ghost" iconOnly onClick={onClose} aria-label="Close Cinema shots">
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        }
      />

      <PanelBody className="flex flex-col gap-4 p-3">
        {loading && !snapshot ? (
          <div className="flex items-center gap-2 py-4 font-mono text-xs text-ink-soft">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading Cinema timeline...
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="rounded border border-danger bg-danger/10 p-2 font-mono text-xs text-danger-text">
            {error}
          </p>
        ) : null}

        {snapshot && !snapshot.available ? (
          <div className="flex flex-col gap-2 rounded border border-line bg-paper-2 p-3">
            <p className="font-sans text-xs font-semibold text-ink">No Cinema manifest yet</p>
            <p className="font-sans text-xs leading-relaxed text-ink-soft">
              Add a cue-bound <code className="font-mono">cinema/manifest.json</code> (or{" "}
              <code className="font-mono">reel/cinema/manifest.json</code>) in this video package to unlock live Metal
              scrubbing, shot tweaks, and Style Scout look tests.
            </p>
          </div>
        ) : null}

        {manifest && timeline ? (
          <>
            <div className="flex items-center justify-between gap-2 rounded border border-line bg-paper-2 px-2.5 py-2">
              <div className="min-w-0">
                <p className="truncate font-mono text-xs font-semibold text-ink">{manifest.scene}</p>
                <p className="font-mono text-[11px] text-ink-soft">
                  {timeline.shots.length} shots - {timeline.durationSec.toFixed(2)}s - {timeline.fps} fps
                </p>
              </div>
              <Button size="xs" tone="select" onClick={onOpenLookScout} title="Compare 3 visual looks side-by-side">
                <Sparkles className="h-3.5 w-3.5" />
                Style Scout
              </Button>
            </div>

            {/* Ordered shot list */}
            <div className="flex flex-col gap-1">
              <h3 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-ink-soft">
                Shot Timeline
              </h3>
              <div className="flex flex-col gap-1">
                {timeline.shots.map((shot) => {
                  const selected = shot.id === selectedResolvedShot?.id;
                  const activeNow = currentFrame >= shot.startFrame && currentFrame < shot.endFrame;
                  return (
                    <button
                      key={shot.id}
                      type="button"
                      data-cinema-shot={shot.id}
                      onClick={() => {
                        setSelectedShotId(shot.id);
                        setShotClip(null);
                        onSeekFrame(shot.startFrame);
                      }}
                      className={cn(
                        "flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left transition-colors",
                        selected
                          ? "border-select bg-select-tint text-ink"
                          : "border-line bg-paper-2 text-ink-soft hover:text-ink",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="h-3.5 w-3.5 shrink-0 rounded-sm border border-line"
                          style={{ backgroundColor: swatchCss(manifest.palette[shot.ground]) }}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-xs font-semibold text-ink">
                              {String(shot.index + 1).padStart(2, "0")} {shot.id}
                            </span>
                            {activeNow ? <Badge tone="primary">Live</Badge> : null}
                          </div>
                          <p className="truncate font-mono text-[11px] text-ink-soft">
                            {formatCueLabel(shot.startCue)}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-soft">
                        {shot.startSec.toFixed(2)}s
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Minute Tweaks for selected shot */}
            {selectedResolvedShot && selectedManifestShot ? (
              <div className="flex flex-col gap-3 rounded-md border border-line bg-paper-2 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="font-mono text-xs font-semibold text-ink">
                      Minute Tweaks: {selectedResolvedShot.id}
                    </h4>
                    <p className="font-mono text-[11px] text-ink-soft">
                      Frames [{selectedResolvedShot.startFrame}, {selectedResolvedShot.endFrame}) -{" "}
                      {selectedResolvedShot.durationSec.toFixed(2)}s
                    </p>
                  </div>
                  <Button
                    size="xs"
                    tone="primary"
                    disabled={renderingShot}
                    onClick={() => void runSingleShotPreview()}
                    title="Fast single-shot Metal preview render"
                  >
                    {renderingShot ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                    Shot Clip
                  </Button>
                </div>

                {/* Cue Offset Control */}
                {selectedResolvedShot.index > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                      <label htmlFor="cinema-cue-offset" className="font-mono text-[11px] font-semibold text-ink-soft">
                        Cue Offset ({formatCueLabel(selectedManifestShot.startCue)})
                      </label>
                      <span className="font-mono text-[11px] tabular-nums text-ink">
                        {currentCueOffset >= 0 ? "+" : ""}
                        {currentCueOffset.toFixed(2)}s
                      </span>
                    </div>
                    <input
                      id="cinema-cue-offset"
                      type="range"
                      min={-0.75}
                      max={0.75}
                      step={0.05}
                      disabled={readOnly}
                      value={currentCueOffset}
                      onChange={(e) => updateShotCueOffset(Number(e.target.value))}
                      className="h-1.5 w-full accent-primary"
                    />
                    <div className="flex gap-1">
                      <Button size="xs" disabled={readOnly} onClick={() => updateShotCueOffset(currentCueOffset - 0.1)}>
                        -0.10s
                      </Button>
                      <Button size="xs" disabled={readOnly} onClick={() => updateShotCueOffset(0)}>
                        Reset
                      </Button>
                      <Button size="xs" disabled={readOnly} onClick={() => updateShotCueOffset(currentCueOffset + 0.1)}>
                        +0.10s
                      </Button>
                    </div>
                  </div>
                ) : null}

                {/* Ground Palette Picker */}
                <div className="flex flex-col gap-1.5">
                  <span className="font-mono text-[11px] font-semibold text-ink-soft">Ground Color</span>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(manifest.palette).map(([key, val]) => {
                      const active = selectedManifestShot.ground === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={readOnly}
                          data-ground-pick={key}
                          onClick={() => updateShotGround(key)}
                          className={cn(
                            "flex items-center gap-1.5 rounded border px-2 py-1 font-mono text-[11px] transition-colors",
                            active
                              ? "border-select bg-select-tint font-semibold text-ink"
                              : "border-line bg-paper text-ink-soft hover:text-ink",
                          )}
                        >
                          <span
                            className="h-3 w-3 rounded-sm border border-line"
                            style={{ backgroundColor: swatchCss(val) }}
                          />
                          {key}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Cut Flash toggle */}
                <div className="flex items-center justify-between border-t border-line pt-2">
                  <span className="flex items-center gap-1.5 font-mono text-[11px] font-semibold text-ink-soft">
                    <Zap className="h-3.5 w-3.5" />
                    Warm Cut Flash
                  </span>
                  <Button
                    size="xs"
                    disabled={readOnly}
                    tone={selectedManifestShot.flashOnCut ? "select" : "default"}
                    active={selectedManifestShot.flashOnCut}
                    onClick={toggleCutFlash}
                  >
                    {selectedManifestShot.flashOnCut ? "On" : "Off"}
                  </Button>
                </div>

                {/* Caption position & phrase edits */}
                <div className="flex flex-col gap-2 border-t border-line pt-2">
                  <div className="flex items-center justify-between">
                    <label htmlFor="cinema-caption-y" className="font-mono text-[11px] font-semibold text-ink-soft">
                      Caption Vertical Y
                    </label>
                    <span className="font-mono text-[11px] tabular-nums text-ink">{captionYVal}px</span>
                  </div>
                  <input
                    id="cinema-caption-y"
                    type="range"
                    min={isWide ? 760 : 880}
                    max={isWide ? 1000 : 1145}
                    step={4}
                    disabled={readOnly}
                    value={captionYVal}
                    onChange={(e) => updateCaptionY(Number(e.target.value))}
                    className="h-1.5 w-full accent-primary"
                  />

                  {shotCaptions.map((cap) => (
                    <div key={cap.id} className="flex flex-col gap-1">
                      <span className="font-mono text-[10px] text-ink-soft">
                        Caption {cap.id} ({cap.startSec.toFixed(2)}s - {cap.endSec.toFixed(2)}s)
                      </span>
                      <input
                        type="text"
                        disabled={readOnly}
                        defaultValue={cap.text}
                        onBlur={(e) => {
                          if (e.target.value !== cap.text) updateCaptionText(cap.id, e.target.value);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.currentTarget.blur();
                          }
                        }}
                        className="rounded border border-line bg-paper px-2 py-1 font-sans text-xs text-ink focus:border-select focus:outline-none"
                      />
                    </div>
                  ))}
                </div>

                {/* Sound Accents inside this shot */}
                {shotAudioCues.length > 0 ? (
                  <div className="flex flex-col gap-2 border-t border-line pt-2">
                    <span className="flex items-center gap-1.5 font-mono text-[11px] font-semibold text-ink-soft">
                      <Volume2 className="h-3.5 w-3.5" />
                      Sound Accents
                    </span>
                    {shotAudioCues.map((cue) => (
                      <div key={cue.id} className="flex flex-col gap-1">
                        <div className="flex items-center justify-between font-mono text-[11px]">
                          <span className="text-ink">
                            {cue.kind} <span className="text-ink-soft">@ {cue.timeSec.toFixed(2)}s</span>
                          </span>
                          <span className="tabular-nums text-ink-soft">{cue.gain.toFixed(2)}x</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={2}
                          step={0.05}
                          disabled={readOnly}
                          value={cue.gain}
                          onChange={(e) => updateAudioGain(cue.id, Number(e.target.value))}
                          className="h-1.5 w-full accent-primary"
                        />
                      </div>
                    ))}
                  </div>
                ) : null}

                {/* Single-Shot rendered MP4 preview */}
                {shotClip ? (
                  <div className="flex flex-col gap-1.5 border-t border-line pt-2">
                    <div className="flex items-center justify-between font-mono text-[11px]">
                      <span className="flex items-center gap-1 font-semibold text-ink">
                        <FilmIcon className="h-3.5 w-3.5 text-success" />
                        Shot Preview Ready
                      </span>
                      <span className="text-ink-soft">
                        {shotClip.backend} - {Math.round(shotClip.renderMs)}ms
                      </span>
                    </div>
                    <video
                      key={shotClip.url}
                      src={shotClip.url}
                      controls
                      autoPlay
                      loop
                      playsInline
                      className="max-h-56 w-full rounded border border-line bg-matte object-contain"
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </PanelBody>
    </aside>
  );
}
