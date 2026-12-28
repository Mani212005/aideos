/**
 * File Description: The YouTube numbers of the open film in the Check lens: link the film to its published video, then see views, how much of it people watch, click rate, and the retention curve with the place that loses the most viewers. Missing numbers read as not ready, never as zero. The sign-in itself is YouTubeAccount.
 * Inputs and outputs: a film id and its length -> the stored numbers from /api/youtube/<film>; a video address and publish day -> a new link.
 * Used by: editor/src/screens/CheckStage.tsx.
 */

import { useCallback, useEffect, useState } from "react";
import { biggestDrop, type RetentionPoint } from "../../../backend/youtube/numbers";
import type { YoutubeView } from "../../../backend/youtube/routes";
import { YouTubeAccount } from "./YouTubeAccount";
import { answeredSentence } from "../state/ask";
import { Button, Field, Input, Note, Panel, PanelBody, PanelHeader, Spinner } from "./ui";

/** Chart box in its own units; the drawing scales to the panel. */
const CHART = { width: 990, height: 220, left: 44, right: 8, top: 10, bottom: 26 };

// Seconds as m:ss.
function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

// A share (0 to 1) as a percentage.
function percent(share: number, digits = 1): string {
  return `${(share * 100).toFixed(digits)}%`;
}

/** The retention curve over the length of the film; pointing at it reads out one moment. */
function RetentionChart({ points, filmSeconds }: { points: RetentionPoint[]; filmSeconds: number }) {
  const [pointed, setPointed] = useState<RetentionPoint | null>(null);
  const top = Math.max(1, Math.ceil(Math.max(...points.map((point) => point.watching)) * 4) / 4);
  const x = (at: number) => CHART.left + at * (CHART.width - CHART.left - CHART.right);
  const y = (watching: number) => CHART.top + (1 - watching / top) * (CHART.height - CHART.top - CHART.bottom);
  const drop = biggestDrop(points);
  return (
    <figure className="flex flex-col gap-1">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2 font-sans text-xs text-ink-soft">
        <span className="font-semibold text-ink">Viewers still watching</span>
        <span className="font-mono tabular-nums" aria-live="polite">
          {pointed ? `${clock(pointed.at * filmSeconds)}  ${percent(pointed.watching, 0)}` : drop ? `Biggest drop: ${percent(drop.lost, 0)} right after ${clock(drop.at * filmSeconds)}` : ""}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${CHART.width} ${CHART.height}`}
        className="w-full text-select-text"
        role="img"
        aria-label={`Retention curve from ${percent(points[0].watching, 0)} at the start to ${percent(points[points.length - 1].watching, 0)} at the end`}
        onPointerLeave={() => setPointed(null)}
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const at = (((event.clientX - box.left) / box.width) * CHART.width - CHART.left) / (CHART.width - CHART.left - CHART.right);
          setPointed(points.reduce((best, point) => (Math.abs(point.at - at) < Math.abs(best.at - at) ? point : best)));
        }}
      >
        {[0, 0.5, 1].map((level) => (
          <g key={level} className="text-ink-soft">
            <line x1={CHART.left} x2={CHART.width - CHART.right} y1={y(level)} y2={y(level)} stroke="currentColor" strokeOpacity={0.25} />
            <text x={CHART.left - 6} y={y(level) + 4} textAnchor="end" fontSize={12} fill="currentColor" className="font-mono">{percent(level, 0)}</text>
          </g>
        ))}
        {[0, 0.25, 0.5, 0.75, 1].map((at) => (
          <text key={at} x={x(at)} y={CHART.height - 6} textAnchor={at === 0 ? "start" : at === 1 ? "end" : "middle"} fontSize={12} fill="currentColor" className="font-mono text-ink-soft">{clock(at * filmSeconds)}</text>
        ))}
        {drop ? <line x1={x(drop.at)} x2={x(drop.at)} y1={CHART.top} y2={y(0)} stroke="currentColor" strokeWidth={1.5} strokeDasharray="4 4" className="text-danger" /> : null}
        <polyline points={points.map((point) => `${x(point.at).toFixed(1)},${y(point.watching).toFixed(1)}`).join(" ")} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" />
        {pointed ? <circle cx={x(pointed.at)} cy={y(pointed.watching)} r={4} fill="currentColor" /> : null}
      </svg>
    </figure>
  );
}

/** One headline number with what it means underneath. */
function Figure({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-line bg-paper-2 p-3">
      <span className="font-sans text-xs font-semibold text-ink-soft">{label}</span>
      <span className="font-mono text-lg font-semibold tabular-nums text-ink">{value}</span>
      <span className="font-sans text-xs text-ink-soft">{detail}</span>
    </div>
  );
}

/** The YouTube panel of the Check lens. */
export function YouTubePanel({ filmId, filmSeconds, readOnly }: { filmId: string; filmSeconds: number; readOnly: boolean }) {
  const [view, setView] = useState<YoutubeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [reads, setReads] = useState(0);
  const [address, setAddress] = useState("");
  const [publishedOn, setPublishedOn] = useState("");

  // Sends one request about this film and shows its answer or its reason.
  const ask = useCallback(async (path = "", body?: unknown, signal?: AbortSignal) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/youtube/${encodeURIComponent(filmId)}${path}`, { ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), signal });
      const answer = (await response.json()) as YoutubeView & { error?: string };
      if (!response.ok) throw new Error(answeredSentence(response.status, answer));
      setView(answer);
    } catch (cause) {
      if (signal?.aborted) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (!signal?.aborted) setBusy(false);
      // A read can find out that Google has ended the sign-in.
      if (path === "/refresh") setReads((count) => count + 1);
    }
  }, [filmId]);

  // Loads the stored numbers whenever another film opens.
  useEffect(() => {
    const abort = new AbortController();
    setView(null);
    void ask("", undefined, abort.signal);
    return () => abort.abort();
  }, [ask]);

  const summary = view?.summary ?? null;
  const hasNumbers = summary !== null && (summary.through !== null || summary.clickRate !== null);
  return (
    <Panel>
      <PanelHeader
        title="YouTube"
        actions={summary && connected && !readOnly ? (
          <Button size="xs" disabled={busy} onClick={() => void ask("/refresh", {})}>{busy ? <Spinner /> : null}<span>Refresh</span></Button>
        ) : undefined}
      />
      <PanelBody scroll={false}>
        <div data-testid="youtube-panel" className="flex flex-col gap-3">
          {error ? <Note tone="warn">{error}</Note> : null}
          {view?.note ? <Note tone="info">{view.note}</Note> : null}
          <YouTubeAccount
            shown={error}
            checkAgain={reads}
            onChange={setConnected}
            onSignedIn={() => {
              if (summary && !readOnly) void ask("/refresh", {});
            }}
          />
          {view && !summary && !readOnly ? (
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void ask("", { address, publishedOn });
              }}
            >
              <Field label="Video address" className="min-w-[260px] flex-1">
                <Input className="h-10" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="https://youtu.be/..." />
              </Field>
              <Field label="Published on">
                <Input type="date" className="h-10" value={publishedOn} onChange={(event) => setPublishedOn(event.target.value)} />
              </Field>
              <Button type="submit" className="h-10" disabled={busy || !address.trim() || !publishedOn}>Link this film</Button>
            </form>
          ) : null}
          {summary && !hasNumbers ? <p className="font-sans text-sm text-ink">Linked to video <span className="font-mono">{summary.videoId}</span>. No numbers read yet.</p> : null}
          {summary && hasNumbers ? (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Figure label="Views" value={summary.views === null ? "Not ready" : summary.views.toLocaleString("en-US")} detail={summary.through ? `through ${summary.through}` : "no reading yet"} />
                <Figure
                  label="Watched"
                  value={summary.averageViewPercent === null ? "Not ready" : percent(summary.averageViewPercent / 100, 0)}
                  detail={summary.averageViewSeconds === null ? "of the film, on average" : `${clock(summary.averageViewSeconds)} on average`}
                />
                <Figure
                  label="Click rate"
                  value={summary.clickRate === null ? "Not ready" : percent(summary.clickRate)}
                  detail={summary.impressions === null ? "YouTube has not sent it yet" : `of ${summary.impressions.toLocaleString("en-US")} thumbnail showings`}
                />
              </div>
              {summary.retention.length > 1 ? <RetentionChart points={summary.retention} filmSeconds={filmSeconds} /> : <p className="font-sans text-xs text-ink-soft">No retention curve yet. YouTube needs enough views first.</p>}
            </>
          ) : null}
        </div>
      </PanelBody>
    </Panel>
  );
}
