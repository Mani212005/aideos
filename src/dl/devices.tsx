/**
 * File Description: Remotion visual-device library, including deterministic full-screen B-roll heroes.
 * Inputs and outputs: device specifications, frame numbers, and layout dimensions -> rendered mock device frames and heroes.
 * Used by: src/dl/Film.tsx, src/dl/Block.tsx.
 */

import { CaptionRegionContext } from "./captionRegionContext";
import React from "react";
import { Img, OffthreadVideo, Sequence, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { accentAt, MONO, SERIF } from "./tokens";
import { useTokens } from "./theme";
import { useLayout } from "./remotionTokens";
import { EXPO, frames, MS } from "./motion";
import { useEntrance, useProgress } from "./motionHooks";
import { useAccent } from "./accent";
import { getFullScreenHeroLayout, heroScrimGradient } from "./fullScreenHeroLayout";
import type { BlockProps } from "./primitives";

/**
 * ---------------------------------------------------------------------------
 * DESIGN LANGUAGE - DEVICE LIBRARY
 * ---------------------------------------------------------------------------
 * Implements §07. One canvas cannot hold six minutes - attention decays after
 * roughly twenty seconds of the same visual device. So the canvas is the spine
 * and these are what you zoom into and back out of.
 *
 * All of them share the tokens, the curve and the hairline, which is what stops
 * switching between them reading as a different video. None of them draw a
 * syntax-highlighted code editor: ideas are carried by graphs, vectors and
 * distributions, and a code block is a picture of an implementation rather than
 * a picture of an idea.
 *
 * Each device paces its own internal motion across the shot it is given, rather
 * than finishing in 400ms and then sitting dead for twenty seconds.
 */

/** Where in a shot a device's sweep runs - after the entrance, before the exit. */
const sweepWindow = (durationInFrames: number, fps: number) => ({
  from: frames(MS.enter, fps),
  span: Math.max(1, durationInFrames - frames(MS.enter + MS.move, fps)),
});

const useSweep = (start: number, durationInFrames: number, delayMs = 0) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { from, span } = sweepWindow(durationInFrames, fps);
  return interpolate(
    frame,
    [start + from + frames(delayMs, fps), start + from + span],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
};

/* -------------------------------------------------------------------------- */
/* TokenStrip - the metronome device                                           */
/* -------------------------------------------------------------------------- */

export const TokenStrip: React.FC<
  BlockProps & { tokens: string[]; lit: number[]; caption?: string }
> = ({ tokens, lit, caption, start, index, durationInFrames }) => {
  const layout = useLayout();
  const palette = useTokens();
  const accent = useAccent();
  const enter = useEntrance(start, index, layout.px(12));
  const sweep = useSweep(start, durationInFrames);
  // The strip fills left to right across the shot; anything in `lit` is already
  // computed and starts accented, which is how "cached" reads without a legend.
  const head = sweep * tokens.length;

  return (
    <div style={{ ...enter, display: "flex", flexDirection: "column", gap: layout.grid * 2 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: layout.grid }}>
        {tokens.map((token, i) => {
          const preset = lit.includes(i);
          const on = preset || head > i;
          const landing = Math.max(0, Math.min(1, head - i));
          return (
            <span
              key={`${i}-${token}`}
              style={{
                fontFamily: MONO,
                fontSize: layout.type("body").fontSize * 0.9,
                padding: `${layout.grid}px ${layout.grid * 1.5}px`,
                borderRadius: layout.radius.chip * 0.6,
                border: `1px solid ${on ? accentAt(accent, 0.5) : palette.rule()}`,
                background: on ? accentAt(accent, preset ? 0.22 : 0.1 + landing * 0.08) : palette.sunken,
                color: on ? palette.ink : palette.muted,
                whiteSpace: "pre",
              }}
            >
              {token}
            </span>
          );
        })}
      </div>
      {caption ? <div style={layout.label()}>{caption}</div> : null}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* AttentionArcs - which token looks at which                                  */
/* -------------------------------------------------------------------------- */

export const AttentionArcs: React.FC<
  BlockProps & { tokens: string[]; focus: number; links: number[]; note?: string }
> = ({ tokens, focus, links, note, start, index, durationInFrames }) => {
  const layout = useLayout();
  const palette = useTokens();
  const accent = useAccent();
  const enter = useEntrance(start, index, layout.px(12));
  const sweep = useSweep(start, durationInFrames);

  const W = 560;
  const H = 240;
  const baseline = 96;
  const step = W / (tokens.length + 1);
  const at = (i: number) => step * (i + 1);

  return (
    <div
      style={{
        ...enter,
        width: "100%",
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        gap: layout.grid,
      }}
    >
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", flex: 1, minHeight: 0 }}>
        <path d={`M${step * 0.4} ${baseline} H${W - step * 0.4}`} stroke={palette.rule()} />
        {links.map((target, i) => {
          // Strongest link first, so opacity encodes rank without a colour ramp.
          const weight = 1 - i / (links.length + 0.6);
          const x1 = at(focus);
          const x2 = at(target);
          const drop = baseline + 40 + Math.abs(x1 - x2) * 0.22;
          const d = `M${x1} ${baseline + 8} C${x1} ${drop}, ${x2} ${drop}, ${x2} ${baseline + 8}`;
          const p = Math.max(0, Math.min(1, (sweep - i * 0.12) / 0.5));
          return (
            <path
              key={target}
              d={d}
              fill="none"
              stroke={i === 0 ? accent : palette.rule(2.2)}
              strokeWidth={i === 0 ? 2 : 1.2}
              opacity={weight}
              pathLength={1}
              strokeDasharray={1}
              strokeDashoffset={1 - EXPO(p)}
            />
          );
        })}
        {tokens.map((token, i) => (
          <text
            key={`${i}-${token}`}
            x={at(i)}
            y={baseline - 14}
            fontFamily={MONO}
            fontSize={16}
            textAnchor="middle"
            fill={i === focus ? accent : palette.muted}
          >
            {token}
          </text>
        ))}
      </svg>
      {note ? <div style={layout.label()}>{note}</div> : null}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* VectorSpace - meaning as position                                           */
/* -------------------------------------------------------------------------- */

export const VectorSpace: React.FC<
  BlockProps & {
    points: { x: number; y: number; label?: string }[];
    arrow?: { from: number; to: number; label: string };
    xLabel?: string;
    yLabel?: string;
  }
> = ({ points, arrow, xLabel, yLabel, start, index, durationInFrames }) => {
  const layout = useLayout();
  const palette = useTokens();
  const accent = useAccent();
  const enter = useEntrance(start, index, layout.px(12));
  const sweep = useSweep(start, durationInFrames);

  const W = 520;
  const H = 320;
  const pad = { l: 34, r: 34, t: 26, b: 40 };
  const px = (x: number) => pad.l + x * (W - pad.l - pad.r);
  const py = (y: number) => H - pad.b - y * (H - pad.t - pad.b);

  const a = arrow ? points[arrow.from] : null;
  const b = arrow ? points[arrow.to] : null;
  const p = EXPO(Math.max(0, Math.min(1, sweep / 0.6)));

  return (
    <div style={{ ...enter, width: "100%", flex: 1, minHeight: 0, display: "flex" }}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", flex: 1, minHeight: 0 }}>
        <path d={`M${pad.l} ${pad.t} V${H - pad.b} H${W - pad.r}`} stroke={palette.rule(2)} fill="none" />
        {points.map((pt, i) => (
          <g key={i}>
            <circle cx={px(pt.x)} cy={py(pt.y)} r={3} fill={palette.rule(2.8)} />
            {pt.label ? (
              <text
                x={px(pt.x) + 8}
                y={py(pt.y) - 7}
                fontFamily={SERIF}
                fontStyle="italic"
                fontSize={14}
                fill={palette.muted}
              >
                {pt.label}
              </text>
            ) : null}
          </g>
        ))}
        {a && b && arrow ? (
          <g>
            <path
              d={`M${px(a.x)} ${py(a.y)} L${px(b.x)} ${py(b.y)}`}
              stroke={accent}
              strokeWidth={2}
              pathLength={1}
              strokeDasharray={1}
              strokeDashoffset={1 - p}
            />
            <circle cx={px(b.x)} cy={py(b.y)} r={4.5} fill={accent} opacity={p > 0.85 ? 1 : 0} />
            <text
              x={px(b.x) + 9}
              y={py(b.y) - 9}
              fontFamily={SERIF}
              fontStyle="italic"
              fontSize={16}
              fill={accent}
              opacity={p > 0.85 ? 1 : 0}
            >
              {arrow.label}
            </text>
          </g>
        ) : null}
        {xLabel ? (
          <text x={pad.l} y={H - 12} fontFamily={MONO} fontSize={11} fill={palette.faint}>
            {xLabel}
          </text>
        ) : null}
        {yLabel ? (
          <text x={pad.l - 6} y={pad.t + 2} fontFamily={MONO} fontSize={11} fill={palette.faint} textAnchor="end">
            {yLabel}
          </text>
        ) : null}
      </svg>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* MatrixGrid - weights as a lit grid                                          */
/* -------------------------------------------------------------------------- */

export const MatrixGrid: React.FC<
  BlockProps & {
    values: number[][];
    rowLabel?: string;
    colLabel?: string;
    valueLabel?: string;
    sweep: "row" | "cell";
  }
> = ({ values, rowLabel, colLabel, valueLabel, sweep, start, index, durationInFrames }) => {
  const layout = useLayout();
  const palette = useTokens();
  const accent = useAccent();
  const enter = useEntrance(start, index, layout.px(12));
  const progress = useSweep(start, durationInFrames);
  const rows = values.length;
  const cols = values[0]?.length ?? 0;

  // One row at a time - never all cells at once. A grid that lights up in a
  // single frame reads as a texture; lit row by row it reads as a computation.
  const head = progress * (sweep === "row" ? rows : rows * cols);

  return (
    <div
      style={{
        ...enter,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: layout.grid * 2.5,
        width: "100%",
      }}
    >
      <span
        style={{
          fontFamily: SERIF,
          fontStyle: "italic",
          fontSize: layout.type("subhead").fontSize * 0.7,
          color: palette.muted,
          flex: "none",
        }}
      >
        A
      </span>
      <div
        style={{
          display: "grid",
          // Cells stay roughly square. Letting the grid take the full panel
          // width turns a matrix into a spreadsheet - the shape is the point.
          gridTemplateColumns: `repeat(${cols}, minmax(0, ${layout.px(104)}px))`,
          gap: layout.px(4),
          borderLeft: `1px solid ${palette.rule(2)}`,
          borderRight: `1px solid ${palette.rule(2)}`,
          padding: `${layout.px(6)}px ${layout.px(10)}px`,
        }}
      >
        {values.flatMap((row, r) =>
          row.map((v, c) => {
            const order = sweep === "row" ? r : r * cols + c;
            const lit = head > order;
            const hot = v > 0.4;
            return (
              <div
                key={`${r}-${c}`}
                style={{
                  fontFamily: MONO,
                  fontSize: layout.type("caption").fontSize * 0.95,
                  textAlign: "center",
                  padding: `${layout.px(7)}px 0`,
                  borderRadius: layout.px(3),
                  background: lit
                    ? hot
                      ? accentAt(accent, 0.1 + v * 0.28)
                      : palette.inkAt(0.02 + v * 0.1)
                    : palette.inkAt(0.02),
                  color: lit ? (hot ? accent : palette.faint) : palette.rule(3),
                }}
              >
                {v.toFixed(2)}
              </div>
            );
          }),
        )}
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: layout.grid,
          flex: "none",
          ...layout.label(),
        }}
      >
        {rowLabel ? <span style={{ color: accent }}>{rowLabel}</span> : null}
        {colLabel ? <span>{colLabel}</span> : null}
        {valueLabel ? <span>{valueLabel}</span> : null}
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Distribution - the answer as probability                                    */
/* -------------------------------------------------------------------------- */

export const Distribution: React.FC<
  BlockProps & {
    prompt?: string;
    items: { label: string; p: number }[];
    note?: string;
  }
> = ({ prompt, items, note, start, index, durationInFrames }) => {
  const layout = useLayout();
  const palette = useTokens();
  const accent = useAccent();
  const enter = useEntrance(start, index, layout.px(12));
  const grow = useProgress(start, 900, MS.stagger * index + MS.enter);
  // Sorted descending, so the winner is always the top bar and the eye never
  // has to search for it.
  const sorted = [...items].sort((a, b) => b.p - a.p);
  const sample = useSweep(start, durationInFrames, 600);

  return (
    <div style={{ ...enter, display: "flex", flexDirection: "column", gap: layout.grid * 1.5, width: "100%" }}>
      {prompt ? (
        <div
          style={{
            fontFamily: SERIF,
            fontStyle: "italic",
            fontSize: layout.type("body").fontSize,
            color: palette.muted,
            marginBottom: layout.grid,
          }}
        >
          {prompt.split("___").map((part, i, all) => (
            <React.Fragment key={i}>
              {part}
              {i < all.length - 1 ? <span style={{ color: palette.ink }}>___</span> : null}
            </React.Fragment>
          ))}
        </div>
      ) : null}

      {sorted.map((item, i) => {
        const width = Math.max(0, Math.min(1, (grow - i * 0.08) / 0.6)) * item.p;
        const winner = i === 0;
        return (
          <div key={item.label} style={{ display: "flex", alignItems: "center", gap: layout.grid * 1.5 }}>
            <span
              style={{
                fontFamily: MONO,
                fontSize: layout.type("caption").fontSize,
                color: winner ? accent : palette.faint,
                width: layout.px(90),
                flex: "none",
                textAlign: "right",
              }}
            >
              {item.label}
            </span>
            <span
              style={{
                flex: 1,
                height: layout.px(18),
                background: palette.inkAt(0.05),
                borderRadius: layout.px(2),
                overflow: "hidden",
              }}
            >
              <span
                style={{
                  display: "block",
                  height: "100%",
                  width: `${width * 100}%`,
                  borderRadius: layout.px(2),
                  background: winner ? accent : palette.rule(2.2),
                }}
              />
            </span>
            <span
              style={{
                fontFamily: MONO,
                fontSize: layout.type("caption").fontSize * 0.9,
                color: winner ? accent : palette.faint,
                width: layout.px(48),
                flex: "none",
              }}
            >
              {item.p.toFixed(2)}
            </span>
          </div>
        );
      })}

      {/* The answer lands after the bars, never with them. */}
      <div
        style={{
          marginTop: layout.grid,
          border: `1px solid ${accent}`,
          borderRadius: layout.radius.chip,
          background: accentAt(accent, 0.1),
          padding: `${layout.grid * 1.5}px ${layout.grid * 2}px`,
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          opacity: sample > 0.05 ? 1 : 0,
          transform: `translateY(${(1 - Math.min(1, sample * 6)) * layout.px(12)}px)`,
        }}
      >
        <span style={{ ...layout.label(), color: accent }}>sampled</span>
        <span
          style={{
            fontFamily: SERIF,
            fontStyle: "italic",
            fontSize: layout.type("subhead").fontSize * 0.8,
            color: palette.ink,
          }}
        >
          {sorted[0]?.label}
        </span>
      </div>
      {note ? <div style={layout.label()}>{note}</div> : null}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* LayerStack - depth                                                          */
/* -------------------------------------------------------------------------- */

/** One named layer of a stack: a bare label, or a label with a short dimension such as "128 GB". */
export type LayerStackEntry = string | { label: string; dim?: string };

/** Splits a layer entry into the label and the optional dimension it draws. */
function layerParts(entry: LayerStackEntry): { label: string; dim?: string } {
  return typeof entry === "string" ? { label: entry } : entry;
}

/** A stack of layers seen in profile: named layers when the beat names them, else anonymous bars swept by depth. */
export const LayerStack: React.FC<
  BlockProps & { count: number; bottomLabel?: string; topLabel?: string; layers?: LayerStackEntry[]; prompt?: string }
> = ({ count, bottomLabel, topLabel, layers, prompt, start, index, durationInFrames }) => {
  const layout = useLayout();
  const palette = useTokens();
  const accent = useAccent();
  const enter = useEntrance(start, index, layout.px(12));
  const travel = useSweep(start, durationInFrames);
  // Named layers are authored bottom first and drawn top to bottom, so the stack is reversed
  // and the sweep climbs from the bottom layer; an unnamed stack keeps its top-down sweep.
  const named = (layers ?? []).map(layerParts);
  const rows = named.length > 0 ? named.length : count;
  const litStep = Math.min(rows - 1, Math.floor(travel * rows));
  const lit = named.length > 0 ? rows - 1 - litStep : litStep;
  const shown = [...named].reverse();

  return (
    <div style={{ ...enter, display: "flex", flexDirection: "column", gap: layout.grid, width: "100%", flex: 1, minHeight: 0 }}>
      {prompt ? <div style={layout.label()}>{prompt}</div> : null}
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          gap: layout.grid * 2.5,
          width: "100%",
          flex: 1,
          minHeight: 0,
        }}
      >
        {/* Narrow on purpose: this is a stack seen in profile, and a full-width
            one reads as hatching rather than as depth. The bars flex so 32 of
            them fit whatever height the panel has left. Named layers get a wider
            column because each bar carries its label. */}
        <div
          style={{
            position: "relative",
            width: layout.px(named.length > 0 ? 640 : 460),
            maxWidth: named.length > 0 ? "80%" : "60%",
            display: "flex",
            flexDirection: "column",
            gap: layout.px(named.length > 0 ? 6 : 3),
            minHeight: 0,
          }}
        >
          {Array.from({ length: rows }, (_, i) => {
            const part = shown[i];
            return (
              <span
                key={i}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: layout.grid,
                  flex: 1,
                  minHeight: layout.px(part ? 28 : 3),
                  padding: part ? `0 ${layout.grid * 1.5}px` : 0,
                  borderRadius: layout.px(2),
                  border: `1px solid ${i === lit ? accent : palette.rule()}`,
                  background: i === lit ? accentAt(accent, 0.3) : palette.inkAt(0.03),
                  fontFamily: MONO,
                  fontSize: layout.type("body").fontSize * 0.85,
                  color: i === lit ? palette.ink : palette.muted,
                  whiteSpace: "pre",
                }}
              >
                {part ? <span>{part.label}</span> : null}
                {part?.dim ? <span style={{ color: i === lit ? accent : palette.muted }}>{part.dim}</span> : null}
              </span>
            );
          })}
          <span
            style={{
              position: "absolute",
              left: layout.px(-14),
              top: `${(lit / rows) * 100}%`,
              width: layout.px(5),
              height: layout.px(10),
              borderRadius: layout.px(1),
              background: accent,
            }}
          />
        </div>
        <div
          style={{
            flex: "none",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            ...layout.label(),
          }}
        >
          <span>{topLabel ?? ""}</span>
          <span style={{ color: accent }}>{`${named.length > 0 ? litStep + 1 : lit + 1} / ${rows}`}</span>
          <span>{bottomLabel ?? ""}</span>
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* ScaleBar - orders of magnitude                                              */
/* -------------------------------------------------------------------------- */

export const ScaleBar: React.FC<
  BlockProps & { ticks: string[]; value: number; label?: string }
> = ({ ticks, value, label, start, index, durationInFrames }) => {
  const layout = useLayout();
  const palette = useTokens();
  const accent = useAccent();
  const enter = useEntrance(start, index, layout.px(12));
  const grow = useSweep(start, durationInFrames) * value;

  const W = 520;
  const H = 150;
  const axis = 96;
  const left = 24;
  const right = W - 24;

  return (
    <div style={{ ...enter, width: "100%", flex: 1, minHeight: 0, display: "flex", maxHeight: layout.px(260) }}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", flex: 1, minHeight: 0 }}>
        <path d={`M${left} ${axis} H${right}`} stroke={palette.rule(2)} />
        {ticks.map((tick, i) => {
          const x = left + (i / (ticks.length - 1)) * (right - left);
          return (
            <g key={tick}>
              <path d={`M${x} ${axis - 7} V${axis + 7}`} stroke={palette.rule(2)} />
              <text x={x} y={axis + 26} fontFamily={MONO} fontSize={12} fill={palette.faint} textAnchor="middle">
                {tick}
              </text>
            </g>
          );
        })}
        <rect
          x={left}
          y={axis - 22}
          width={Math.max(0, grow * (right - left))}
          height={5}
          rx={2.5}
          fill={accent}
        />
        {label ? (
          <text
            x={left + grow * (right - left)}
            y={axis - 34}
            fontFamily={MONO}
            fontSize={12}
            fill={accent}
            textAnchor="middle"
          >
            {label}
          </text>
        ) : null}
      </svg>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* AnalogyInset - the only texture in the system                               */
/* -------------------------------------------------------------------------- */

export const AnalogyInset: React.FC<BlockProps & { caption: string; src?: string; framesDir?: string; totalFrames?: number; delayFrames?: number; fullScreenHero?: boolean }> = ({
  caption,
  src,
  framesDir,
  totalFrames = 180,
  delayFrames = 0,
  fullScreenHero = false,
  start,
  index,
  durationInFrames,
}) => {
  const frame = useCurrentFrame();
  const layout = useLayout();
  const palette = useTokens();
  const enter = useEntrance(start + delayFrames, index, layout.px(12));

  let resolvedSrc = src;
  if (framesDir) {
    const elapsed = Math.max(1, frame - (start + delayFrames) + 1);
    const rel = Math.max(1, Math.min(totalFrames, elapsed));
    const pad = String(rel).padStart(4, "0");
    resolvedSrc = `${framesDir}/frame_${pad}.png`;
  }

  const captionRect = React.useContext(CaptionRegionContext);
  const isVisible = frame >= start + delayFrames;
  const isVideo = Boolean(resolvedSrc?.match(/\.(mp4|webm|mov)$/i));

  if (fullScreenHero && isVisible && resolvedSrc) {
    const labelStyle = layout.label(14);
    const heroLayout = getFullScreenHeroLayout({
      ...layout,
      labelHeight: Number(labelStyle.fontSize) * 1.6,
      captionRect,
    });
    return (
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          height: "100%",
          zIndex: 50,
          background: palette.canvas,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        }}
      >
        {isVideo ? (
          <Sequence from={start + delayFrames} durationInFrames={durationInFrames ? Math.max(1, durationInFrames - delayFrames) : undefined} layout="none">
            <OffthreadVideo src={staticFile(resolvedSrc)} style={heroLayout.media} />
          </Sequence>
        ) : (
          <Img src={staticFile(resolvedSrc)} style={heroLayout.media} />
        )}
        <div
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            background: heroScrimGradient(heroLayout.scrimStops, (alpha) => accentAt(palette.canvas, alpha)),
          }}
        />
        {caption ? (
          <div
            style={{
              ...labelStyle,
              position: "absolute",
              ...heroLayout.caption,
              zIndex: 1,
              color: palette.inkAt(0.72),
              textShadow: `0 ${layout.px(2)}px ${layout.px(12)}px ${accentAt(palette.canvas, 0.9)}`,
            }}
          >
            {caption}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div
      style={{
        ...enter,
        width: "100%",
        border: `1px dashed ${palette.rule(1.8)}`,
        borderRadius: layout.radius.inner,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: layout.grid * 2,
        padding: layout.grid * 2,
        minHeight: layout.px(220),
        overflow: "hidden",
        opacity: isVisible ? 1 : 0.05,
      }}
    >
      {resolvedSrc ? (
        isVideo ? (
          <Sequence from={start + delayFrames} durationInFrames={durationInFrames ? Math.max(1, durationInFrames - delayFrames) : undefined} layout="none">
            <OffthreadVideo
              src={staticFile(resolvedSrc)}
              style={{ maxWidth: "100%", maxHeight: layout.px(260), objectFit: "contain", borderRadius: layout.radius.chip }}
            />
          </Sequence>
        ) : (
          <Img
            src={staticFile(resolvedSrc)}
            style={{ maxWidth: "100%", maxHeight: layout.px(260), objectFit: "contain", borderRadius: layout.radius.chip }}
          />
        )
      ) : (
        <span
          style={{
            width: layout.px(90),
            height: layout.px(90),
            border: `1px solid ${palette.rule(2.4)}`,
            borderRadius: layout.radius.chip,
          }}
        />
      )}
      <div style={layout.label()}>{caption}</div>
    </div>
  );
};
