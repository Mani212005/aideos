/**
 * File Description: Stationary blurred film frames forming behind the start-page question. Each frame starts as a pencil outline and clips into a real frame of the chosen look or channel as answers progress or while the user types, never reverting back to an outline.
 * Inputs and outputs: selected formats, look, channel, progress fraction, and live typing tick -> stationary blurred frame rows with channel badges.
 * Used by: editor/src/components/shell/StartConversation.tsx.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import card1Img from "../../../front/assets/card-1.jpg";
import card2Img from "../../../front/assets/card-2.jpg";
import card3Img from "../../../front/assets/card-3.jpg";
import card4Img from "../../../front/assets/card-4.jpg";
import f1Img from "../../../front/assets/f-1.jpg";
import f2Img from "../../../front/assets/f-2.jpg";
import f3Img from "../../../front/assets/f-3.jpg";
import f4Img from "../../../front/assets/f-4.jpg";
import gBlueprintImg from "../../../front/assets/g-blueprint.jpg";
import gCharcoalImg from "../../../front/assets/g-charcoal.jpg";
import gDarkImg from "../../../front/assets/g-dark.jpg";
import gDotsImg from "../../../front/assets/g-dots.jpg";
import gPaperImg from "../../../front/assets/g-paper.jpg";
import gParchmentImg from "../../../front/assets/g-parchment.jpg";
import houseImg from "../../../front/assets/house.jpg";
import nightImg from "../../../front/assets/night.jpg";
import type { StartChannel, StartLook, StartShape } from "./startConversationState";

/** Public real frames bundled in the Studio, grouped by visual look and shape. */
export const LOOK_PREVIEW_IMAGE: Record<StartLook, string> = {
  cine: houseImg,
  paper: f1Img,
  clean: gDotsImg,
  dark: gDarkImg,
};

export const SHAPE_PREVIEW_IMAGE: Record<StartShape, string> = {
  tall: card2Img,
  wide: houseImg,
};

const LOOK_FRAMES: Record<StartLook, { tall: readonly string[]; wide: readonly string[] }> = {
  cine: {
    tall: [card1Img, card2Img, card3Img, card4Img],
    wide: [houseImg, nightImg, f1Img, f2Img, f3Img, f4Img],
  },
  paper: {
    tall: [card4Img, card1Img, card3Img, card2Img],
    wide: [f1Img, f2Img, f3Img, f4Img, gParchmentImg, houseImg],
  },
  clean: {
    tall: [gDotsImg, gPaperImg, gParchmentImg, gBlueprintImg],
    wide: [gDotsImg, gPaperImg, gParchmentImg, gBlueprintImg],
  },
  dark: {
    tall: [gDarkImg, gCharcoalImg, nightImg, gBlueprintImg],
    wide: [gDarkImg, gCharcoalImg, nightImg, gBlueprintImg],
  },
};

/** Six simple pencil-sketch outlines that draw themselves before real frames take their place. */
const SKETCHES: ReadonlyArray<React.ReactNode> = [
  <>
    <path pathLength={1} d="M8 62q10-5 20 0t20 0 20 0 24 0M14 72q10-5 20 0t20 0 20 0" />
    <path pathLength={1} d="M28 58h40l-8 11H37z" />
    <path pathLength={1} d="M47 58V24l18 26H47" />
    <path pathLength={1} className="sc-accent" d="M47 30 34 50h13" />
    <circle pathLength={1} cx={76} cy={26} r={7} />
  </>,
  <>
    <ellipse pathLength={1} cx={50} cy={48} rx={34} ry={11} />
    <path pathLength={1} d="M16 48q4 28 34 28t34-28" />
    <path pathLength={1} className="sc-accent" d="M32 50 68 44" />
    <path pathLength={1} d="M64 40l5 4-4 5M26 32q4-6 0-12M50 28q4-6 0-12M74 32q4-6 0-12" />
  </>,
  <>
    <circle pathLength={1} cx={50} cy={50} r={20} />
    <path pathLength={1} d="M50 30v40M36 36q14 10 28 0M36 64q14-10 28 0" />
    <path pathLength={1} className="sc-accent" d="M50 30C18 4 2 50 50 70M50 30c32-26 48 20 0 40M50 30C34 16 22 50 50 70M50 30c16-14 28 20 0 40" />
  </>,
  <>
    <circle pathLength={1} cx={50} cy={50} r={31} />
    <circle pathLength={1} cx={50} cy={50} r={25} />
    <path pathLength={1} className="sc-accent" d="M50 29l6 21H44z" />
    <path pathLength={1} d="M50 71l-6-21h12zM50 20v4M50 76v4M20 50h4M76 50h4" />
  </>,
  <>
    <rect pathLength={1} x={33} y={14} width={34} height={70} rx={6} />
    <path pathLength={1} d="M45 19h10" />
    <circle pathLength={1} cx={50} cy={48} r={12} />
    <path pathLength={1} className="sc-accent" d="M50 38l4 10h-8z" />
    <path pathLength={1} d="M40 70h20M40 75h13" />
  </>,
  <>
    <circle pathLength={1} cx={36} cy={34} r={9} />
    <path pathLength={1} d="M36 43v24M36 50l18-6M36 52l-12 8M36 67l-9 16M36 67l9 16M10 84h80" />
    <path pathLength={1} className="sc-accent" d="M58 44l10-3-3 9zM74 22v18M69 27l5-6 5 6" />
  </>,
];

export interface StartStageBackdropProps {
  formats: readonly StartShape[];
  look: StartLook;
  channel: StartChannel | null;
  progress: number;
  liveTick: number;
}

// Orders visible slot indices from the outside edges of the viewport inward so frames appear around the glass panel first.
function visibleOutsideIn(rowEl: HTMLDivElement | null, total: number): number[] {
  if (!rowEl || typeof window === "undefined") {
    const center = (total - 1) / 2;
    return Array.from({ length: total }, (_, i) => i).sort((a, b) => Math.abs(b - center) - Math.abs(a - center));
  }
  const vw = window.innerWidth;
  const cx = vw / 2;
  const frames = Array.from(rowEl.querySelectorAll<HTMLElement>(".sc-frame"));
  const visible = frames
    .map((el, idx) => {
      const rect = el.getBoundingClientRect();
      return { idx, left: rect.left, right: rect.right, dist: Math.abs((rect.left + rect.right) / 2 - cx) };
    })
    .filter((f) => f.right > 20 && f.left < vw - 20);
  if (visible.length === 0) {
    const center = (total - 1) / 2;
    return Array.from({ length: total }, (_, i) => i).sort((a, b) => Math.abs(b - center) - Math.abs(a - center));
  }
  visible.sort((a, b) => b.dist - a.dist);
  return visible.map((f) => f.idx);
}

/** Stationary blurred rows of film frames that form in place behind the conversation panel. */
export function StartStageBackdrop({ formats, look, channel, progress, liveTick }: StartStageBackdropProps) {
  const rows = useMemo<StartShape[]>(
    () => (formats.length === 0 ? ["wide"] : formats.includes("wide") && formats.includes("tall") ? ["wide", "tall"] : [...formats]),
    [formats],
  );
  const hasChosenShape = formats.length > 0;
  const blurPx = (10 - 7.5 * (hasChosenShape ? progress : 0)).toFixed(1);
  const saturate = (0.75 + 0.3 * (hasChosenShape ? progress : 0)).toFixed(2);
  const opacity = hasChosenShape ? 0.95 : 0.5;
  const rowHeight = rows.length > 1 ? "45%" : rows[0] === "tall" ? "80%" : "64%";

  const rowRefs = useRef<Partial<Record<StartShape, HTMLDivElement | null>>>({});
  // Monotonic set of made frame indices per row: once a frame is made, it never goes back to an outline.
  const [madeByRow, setMadeByRow] = useState<Record<StartShape, number[]>>({ tall: [], wide: [] });
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!hasChosenShape) return;
    const raf = requestAnimationFrame(() => {
      setMadeByRow((prev) => {
        let changed = false;
        const next: Record<StartShape, number[]> = { tall: prev.tall, wide: prev.wide };
        for (const shape of rows) {
          const total = shape === "tall" ? 12 : 6;
          const prevSet = new Set(prev[shape]);
          if (progress >= 1) {
            if (prevSet.size < total) {
              next[shape] = Array.from({ length: total }, (_, i) => i);
              changed = true;
            }
            continue;
          }
          const visible = visibleOutsideIn(rowRefs.current[shape] ?? null, total);
          const target = Math.max(
            prevSet.size,
            Math.min(visible.length, Math.max(1, Math.round(visible.length * (0.2 + 0.8 * progress))) + liveTick),
          );
          const merged = new Set(prevSet);
          for (const idx of visible) {
            if (merged.size >= target) break;
            merged.add(idx);
          }
          if (merged.size !== prevSet.size) {
            next[shape] = [...merged];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [hasChosenShape, liveTick, progress, rows]);

  const channelFrames = useMemo(() => {
    if (!channel?.sampleFilmIds?.length) return [];
    return channel.sampleFilmIds
      .map((id) => `/api/films/${encodeURIComponent(id)}/picture`)
      .filter((url) => !failedUrls.has(url));
  }, [channel, failedUrls]);

  const frameUrlFor = (shape: StartShape, index: number): string => {
    if (channelFrames.length > 0) {
      return channelFrames[index % channelFrames.length];
    }
    const pool = LOOK_FRAMES[look][shape];
    return pool[index % pool.length];
  };

  return (
    <div
      className="sc-bg"
      aria-hidden="true"
      style={
        {
          "--sc-blur": `${blurPx}px`,
          "--sc-sat": saturate,
          "--sc-op": String(opacity),
          "--sc-rh": rowHeight,
        } as React.CSSProperties
      }
    >
      {rows.map((shape) => {
        const count = shape === "tall" ? 12 : 6;
        const madeSet = new Set(madeByRow[shape]);
        return (
          <div
            key={shape}
            ref={(el) => {
              rowRefs.current[shape] = el;
            }}
            className={`sc-row sc-row-${shape}`}
            data-row-shape={shape}
          >
            <div className="sc-belt">
              {Array.from({ length: count }, (_, idx) => {
                const isMade = madeSet.has(idx);
                const src = frameUrlFor(shape, idx);
                return (
                  <div
                    key={idx}
                    className="sc-frame"
                    data-made={isMade ? "true" : "false"}
                    style={{ "--sc-d": idx } as React.CSSProperties}
                  >
                    <svg viewBox="0 0 100 100" aria-hidden="true">
                      {SKETCHES[idx % SKETCHES.length]}
                    </svg>
                    <img
                      src={src}
                      alt=""
                      className={isMade ? "is-on" : undefined}
                      onError={() => {
                        if (src.startsWith("/api/films/")) {
                          setFailedUrls((prev) => {
                            const next = new Set(prev);
                            next.add(src);
                            return next;
                          });
                        }
                      }}
                    />
                    {channel && hasChosenShape ? <em className="sc-frame-badge">{channel.displayName}</em> : null}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
