/**
 * File Description: 3-Way Look Test (5-second Style Scout) modal comparing three distinct Cinema visual directions side-by-side with live Metal frames and one-click undoable look locking.
 * Inputs and outputs: open Film, format, current Cinema manifest, and commit callback -> interactive Style Scout comparison dialog.
 * Used by: editor/src/screens/EditStage.tsx, editor/src/screens/LookStage.tsx.
 */

import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, RefreshCw, Sparkles, X } from "lucide-react";
import {
  CINEMA_LOOK_PRESETS,
  rgbTupleToCss,
  rgbTupleToHex,
  type CinemaLookPreset,
} from "../../../../src/dl/cinemaPresets";
import type { Film } from "../../../../src/dl/schema";
import type { Format } from "../../formats";
import { Badge, Button, cn } from "../ui";
import type { BrowserCinemaManifest } from "./CinemaShotInspector";

interface LookTestCardData {
  preset: CinemaLookPreset;
  hudPassed: boolean;
  captionCollisions: number;
  frames: Array<{
    slot: number;
    label: string;
    timeSec: number;
    frame: number;
    dataUrl: string;
  }>;
}

interface LookTestsApiResponse {
  cards: LookTestCardData[];
  totalMs: number;
  backend: "metal" | "software";
}

export interface CinemaLookScoutProps {
  open: boolean;
  film: Film;
  format: Format;
  readOnly: boolean;
  onCommit: (nextFilm: Film, label: string) => void;
  onClose: () => void;
}

// Applies a chosen Cinema look preset onto a Cinema manifest copy without mutating the input.
function applyPresetClient(manifest: BrowserCinemaManifest, preset: CinemaLookPreset): BrowserCinemaManifest {
  return {
    ...manifest,
    palette: { ...preset.palette },
    shots: manifest.shots.map((shot, idx) => ({
      ...shot,
      ground: preset.groundSequence[idx % preset.groundSequence.length] ?? shot.ground,
    })),
  };
}

// 3-Way Look Test modal rendering Swiss Industrial 3D, Obsidian Blueprint, and Editorial Ivory side-by-side.
export function CinemaLookScout({ open, film, format, readOnly, onCommit, onClose }: CinemaLookScoutProps) {
  const [result, setResult] = useState<LookTestsApiResponse | null>(null);
  const [baseManifest, setBaseManifest] = useState<BrowserCinemaManifest | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const manifestOverride = format === "reel" ? film.cinema?.reelManifest ?? film.cinema?.manifest : film.cinema?.manifest;

  // Fetches the Cinema manifest and renders the 3 side-by-side 5-second look tests via the backend.
  const loadLookTests = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const projRes = await fetch("/api/cinema/project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: film.id, format, film, manifest: manifestOverride }),
      });
      const proj = (await projRes.json()) as { available: boolean; manifest: BrowserCinemaManifest | null; error?: string };
      if (!projRes.ok) throw new Error(proj.error ?? `HTTP ${projRes.status}`);
      if (!proj.available || !proj.manifest) {
        throw new Error(`No Cinema manifest found for "${film.id}" (${format}).`);
      }
      setBaseManifest(proj.manifest);

      const testRes = await fetch("/api/cinema/look-tests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: film.id, format, manifest: proj.manifest }),
      });
      const data = (await testRes.json()) as LookTestsApiResponse & { error?: string };
      if (!testRes.ok) throw new Error(data.error ?? `HTTP ${testRes.status}`);
      setResult(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [film, format, manifestOverride]);

  useEffect(() => {
    if (!open) return;
    void loadLookTests();
  }, [open, loadLookTests]);

  // Closes the dialog cleanly on Escape.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const activePresetId = film.cinema?.lookPreset ?? CINEMA_LOOK_PRESETS[0].id;

  // Locks the selected look preset into the film via Studio's global undo/redo commit.
  const lockLook = (preset: CinemaLookPreset) => {
    if (!baseManifest || readOnly) return;
    const nextManifest = applyPresetClient(baseManifest, preset);
    const accentRgb = preset.palette[preset.accentKey] ?? preset.palette.orange;
    const accentHex = accentRgb ? rgbTupleToHex(accentRgb) : film.accent;
    const prevCinema = film.cinema ?? {};
    const nextCinema =
      format === "reel"
        ? { ...prevCinema, lookPreset: preset.id, reelManifest: nextManifest as Record<string, unknown> }
        : { ...prevCinema, lookPreset: preset.id, manifest: nextManifest as Record<string, unknown> };
    onCommit(
      {
        ...film,
        direction: "cinema",
        accent: accentHex,
        theme: { ...(film.theme ?? {}), accent: accentHex },
        cinema: nextCinema,
      },
      `Lock Cinema look: ${preset.name}`,
    );
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="3-Way Look Test Style Scout"
      data-testid="cinema-look-scout-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--nb-hud-scrim)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-line bg-paper text-ink shadow-frame">
        <header className="flex items-center justify-between gap-3 border-b border-line bg-paper-2 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Sparkles className="h-4 w-4 text-primary" />
            <div>
              <h2 className="font-title text-base font-semibold text-ink">3-Way Look Test - 5s Style Scout</h2>
              <p className="font-mono text-xs text-ink-soft">
                Compare three optical directions rendered live from your Cinema shots, then lock one into the project.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {result ? (
              <Badge tone="neutral">
                {result.backend} - {Math.round(result.totalMs)}ms
              </Badge>
            ) : null}
            <Button size="sm" disabled={loading} onClick={() => void loadLookTests()} title="Re-render 3 look tests">
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
              Refresh
            </Button>
            <Button size="sm" tone="ghost" iconOnly onClick={onClose} aria-label="Close Style Scout">
              <X className="h-4 w-4" />
            </Button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-5">
          {loading && !result ? (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-ink-soft">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
              <p className="font-mono text-xs">Rendering 3 optical look tests across the opening 5 seconds...</p>
            </div>
          ) : null}

          {error ? (
            <div role="alert" className="rounded border border-danger bg-danger/10 p-3 font-mono text-xs text-danger-text">
              {error}
            </div>
          ) : null}

          {result ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {result.cards.map((card) => {
                const isSelected = activePresetId === card.preset.id;
                return (
                  <article
                    key={card.preset.id}
                    data-look-preset={card.preset.id}
                    className={cn(
                      "flex flex-col overflow-hidden rounded-lg border bg-paper-2 transition-colors",
                      isSelected ? "border-select ring-1 ring-select" : "border-line",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2 border-b border-line px-3.5 py-3">
                      <div className="min-w-0">
                        <h3 className="font-sans text-sm font-semibold text-ink">{card.preset.name}</h3>
                        <p className="font-mono text-[11px] text-ink-soft">{card.preset.tagline}</p>
                      </div>
                      {isSelected ? <Badge tone="select">Locked</Badge> : null}
                    </div>

                    {/* 3-panel 5-second look strip */}
                    <div className="grid grid-cols-3 gap-1.5 bg-matte p-2">
                      {card.frames.map((frame) => (
                        <figure key={frame.slot} className="flex flex-col gap-1">
                          <img
                            src={frame.dataUrl}
                            alt={`${card.preset.name} ${frame.label}`}
                            className="w-full rounded-sm object-cover"
                          />
                          <figcaption className="truncate text-center font-mono text-[10px] text-matte-text/80">
                            {frame.label}
                          </figcaption>
                        </figure>
                      ))}
                    </div>

                    <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
                      <div className="flex flex-col gap-2">
                        <p className="font-sans text-xs leading-relaxed text-ink-soft">{card.preset.description}</p>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1" aria-label={`${card.preset.name} palette swatches`}>
                            {["cream", "orange", "cobalt", "ink", "silver"].map((k) => (
                              <span
                                key={k}
                                title={k}
                                className="h-4 w-4 rounded-sm border border-line"
                                style={{ backgroundColor: rgbTupleToCss(card.preset.palette[k]) }}
                              />
                            ))}
                          </div>
                          <Badge tone={card.hudPassed ? "success" : "danger"}>
                            {card.hudPassed ? "HUD Safe" : `${card.captionCollisions} HUD Hit`}
                          </Badge>
                        </div>
                      </div>

                      <Button
                        size="sm"
                        tone={isSelected ? "select" : "primary"}
                        disabled={readOnly}
                        onClick={() => lockLook(card.preset)}
                        className="w-full justify-center"
                      >
                        <Check className="h-3.5 w-3.5" />
                        {isSelected ? "Keep This Look" : `Lock ${card.preset.name}`}
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
