/**
 * File Description: Live React hook for a film's per-shape storyboard state (wide "long" or tall "reel"): loads GET /api/films/:filmId/storyboard, subscribes to live SSE storyboard_updated and reconnected events, and exposes owner-click actions (comment, revise, approve, skip, retry).
 * Inputs and outputs: filmId, format, readOnly flag -> live StoryboardStop, loading/busy/error flags, frame image URL builder, and owner action callbacks.
 * Used by: editor/src/App.tsx, editor/src/components/storyboard/StoryboardView.tsx.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  StoryboardFormat,
  StoryboardFrame,
  StoryboardPin,
  StoryboardStop,
} from "../../../src/storyboard/storyboardTypes";
import { ask } from "./ask";
import { subscribeLiveEvent } from "./liveEvents";

interface StoryboardActionOutcome {
  ok: boolean;
  error?: string;
  teamResumed?: boolean;
  teamStarted?: boolean;
  refused?: string;
}

export interface UseStoryboardResult {
  stop: StoryboardStop | null;
  loading: boolean;
  busy: boolean;
  error: string | null;
  clearError: () => void;
  refresh: () => void;
  imageUrl: (frame: StoryboardFrame) => string;
  saveComment: (frameId: string, text: string, pin: StoryboardPin | null) => Promise<StoryboardActionOutcome>;
  revise: () => Promise<StoryboardActionOutcome>;
  approve: () => Promise<StoryboardActionOutcome>;
  skip: () => Promise<StoryboardActionOutcome>;
  retry: () => Promise<StoryboardActionOutcome>;
}

interface StoryboardResponse {
  ok: boolean;
  stop: StoryboardStop;
  teamResumed?: boolean;
  teamStarted?: boolean;
  refused?: string;
}

/** Builds the private local-Studio image URL for one storyboard picture with a content-hash cache key. */
function storyboardImageUrl(filmId: string, format: StoryboardFormat, frame: StoryboardFrame): string {
  const ver = frame.sha256 ? `?v=${encodeURIComponent(frame.sha256.slice(0, 12))}` : "";
  if (frame.source === "owner") {
    return `/api/films/${encodeURIComponent(filmId)}/storyboard/owner/${encodeURIComponent(frame.imageFile)}${ver}`;
  }
  return `/api/films/${encodeURIComponent(filmId)}/storyboard/${format}/frames/${encodeURIComponent(frame.imageFile)}${ver}`;
}

/** Keeps one film shape's storyboard stop in sync with the Studio server and handles owner-click actions. */
export function useStoryboard(
  filmId: string | null,
  format: StoryboardFormat,
  readOnly: boolean,
  changeKey: string,
): UseStoryboardResult {
  const [held, setHeld] = useState<{ key: string; stop: StoryboardStop } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqSeq = useRef(0);
  const activeKey = filmId ? `${filmId}:${format}` : "";

  const fetchStop = useCallback(() => {
    if (readOnly || !filmId) return;
    const key = `${filmId}:${format}`;
    const mySeq = ++reqSeq.current;
    setLoading((prev) => prev || held?.key !== key);
    void ask<StoryboardResponse>(
      `/api/films/${encodeURIComponent(filmId)}/storyboard?format=${encodeURIComponent(format)}`,
    )
      .then((res) => {
        if (mySeq !== reqSeq.current) return;
        setHeld({ key, stop: res.stop });
        setLoading(false);
      })
      .catch(() => {
        if (mySeq !== reqSeq.current) return;
        setLoading(false);
      });
  }, [filmId, format, readOnly, held?.key]);

  useEffect(() => {
    if (readOnly || !filmId) {
      setLoading(false);
      setError(null);
      return;
    }
    let alive = true;
    const key = `${filmId}:${format}`;
    const runFetch = () => {
      const mySeq = ++reqSeq.current;
      void ask<StoryboardResponse>(
        `/api/films/${encodeURIComponent(filmId)}/storyboard?format=${encodeURIComponent(format)}`,
      )
        .then((res) => {
          if (!alive || mySeq !== reqSeq.current) return;
          setHeld({ key, stop: res.stop });
          setLoading(false);
        })
        .catch(() => {
          if (!alive || mySeq !== reqSeq.current) return;
          setLoading(false);
        });
    };

    const offUpdated = subscribeLiveEvent("storyboard_updated", (raw) => {
      if (!alive) return;
      try {
        const data = JSON.parse(raw) as { filmId?: string; format?: string };
        if (data.filmId === filmId && (!data.format || data.format === format)) {
          runFetch();
        }
      } catch {
        runFetch();
      }
    });
    const offReconnect = subscribeLiveEvent("reconnected", () => {
      if (alive) runFetch();
    });

    runFetch();
    return () => {
      alive = false;
      offUpdated();
      offReconnect();
    };
  }, [filmId, format, readOnly, changeKey]);

  const postAction = useCallback(
    async (
      action: "comment" | "revise" | "approve" | "skip" | "retry",
      body: Record<string, unknown> = {},
    ): Promise<StoryboardActionOutcome> => {
      if (readOnly || !filmId) {
        return { ok: false, error: "Only the local Studio can update a storyboard." };
      }
      const key = `${filmId}:${format}`;
      setBusy(true);
      setError(null);
      try {
        const res = await ask<StoryboardResponse>(
          `/api/films/${encodeURIComponent(filmId)}/storyboard/${format}/${action}`,
          "POST",
          body,
        );
        reqSeq.current += 1;
        setHeld({ key, stop: res.stop });
        if (res.refused) setError(res.refused);
        return {
          ok: true,
          teamResumed: res.teamResumed,
          teamStarted: res.teamStarted,
          refused: res.refused,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        return { ok: false, error: msg };
      } finally {
        setBusy(false);
      }
    },
    [filmId, format, readOnly],
  );

  const imageUrl = useCallback(
    (frame: StoryboardFrame) => (filmId ? storyboardImageUrl(filmId, format, frame) : ""),
    [filmId, format],
  );

  const stop = held && held.key === activeKey ? held.stop : null;

  return {
    stop,
    loading,
    busy,
    error,
    clearError: useCallback(() => setError(null), []),
    refresh: fetchStop,
    imageUrl,
    saveComment: useCallback(
      (frameId, text, pin) => postAction("comment", { frameId, text, ...(pin ? { pin } : {}) }),
      [postAction],
    ),
    revise: useCallback(() => postAction("revise"), [postAction]),
    approve: useCallback(() => postAction("approve"), [postAction]),
    skip: useCallback(() => postAction("skip"), [postAction]),
    retry: useCallback(() => postAction("retry"), [postAction]),
  };
}
