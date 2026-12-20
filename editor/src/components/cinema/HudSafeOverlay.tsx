/**
 * File Description: Interactive platform HUD exclusion-zone overlay rendered over Studio's live video preview (YouTube Shorts / Reels safe zones in portrait, broadcast title-safe margins in landscape).
 * Inputs and outputs: preview format, canvas dimensions, and live caption cards -> pointer-events-none HUD overlay layer styled strictly with Studio CSS tokens.
 * Used by: editor/src/preview/FilmPreviewCanvas.tsx.
 */

import { Heart, MessageCircle, Repeat2, Share2 } from "lucide-react";
import { PORTRAIT_HUD_ZONES } from "../../../../src/dl/hudZones";
import type { PreviewCaptionCard, PreviewFormat } from "../../preview/previewClient";

export interface HudSafeOverlayProps {
  format: PreviewFormat;
  width: number;
  height: number;
  captions: readonly PreviewCaptionCard[];
}

// Checks whether a caption box intersects any portrait platform HUD exclusion zone.
function captionHitsPortraitHud(card: PreviewCaptionCard, width: number, height: number): boolean {
  return PORTRAIT_HUD_ZONES.some((zone) => {
    const zx0 = zone.x0 * width;
    const zy0 = zone.y0 * height;
    const zx1 = zone.x1 * width;
    const zy1 = zone.y1 * height;
    return card.left < zx1 && card.right > zx0 && card.top < zy1 && card.bottom > zy0;
  });
}

// Renders YouTube Shorts / Reels HUD exclusion zones over the active preview frame using Studio tokens.
export function HudSafeOverlay({ format, width, height, captions }: HudSafeOverlayProps) {
  if (format === "long") {
    return (
      <div
        data-testid="hud-safe-overlay"
        aria-label="Broadcast title-safe guide"
        className="pointer-events-none absolute inset-0"
      >
        <div
          className="absolute border-2 border-dashed"
          style={{
            left: "5%",
            top: "5%",
            width: "90%",
            height: "90%",
            borderColor: "var(--nb-hud-safe)",
          }}
        >
          <span
            className="absolute left-2 top-2 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-matte-text"
            style={{ backgroundColor: "var(--nb-hud-scrim)" }}
          >
            TITLE SAFE 90%
          </span>
        </div>
      </div>
    );
  }

  const anyCollision = captions.some((c) => captionHitsPortraitHud(c, width, height));

  return (
    <div
      data-testid="hud-safe-overlay"
      aria-label="Platform HUD safe zones overlay"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {PORTRAIT_HUD_ZONES.map((zone) => {
        const isRail = zone.id === "rightRail";
        const accentToken = isRail ? "var(--nb-hud-warn)" : "var(--nb-hud-danger)";
        return (
          <div
            key={zone.id}
            data-hud-zone={zone.id}
            className="absolute border"
            style={{
              left: `${zone.x0 * 100}%`,
              top: `${zone.y0 * 100}%`,
              width: `${(zone.x1 - zone.x0) * 100}%`,
              height: `${(zone.y1 - zone.y0) * 100}%`,
              borderColor: accentToken,
              backgroundColor: `color-mix(in srgb, ${accentToken} 18%, transparent)`,
              backgroundImage: `repeating-linear-gradient(-45deg, transparent 0 8px, color-mix(in srgb, ${accentToken} 14%, transparent) 8px 10px)`,
            }}
          >
            {!isRail ? (
              <span
                className="absolute left-2 top-1.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-matte-text"
                style={{ backgroundColor: "var(--nb-hud-scrim)" }}
              >
                {zone.label}
              </span>
            ) : (
              <div className="flex h-full flex-col items-center justify-evenly py-2 text-matte-text">
                <span className="flex h-6 w-6 items-center justify-center rounded-full" style={{ backgroundColor: "var(--nb-hud-scrim)" }}>
                  <Heart className="h-3.5 w-3.5" />
                </span>
                <span className="flex h-6 w-6 items-center justify-center rounded-full" style={{ backgroundColor: "var(--nb-hud-scrim)" }}>
                  <MessageCircle className="h-3.5 w-3.5" />
                </span>
                <span className="flex h-6 w-6 items-center justify-center rounded-full" style={{ backgroundColor: "var(--nb-hud-scrim)" }}>
                  <Share2 className="h-3.5 w-3.5" />
                </span>
                <span className="flex h-6 w-6 items-center justify-center rounded-full" style={{ backgroundColor: "var(--nb-hud-scrim)" }}>
                  <Repeat2 className="h-3.5 w-3.5" />
                </span>
              </div>
            )}
          </div>
        );
      })}

      {/* Highlight live caption rectangles in green (safe) or red (collision). */}
      {captions.map((card, idx) => {
        const hit = captionHitsPortraitHud(card, width, height);
        const outlineToken = hit ? "var(--nb-hud-danger)" : "var(--nb-hud-safe)";
        return (
          <div
            key={idx}
            data-hud-caption-check={hit ? "collision" : "safe"}
            className="absolute border-2"
            style={{
              left: `${(card.left / width) * 100}%`,
              top: `${(card.top / height) * 100}%`,
              width: `${((card.right - card.left) / width) * 100}%`,
              height: `${((card.bottom - card.top) / height) * 100}%`,
              borderColor: outlineToken,
            }}
          />
        );
      })}

      <span
        data-testid="hud-status-pill"
        className="absolute right-2 top-[9%] rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-matte-text"
        style={{
          backgroundColor: "var(--nb-hud-scrim)",
          borderLeft: `3px solid ${anyCollision ? "var(--nb-hud-danger)" : "var(--nb-hud-safe)"}`,
        }}
      >
        {anyCollision ? "HUD OVERLAP" : "HUD CLEAR"}
      </span>
    </div>
  );
}
