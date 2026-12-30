/**
 * File Description: Deck Flip Cinema Shots panel with real cached shot stills, on-still draggable caption bar with six-dot grip and inline editing, and Look / Cue / Text tabs.
 * Inputs and outputs: Open Cinema Film, format, currentFrame, readOnly flag, seek/commit/scout/close callbacks -> interactive right-hand Cinema Shots inspector.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  Loader2,
  Play,
  Sparkles,
  SquareCheck,
  Volume2,
  X,
  Zap,
} from "lucide-react";
import type { CinemaManifest, ColorSpec, CueRef } from "../../../../backend/cinema/schema";
import { DARKROOM_PRESETS, resolveDarkroomFinish, type DarkroomManifestChoice } from "../../../../backend/cinema/darkroom/presets";
import type { CinemaProjectSnapshot, CinemaShotStillResult } from "../../../../backend/preview/cinemaPreview";
import { rgbTupleToCss, withCinemaManifest } from "../../../../src/dl/cinemaPresets";
import type { Film } from "../../../../src/dl/schema";
import type { Format } from "../../formats";
import { cinemaProject, cinemaShotRender, cinemaShotStill } from "../../state/panelRequests";
import { cn } from "../ui";
import {
  captionYBounds,
  clampCueOffset,
  createCaptionDragSession,
  formatAudioCueLabel,
  formatCueShort,
  formatGroundName,
  formatShotName,
  isCaptionInDangerZone,
  nudgeCaptionY,
  pickDefaultCaptionIndex,
  scrubberWindow,
  shotStillSignature,
  type CaptionDragSession,
} from "./cinemaPanelLogic";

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

interface ShotClipResult {
  key: string;
  url: string;
  shotId: string;
  frameCount: number;
  renderMs: number;
  backend: "metal" | "software";
}

interface CachedStillEntry {
  url: string;
  sig: string;
  loading: boolean;
  frameIndex?: number;
}

type InspectorTab = "look" | "cue" | "text";

interface DarkroomSwatchItem {
  id: DarkroomManifestChoice;
  shortName: string;
  fullName: string;
  background: string;
}

const DARKROOM_SWATCHES: ReadonlyArray<DarkroomSwatchItem> = [
  {
    id: "none",
    shortName: "None",
    fullName: "None",
    background: "linear-gradient(135deg, #f3f5f8 0%, #c7cfd9 100%)",
  },
  {
    id: "clean",
    shortName: "Clean",
    fullName: DARKROOM_PRESETS.clean.name,
    background: "linear-gradient(135deg, #ffffff 0%, #dbe8f8 52%, #4a7ec7 100%)",
  },
  {
    id: "35mm-warm",
    shortName: "35mm Warm",
    fullName: DARKROOM_PRESETS["35mm-warm"].name,
    background:
      "radial-gradient(ellipse at 50% 45%, transparent 44%, rgba(28, 16, 6, 0.56) 100%), linear-gradient(135deg, #f9da9e 0%, #d58a4b 54%, #6a3a1d 100%)",
  },
  {
    id: "watercolor-paper",
    shortName: "Watercolor",
    fullName: DARKROOM_PRESETS["watercolor-paper"].name,
    background:
      "radial-gradient(ellipse at 50% 50%, transparent 52%, rgba(92, 74, 52, 0.30) 100%), linear-gradient(135deg, #fbf4e4 0%, #e1ccb1 52%, #a69984 100%)",
  },
  {
    id: "noir-grain",
    shortName: "Noir Grain",
    fullName: DARKROOM_PRESETS["noir-grain"].name,
    background:
      "radial-gradient(ellipse at 50% 45%, transparent 32%, rgba(0, 0, 0, 0.80) 100%), linear-gradient(135deg, #dfdfdf 0%, #666666 50%, #141418 100%)",
  },
  {
    id: "chalk-board",
    shortName: "Chalk Board",
    fullName: DARKROOM_PRESETS["chalk-board"].name,
    background:
      "radial-gradient(ellipse at 50% 50%, transparent 46%, rgba(8, 14, 12, 0.60) 100%), linear-gradient(135deg, #3f584f 0%, #243631 54%, #111b18 100%)",
  },
];

// Converts a manifest palette ColorSpec (hex string or normalized RGB triplet) into a CSS colour.
function colorSpecToCss(spec: ColorSpec | undefined): string {
  if (!spec) return "var(--nb-sunken-3)";
  return typeof spec === "string" ? spec : rgbTupleToCss(spec);
}

// Deck Flip Cinema Shots inspector with direct on-still caption positioning and editing.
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
  const [snapshot, setSnapshot] = useState<CinemaProjectSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<InspectorTab>("look");
  const [showSafeGuide, setShowSafeGuide] = useState(false);
  const [activeCapIndexByShot, setActiveCapIndexByShot] = useState<Record<string, number>>({});

  // Single-shot preview clip state.
  const [renderingShot, setRenderingShot] = useState(false);
  const [shotClip, setShotClip] = useState<ShotClipResult | null>(null);

  // Real cached shot stills keyed by shot id.
  const [stills, setStills] = useState<Record<string, CachedStillEntry>>({});
  const stillsRef = useRef<Record<string, CachedStillEntry>>({});
  stillsRef.current = stills;

  // On-still caption drag state (one drag -> one undo commit on release).
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragSessionRef = useRef<CaptionDragSession | null>(null);
  const [dragCaptionY, setDragCaptionY] = useState<number | null>(null);

  // Inline text draft state (one edit -> one undo commit on blur or Enter).
  const [draftCaption, setDraftCaption] = useState<{ id: string; text: string } | null>(null);

  // Cue slider & audio gain local drafts so range drags commit once on release.
  const [draftCueOffset, setDraftCueOffset] = useState<number | null>(null);
  const [draftAudioGains, setDraftAudioGains] = useState<Record<string, number>>({});

  // Brief optical flash visual pulse when toggling flash on.
  const [flashPulsing, setFlashPulsing] = useState(false);

  const embeddedManifest = format === "reel" ? film.cinema?.reelManifest : film.cinema?.manifest;
  const manifestKey = useMemo(() => JSON.stringify(embeddedManifest ?? null), [embeddedManifest]);

  // Fetches resolved Cinema timeline and HUD safety snapshot whenever the film or format changes.
  useEffect(() => {
    const controller = new AbortController();
    setLoading((prev) => (snapshot ? prev : true));
    setError(null);
    cinemaProject<CinemaProjectSnapshot>({ slug: film.id, format, film, manifest: embeddedManifest }, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setSnapshot(data);
        if (data.timeline?.shots.length) {
          setSelectedShotId((prev) =>
            prev && data.timeline!.shots.some((s) => s.id === prev) ? prev : data.timeline!.shots[0].id,
          );
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- manifestKey tracks structural changes in embeddedManifest.
  }, [film.id, format, manifestKey]);

  const manifest = snapshot?.manifest ?? null;
  const timeline = snapshot?.timeline ?? null;
  const effectiveDarkroom = snapshot?.darkroom ?? (manifest ? resolveDarkroomFinish(manifest.darkroom) : null);
  const effectiveDarkroomPreset = effectiveDarkroom?.preset ?? null;
  const resolvedShots = useMemo(() => timeline?.shots ?? [], [timeline]);

  const selectedIdx = useMemo(() => {
    if (resolvedShots.length === 0) return -1;
    const found = resolvedShots.findIndex((s) => s.id === selectedShotId);
    return found >= 0 ? found : 0;
  }, [resolvedShots, selectedShotId]);

  const selectedResolvedShot = selectedIdx >= 0 ? resolvedShots[selectedIdx] : null;
  const selectedManifestShot = useMemo(() => {
    if (!manifest || !selectedResolvedShot) return null;
    return manifest.shots.find((s) => s.id === selectedResolvedShot.id) ?? null;
  }, [manifest, selectedResolvedShot]);

  const liveShotId = useMemo(() => {
    const active = resolvedShots.find((s) => currentFrame >= s.startFrame && currentFrame < s.endFrame);
    return active?.id ?? resolvedShots[0]?.id ?? null;
  }, [resolvedShots, currentFrame]);

  const isWide = (manifest?.width ?? 1920) >= (manifest?.height ?? 1080);
  const frameHeight = manifest?.height ?? (isWide ? 1080 : 1920);
  const yBounds = useMemo(() => captionYBounds(isWide), [isWide]);

  const paletteEntries = useMemo(() => Object.entries(manifest?.palette ?? {}), [manifest]);
  const paletteKey = useMemo(() => JSON.stringify(manifest?.palette ?? {}), [manifest]);

  const visibleWindow = useMemo(
    () => scrubberWindow(resolvedShots.length, Math.max(0, selectedIdx), 5),
    [resolvedShots.length, selectedIdx],
  );

  // Computes a stable signature for one shot's rendered still so unchanged shots stay cached.
  const shotStillSig = useCallback(
    (shotId: string): string => {
      if (!manifest || !timeline) return "";
      const rShot = timeline.shots.find((s) => s.id === shotId);
      const mShot = manifest.shots.find((s) => s.id === shotId);
      if (!rShot || !mShot) return "";
      return shotStillSignature({
        filmId: film.id,
        format,
        width: manifest.width,
        height: manifest.height,
        shotId,
        startFrame: rShot.startFrame,
        endFrame: rShot.endFrame,
        ground: mShot.ground,
        flashOnCut: mShot.flashOnCut,
        camera: mShot.camera,
        params: mShot.params,
        paletteKey,
        darkroomPreset: effectiveDarkroomPreset,
      });
    },
    [film.id, format, manifest, timeline, paletteKey, effectiveDarkroomPreset],
  );

  // Fetches real rendered stills for the visible scrubber shots (and selected shot) without blocking the UI.
  useEffect(() => {
    if (!manifest || !timeline || resolvedShots.length === 0) return;
    const targetIds = new Set<string>();
    if (selectedResolvedShot) targetIds.add(selectedResolvedShot.id);
    for (const idx of visibleWindow.indices) {
      const s = resolvedShots[idx];
      if (s) targetIds.add(s.id);
    }

    const needed: Array<{ shotId: string; sig: string }> = [];
    for (const shotId of targetIds) {
      const sig = shotStillSig(shotId);
      const existing = stillsRef.current[shotId];
      if (!existing || existing.sig !== sig) {
        needed.push({ shotId, sig });
      }
    }
    if (needed.length === 0) return;

    const controller = new AbortController();
    const stillWidth = isWide ? 480 : 270;

    setStills((prev) => {
      const next = { ...prev };
      for (const item of needed) {
        const current = prev[item.shotId];
        next[item.shotId] = {
          url: current?.url ?? "",
          sig: current?.sig ?? "",
          loading: true,
          frameIndex: current?.frameIndex,
        };
      }
      return next;
    });

    // Fetch selected shot first, then remaining visible strip stills with gentle concurrency (2).
    const queue = [...needed];
    const runWorker = async () => {
      while (queue.length > 0 && !controller.signal.aborted) {
        const item = queue.shift();
        if (!item) break;
        try {
          const res = await cinemaShotStill<CinemaShotStillResult>(
            { slug: film.id, format, shotId: item.shotId, manifest, width: stillWidth, hideCaptions: true },
            controller.signal,
          );
          if (controller.signal.aborted) return;
          setStills((prev) => ({
            ...prev,
            [item.shotId]: { url: res.url, sig: item.sig, loading: false, frameIndex: res.frameIndex },
          }));
        } catch {
          if (controller.signal.aborted) return;
          setStills((prev) => {
            const current = prev[item.shotId];
            return {
              ...prev,
              [item.shotId]: {
                url: current?.url ?? "",
                sig: current?.sig ?? "",
                loading: false,
                frameIndex: current?.frameIndex,
              },
            };
          });
        }
      }
    };

    void Promise.all([runWorker(), runWorker()]);
    return () => controller.abort();
  }, [film.id, format, manifest, timeline, resolvedShots, selectedResolvedShot, visibleWindow, isWide, shotStillSig]);

  // Resets transient drafts when switching shots or after an undo/redo updates the manifest.
  useEffect(() => {
    setDragCaptionY(null);
    dragSessionRef.current = null;
    setDraftCaption(null);
    setDraftCueOffset(null);
    setDraftAudioGains({});
  }, [selectedShotId, manifestKey]);

  const shotCaptions = useMemo(() => {
    if (!timeline || !selectedResolvedShot) return [];
    return timeline.captions.filter(
      (c) => c.endFrame > selectedResolvedShot.startFrame && c.startFrame < selectedResolvedShot.endFrame,
    );
  }, [timeline, selectedResolvedShot]);

  const shotAudioCues = useMemo(() => {
    if (!timeline || !selectedResolvedShot) return [];
    return timeline.audioCues.filter(
      (a) => a.frame >= selectedResolvedShot.startFrame && a.frame < selectedResolvedShot.endFrame,
    );
  }, [timeline, selectedResolvedShot]);

  const selectedStill = selectedResolvedShot ? stills[selectedResolvedShot.id] : undefined;

  const activeCapIdx = useMemo(() => {
    if (!selectedResolvedShot || shotCaptions.length === 0) return 0;
    const picked = activeCapIndexByShot[selectedResolvedShot.id];
    if (picked !== undefined) {
      return Math.max(0, Math.min(shotCaptions.length - 1, picked));
    }
    const chosen = pickDefaultCaptionIndex(
      shotCaptions,
      selectedResolvedShot.startFrame,
      selectedStill?.frameIndex,
    );
    return Math.max(0, chosen);
  }, [selectedResolvedShot, shotCaptions, activeCapIndexByShot, selectedStill?.frameIndex]);

  const activeCaption = shotCaptions[activeCapIdx] ?? null;

  const committedCaptionY =
    typeof selectedManifestShot?.params?.captionY === "number"
      ? selectedManifestShot.params.captionY
      : yBounds.defaultY;
  const liveCaptionY = dragCaptionY ?? committedCaptionY;

  const activeCaptionDanger = shotCaptions.length > 0 && isCaptionInDangerZone(liveCaptionY, isWide);

  const anyHudCollision = useMemo(() => {
    if (activeCaptionDanger) return true;
    if (snapshot?.hudCheck && !snapshot.hudCheck.passed) return true;
    if (!manifest) return false;
    return manifest.shots.some(
      (s) => typeof s.params?.captionY === "number" && isCaptionInDangerZone(s.params.captionY, isWide),
    );
  }, [activeCaptionDanger, snapshot?.hudCheck, manifest, isWide]);

  const selectedShotName = selectedResolvedShot ? formatShotName(selectedResolvedShot.id) : "Shot";
  const filmTitle = film.title?.trim() || (manifest?.title ? manifest.title : formatShotName(manifest?.id ?? film.id));

  // Applies one pure updater to the Cinema manifest and commits it as a single Studio undo step.
  const mutateManifest = useCallback(
    (label: string, updater: (draft: CinemaManifest) => CinemaManifest) => {
      if (!manifest || readOnly) return;
      const cloned = JSON.parse(JSON.stringify(manifest)) as CinemaManifest;
      const next = updater(cloned);
      onCommit({ ...film, direction: "cinema", cinema: withCinemaManifest(film, format, next) }, label);
    },
    [manifest, readOnly, onCommit, film, format],
  );

  // Selects a shot by index and moves Studio's playhead to that shot's start frame.
  const selectShotByIndex = (index: number) => {
    const target = resolvedShots[index];
    if (!target) return;
    setSelectedShotId(target.id);
    setShotClip(null);
    onSeekFrame(target.startFrame);
  };

  // Commits a single ground colour change for the selected shot.
  const updateShotGround = (ground: string) => {
    if (!selectedManifestShot || selectedManifestShot.ground === ground) return;
    mutateManifest(`Change background of ${selectedShotName}`, (draft) => {
      const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
      if (target) target.ground = ground;
      return draft;
    });
  };

  // Toggles the warm cut flash for the selected shot.
  const toggleCutFlash = () => {
    if (!selectedManifestShot) return;
    const turningOn = !selectedManifestShot.flashOnCut;
    mutateManifest(`Turn cut flash of ${selectedShotName} ${turningOn ? "on" : "off"}`, (draft) => {
      const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
      if (target) target.flashOnCut = turningOn;
      return draft;
    });
    if (turningOn) {
      setFlashPulsing(false);
      requestAnimationFrame(() => setFlashPulsing(true));
    }
  };

  // Sets the film-wide Darkroom finish (explicit "none" overrides any channel finish) as one Studio undo step.
  const updateDarkroomFinish = (choice: DarkroomManifestChoice) => {
    if (!manifest || !effectiveDarkroom) return;
    const nextPreset = choice === "none" ? null : choice;
    if (
      effectiveDarkroom.preset === nextPreset &&
      (manifest.darkroom === choice || (choice === "none" && !effectiveDarkroom.channelDefault))
    ) {
      return;
    }
    setShotClip(null);
    const label = choice === "none" ? "Turn off Darkroom finish" : `Set Darkroom finish to ${DARKROOM_PRESETS[choice].name}`;
    mutateManifest(label, (draft) => {
      draft.darkroom = choice;
      return draft;
    });
  };

  // Commits a word-cue offset change in seconds for the selected shot (only on word-cued shots).
  const commitWordCueOffset = (nextOffsetSec: number) => {
    if (!selectedManifestShot || selectedManifestShot.startCue.kind !== "word") return;
    const clamped = clampCueOffset(nextOffsetSec);
    if (Math.abs((selectedManifestShot.startCue.offsetSec ?? 0) - clamped) < 0.001) return;
    mutateManifest(`Adjust cue timing of ${selectedShotName}`, (draft) => {
      const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
      if (target && target.startCue.kind === "word") {
        target.startCue = { ...target.startCue, offsetSec: clamped };
      }
      return draft;
    });
  };

  // Commits a vertical caption position change as one undo step.
  const commitCaptionY = useCallback(
    (nextY: number) => {
      if (!selectedManifestShot) return;
      const rounded = Math.round(nextY);
      if (rounded === committedCaptionY) return;
      mutateManifest(`Move caption height of ${selectedShotName}`, (draft) => {
        const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
        if (target) {
          target.params = { ...(target.params ?? {}), captionY: rounded };
        }
        return draft;
      });
    },
    [selectedManifestShot, committedCaptionY, mutateManifest, selectedShotName],
  );

  // Resets custom caption Y back to the format's default height.
  const resetCaptionY = () => {
    if (!selectedManifestShot) return;
    mutateManifest(`Reset caption height of ${selectedShotName}`, (draft) => {
      const target = draft.shots.find((s) => s.id === selectedManifestShot.id);
      if (target && target.params) {
        const nextParams = { ...target.params };
        delete nextParams.captionY;
        target.params = nextParams;
      }
      return draft;
    });
  };

  // Commits edited caption text as one undo step when it differs from the saved phrase.
  const commitCaptionText = (captionId: string, originalText: string, nextText: string) => {
    const trimmed = nextText.trim();
    if (!trimmed || nextText === originalText) return;
    mutateManifest(`Edit caption in ${selectedShotName}`, (draft) => {
      const cap = draft.captions.find((c) => c.id === captionId);
      if (cap) cap.text = nextText;
      return draft;
    });
  };

  // Commits one tactile audio cue gain change as one undo step.
  const commitAudioGain = (cueId: string, originalGain: number, nextGain: number) => {
    const clamped = Number(Math.max(0, Math.min(2, nextGain)).toFixed(2));
    if (Math.abs(clamped - originalGain) < 0.005) return;
    mutateManifest(`Adjust sound level in ${selectedShotName}`, (draft) => {
      const cue = draft.audioCues.find((a) => a.id === cueId);
      if (cue) cue.gain = clamped;
      return draft;
    });
  };

  // Renders only the selected shot as an MP4 clip via the fast Cinema endpoint.
  const runSingleShotPreview = async () => {
    if (!selectedResolvedShot || !manifest) return;
    setRenderingShot(true);
    setError(null);
    try {
      setShotClip(await cinemaShotRender<ShotClipResult>({ slug: film.id, format, shotId: selectedResolvedShot.id, manifest }));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRenderingShot(false);
    }
  };

  // Cleans up any active window-level pointer listeners if the panel unmounts mid-drag.
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { dragCleanupRef.current?.(); }, []);

  // Starts a single-undo pointer drag gesture on the six-dot caption grip using window listeners so moves never drop.
  const handleGripPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (readOnly || !stageRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    dragCleanupRef.current?.();

    const session = createCaptionDragSession(committedCaptionY, isWide, commitCaptionY);
    dragSessionRef.current = session;
    setDragCaptionY(committedCaptionY);

    const onMove = (moveEvent: PointerEvent) => {
      const stageEl = stageRef.current;
      if (!stageEl) return;
      const nextY = session.move(moveEvent.clientY, stageEl.getBoundingClientRect(), frameHeight);
      setDragCaptionY(nextY);
    };

    const finish = (canceled: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      dragCleanupRef.current = null;
      dragSessionRef.current = null;
      if (canceled) {
        session.cancel();
      } else {
        session.end();
      }
      setDragCaptionY(null);
    };

    const onUp = () => finish(false);
    const onCancel = () => finish(true);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    dragCleanupRef.current = () => finish(true);
  };

  const handleGripKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (readOnly) return;
    const step = e.shiftKey ? yBounds.step * 5 : yBounds.step;
    if (e.key === "ArrowUp") {
      e.preventDefault();
      commitCaptionY(nudgeCaptionY(committedCaptionY, -step, isWide));
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      commitCaptionY(nudgeCaptionY(committedCaptionY, step, isWide));
    } else if (e.key === "Home") {
      e.preventDefault();
      commitCaptionY(yBounds.min);
    } else if (e.key === "End") {
      e.preventDefault();
      commitCaptionY(yBounds.max);
    }
  };

  // Cycles to the next caption line inside the current shot and preserves the user's pick.
  const cycleShotCaption = () => {
    if (!selectedResolvedShot || shotCaptions.length <= 1) return;
    setDraftCaption(null);
    setActiveCapIndexByShot((prev) => ({
      ...prev,
      [selectedResolvedShot.id]: (activeCapIdx + 1) % shotCaptions.length,
    }));
  };

  const isDraggingCaption = dragCaptionY !== null;
  const showOverlayGuide = showSafeGuide || isDraggingCaption || activeCaptionDanger;

  const isWordCued = selectedManifestShot?.startCue.kind === "word";
  const wordCueOffset =
    selectedManifestShot?.startCue.kind === "word"
      ? draftCueOffset ?? (selectedManifestShot.startCue.offsetSec ?? 0)
      : 0;
  const displayedCue: CueRef | null = selectedManifestShot
    ? selectedManifestShot.startCue.kind === "word"
      ? { ...selectedManifestShot.startCue, offsetSec: wordCueOffset }
      : selectedManifestShot.startCue
    : null;

  const captionTopPct = Math.max(10, Math.min(92, (liveCaptionY / frameHeight) * 100));
  const activeInlineValue =
    activeCaption && draftCaption?.id === activeCaption.id ? draftCaption.text : (activeCaption?.text ?? "");

  const focusRing =
    "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-select";

  return (
    <aside
      data-testid="cinema-shot-inspector"
      aria-label="Cinema Shots"
      className="flex w-[340px] max-w-full shrink-0 flex-col overflow-hidden border-l border-line bg-paper text-ink"
    >
      {/* Panel header: film name, facts line, safe-area indicator, Style Scout, close */}
      <header className="flex min-h-[44px] shrink-0 items-center justify-between gap-2 border-b border-line bg-paper-2 px-3 py-2">
        <div className="flex min-w-0 flex-col gap-[1px]">
          <h2
            title={filmTitle}
            className="m-0 truncate font-title text-[13.5px] font-semibold leading-tight tracking-[-0.015em] text-ink"
          >
            {filmTitle}
          </h2>
          <span className="truncate font-mono text-[10.5px] leading-tight text-ink-soft tabular-nums">
            {timeline
              ? `${resolvedShots.length} ${resolvedShots.length === 1 ? "shot" : "shots"} \u00b7 ${timeline.durationSec.toFixed(2)}s \u00b7 ${timeline.fps} fps`
              : loading
                ? "Loading shots..."
                : "Cinema Shots"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {timeline ? (
            anyHudCollision ? (
              <button
                type="button"
                data-testid="cinema-safe-toggle"
                onClick={() => setShowSafeGuide((v) => !v)}
                aria-pressed={showSafeGuide}
                aria-label="Safe area warning: caption enters player controls"
                title="Caption sits inside the player controls zone"
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-[5px] border border-danger bg-transparent px-[7px] text-[11px] font-semibold text-danger-text transition-colors hover:bg-sunken motion-reduce:transition-none",
                  showSafeGuide && "bg-sunken",
                  focusRing,
                )}
              >
                <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                <span>Low</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="cinema-safe-toggle"
                onClick={() => setShowSafeGuide((v) => !v)}
                aria-pressed={showSafeGuide}
                aria-label="Safe area clear, toggle safe-area guide"
                title="Safe area clear - toggle guide"
                className={cn(
                  "inline-flex h-7 w-7 items-center justify-center rounded-[5px] border border-transparent text-success transition-colors hover:bg-sunken motion-reduce:transition-none",
                  showSafeGuide && "border-select bg-select-tint text-select-text",
                  focusRing,
                )}
              >
                <SquareCheck className="h-[14px] w-[14px]" aria-hidden />
              </button>
            )
          ) : null}

          <button
            type="button"
            data-testid="open-style-scout"
            onClick={onOpenLookScout}
            aria-label="Style Scout"
            title="Style Scout - compare 3 visual looks"
            className={cn(
              "inline-flex h-7 w-7 items-center justify-center rounded-[5px] border border-transparent text-ink-soft transition-colors hover:bg-sunken hover:text-ink motion-reduce:transition-none",
              focusRing,
            )}
          >
            <Sparkles className="h-[15px] w-[15px]" aria-hidden />
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Cinema Shots"
            title="Close Cinema Shots"
            className={cn(
              "inline-flex h-7 w-7 items-center justify-center rounded-[5px] border border-transparent text-ink-soft transition-colors hover:bg-sunken hover:text-ink motion-reduce:transition-none",
              focusRing,
            )}
          >
            <X className="h-[15px] w-[15px]" aria-hidden />
          </button>
        </div>
      </header>

      {error ? (
        <div role="alert" className="border-b border-line bg-danger/10 px-3 py-2 font-mono text-[11px] text-danger-text">
          {error}
        </div>
      ) : null}

      {loading && !snapshot ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-ink-soft">
          <Loader2 className="h-5 w-5 animate-spin text-primary motion-reduce:animate-none" aria-hidden />
          <span className="font-mono text-xs">Loading Cinema shots...</span>
        </div>
      ) : null}

      {!loading && (!snapshot?.available || !manifest || !timeline) ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-ink-soft">
          <p className="font-sans text-xs">No Cinema shots found for this film in {format} format.</p>
        </div>
      ) : null}

      {manifest && timeline && selectedResolvedShot && selectedManifestShot ? (
        <div className="flex flex-1 flex-col overflow-y-auto">
          {/* Scrubber strip: prev/next arrows and up to 5 real shot stills */}
          <div className="flex shrink-0 items-center gap-1.5 border-b border-line bg-paper px-3 py-2">
            <button
              type="button"
              data-testid="cinema-prev-shot"
              disabled={selectedIdx <= 0}
              onClick={() => selectShotByIndex(selectedIdx - 1)}
              aria-label="Previous shot"
              title="Previous shot"
              className={cn(
                "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] border border-transparent text-ink-soft transition-colors hover:bg-sunken hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent motion-reduce:transition-none",
                focusRing,
              )}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </button>

            <div
              role="tablist"
              aria-label="Shots"
              data-testid="cinema-scrubber-strip"
              className="grid flex-1 grid-cols-5 gap-[5px]"
            >
              {visibleWindow.indices.map((idx) => {
                const shot = resolvedShots[idx];
                const isSelected = shot.id === selectedResolvedShot.id;
                const isLive = shot.id === liveShotId;
                const groundCss = colorSpecToCss(manifest.palette[shot.ground]);
                const still = stills[shot.id];
                const label = formatShotName(shot.id);
                return (
                  <button
                    key={shot.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    data-shot-id={shot.id}
                    onClick={() => selectShotByIndex(idx)}
                    title={`${label} (${shot.startSec.toFixed(2)}s)`}
                    aria-label={`Shot ${idx + 1} of ${resolvedShots.length}: ${label}`}
                    className={cn(
                      "relative aspect-video overflow-hidden rounded-[4px] border-2 bg-matte p-0 transition-colors motion-reduce:transition-none",
                      isSelected ? "border-select" : "border-transparent hover:border-line",
                      focusRing,
                    )}
                  >
                    {still?.url ? (
                      <img
                        src={still.url}
                        alt=""
                        className="block h-full w-full object-cover"
                      />
                    ) : (
                      <span
                        aria-hidden
                        className="block h-full w-full bg-sunken motion-safe:animate-pulse"
                      />
                    )}
                    <span
                      aria-hidden
                      className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px]"
                      style={{ backgroundColor: groundCss }}
                    />
                    {isLive ? (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute right-[3px] top-[3px] h-[6px] w-[6px] rounded-full border border-matte bg-select"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              data-testid="cinema-next-shot"
              disabled={selectedIdx >= resolvedShots.length - 1}
              onClick={() => selectShotByIndex(selectedIdx + 1)}
              aria-label="Next shot"
              title="Next shot"
              className={cn(
                "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] border border-transparent text-ink-soft transition-colors hover:bg-sunken hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent motion-reduce:transition-none",
                focusRing,
              )}
            >
              <ChevronRight className="h-4 w-4" aria-hidden />
            </button>
          </div>

          {/* Big still with real frame and on-still draggable caption bar */}
          <div className="px-3 pt-3">
            <div className="overflow-hidden rounded-[8px] border border-line bg-matte">
              <div
                ref={stageRef}
                data-testid="cinema-big-still-stage"
                className={cn(
                  "relative select-none overflow-hidden bg-matte",
                  isWide ? "aspect-video w-full" : "mx-auto aspect-[9/16] max-h-[268px] w-auto",
                )}
              >
                {selectedStill?.url ? (
                  <img
                    src={selectedStill.url}
                    alt={`${selectedShotName} still`}
                    data-testid="cinema-big-still-img"
                    className={cn(
                      "pointer-events-none block h-full w-full object-cover transition-opacity duration-150 motion-reduce:transition-none",
                      selectedStill.loading && "opacity-75",
                    )}
                  />
                ) : (
                  <div
                    aria-label="Loading shot frame"
                    className="flex h-full w-full items-center justify-center bg-sunken/30 text-matte-text/70 motion-safe:animate-pulse"
                  >
                    <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
                  </div>
                )}

                {/* Warm cut flash feedback pulse */}
                {flashPulsing ? (
                  <div
                    aria-hidden
                    onAnimationEnd={() => setFlashPulsing(false)}
                    className="pointer-events-none absolute inset-0 bg-paper-2/60 motion-safe:animate-ping motion-reduce:hidden"
                    style={{ animationDuration: "240ms", animationIterationCount: 1 }}
                  />
                ) : null}

                {/* Safe-area guide overlay (shown when toggled, dragging, or caption enters danger zone) */}
                {showOverlayGuide ? (
                  isWide ? (
                    <div
                      data-testid="cinema-safe-guide"
                      aria-hidden
                      className="pointer-events-none absolute inset-x-0 bottom-0 top-[92%] flex items-end justify-end border-t border-dashed px-1.5 py-0.5 font-mono text-[9px] text-matte-text"
                      style={{
                        borderTopColor: "var(--nb-hud-danger)",
                        backgroundColor: "color-mix(in srgb, var(--nb-hud-danger) 28%, transparent)",
                      }}
                    >
                      Player controls
                    </div>
                  ) : (
                    <>
                      <div
                        data-testid="cinema-safe-guide"
                        aria-hidden
                        className="pointer-events-none absolute inset-x-0 bottom-0 top-[62%] flex items-end justify-end border-t border-dashed px-1.5 py-0.5 font-mono text-[9px] text-matte-text"
                        style={{
                          borderTopColor: "var(--nb-hud-danger)",
                          backgroundColor: "color-mix(in srgb, var(--nb-hud-danger) 26%, transparent)",
                        }}
                      >
                        Platform controls
                      </div>
                      <div
                        aria-hidden
                        className="pointer-events-none absolute bottom-[20%] left-[87%] right-0 top-[40%] border-l border-dashed"
                        style={{
                          borderLeftColor: "var(--nb-hud-warn)",
                          backgroundColor: "color-mix(in srgb, var(--nb-hud-warn) 22%, transparent)",
                        }}
                      />
                    </>
                  )
                ) : null}

                {/* On-still caption bar with six-dot grip, inline text input, and counter */}
                {activeCaption ? (
                  <div
                    data-testid="cinema-still-caption-bar"
                    className="absolute left-1/2 z-10 flex max-w-[90%] -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-[4px] border bg-matte py-[2px] pl-1 pr-1.5 text-matte-text shadow-frame touch-none"
                    style={{
                      top: `${captionTopPct.toFixed(1)}%`,
                      borderColor: activeCaptionDanger
                        ? "var(--nb-danger)"
                        : "color-mix(in srgb, var(--nb-matte-text) 24%, transparent)",
                    }}
                  >
                    <button
                      type="button"
                      role="slider"
                      data-testid="cinema-caption-grip"
                      disabled={readOnly}
                      tabIndex={readOnly ? -1 : 0}
                      aria-label="Caption height"
                      aria-valuemin={yBounds.min}
                      aria-valuemax={yBounds.max}
                      aria-valuenow={liveCaptionY}
                      aria-valuetext={`${liveCaptionY} pixels`}
                      title="Drag up or down (or use arrow keys) to set caption height"
                      onPointerDown={handleGripPointerDown}
                      onKeyDown={handleGripKeyDown}
                      className={cn(
                        "inline-flex h-[18px] w-4 shrink-0 cursor-ns-resize items-center justify-center rounded-[2px] border-0 bg-transparent p-0 text-matte-text opacity-65 transition-opacity hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-35 motion-reduce:transition-none touch-none",
                        focusRing,
                      )}
                    >
                      <GripVertical className="h-3 w-3" aria-hidden />
                    </button>

                    <input
                      type="text"
                      data-testid="cinema-still-caption-input"
                      disabled={readOnly}
                      aria-label="Edit caption text"
                      value={activeInlineValue}
                      onChange={(e) => setDraftCaption({ id: activeCaption.id, text: e.target.value })}
                      onBlur={() => {
                        if (draftCaption && draftCaption.id === activeCaption.id) {
                          commitCaptionText(activeCaption.id, activeCaption.text, draftCaption.text);
                          setDraftCaption(null);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.currentTarget.blur();
                        } else if (e.key === "Escape") {
                          setDraftCaption(null);
                          e.currentTarget.blur();
                        }
                      }}
                      className={cn(
                        "h-[18px] rounded-[2px] border-0 bg-transparent px-0.5 py-0 text-center font-sans text-[11px] font-semibold leading-none text-matte-text focus:outline focus:outline-[1.5px] focus:outline-select disabled:cursor-default",
                        isWide ? "min-w-[76px] w-[176px] max-w-[214px]" : "min-w-0 w-full flex-1",
                      )}
                    />

                    {shotCaptions.length > 1 ? (
                      <button
                        type="button"
                        data-testid="cinema-caption-counter"
                        onClick={cycleShotCaption}
                        aria-label={`Caption ${activeCapIdx + 1} of ${shotCaptions.length}, click for next`}
                        title={`Switch caption (${activeCapIdx + 1} of ${shotCaptions.length})`}
                        className={cn(
                          "inline-flex h-4 shrink-0 items-center justify-center rounded-[3px] border px-1 font-mono text-[9px] leading-none text-matte-text transition-opacity hover:opacity-100 motion-reduce:transition-none",
                          focusRing,
                        )}
                        style={{
                          borderColor: "color-mix(in srgb, var(--nb-matte-text) 28%, transparent)",
                          backgroundColor: "color-mix(in srgb, var(--nb-matte-text) 10%, transparent)",
                        }}
                      >
                        {activeCapIdx + 1}/{shotCaptions.length}
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {/* Live Y coordinate readout at top-right while dragging the caption grip */}
                {isDraggingCaption ? (
                  <div
                    data-testid="cinema-caption-y-pill"
                    className={cn(
                      "pointer-events-none absolute right-2 top-2 z-20 rounded-[4px] px-1.5 py-0.5 font-mono text-[10px] tabular-nums",
                      activeCaptionDanger ? "text-danger-text" : "text-matte-text",
                    )}
                    style={{
                      backgroundColor: "color-mix(in srgb, var(--nb-matte) 88%, transparent)",
                    }}
                  >
                    {liveCaptionY}px{activeCaptionDanger ? " \u00b7 Low" : ""}
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {/* Shot bar: live indicator, short readable name, timing, Clip button */}
          <div className="flex items-center justify-between gap-2 px-3 py-2.5">
            <div className="flex min-w-0 items-baseline gap-[7px]">
              <span
                aria-hidden
                title={selectedResolvedShot.id === liveShotId ? "At playhead" : undefined}
                className={cn(
                  "inline-block h-[6px] w-[6px] shrink-0 self-center rounded-full",
                  selectedResolvedShot.id === liveShotId ? "bg-select" : "bg-sunken-3",
                )}
              />
              <span
                title={selectedShotName}
                data-testid="cinema-shot-name"
                className="truncate font-title text-[15px] font-semibold tracking-[-0.02em] text-ink"
              >
                {selectedShotName}
              </span>
              <span className="shrink-0 font-mono text-[11px] text-ink-soft tabular-nums">
                {selectedResolvedShot.startSec.toFixed(2)}s &middot; {selectedResolvedShot.durationSec.toFixed(2)}s
              </span>
              {resolvedShots.length > 5 ? (
                <span className="shrink-0 font-mono text-[10px] text-ink-soft/80 tabular-nums">
                  ({selectedIdx + 1}/{resolvedShots.length})
                </span>
              ) : null}
            </div>

            <button
              type="button"
              data-testid="cinema-clip-btn"
              disabled={renderingShot}
              onClick={() => void runSingleShotPreview()}
              aria-label="Export this shot as a clip"
              title="Render and preview just this shot"
              className={cn(
                "inline-flex h-6 shrink-0 items-center justify-center gap-1 rounded-[5px] border border-transparent bg-primary px-2 text-[11px] font-semibold text-primary-ink transition-opacity hover:opacity-95 disabled:opacity-60 motion-reduce:transition-none",
                focusRing,
              )}
            >
              {renderingShot ? (
                <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden />
              ) : (
                <Play className="h-3 w-3 fill-current" aria-hidden />
              )}
              <span>{renderingShot ? "..." : "Clip"}</span>
            </button>
          </div>

          {/* Rendered single-shot clip player */}
          {shotClip && shotClip.shotId === selectedResolvedShot.id ? (
            <div className="mx-3 mb-2.5 flex flex-col gap-1.5 rounded-[8px] border border-line bg-paper-2 p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] text-ink-soft tabular-nums">
                  {selectedShotName} clip &middot; {shotClip.frameCount}f &middot; {Math.round(shotClip.renderMs)}ms
                </span>
                <button
                  type="button"
                  onClick={() => setShotClip(null)}
                  aria-label="Close shot clip"
                  className={cn(
                    "inline-flex h-5 w-5 items-center justify-center rounded text-ink-soft hover:bg-sunken hover:text-ink",
                    focusRing,
                  )}
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              </div>
              <video
                key={shotClip.key}
                src={shotClip.url}
                controls
                autoPlay
                loop
                playsInline
                className="max-h-44 w-full rounded bg-matte"
              />
            </div>
          ) : null}

          {/* Three Deck Flip tabs: Look / Cue / Text */}
          <div
            role="tablist"
            aria-label="Shot controls"
            className="grid shrink-0 grid-cols-3 border-y border-line bg-paper-2"
          >
            {(["look", "cue", "text"] as const).map((tab) => {
              const selected = activeTab === tab;
              const label = tab === "look" ? "Look" : tab === "cue" ? "Cue" : "Text";
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  data-testid={`cinema-tab-${tab}`}
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab)}
                  className={cn(
                    "h-[34px] border-0 border-b-2 bg-transparent text-[12px] font-semibold transition-colors motion-reduce:transition-none",
                    selected
                      ? "border-select text-select-text"
                      : "border-transparent text-ink-soft hover:text-ink",
                    focusRing,
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Active tab body */}
          <div className="flex flex-1 flex-col gap-3 px-3 py-3.5">
            {activeTab === "look" ? (
              <>
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-ink-soft">Ground</span>
                    <span data-testid="cinema-ground-name" className="font-mono text-[11px] text-ink">
                      {formatGroundName(selectedManifestShot.ground)}
                    </span>
                  </div>
                  <div
                    role="group"
                    aria-label="Ground colour"
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    {paletteEntries.map(([key, spec]) => {
                      const isSelected = selectedManifestShot.ground === key;
                      const colourName = formatGroundName(key);
                      return (
                        <button
                          key={key}
                          type="button"
                          data-ground={key}
                          disabled={readOnly}
                          aria-pressed={isSelected}
                          aria-label={`Ground colour: ${colourName}`}
                          title={colourName}
                          onClick={() => updateShotGround(key)}
                          className={cn(
                            "h-6 w-6 shrink-0 rounded-full border-[1.5px] p-0 transition-transform motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50",
                            isSelected
                              ? "scale-[1.12] border-select shadow-[inset_0_0_0_2px_var(--nb-paper)]"
                              : "border-sunken-3 hover:scale-110",
                            focusRing,
                          )}
                          style={{ backgroundColor: colorSpecToCss(spec) }}
                        />
                      );
                    })}
                  </div>
                </div>

                <div className="mt-1 flex items-center justify-between gap-2 border-t border-line pt-3">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink-soft">
                    <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    Flash on cut
                  </span>
                  <button
                    type="button"
                    data-testid="cinema-flash-toggle"
                    disabled={readOnly}
                    aria-pressed={selectedManifestShot.flashOnCut}
                    onClick={toggleCutFlash}
                    className={cn(
                      "inline-flex h-6 items-center justify-center rounded-[5px] border px-2 text-[11px] font-semibold transition-colors motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50",
                      selectedManifestShot.flashOnCut
                        ? "border-select bg-select-tint text-select-text"
                        : "border-line bg-paper-2 text-ink hover:bg-sunken",
                      focusRing,
                    )}
                  >
                    {selectedManifestShot.flashOnCut ? "On" : "Off"}
                  </button>
                </div>
                {/* Film-wide Darkroom finish swatches */}
                <div className="mt-1 flex flex-col gap-2 border-t border-line pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-ink-soft">Finish</span>
                    <span
                      data-testid="darkroom-active-label"
                      className="truncate font-mono text-[11px] text-ink"
                    >
                      {effectiveDarkroom?.preset
                        ? `${DARKROOM_PRESETS[effectiveDarkroom.preset].name}${effectiveDarkroom.source === "channel" ? " (from channel)" : ""}`
                        : "None"}
                    </span>
                  </div>
                  <div
                    role="group"
                    aria-label="Darkroom finish"
                    className="grid grid-cols-3 gap-1.5"
                  >
                    {DARKROOM_SWATCHES.map((swatch) => {
                      const active =
                        swatch.id === "none"
                          ? !effectiveDarkroom?.preset
                          : effectiveDarkroom?.preset === swatch.id;
                      const isChannelDefault =
                        swatch.id !== "none" &&
                        effectiveDarkroom?.source === "channel" &&
                        effectiveDarkroom.preset === swatch.id;
                      const titleText = isChannelDefault ? `${swatch.fullName} (from channel)` : swatch.fullName;
                      return (
                        <button
                          key={swatch.id}
                          type="button"
                          disabled={readOnly}
                          data-darkroom-pick={swatch.id}
                          aria-pressed={active}
                          aria-label={titleText}
                          title={titleText}
                          onClick={() => updateDarkroomFinish(swatch.id)}
                          className={cn(
                            "flex flex-col overflow-hidden rounded-[6px] border p-0 text-left transition-colors motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50",
                            active
                              ? "border-select bg-select-tint text-select-text"
                              : "border-line bg-paper-2 text-ink-soft hover:border-sunken-3 hover:text-ink",
                            focusRing,
                          )}
                        >
                          <span
                            aria-hidden
                            className="relative block h-6 w-full shrink-0 overflow-hidden border-b border-line/60"
                            style={{ background: swatch.background }}
                          >
                            {swatch.id === "none" ? (
                              <span
                                className="absolute inset-0"
                                style={{
                                  backgroundImage:
                                    "linear-gradient(158deg, transparent calc(50% - 0.75px), rgba(110,115,125,0.55) 50%, transparent calc(50% + 0.75px))",
                                }}
                              />
                            ) : null}
                          </span>
                          <span className="block w-full truncate px-1.5 py-1 text-center text-[10.5px] font-medium leading-none">
                            {swatch.shortName}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : null}

            {activeTab === "cue" ? (
              <>
                {isWordCued && displayedCue ? (
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[12px] font-medium text-ink-soft">
                        {formatCueShort(displayedCue)}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-ink tabular-nums">
                        {selectedResolvedShot.startSec.toFixed(2)}s
                      </span>
                    </div>

                    <input
                      type="range"
                      data-testid="cinema-cue-slider"
                      disabled={readOnly}
                      min={-1}
                      max={1}
                      step={0.05}
                      value={wordCueOffset}
                      aria-label="Cue offset in seconds"
                      onChange={(e) => setDraftCueOffset(Number(e.target.value))}
                      onPointerUp={(e) => {
                        commitWordCueOffset(Number(e.currentTarget.value));
                        setDraftCueOffset(null);
                      }}
                      onKeyUp={(e) => {
                        commitWordCueOffset(Number(e.currentTarget.value));
                        setDraftCueOffset(null);
                      }}
                      className="nb-range w-full disabled:cursor-not-allowed disabled:opacity-50"
                    />

                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] text-ink-soft tabular-nums">
                        Length {selectedResolvedShot.durationSec.toFixed(2)}s
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          data-testid="cinema-cue-minus"
                          disabled={readOnly || wordCueOffset <= -1}
                          onClick={() => commitWordCueOffset(wordCueOffset - 0.1)}
                          aria-label="Nudge cue 0.10 seconds earlier"
                          title="Start 0.10s earlier"
                          className={cn(
                            "inline-flex h-6 items-center justify-center rounded-[5px] border border-line bg-paper-2 px-1.5 font-mono text-[11px] font-semibold text-ink hover:bg-sunken disabled:opacity-40",
                            focusRing,
                          )}
                        >
                          -0.10
                        </button>
                        <button
                          type="button"
                          data-testid="cinema-cue-reset"
                          disabled={readOnly || Math.abs(wordCueOffset) < 0.005}
                          onClick={() => commitWordCueOffset(0)}
                          aria-label="Reset cue offset"
                          title="Reset cue offset to 0.00s"
                          className={cn(
                            "inline-flex h-6 items-center justify-center rounded-[5px] border border-line bg-paper-2 px-1.5 font-mono text-[11px] font-semibold text-ink hover:bg-sunken disabled:opacity-40",
                            focusRing,
                          )}
                        >
                          Reset
                        </button>
                        <button
                          type="button"
                          data-testid="cinema-cue-plus"
                          disabled={readOnly || wordCueOffset >= 1}
                          onClick={() => commitWordCueOffset(wordCueOffset + 0.1)}
                          aria-label="Nudge cue 0.10 seconds later"
                          title="Start 0.10s later"
                          className={cn(
                            "inline-flex h-6 items-center justify-center rounded-[5px] border border-line bg-paper-2 px-1.5 font-mono text-[11px] font-semibold text-ink hover:bg-sunken disabled:opacity-40",
                            focusRing,
                          )}
                        >
                          +0.10
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-medium text-ink-soft">
                        {displayedCue ? formatCueShort(displayedCue) : "Fixed start"}
                      </span>
                      <span className="font-mono text-[11px] text-ink tabular-nums">
                        {selectedResolvedShot.startSec.toFixed(2)}s &middot; {selectedResolvedShot.durationSec.toFixed(2)}s
                      </span>
                    </div>
                    <p className="m-0 text-[12px] leading-relaxed text-ink-soft">
                      {selectedResolvedShot.startSec === 0
                        ? "This shot opens the film at 0.00s. Switch to a word-cued shot to nudge its cut."
                        : "This shot starts on a fixed cue rather than a spoken word."}
                    </p>
                  </div>
                )}

                {/* Tactile sound accents bound inside this shot */}
                {shotAudioCues.length > 0 ? (
                  <div className="mt-0.5 flex flex-col gap-2 border-t border-line pt-2.5">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink-soft">
                      <Volume2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      Sound accents
                    </span>
                    {shotAudioCues.map((cue) => {
                      const val = draftAudioGains[cue.id] ?? cue.gain;
                      const label = formatAudioCueLabel(cue.id, cue.kind);
                      return (
                        <div key={cue.id} className="flex flex-col gap-1">
                          <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                            <span className="truncate text-ink">
                              {label} <span className="text-ink-soft">{cue.timeSec.toFixed(2)}s</span>
                            </span>
                            <span className="shrink-0 tabular-nums text-ink-soft">{Math.round(val * 100)}%</span>
                          </div>
                          <input
                            type="range"
                            disabled={readOnly}
                            min={0}
                            max={2}
                            step={0.05}
                            value={val}
                            aria-label={`${label} volume`}
                            onChange={(e) => {
                              const nextVal = Number(e.target.value);
                              setDraftAudioGains((prev) => ({ ...prev, [cue.id]: nextVal }));
                            }}
                            onPointerUp={(e) => {
                              commitAudioGain(cue.id, cue.gain, Number(e.currentTarget.value));
                            }}
                            onKeyUp={(e) => {
                              commitAudioGain(cue.id, cue.gain, Number(e.currentTarget.value));
                            }}
                            className="nb-range w-full disabled:cursor-not-allowed disabled:opacity-50"
                          />
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </>
            ) : null}

            {activeTab === "text" ? (
              shotCaptions.length === 0 ? (
                <p className="m-0 text-[12px] text-ink-soft">No captions in this shot.</p>
              ) : (
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-ink-soft">Caption height</span>
                    <div className="flex items-center gap-2">
                      <span
                        data-testid="cinema-text-height-readout"
                        className={cn(
                          "font-mono text-[11px] tabular-nums",
                          activeCaptionDanger ? "font-semibold text-danger-text" : "text-ink",
                        )}
                      >
                        {liveCaptionY}px
                      </span>
                      {committedCaptionY !== yBounds.defaultY && !readOnly ? (
                        <button
                          type="button"
                          onClick={resetCaptionY}
                          className={cn(
                            "inline-flex h-5 items-center rounded border border-line bg-paper-2 px-1.5 font-mono text-[10px] text-ink-soft hover:bg-sunken hover:text-ink",
                            focusRing,
                          )}
                        >
                          Reset
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <p className="m-0 text-[11px] text-ink-soft">
                    Drag grip on picture or use arrow keys.
                  </p>

                  <div className="flex flex-col gap-2 pt-0.5">
                    {shotCaptions.map((cap, idx) => {
                      const val = draftCaption?.id === cap.id ? draftCaption.text : cap.text;
                      const isCurrent = idx === activeCapIdx;
                      return (
                        <div key={cap.id} className="flex flex-col gap-1">
                          <label
                            htmlFor={`cinema-cap-line-${cap.id}`}
                            className="font-mono text-[10px] text-ink-soft tabular-nums"
                          >
                            {shotCaptions.length > 1 ? `Line ${idx + 1} \u00b7 ` : ""}
                            {cap.startSec.toFixed(2)}s - {cap.endSec.toFixed(2)}s
                          </label>
                          <input
                            id={`cinema-cap-line-${cap.id}`}
                            type="text"
                            disabled={readOnly}
                            value={val}
                            onFocus={() => {
                              setActiveCapIndexByShot((prev) => ({
                                ...prev,
                                [selectedResolvedShot.id]: idx,
                              }));
                            }}
                            onChange={(e) => setDraftCaption({ id: cap.id, text: e.target.value })}
                            onBlur={() => {
                              if (draftCaption && draftCaption.id === cap.id) {
                                commitCaptionText(cap.id, cap.text, draftCaption.text);
                                setDraftCaption(null);
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.currentTarget.blur();
                              } else if (e.key === "Escape") {
                                setDraftCaption(null);
                                e.currentTarget.blur();
                              }
                            }}
                            className={cn(
                              "w-full rounded-[5px] border bg-paper-2 px-2 py-1.5 font-sans text-[12.5px] text-ink focus:border-select focus:outline-hidden disabled:cursor-not-allowed disabled:opacity-60",
                              isCurrent ? "border-select/60" : "border-line",
                            )}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )
            ) : null}
          </div>
        </div>
      ) : null}
    </aside>
  );
}
