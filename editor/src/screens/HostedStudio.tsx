/**
 * File Description: The hosted read-only Studio at /studio/: lists the finished "Introduction to aideos" example film with its picture, opens and plays it with sound directly from static assets without waking the Render backend, and states plainly that it is a finished film rather than an editable project.
 * Inputs and outputs: browser hash/search under /studio/ and static intro MP4/poster assets -> the hosted Films list or the finished film player.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, ChevronRight, Expand, Maximize, Minimize, Pause, Play, Shrink, Volume2, VolumeX } from "lucide-react";
import introPoster from "../assets/intro/introduction-to-aideos.jpg";
import introVideo from "../assets/intro/introduction-to-aideos.mp4";
import { Brand } from "../components/shell/Brand";
import { Badge, Button, Card, ThemeToggle, cn } from "../components/ui";
import { CONTROLS_PX } from "../preview/FilmPreviewCanvas";
import { useWatching } from "../preview/useWatching";
import { LOCAL_STUDIO_COMMAND } from "../state/studioAccess";
import { formatTimecode } from "../utils/time";

type HostedView = "films" | "film";

const INTRO_FILM = {
  id: "introduction-to-aideos",
  title: "Introduction to aideos",
  durationSec: 46,
  width: 1920,
  height: 1080,
  src: introVideo,
  poster: introPoster,
} as const;

const NARROW_CONTROLS_PX = 340;
const SEEK_STEP_SEC = 5;

/** Reads which hosted view the URL names; bare /studio/ returns null so it goes to the front page. */
function readHostedView(): HostedView | null {
  const hash = window.location.hash.slice(1);
  if (!hash) return new URLSearchParams(window.location.search).has("film") ? "film" : null;
  return hash === "films" ? "films" : "film";
}

/** Leaves /studio/ for the website's front page. */
function goToFrontPage(): void {
  window.location.assign("/");
}

/** Formats seconds as mm:ss to match the Studio player controls. */
function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** The hosted, read-only Studio showing the finished "Introduction to aideos" example film. */
export default function HostedStudio() {
  const [view, setView] = useState<HostedView | null>(readHostedView);
  const [autoPlay, setAutoPlay] = useState(() => readHostedView() === "film");

  useEffect(() => {
    const sync = () => {
      const next = readHostedView();
      if (!next) {
        goToFrontPage();
        return;
      }
      setView(next);
    };
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
    };
  }, []);

  const openFilms = useCallback(() => {
    setAutoPlay(false);
    setView("films");
    const url = new URL(window.location.href);
    url.searchParams.delete("film");
    url.hash = "films";
    window.history.pushState(null, "", url);
  }, []);

  const openFilm = useCallback(() => {
    setAutoPlay(true);
    setView("film");
    const url = new URL(window.location.href);
    url.searchParams.set("film", INTRO_FILM.id);
    url.hash = "cut";
    window.history.pushState(null, "", url);
  }, []);

  if (!view) return null;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-paper text-ink">
      <header className="nb-sky relative z-40 flex min-h-14 shrink-0 flex-wrap items-center gap-x-1 gap-y-1 border-b border-line bg-paper-2 px-2 py-1.5 sm:flex-nowrap sm:gap-x-2 sm:px-4">
        <Button tone="ghost" aria-label="Front page" title="Front page" className="h-10 px-1.5 text-ink" onClick={goToFrontPage}>
          <Brand />
        </Button>
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          <Button
            tone="ghost"
            size="md"
            className={cn("px-2.5 font-medium", view === "films" && "font-semibold text-ink")}
            aria-current={view === "films" ? "page" : undefined}
            onClick={openFilms}
          >
            Films
          </Button>
          {view === "film" ? (
            <>
              <span aria-hidden className="text-ink-soft">/</span>
              <span className="min-w-0 truncate px-2 text-base font-semibold text-ink" title={INTRO_FILM.title}>
                {INTRO_FILM.title}
              </span>
            </>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <ThemeToggle />
        </div>
      </header>

      <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-select-tint px-3 py-2 text-xs text-ink">
        <strong>Read-only</strong>
        <span>
          To make or edit films, run{" "}
          <code className="whitespace-nowrap rounded border border-line bg-paper-2 px-1 py-px font-mono">{LOCAL_STUDIO_COMMAND}</code>{" "}
          on your own computer and open the local URL it prints.
        </span>
      </div>

      <main key={view} className="nb-enter flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-paper">
        {view === "films" ? <HostedFilmsHome onOpen={openFilm} /> : <HostedFilmPlayer autoPlay={autoPlay} onBack={openFilms} />}
      </main>
    </div>
  );
}

/** The hosted Films list: shows only the finished "Introduction to aideos" film with its picture. */
function HostedFilmsHome({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="nb-night relative flex min-h-0 flex-1 flex-col" data-testid="films-home">
      <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-10 sm:px-workspace">
        <div className="mx-auto w-full max-w-[760px]">
          <div className="h-8" />
          <h1 className="mb-2 font-sans text-sm font-semibold tracking-normal text-ink-soft">Example film</h1>
          <ul className="flex flex-col" aria-label="Films">
            <li className="min-w-0 border-y border-line">
              <Card
                interactive
                role="button"
                tabIndex={0}
                data-film={INTRO_FILM.id}
                aria-label={INTRO_FILM.title}
                onClick={onOpen}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpen();
                  }
                }}
                className="group flex items-center gap-4 border-transparent bg-transparent px-2 py-2.5 hover:bg-sunken"
              >
                <img
                  src={INTRO_FILM.poster}
                  alt=""
                  className="aspect-video w-24 shrink-0 overflow-hidden rounded-md bg-matte object-cover sm:w-28"
                />
                <div className="min-w-0 flex-1">
                  <span className="line-clamp-2 block text-base font-semibold text-ink">{INTRO_FILM.title}</span>
                  <span className="mt-0.5 block font-sans text-xs text-ink-soft">
                    Finished film, {formatTimecode(INTRO_FILM.durationSec)}
                  </span>
                </div>
                <Badge tone="quiet" className="max-sm:hidden">Finished film</Badge>
                <ChevronRight
                  aria-hidden
                  size={16}
                  className="shrink-0 text-ink-soft motion-safe:transition-transform motion-safe:group-hover:translate-x-1"
                />
              </Card>
            </li>
          </ul>
          <p className="mt-4 font-sans text-xs leading-relaxed text-ink-soft">
            This hosted Studio shows a finished example film, not an editable project. To write, edit and export films of your own, run{" "}
            <code className="whitespace-nowrap rounded border border-line bg-paper-2 px-1 py-px font-mono text-ink">{LOCAL_STUDIO_COMMAND}</code>{" "}
            on your own computer.
          </p>
        </div>
      </div>
    </div>
  );
}

/** Plain HTML5 video player styled with Studio chrome for the finished introduction film. */
function HostedFilmPlayer({ autoPlay, onBack }: { autoPlay: boolean; onBack: () => void }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState<number>(INTRO_FILM.durationSec);
  const [ended, setEnded] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const { watching, fullScreen, setWatch, toggleFullScreen } = useWatching(host);

  useLayoutEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const fit = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const availHeight = Math.max(1, rect.height - CONTROLS_PX);
      const scale = Math.min(rect.width / INTRO_FILM.width, availHeight / INTRO_FILM.height);
      const width = Math.floor(INTRO_FILM.width * scale);
      const height = Math.floor(INTRO_FILM.height * scale);
      setBox({
        left: Math.floor((rect.width - width) / 2),
        top: Math.floor((availHeight - height) / 2),
        width,
        height,
      });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [watching]);

  // Starts playback with sound right away once the video mounts; falls back to an explicit Play button if the browser blocks autoplay.
  const hasBox = box !== null;
  const triedAutoPlayRef = useRef(false);
  useEffect(() => {
    const video = videoRef.current;
    if (!autoPlay || !hasBox || !video || triedAutoPlayRef.current) return;
    triedAutoPlayRef.current = true;
    video.muted = false;
    const attempt = video.play();
    if (!attempt) return;
    attempt
      .then(() => {
        setAutoplayBlocked(false);
      })
      .catch(() => {
        setAutoplayBlocked(true);
      });
  }, [autoPlay, hasBox]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    setLoadError(false);
    if (video.paused || video.ended) {
      if (video.ended) video.currentTime = 0;
      const attempt = video.play();
      if (attempt) {
        attempt
          .then(() => setAutoplayBlocked(false))
          .catch(() => setAutoplayBlocked(true));
      }
    } else {
      video.pause();
    }
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const next = !video.muted;
    video.muted = next;
    setMuted(next);
  }, []);

  const seekTo = useCallback((seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    const max = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : INTRO_FILM.durationSec;
    const clamped = Math.max(0, Math.min(max, seconds));
    video.currentTime = clamped;
    setCurrentTime(clamped);
    setEnded(false);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "BUTTON")) return;
      if (event.key === " " || event.key === "k" || event.key === "K") {
        event.preventDefault();
        togglePlay();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        seekTo((videoRef.current?.currentTime ?? 0) - SEEK_STEP_SEC);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        seekTo((videoRef.current?.currentTime ?? 0) + SEEK_STEP_SEC);
      } else if (event.key === "m" || event.key === "M") {
        event.preventDefault();
        toggleMute();
      } else if (event.key === "f" || event.key === "F") {
        event.preventDefault();
        toggleFullScreen();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [seekTo, toggleFullScreen, toggleMute, togglePlay]);

  const showCenterPlay = !playing && !loadError && (autoplayBlocked || ended || currentTime === 0);
  const narrow = box !== null && box.width < NARROW_CONTROLS_PX;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="hosted-film-player">
      <div
        ref={setHost}
        data-film-host
        data-watching={watching}
        className={cn(
          "flex min-h-0 flex-1 flex-col bg-sunken p-3 pb-2 text-ink sm:p-4 sm:pb-2",
          watching ? "fixed inset-0 z-[80]" : "relative",
        )}
      >
        <div ref={stageRef} className="relative h-full w-full select-none">
          {box ? (
            <>
              <div
                data-film-picture
                className="absolute overflow-hidden rounded-lg bg-matte shadow-frame"
                style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
              >
                <video
                  ref={videoRef}
                  src={INTRO_FILM.src}
                  poster={INTRO_FILM.poster}
                  playsInline
                  preload="auto"
                  aria-label={INTRO_FILM.title}
                  onClick={togglePlay}
                  onLoadedMetadata={(e) => {
                    const d = e.currentTarget.duration;
                    if (Number.isFinite(d) && d > 0) setDuration(d);
                  }}
                  onDurationChange={(e) => {
                    const d = e.currentTarget.duration;
                    if (Number.isFinite(d) && d > 0) setDuration(d);
                  }}
                  onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                  onSeeked={(e) => setCurrentTime(e.currentTarget.currentTime)}
                  onPlay={() => {
                    setPlaying(true);
                    setEnded(false);
                    setAutoplayBlocked(false);
                    setLoadError(false);
                  }}
                  onPause={() => setPlaying(false)}
                  onEnded={() => {
                    setPlaying(false);
                    setEnded(true);
                  }}
                  onVolumeChange={(e) => setMuted(e.currentTarget.muted || e.currentTarget.volume === 0)}
                  onError={() => {
                    setPlaying(false);
                    setLoadError(true);
                  }}
                  className="block h-full w-full cursor-pointer bg-matte object-contain"
                />

                {showCenterPlay ? (
                  <button
                    type="button"
                    aria-label={ended ? "Play film again" : "Play film with sound"}
                    onClick={togglePlay}
                    className="nb-interactive absolute left-1/2 top-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-primary bg-primary text-primary-ink shadow-float hover:brightness-95"
                  >
                    <Play className="ml-0.5 h-7 w-7 fill-current" aria-hidden />
                  </button>
                ) : null}

                {loadError ? (
                  <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-matte/90 p-6 text-center text-matte-text">
                    <AlertTriangle className="h-5 w-5" aria-hidden />
                    <p className="max-w-sm font-sans text-sm">The film could not be loaded right now.</p>
                    <Button
                      size="sm"
                      onClick={() => {
                        setLoadError(false);
                        videoRef.current?.load();
                      }}
                    >
                      Try again
                    </Button>
                  </div>
                ) : null}
              </div>

              <div
                data-film-controls
                className={cn(
                  "absolute flex items-center text-ink [container-type:inline-size]",
                  narrow ? "gap-1 [&_button]:px-1.5" : "gap-2",
                )}
                style={{ left: box.left, width: box.width, top: box.top + box.height + 8, height: CONTROLS_PX - 8 }}
              >
                <Button
                  tone="primary"
                  size="md"
                  iconOnly
                  className="shrink-0 rounded-full"
                  title={playing ? "Pause video" : "Play video"}
                  aria-label={playing ? "Pause video" : "Play video"}
                  onClick={togglePlay}
                >
                  {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                </Button>
                <span className="shrink-0 font-mono text-xs tabular-nums">
                  {clock(currentTime)}
                  {narrow ? null : ` / ${clock(duration)}`}
                </span>
                <input
                  type="range"
                  aria-label="Seek"
                  min={0}
                  max={Math.max(0.1, duration)}
                  step={0.05}
                  value={Math.min(currentTime, duration)}
                  onChange={(e) => seekTo(Number(e.target.value))}
                  className="nb-range min-w-0 flex-1"
                />
                <Button
                  tone="ghost"
                  size="sm"
                  iconOnly
                  className="shrink-0"
                  title={muted ? "Unmute sound" : "Mute sound"}
                  aria-label={muted ? "Unmute sound" : "Mute sound"}
                  onClick={toggleMute}
                >
                  {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                </Button>
                <Button
                  size="sm"
                  tone="ghost"
                  className="shrink-0"
                  onClick={() => {
                    if (fullScreen) toggleFullScreen();
                    setWatch(!watching);
                  }}
                  title={watching ? "Leave watch view" : "Just watch"}
                  aria-label={watching ? "Leave watch view" : "Just watch"}
                >
                  {watching ? <Shrink className="h-4 w-4" /> : <Expand className="h-4 w-4" />}
                  <span className="hidden [@container(min-width:460px)]:inline">{watching ? "Back" : "Just watch"}</span>
                </Button>
                <Button
                  size="sm"
                  tone="ghost"
                  iconOnly
                  className="shrink-0"
                  onClick={toggleFullScreen}
                  title={fullScreen ? "Leave full screen" : "Full screen"}
                  aria-label={fullScreen ? "Leave full screen" : "Full screen"}
                >
                  {fullScreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
                </Button>
              </div>
            </>
          ) : null}
        </div>
      </div>

      {!watching ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line bg-paper-2 px-4 py-3 text-sm text-ink">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <Badge tone="quiet">Finished film</Badge>
            <p className="font-sans text-xs text-ink-soft sm:text-sm">
              This is a finished film made with aideos, not an editable project.
            </p>
          </div>
          <Button tone="ghost" size="sm" className="-ml-3 sm:ml-0" onClick={onBack}>
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> All films
          </Button>
        </div>
      ) : null}
    </div>
  );
}
