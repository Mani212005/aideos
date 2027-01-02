/**
 * File Description: The editor's film preview, drawn by the native renderer. It opens a native preview session of the film as the editor shows it (re-opened, debounced, after every edit), draws the controller's current frame on a canvas (the exact lossless frame when paused or scrubbed, the export's own pixels; parallel JPEG frames prefetched ahead of the clock while playing), plays the session's mixed soundtrack through the controller's Web Audio graph, and lays the drawn caption cards out as invisible composition-pixel boxes for the caption object. A film the native renderer cannot draw yet shows a clear "cannot be shown yet" state with the reasons, never another renderer.
 * Inputs and outputs: a PreviewController, a film and a format (plus loop range and controls) -> the whole picture as large as the space allows, play controls under it and as wide as it, the soundtrack element and status messages.
 * Used by: editor/src/screens/EditStage.tsx, editor/src/components/LookScene.tsx, editor/src/components/ReelPanel.tsx, editor/journeys/player.tsx.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Pause, Play, Volume2, VolumeX } from "lucide-react";
import type { Film } from "../../../src/dl/schema";
import { FORMATS } from "../formats";
import { HudSafeOverlay } from "../components/cinema/HudSafeOverlay";
import { Button, cn, Skeleton } from "../components/ui";
import type { PreviewController } from "./previewController";
import { previewNotice } from "./previewNotice";
import {
  fetchExactFrame,
  fetchPlaybackFrames,
  openPreviewSession,
  PreviewFault,
  PreviewSessionGoneError,
  previewAudioUrl,
  type PreviewBitmap,
  type PreviewCaptionCard,
  type PreviewFormat,
  type PreviewSession,
} from "./previewClient";

/** How long the film must stay unchanged before the preview stages it again (ms). */
const RESTAGE_DEBOUNCE_MS = 150;
/** Frames one playback request draws (the worker draws them in parallel). */
const PLAYBACK_BATCH = 8;
/** How many frames ahead of the playhead playback may buffer before it stops fetching. */
const PLAYBACK_AHEAD = 48;
/** The first guess of how long a playback batch takes (ms), before one has been measured. */
const FIRST_BATCH_MS = 400;

/** The height of the controls with the gap above them (px). They have their own place under the picture and never cover it. */
export const CONTROLS_PX = 48;
/** Under this width (px) the controls leave out the length of the film and stand closer, so the seek bar keeps its room. */
const NARROW_CONTROLS_PX = 340;

export interface FilmPreviewCanvasProps {
  controller: PreviewController;
  film: Film;
  format: PreviewFormat;
  /** First and last frame (inclusive) playback stays in, and whether it loops there. */
  inFrame?: number;
  outFrame?: number;
  loop?: boolean;
  /** The frame the playhead is put on when the preview mounts (default: where the controller already is). */
  initialFrame?: number;
  /** Shows the play, time, seek and sound controls under the picture. */
  controls?: boolean;
  /** More buttons at the end of the controls. */
  controlsEnd?: ReactNode;
  /** A click on the picture plays or pauses. */
  clickToPlay?: boolean;
  /** Changing it stages the film again even when nothing changed (the Refresh preview button). */
  refreshKey?: string | number;
  /** Overlays Shorts / Reels platform HUD exclusion zones on top of the active preview frame. */
  showHudOverlay?: boolean;
  /** True while a model is actively editing the film: keeps the last good picture and suppresses raw file-name errors. */
  working?: boolean;
  /** Drawn over the picture, exactly as large as it. */
  overlay?: ReactNode;
  className?: string;
}

/** Formats seconds as mm:ss. */
function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** Compares two caption card lists by every value the overlay renders (box, text, fade opacity and word boxes), so an unchanged frame does not re-render the overlay. Opacity must count: a phrase first drawn mid-fade keeps its box and text on later frames, and would otherwise keep that faded opacity for its whole run. */
function sameCards(a: PreviewCaptionCard[], b: PreviewCaptionCard[]): boolean {
  return (
    a.length === b.length &&
    a.every((c, i) => {
      const d = b[i];
      return (
        c.left === d.left &&
        c.top === d.top &&
        c.right === d.right &&
        c.bottom === d.bottom &&
        c.text === d.text &&
        c.opacity === d.opacity &&
        c.phraseStartFrame === d.phraseStartFrame &&
        c.phraseEndFrame === d.phraseEndFrame &&
        c.words.length === d.words.length &&
        c.words.every((w, j) => w.left === d.words[j].left && w.top === d.words[j].top && w.right === d.words[j].right && w.bottom === d.words[j].bottom && w.text === d.words[j].text)
      );
    })
  );
}

/** A failure as the preview shows it: one sentence, and what to copy for whoever looks into it. */
function faultOf(reason: unknown): { message: string; details: string } {
  if (reason instanceof PreviewFault) return { message: reason.message, details: reason.details };
  return { message: "This film cannot be shown right now.", details: reason instanceof Error ? reason.message : String(reason) };
}

/** Copies the technical words of a failure. They are shown only where the clipboard refuses, to be copied by hand. */
function CopyDetails({ details }: { details: string }) {
  const [state, setState] = useState<"ready" | "copied" | "failed">("ready");
  const copy = () => navigator.clipboard?.writeText(details).then(() => setState("copied"), () => setState("failed")) ?? setState("failed");
  return (
    <>
      <button type="button" className="shrink-0 underline" onClick={() => void copy()}>{state === "copied" ? "Copied" : "Copy details"}</button>
      {state === "failed" ? <span className="block max-h-24 w-full select-text overflow-auto break-words text-left">{details}</span> : null}
    </>
  );
}

/** The native preview of a film in one format, driven by a PreviewController. */
export function FilmPreviewCanvas({
  controller,
  film,
  format,
  inFrame,
  outFrame,
  loop = false,
  initialFrame,
  controls = false,
  controlsEnd,
  clickToPlay = false,
  refreshKey,
  showHudOverlay = false,
  working = false,
  overlay,
  className,
}: FilmPreviewCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pictureRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [session, setSession] = useState<PreviewSession | null>(null);
  const [staging, setStaging] = useState(true);
  const [error, setError] = useState<{ message: string; details: string } | null>(null);
  const [reopen, setReopen] = useState(0);
  // The format of the last picture on the canvas; null until the first one is drawn.
  const [paintedFormat, setPaintedFormat] = useState<PreviewFormat | null>(null);
  const [captions, setCaptions] = useState<PreviewCaptionCard[]>([]);
  // The exact frame of the current session that is on the canvas now, or null while none is (staging, seeking, playing).
  const [exactShown, setExactShown] = useState<{ session: string; frame: number } | null>(null);
  const [box, setBox] = useState<{ left: number; top: number; scale: number } | null>(null);
  const [playing, setPlaying] = useState(controller.isPlaying());
  const [frame, setFrame] = useState(controller.getCurrentFrame());
  const [muted, setMuted] = useState(controller.isMuted());
  const size = FORMATS[format];
  // A session drawn in the other format is not this preview's: until the requested format opens, nothing of it (its picture, its caption cards, its timing) is shown as this one's.
  const live = session?.supported && session.format === format ? session : null;

  // Puts the playhead on the initial frame once, at mount: a seek made before the film is staged then still wins.
  useLayoutEffect(() => {
    if (initialFrame !== undefined) controller.seekToFrame(initialFrame);
    // Only the first value counts; a later change of the prop is not a seek.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller]);

  // Hands the picture to the controller (the caption object measures it).
  const measured = box !== null;
  useLayoutEffect(() => {
    controller.bind.setContainer(pictureRef.current);
    return () => controller.bind.setContainer(null);
  }, [controller, measured]);

  // Fits the whole composition and its controls inside the container, centred, and follows resizes.
  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const fit = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const height = Math.max(1, rect.height - (controls ? CONTROLS_PX : 0));
      const scale = Math.min(rect.width / size.width, height / size.height);
      setBox({ left: (rect.width - size.width * scale) / 2, top: (height - size.height * scale) / 2, scale });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [size.width, size.height, controls]);

  // Opens the native session for the film as shown now; a quick follow-up edit replaces a pending one.
  useEffect(() => {
    const abort = new AbortController();
    setStaging(true);
    const timer = window.setTimeout(
      () => {
        openPreviewSession(film, format, { refresh: refreshKey === undefined ? undefined : String(refreshKey), signal: abort.signal })
          .then((opened) => {
            if (abort.signal.aborted) return;
            setSession(opened);
            setError(null);
            setStaging(false);
          })
          .catch((reason: unknown) => {
            if (abort.signal.aborted) return;
            setError(faultOf(reason));
            setStaging(false);
          });
      },
      session ? RESTAGE_DEBOUNCE_MS : 0,
    );
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
    // `session` only picks the debounce; it must not reopen the session by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [film, format, refreshKey, reopen]);

  // Opens the preview again when the network returns after a failure.
  const failed = error !== null;
  useEffect(() => {
    if (!failed) return;
    const retry = () => {
      setError(null);
      setReopen((n) => n + 1);
    };
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [failed]);

  // Gives the controller the open film's timing and session, and the initial frame on the first one.
  useEffect(() => {
    if (!live) {
      controller.bind.setSession(null);
      return;
    }
    controller.bind.setTiming({ fps: live.fps, durationFrames: live.durationFrames, inFrame, outFrame, loop });
    controller.bind.setSession(live.session);
  }, [controller, live, inFrame, outFrame, loop]);
  useEffect(() => () => controller.bind.setSession(null), [controller]);

  // Hands the soundtrack element to the controller, which plays it through its Web Audio graph.
  const audioKey = live?.audio ?? null;
  useEffect(() => {
    controller.bind.setAudio(audioKey ? audioRef.current : null);
    return () => controller.bind.setAudio(null);
  }, [controller, audioKey]);

  // Mirrors the controller's state for the controls.
  useEffect(() => {
    const offs = [
      controller.onPlay(() => setPlaying(true)),
      controller.onPause(() => setPlaying(false)),
      controller.onEnded(() => setPlaying(false)),
      controls ? controller.onFrameUpdate((f) => setFrame(f)) : () => undefined,
    ];
    setPlaying(controller.isPlaying());
    setFrame(controller.getCurrentFrame());
    return () => offs.forEach((off) => off());
  }, [controller, controls]);

  // Stops playback when the preview goes away (a lens switch), so no sound plays from an unmounted picture.
  useEffect(() => () => controller.pause(), [controller]);

  // Draws frames for the open session: exact frames when paused or seeking, prefetched playback frames while playing.
  const playbackWidth = box ? Math.min(size.width, Math.max(64, Math.ceil((size.width * box.scale * (window.devicePixelRatio || 1)) / 16) * 16)) : size.width;
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!live || !canvas || !context) return;
    const sessionId = live.session;
    // A frame of the previous session is not this session's frame: nothing exact (and no caption card) is shown until this one paints.
    delete canvas.dataset.stageFrame;
    setExactShown(null);
    setCaptions([]);
    const abort = new AbortController();
    const cache = new Map<number, PreviewBitmap>();
    let drawn: { frame: number; exact: boolean } | null = null;
    let exactBusy = false;
    let exactWanted = -1;
    let batchBusy = false;
    let batchMs = FIRST_BATCH_MS;

    // Paints a frame and publishes its caption cards; only an exact frame marks the canvas with its number.
    const paint = (shown: PreviewBitmap) => {
      context.drawImage(shown.bitmap, 0, 0, canvas.width, canvas.height);
      setPaintedFormat(live.format);
      drawn = { frame: shown.frame, exact: shown.exact };
      if (shown.exact) canvas.dataset.stageFrame = String(shown.frame);
      else delete canvas.dataset.stageFrame;
      setExactShown(shown.exact ? { session: sessionId, frame: shown.frame } : null);
      setCaptions((previous) => (sameCards(previous, shown.captions) ? previous : shown.captions));
    };
    // Reports a failure; a session the server no longer holds is opened again.
    const fail = (reason: unknown) => {
      if (abort.signal.aborted) return;
      if (reason instanceof PreviewSessionGoneError) setReopen((n) => n + 1);
      else setError(faultOf(reason));
    };
    // Draws the exact frame the playhead is on, coalescing seeks: one request in flight, and only the latest wanted frame is fetched next.
    const requestExact = (target: number) => {
      exactWanted = target;
      if (exactBusy || (drawn?.exact && drawn.frame === target)) return;
      exactBusy = true;
      fetchExactFrame(sessionId, target, abort.signal)
        .then((shown) => {
          exactBusy = false;
          if (abort.signal.aborted) return shown.bitmap.close();
          // Every exact frame that lands while paused is shown, so a continuous scrub keeps moving; the canvas's frame number
          // and the ready state still name the frame actually drawn, and the latest wanted frame is fetched next.
          if (!controller.isPlaying()) paint(shown);
          shown.bitmap.close();
          setError(null);
          if (!controller.isPlaying() && exactWanted !== shown.frame) requestExact(exactWanted);
        })
        .catch((reason) => {
          exactBusy = false;
          fail(reason);
        });
    };
    // Drops cached playback frames behind the playhead.
    const evict = (before: number) => {
      for (const [f, b] of cache) {
        if (f < before) {
          b.bitmap.close();
          cache.delete(f);
        }
      }
    };
    // Fetches the next run of playback frames, starting where the playhead will be when they land (the last run's
    // latency ahead), unless enough frames are already buffered. On a slow machine frames land late; the newest of them
    // is still shown, so playback degrades to a lower frame rate instead of freezing.
    const prefetch = (at: number) => {
      if (batchBusy || !controller.isPlaying()) return;
      const fps = controller.getFps() || 30;
      const last = controller.getDurationFrames() - 1;
      let firstMissing = at + 1;
      while (cache.has(firstMissing)) firstMissing++;
      if (firstMissing - at > PLAYBACK_AHEAD) return;
      const start = Math.min(last, Math.max(firstMissing, at + Math.ceil((batchMs / 1000) * fps)));
      if (start <= at) return;
      const count = Math.min(PLAYBACK_BATCH, last - start + 1);
      batchBusy = true;
      const began = performance.now();
      fetchPlaybackFrames(sessionId, start, count, playbackWidth, abort.signal)
        .then((frames) => {
          batchBusy = false;
          batchMs = performance.now() - began;
          const now = controller.getCurrentFrame();
          let late: PreviewBitmap | undefined;
          for (const b of frames) {
            if (abort.signal.aborted || !controller.isPlaying()) b.bitmap.close();
            else if (b.frame >= now) cache.set(b.frame, b);
            else if (!late || b.frame > late.frame) {
              late?.bitmap.close();
              late = b;
            } else b.bitmap.close();
          }
          if (late) {
            if (!drawn || late.frame > drawn.frame) paint(late);
            late.bitmap.close();
          }
          if (!abort.signal.aborted) prefetch(controller.getCurrentFrame());
        })
        .catch((reason) => {
          batchBusy = false;
          fail(reason);
        });
    };
    // Follows the playhead.
    const onFrame = (at: number) => {
      if (drawn?.exact && drawn.frame !== at) setExactShown(null);
      if (!controller.isPlaying()) {
        requestExact(at);
        return;
      }
      let best: PreviewBitmap | undefined = cache.get(at);
      if (!best) for (const [f, b] of cache) if (f <= at && (!best || f > best.frame)) best = b;
      if (best && best.frame !== drawn?.frame) paint(best);
      evict(best ? best.frame : at);
      prefetch(at);
    };
    // A pause shows the exact frame where playback stopped.
    const onStop = () => {
      evict(Number.POSITIVE_INFINITY);
      requestExact(controller.getCurrentFrame());
    };
    const offs = [controller.onFrameUpdate(onFrame), controller.onPlay(() => prefetch(controller.getCurrentFrame())), controller.onPause(onStop), controller.onEnded(onStop)];
    if (controller.isPlaying()) prefetch(controller.getCurrentFrame());
    else requestExact(controller.getCurrentFrame());
    return () => {
      abort.abort();
      offs.forEach((off) => off());
      evict(Number.POSITIVE_INFINITY);
    };
  }, [controller, live, playbackWidth]);

  /** Plays or pauses from a click on the picture. */
  const onPictureClick = useCallback(() => {
    if (clickToPlay && live) controller.toggle();
  }, [clickToPlay, controller, live]);

  const status = session && !session.supported ? session : null;
  // One sentence about a picture that is not the film as it is now; hides raw file-name errors while a model works.
  const notice = previewNotice({ error, held: live?.held, working });
  const fault = notice && notice.kind !== "updating" ? notice : null;
  const durationFrames = live?.durationFrames ?? 0;
  // What the preview is doing, for anything that must wait until the picture matches the film (journeys, the caption object).
  const previewState = status ? "unsupported" : error && !working ? "error" : staging || !live ? "staging" : exactShown?.session === live.session && exactShown.frame === controller.getCurrentFrame() ? "ready" : "drawing";
  const fps = live?.fps ?? film.fps ?? 30;

  return (
    <div ref={containerRef} data-film-preview data-preview-state={previewState} className={cn("relative h-full w-full select-none", className)}>
      {box ? (
        <div
          ref={pictureRef}
          data-film-picture
          className="absolute overflow-hidden rounded-lg bg-matte shadow-frame"
          style={{ left: box.left, top: box.top, width: size.width * box.scale, height: size.height * box.scale }}
          onClick={onPictureClick}
        >
          <canvas
            ref={canvasRef}
            width={size.width}
            height={size.height}
            aria-label="Film preview"
            role="img"
            className={cn("block h-full w-full", status ? "invisible" : null)}
          />
          {/* The caption cards the renderer drew, with their words where it painted them, as invisible composition-pixel
              boxes: what the caption object rings and measures, and what the journeys hold to the export. */}
          <div aria-hidden className="pointer-events-none absolute left-0 top-0" style={{ width: size.width, height: size.height, transform: `scale(${box.scale})`, transformOrigin: "0 0" }}>
            {status || !live ? null : captions.map((card, i) => (
              <div key={i} data-caption-phrase className="absolute inset-0 text-transparent" style={{ opacity: card.opacity }}>
                <div data-caption-card className="absolute" style={{ left: card.left, top: card.top, width: card.right - card.left, height: card.bottom - card.top }}>
                  {card.words.map((word, j) => (
                    <span key={j} className="absolute whitespace-pre" style={{ left: word.left - card.left, top: word.top - card.top, width: word.right - word.left, height: word.bottom - word.top }}>{word.text}</span>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {showHudOverlay && !status ? (
            <HudSafeOverlay format={format} width={size.width} height={size.height} captions={captions} />
          ) : null}
          {status ? null : overlay}
        </div>
      ) : null}

      {status ? (
        <div role="status" className="absolute inset-0 flex items-center justify-center p-6">
          <div className="flex max-w-md flex-col items-center gap-2 text-center text-matte-text">
            <AlertTriangle className="h-5 w-5" />
            <p className="font-sans text-xs font-semibold">{status.kind === "unsupported" ? "This film cannot be shown yet" : "The film cannot be shown here"}</p>
            {status.kind === "unsupported" ? (
              <CopyDetails details={status.reasons.join("\n")} />
            ) : (
              <ul className="space-y-1 font-sans text-xs leading-relaxed opacity-80">
                {status.reasons.map((reason, i) => <li key={i}>{reason}</li>)}
              </ul>
            )}
          </div>
        </div>
      ) : null}

      {notice?.kind === "updating" && !status ? (
        <div role="status" className="pointer-events-none absolute left-2 top-2 rounded bg-matte/85 px-2.5 py-1 font-sans text-xs text-matte-text">
          {notice.message}
        </div>
      ) : null}

      {fault && !status ? (
        <div role="alert" className="absolute left-2 right-2 top-2 flex flex-wrap items-start gap-2 border border-danger bg-matte p-2 font-sans text-xs text-matte-text">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{fault.message}</span>
          {fault.details ? <CopyDetails key={fault.details} details={fault.details} /> : null}
          {staging ? (
            <Skeleton label="Updating the preview" className="nb-skeleton-matte mt-1 h-2 w-12" />
          ) : (
            <button type="button" className="shrink-0 underline" onClick={() => { setError(null); setReopen((n) => n + 1); }}>Retry</button>
          )}
        </div>
      ) : null}

      {(staging || paintedFormat !== format) && !status && !error ? (
        paintedFormat === format ? (
          <Skeleton label="Updating the preview" className="nb-skeleton-matte pointer-events-none absolute right-2 top-2 h-2 w-12" />
        ) : (
          <div
            className="pointer-events-none absolute flex flex-col items-center justify-center gap-3 overflow-hidden rounded-lg"
            style={box ? { left: box.left, top: box.top, width: size.width * box.scale, height: size.height * box.scale } : { inset: 0 }}
          >
            <Skeleton label="Opening the preview" className="nb-skeleton-matte absolute inset-0 h-full rounded-none" />
            <p className="relative px-3 text-center font-sans text-sm text-matte-text">Opening the film...</p>
          </div>
        )
      ) : null}

      {audioKey ? <audio ref={audioRef} src={previewAudioUrl(audioKey)} preload="auto" className="hidden" /> : null}

      {controls && box ? (
        <div
          data-film-controls
          className={`absolute flex items-center text-ink [container-type:inline-size] ${size.width * box.scale < NARROW_CONTROLS_PX ? "gap-1 [&_button]:px-1.5" : "gap-2"}`}
          style={{ left: box.left, width: size.width * box.scale, top: box.top + size.height * box.scale + 8, height: CONTROLS_PX - 8 }}
        >
          <Button tone="primary" size="md" iconOnly disabled={!live} className="shrink-0 rounded-full" title={playing ? "Pause video" : "Play video"} aria-label={playing ? "Pause video" : "Play video"} onClick={() => controller.toggle()}>
            {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </Button>
          <span className="shrink-0 font-mono text-xs tabular-nums">{clock(frame / fps)}{size.width * box.scale < NARROW_CONTROLS_PX ? null : ` / ${clock(durationFrames / fps)}`}</span>
          <input
            type="range"
            aria-label="Seek"
            disabled={!live}
            min={0}
            max={Math.max(0, durationFrames - 1)}
            value={Math.min(frame, Math.max(0, durationFrames - 1))}
            onChange={(e) => controller.seekToFrame(Number(e.target.value))}
            className="h-1 min-w-0 flex-1 accent-primary"
          />
          {audioKey ? (
            <Button tone="ghost" size="sm" iconOnly className="shrink-0" title={muted ? "Unmute sound" : "Mute sound"} aria-label={muted ? "Unmute sound" : "Mute sound"} onClick={() => { controller.setMuted(!muted); setMuted(!muted); }}>
              {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </Button>
          ) : null}
          {controlsEnd}
        </div>
      ) : null}
    </div>
  );
}
