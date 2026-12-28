/**
 * File Description: Shared caption placement geometry and carry-forward for owner-controlled film settings.
 * Inputs and outputs: film, format, scope and pointer deltas -> safe card rectangles and updated films.
 * Used by: the native emitter (backend/renderIr), studio caption controls, film writers, design checks, review, the export gate and the production verify step (CAPTION_FRAMES).
 */
import type {
  CaptionPlacement,
  CaptionPlacementByFormat,
  CaptionSize,
  Film,
} from "./schema";
import {
  REEL_CAPTION_SAFE_ZONE,
  SUBTITLE_BAND_TOP_RATIO,
  getFrameMargins,
  subtitleCardHeight as captionCardHeight,
  INSET_FORMAT_FRAMES,
  type CaptionRect,
  type Format,
} from "./fullScreenHeroLayout";
export type CaptionFormat = Format;
export type CaptionScope = { kind: "film" } | { kind: "shot"; shotId: string };
export type ResolvedCaptionPlacement = CaptionPlacement & {
  source: "shot" | "film" | "default";
};
export const DEFAULT_CAPTION_PLACEMENT_WIDTH = 0.86;
export const DEFAULT_CAPTION_PLACEMENT_WIDTH_BY_FORMAT: Record<CaptionFormat, number> = {
  long: DEFAULT_CAPTION_PLACEMENT_WIDTH,
  reel: REEL_CAPTION_SAFE_ZONE.width,
};
export const DEFAULT_CAPTION_PLACEMENT: CaptionPlacement = {
  x: 0.5,
  y: SUBTITLE_BAND_TOP_RATIO,
  locked: false,
};
export const DEFAULT_CAPTION_PLACEMENT_BY_FORMAT: Record<CaptionFormat, CaptionPlacement> = {
  long: DEFAULT_CAPTION_PLACEMENT,
  reel: {
    x: REEL_CAPTION_SAFE_ZONE.centerX,
    y: REEL_CAPTION_SAFE_ZONE.defaultY,
    locked: false,
  },
};
export const CAPTION_FRAMES = INSET_FORMAT_FRAMES;
export const MIN_CAPTION_WIDTH = { long: 0.4, reel: 0.6 };
// Right-hand platform action-button strip (Shorts, Reels, TikTok) derived from REEL_CAPTION_SAFE_ZONE.
export const REEL_ACTION_ZONE = {
  x: REEL_CAPTION_SAFE_ZONE.right,
  y: REEL_CAPTION_SAFE_ZONE.top,
};
// Keeps absent widths content-sized while reserving the default envelope for editor and collision geometry.
export function resolveCaptionCardWidth(
  placement: CaptionPlacement,
  frameWidth: number,
  format: CaptionFormat = "long",
) {
  const width = (placement.w ?? DEFAULT_CAPTION_PLACEMENT_WIDTH_BY_FORMAT[format]) * frameWidth;
  const fixed = placement.w !== undefined;
  return { width, fixed, innerWidth: (fixed ? width : width * 0.92) - 58 };
}
// Clamps a normalized value between its safe limits.
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
// Returns safe placement limits for one format and chosen width.
export function captionBounds(
  format: CaptionFormat,
  width: number,
  height: number,
  w: number,
  y = 0.2,
  minimumWidth = MIN_CAPTION_WIDTH[format],
  size: CaptionSize = "usual",
) {
  const cardHeight = captionCardHeight(width, height, 2, size);
  const margins = getFrameMargins(format, width);
  const right =
    format === "reel" &&
    y + cardHeight / height > REEL_ACTION_ZONE.y
      ? Math.min(1 - margins.right / width, REEL_ACTION_ZONE.x)
      : 1 - margins.right / width;
  const left =
    format === "reel"
      ? Math.max(margins.left / width, REEL_CAPTION_SAFE_ZONE.left)
      : margins.left / width;
  const maxWidth = right - left;
  const safeWidth = clamp(w, minimumWidth, maxWidth);
  const bottom = format === "reel" ? height * REEL_CAPTION_SAFE_ZONE.bottom : height - margins.bottom;
  const lastTop = (bottom - cardHeight) / height;
  // Usual keeps the historical default even where the two-row envelope extends into the margin.
  const maxY = size === "usual" ? Math.max(DEFAULT_CAPTION_PLACEMENT_BY_FORMAT[format].y, lastTop) : lastTop;
  return {
    minX: left + safeWidth / 2,
    maxX: right - safeWidth / 2,
    minY: margins.top / height,
    maxY,
    minW: minimumWidth,
    maxW: maxWidth,
    w: safeWidth,
  };
}
// Preserves absent auto width and clamps every explicit width to the format bounds.
export function clampCaptionPlacement(
  placement: CaptionPlacement,
  format: CaptionFormat,
  size?: CaptionSize,
): CaptionPlacement {
  const { width, height } = CAPTION_FRAMES[format];
  const hasExplicitWidth = placement.w !== undefined;
  const bounds = captionBounds(
    format,
    width,
    height,
    placement.w ?? DEFAULT_CAPTION_PLACEMENT_WIDTH_BY_FORMAT[format],
    placement.y,
    hasExplicitWidth ? MIN_CAPTION_WIDTH[format] : 0,
    size,
  );
  return {
    x: clamp(placement.x, bounds.minX, bounds.maxX),
    y: clamp(placement.y, bounds.minY, bounds.maxY),
    ...(hasExplicitWidth ? { w: bounds.w } : {}),
    locked: placement.locked,
  };
}
// Maps the retired reel default position (x 0.5, y 0.78) to the reel safe default; any other saved placement is untouched.
export function migrateLegacyReelPlacement(
  entry: CaptionPlacement,
  format: CaptionFormat,
): CaptionPlacement {
  if (format !== "reel" || entry.x !== 0.5 || entry.y !== 0.78) return entry;
  const safe = DEFAULT_CAPTION_PLACEMENT_BY_FORMAT.reel;
  return { ...entry, x: safe.x, y: safe.y };
}
// Resolves shot, film and format-specific default independently in each format.
export function resolveCaptionPlacement(
  film: Pick<Film, "captionPlacement" | "captionSize" | "shots">,
  format: CaptionFormat,
  shotId?: string,
): ResolvedCaptionPlacement {
  const shot = film.shots.find((s) => s.id === shotId)?.captionPlacement?.[
    format
  ];
  const saved = shot ?? film.captionPlacement?.[format];
  const entry = saved && migrateLegacyReelPlacement(saved, format);
  // Fit the visible card without overwriting the saved position when the size changes.
  if (film.captionSize && film.captionSize !== "usual") {
    const safe = clampCaptionPlacement(entry ?? DEFAULT_CAPTION_PLACEMENT_BY_FORMAT[format], format, film.captionSize);
    return { ...safe, source: shot ? "shot" : saved ? "film" : "default" };
  }
  if (!entry) return { ...DEFAULT_CAPTION_PLACEMENT_BY_FORMAT[format], source: "default" };
  const { width, height } = CAPTION_FRAMES[format];
  const normalizedWidth = entry.w === undefined
    ? undefined
    : captionBounds(format, width, height, entry.w, entry.y).w;
  return {
    ...entry,
    ...(normalizedWidth === undefined ? {} : { w: normalizedWidth }),
    source: shot ? "shot" : "film",
  };
}
// Returns a conservative reserved band for default placements and the visible fixed box for saved placements.
export function captionCardRect(
  format: CaptionFormat,
  width: number,
  height: number,
  placement: CaptionPlacement,
  lines = 2,
  size?: CaptionSize,
): CaptionRect {
  const card = resolveCaptionCardWidth(placement, width, format);
  return {
    x: placement.x * width - card.width / 2,
    y: placement.y * height,
    w: card.width,
    h: captionCardHeight(width, height, lines, size),
  };
}
// Tests a pair of output-space rectangles for visible intersection.
export function captionRectsOverlap(a: CaptionRect, b: CaptionRect): boolean {
  return (
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
  );
}
// Snaps a coordinate near an alignment target unless the caller bypasses it.
function snapTo(value: number, targets: number[], enabled: boolean): number {
  return enabled
    ? (targets.find((target) => Math.abs(value - target) <= 0.015) ?? value)
    : value;
}
type Gesture = {
  placement: CaptionPlacement;
  format: CaptionFormat;
  dx: number;
  scale: number;
  snap: boolean;
};
// Converts scaled pointer motion into a clamped and optionally snapped 2D placement.
export function dragCaption({
  placement,
  format,
  dx,
  dy,
  scale,
  snap,
}: Gesture & { dy: number }): CaptionPlacement {
  if (placement.locked) return placement;
  const { width, height } = CAPTION_FRAMES[format];
  const next = {
    ...placement,
    x: placement.x + dx / scale / width,
    y: placement.y + dy / scale / height,
  };
  const defaultWidth = DEFAULT_CAPTION_PLACEMENT_WIDTH_BY_FORMAT[format];
  const bounds = captionBounds(
    format,
    width,
    height,
    next.w ?? defaultWidth,
    next.y,
    next.w === undefined ? 0 : undefined,
  );
  const centerX = format === "reel" ? REEL_CAPTION_SAFE_ZONE.centerX : 0.5;
  next.x = snapTo(next.x, [bounds.minX, centerX, bounds.maxX], snap && dx !== 0);
  next.y = snapTo(next.y, [bounds.minY, 0.45, bounds.maxY], snap && dy !== 0);
  const clamped = clampCaptionPlacement(next, format);
  return {
    ...clamped,
    x: dx === 0 && next.x === placement.x ? placement.x : clamped.x,
    y: dy === 0 && next.y === placement.y ? placement.y : clamped.y,
  };
}
// Resizes from one edge while retaining the opposite edge and the fixed font size.
export function resizeCaption({
  placement,
  format,
  edge,
  dx,
  scale,
  snap,
}: Gesture & { edge: "left" | "right" }): CaptionPlacement {
  if (placement.locked) return placement;
  const { width, height } = CAPTION_FRAMES[format];
  const defaultWidth = DEFAULT_CAPTION_PLACEMENT_WIDTH_BY_FORMAT[format];
  const baseWidth = placement.w ?? defaultWidth;
  const bounds = captionBounds(format, width, height, baseWidth, placement.y);
  const opposite = placement.x + ((edge === "left" ? 1 : -1) * baseWidth) / 2;
  const margin =
    format === "reel"
      ? Math.max(getFrameMargins(format, width).left / width, REEL_CAPTION_SAFE_ZONE.left)
      : getFrameMargins(format, width).left / width;
  const limit =
    edge === "left" ? opposite - margin : bounds.maxX + bounds.w / 2 - opposite;
  const delta = (dx / scale / width) * (edge === "left" ? -1 : 1);
  const w = clamp(
    snapTo(baseWidth + delta, [defaultWidth], snap && dx !== 0),
    bounds.minW,
    Math.max(bounds.minW, limit),
  );
  const clamped = clampCaptionPlacement(
    { ...placement, w, x: opposite + ((edge === "left" ? -1 : 1) * w) / 2 },
    format,
  );
  return { ...clamped, y: placement.y };
}
// Sets or resets one scope, refusing agent writes to a pinned effective card.
export function setCaptionPlacement(
  film: Film,
  {
    format,
    scope,
    placement,
    owner,
  }: {
    format: CaptionFormat;
    scope: CaptionScope;
    placement?: CaptionPlacement;
    owner: boolean;
  },
): Film {
  if (scope.kind === "shot" && !film.shots.some((s) => s.id === scope.shotId))
    throw new Error(`Unknown caption shot ${scope.shotId}`);
  if (
    !owner &&
    resolveCaptionPlacement(
      film,
      format,
      scope.kind === "shot" ? scope.shotId : undefined,
    ).locked
  )
    throw new Error(
      "Caption placement is locked. Unlock it in the studio first.",
    );
  // Writes only the selected format and removes empty optional fields on reset.
  const update = (
    entries?: CaptionPlacementByFormat,
    current?: CaptionPlacement,
  ): CaptionPlacementByFormat | undefined => {
    const result = { ...entries };
    if (placement) {
      const clamped = clampCaptionPlacement(placement, format);
      result[format] = owner
        ? {
            ...clamped,
            x: placement.x === current?.x ? placement.x : clamped.x,
            y: placement.y === current?.y ? placement.y : clamped.y,
          }
        : clamped;
    }
    else delete result[format];
    return result.long || result.reel ? result : undefined;
  };
  return scope.kind === "film"
    ? {
        ...film,
        captionPlacement: update(
          film.captionPlacement,
          resolveCaptionPlacement(film, format),
        ),
      }
    : {
        ...film,
        shots: film.shots.map((shot) =>
          shot.id === scope.shotId
            ? {
                ...shot,
                captionPlacement: update(
                  shot.captionPlacement,
                  resolveCaptionPlacement(film, format, shot.id),
                ),
              }
            : shot,
        ),
      };
}
// Recognizes the generated ID shape used by timeline split descendants.
function isSplitDescendant(parentId: string, candidateId: string): boolean {
  return candidateId.startsWith(`${parentId}-`) &&
    /^-[ab][a-z0-9]{4}(?:-[ab][a-z0-9]{4})*$/.test(candidateId.slice(parentId.length));
}
// Returns timeline shots created by splitting the given parent shot.
export function splitCaptionDescendants<T extends { id: string; captionPlacement?: CaptionPlacementByFormat }>(
  shots: readonly T[],
  parentId: string,
): T[] {
  return shots.filter((shot) => isSplitDescendant(parentId, shot.id));
}
// Compares the serialized placement fields independent of object key order.
function sameCaptionPlacement(a: CaptionPlacement | undefined, b: CaptionPlacement | undefined): boolean {
  return !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w &&
    a.locked === b.locked;
}
/** True when a saved placement entry sits within the format's safe area and width limits. */
export function isCaptionPlacementInBounds(
  savedEntry: CaptionPlacement,
  format: CaptionFormat,
): boolean {
  const entry = migrateLegacyReelPlacement(savedEntry, format);
  const safe = clampCaptionPlacement(entry, format);
  const formatDefault = DEFAULT_CAPTION_PLACEMENT_BY_FORMAT[format];
  const isDefaultPosition =
    entry.w === undefined &&
    entry.x === formatDefault.x &&
    entry.y === formatDefault.y;
  return (
    isDefaultPosition ||
    Math.abs(safe.x - entry.x) +
      Math.abs(safe.y - entry.y) +
      (entry.w === undefined ? 0 : Math.abs((safe.w ?? 0) - entry.w)) <=
      1e-6
  );
}
// Merges two caption-placement maps per format; an unlocked out-of-bounds previous entry counts as absent so a rebuild can replace or drop it.
function mergeCarriedCaptionPlacement(
  prev?: CaptionPlacementByFormat,
  incoming?: CaptionPlacementByFormat,
  agentEdit = false,
): CaptionPlacementByFormat | undefined {
  if (!prev) return incoming;
  const result: CaptionPlacementByFormat = { ...incoming };
  for (const format of ["long", "reel"] as const) {
    const entry = prev[format];
    if (!entry) continue;
    if (!entry.locked && !isCaptionPlacementInBounds(entry, format)) continue;
    if (!agentEdit || entry.locked || !incoming?.[format]) result[format] = entry;
  }
  return result.long || result.reel ? result : undefined;
}
// Carries owner caption settings and legacy endCard entry across rebuilds while allowing owner writes to change them.
export function carryCaptionPlacement(
  previous: Film | null,
  next: Film,
  { owner, agentEdit = false }: { owner: boolean; agentEdit?: boolean },
): Film {
  if (!previous || owner) return next;
  const nextShots = next.shots.flatMap((shot) => {
    const descendants = splitCaptionDescendants(previous.shots, shot.id);
    return descendants.some((descendant) => descendant.captionPlacement)
      ? descendants
      : [shot];
  });
  const mergedNext = { ...next, shots: nextShots };
  const orphans = previous.shots.filter((shot) => {
    if (!shot.captionPlacement || mergedNext.shots.some((s) => s.id === shot.id)) return false;
    const descendants = splitCaptionDescendants(mergedNext.shots, shot.id);
    return descendants.length === 0 || descendants.some((candidate) =>
      (["long", "reel"] as const).some((format) =>
        shot.captionPlacement?.[format] &&
        !sameCaptionPlacement(shot.captionPlacement?.[format], candidate.captionPlacement?.[format]),
      ),
    );
  });
  if (orphans.length)
    throw new Error(
      `caption-placement: rebuild removes shots with owner placement: ${orphans.map((s) => s.id).join(", ")}. Reset those exceptions before rebuilding.`,
    );
  const filmPlacement = mergeCarriedCaptionPlacement(previous.captionPlacement, mergedNext.captionPlacement, agentEdit);
  const endCard = previous.endCard
    ? { ...mergedNext.endCard, enabled: previous.endCard.enabled }
    : mergedNext.endCard;
  return {
    ...mergedNext,
    ...(!next.captionSize && previous.captionSize ? { captionSize: previous.captionSize } : {}),
    ...(filmPlacement ? { captionPlacement: filmPlacement } : {}),
    ...(endCard ? { endCard } : {}),
    shots: mergedNext.shots.map((shot) => {
      const previousShot = previous.shots.find((s) => s.id === shot.id);
      const placement = mergeCarriedCaptionPlacement(
        previousShot?.captionPlacement,
        shot.captionPlacement,
        agentEdit,
      );
      if (!placement) return shot;
      const effective = { ...placement };
      for (const format of ["long", "reel"] as const) {
        if (
          previous.captionPlacement?.[format]?.locked &&
          !previousShot?.captionPlacement?.[format]
        )
          delete effective[format];
      }
      return {
        ...shot,
        captionPlacement:
          effective.long || effective.reel ? effective : undefined,
      };
    }),
  };
}
