/**
 * File Description: Cached real shot-still loader for the Cinema Shot Inspector scrubber strip and big stage preview.
 * Inputs and outputs: Active Cinema manifest, timeline, visible shot window, and Darkroom preset -> cached still URLs/loading flags keyed by shot id.
 * Used by: editor/src/components/cinema/useCinemaInspectorState.ts.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { CinemaManifest } from "../../../../backend/cinema/schema";
import type { DarkroomPresetId } from "../../../../backend/cinema/darkroom/presets";
import type { CinemaProjectSnapshot, CinemaShotStillResult } from "../../../../backend/preview/cinemaPreview";
import type { Format } from "../../formats";
import { cinemaShotStill } from "../../state/panelRequests";
import type { CachedStillEntry } from "./cinemaInspectorShared";
import { shotStillSignature, type ScrubberWindow } from "./cinemaPanelLogic";

type ResolvedTimeline = NonNullable<CinemaProjectSnapshot["timeline"]>;
type ResolvedShot = ResolvedTimeline["shots"][number];

interface UseCinemaShotStillsInput {
  filmId: string;
  format: Format;
  manifest: CinemaManifest | null;
  timeline: ResolvedTimeline | null;
  resolvedShots: ResolvedShot[];
  selectedResolvedShot: ResolvedShot | null;
  visibleWindow: ScrubberWindow;
  isWide: boolean;
  paletteKey: string;
  effectiveDarkroomPreset: DarkroomPresetId | null;
}

// Fetches and caches real rendered stills for the selected shot and visible scrubber shots with concurrency 2.
export function useCinemaShotStills({
  filmId,
  format,
  manifest,
  timeline,
  resolvedShots,
  selectedResolvedShot,
  visibleWindow,
  isWide,
  paletteKey,
  effectiveDarkroomPreset,
}: UseCinemaShotStillsInput): Record<string, CachedStillEntry> {
  // Real cached shot stills keyed by shot id.
  const [stills, setStills] = useState<Record<string, CachedStillEntry>>({});
  const stillsRef = useRef<Record<string, CachedStillEntry>>({});
  stillsRef.current = stills;

  // Computes a stable signature for one shot's rendered still so unchanged shots stay cached.
  const shotStillSig = useCallback(
    (shotId: string): string => {
      if (!manifest || !timeline) return "";
      const rShot = timeline.shots.find((s) => s.id === shotId);
      const mShot = manifest.shots.find((s) => s.id === shotId);
      if (!rShot || !mShot) return "";
      return shotStillSignature({
        filmId,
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
    [filmId, format, manifest, timeline, paletteKey, effectiveDarkroomPreset],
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
            { slug: filmId, format, shotId: item.shotId, manifest, width: stillWidth, hideCaptions: true },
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
  }, [filmId, format, manifest, timeline, resolvedShots, selectedResolvedShot, visibleWindow, isWide, shotStillSig]);

  return stills;
}
