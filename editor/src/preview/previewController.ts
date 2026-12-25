/**
 * File Description: The playhead of a native preview. A PreviewController owns the current frame, play and pause, seeking, the loop range and the clock: while playing, the soundtrack (an audio element played through a Web Audio graph) is the master clock, or the page clock when the film has no audio; every animation frame maps the clock to a frame number and tells subscribers. FilmPreviewCanvas draws whatever frame the controller is on, and the shell, the timeline and the caption object read and drive the same controller, so picture, sound and playhead never disagree.
 * Inputs and outputs: play, pause, seek and configuration calls -> frameupdate, play, pause and ended events and the current frame.
 * Used by: editor/src/preview/FilmPreviewCanvas.tsx, editor/src/App.tsx, editor/src/screens/EditStage.tsx, editor/src/components/LookScene.tsx, editor/src/components/ReelPanel.tsx, editor/src/components/captions/CaptionObject.tsx, editor/journeys/player.tsx.
 */

import { useEffect, useRef } from "react";

/** Events a controller sends. */
type PreviewEvent = "frameupdate" | "play" | "pause" | "ended" | "session";

/** What the canvas tells the controller about the film it shows. */
export interface PreviewTiming {
  fps: number;
  durationFrames: number;
  /** First and last frame (inclusive) playback stays in; default the whole film. */
  inFrame?: number;
  outFrame?: number;
  /** Start over at `inFrame` after `outFrame` instead of stopping. */
  loop?: boolean;
}

/** The playhead API the editor uses in place of a video player. */
export interface PreviewController {
  play: () => void;
  pause: () => void;
  toggle: () => void;
  isPlaying: () => boolean;
  /** Moves the playhead (clamped to the film) and tells subscribers; the canvas then draws that exact frame. */
  seekToFrame: (frame: number) => void;
  getCurrentFrame: () => number;
  getDurationFrames: () => number;
  getFps: () => number;
  /** The element the preview fills (the letterboxed composition is centred in it), or null before it mounts. */
  getContainerNode: () => HTMLElement | null;
  /** The open native session id, or null while none is open. */
  getSessionId: () => string | null;
  setMuted: (muted: boolean) => void;
  isMuted: () => boolean;
  /** Subscribes to playhead changes; returns the unsubscribe function. */
  onFrameUpdate: (listener: (frame: number) => void) => () => void;
  onPlay: (listener: () => void) => () => void;
  onPause: (listener: () => void) => () => void;
  onEnded: (listener: () => void) => () => void;
  /** Called when the native session changes (a new film state, format or refresh). */
  onSession: (listener: (session: string | null) => void) => () => void;
  /** For FilmPreviewCanvas: the film's timing, the container, the soundtrack element and the session. */
  bind: {
    setTiming: (timing: PreviewTiming) => void;
    setContainer: (node: HTMLElement | null) => void;
    setAudio: (audio: HTMLAudioElement | null) => void;
    setSession: (session: string | null) => void;
  };
  /** Stops the clock and closes the audio graph; the controller stays usable (a later play builds a new graph). */
  release: () => void;
}

/** A small margin so a time exactly on a frame boundary maps to that frame despite floating point. */
const FRAME_EPSILON = 1e-6;

/** Creates a controller at frame `initialFrame`; it plays nothing until a canvas binds a film to it. */
export function createPreviewController(initialFrame = 0): PreviewController {
  const listeners = new Map<PreviewEvent, Set<(value?: unknown) => void>>();
  let frame = Math.max(0, Math.round(initialFrame));
  let playing = false;
  // A play asked for before a film is bound (its length unknown); it starts when the film binds, unless paused first.
  let playWanted = false;
  let timing: Required<PreviewTiming> = { fps: 30, durationFrames: 0, inFrame: 0, outFrame: -1, loop: false };
  let container: HTMLElement | null = null;
  let audio: HTMLAudioElement | null = null;
  let session: string | null = null;
  let context: AudioContext | null = null;
  let gain: GainNode | null = null;
  let graphFor: HTMLAudioElement | null = null;
  let source: MediaElementAudioSourceNode | null = null;
  let muted = false;
  let raf = 0;
  // The page clock's origin while no audio drives the clock: the frame playback started from and when.
  let clockFrame = 0;
  let clockStart = 0;

  // Sends an event to its listeners.
  const emit = (event: PreviewEvent, value?: unknown) => {
    for (const listener of [...(listeners.get(event) ?? [])]) listener(value);
  };
  // Adds a listener and returns its removal.
  const on = (event: PreviewEvent, listener: (value?: unknown) => void) => {
    let set = listeners.get(event);
    if (!set) listeners.set(event, (set = new Set()));
    set.add(listener);
    return () => set!.delete(listener);
  };

  // The last frame of the film (or of the loop range).
  const lastFrame = () => {
    const end = Math.max(0, timing.durationFrames - 1);
    return timing.outFrame >= 0 ? Math.min(end, timing.outFrame) : end;
  };
  const firstFrame = () => Math.min(Math.max(0, timing.inFrame), lastFrame());

  // Routes the soundtrack through Web Audio (once per element) so its volume and mute live in one gain node.
  const ensureGraph = () => {
    if (!audio || graphFor === audio) return;
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return;
    context ??= new Context();
    gain ??= context.createGain();
    gain.gain.value = muted ? 0 : 1;
    gain.connect(context.destination);
    source?.disconnect();
    source = context.createMediaElementSource(audio);
    source.connect(gain);
    graphFor = audio;
  };

  // True when the soundtrack can lead the clock right now.
  const audioLeads = () => !!audio && graphFor === audio && !audio.paused && audio.readyState >= 2;

  // Restarts the page clock at the current frame.
  const resetClock = () => {
    clockFrame = frame;
    clockStart = performance.now();
  };

  // Moves the playhead and tells subscribers when it changed.
  const setFrame = (next: number) => {
    if (next === frame) return;
    frame = next;
    emit("frameupdate", frame);
  };

  // One animation frame of playback: read the clock, follow it, and stop or loop at the end.
  const tick = () => {
    raf = 0;
    if (!playing) return;
    const fps = timing.fps || 30;
    const at = audioLeads() ? Math.floor(audio!.currentTime * fps + FRAME_EPSILON) : clockFrame + Math.floor(((performance.now() - clockStart) / 1000) * fps + FRAME_EPSILON);
    if (at > lastFrame()) {
      if (timing.loop) {
        seek(firstFrame());
      } else {
        setFrame(lastFrame());
        stop();
        emit("ended");
        return;
      }
    } else {
      setFrame(Math.max(firstFrame(), at));
    }
    raf = requestAnimationFrame(tick);
  };

  // Pauses the clock and the soundtrack without an event.
  const halt = () => {
    playing = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    audio?.pause();
  };
  // Pauses and announces it.
  const stop = () => {
    halt();
    emit("pause");
  };

  // Moves the playhead, keeping the soundtrack and the page clock on it. Before a film is bound (its length unknown) the
  // playhead still moves: the timeline must not wait for the preview, and the bound film clamps it later.
  const seek = (target: number) => {
    const wanted = Math.max(0, Math.round(Number.isFinite(target) ? target : 0));
    const clamped = timing.durationFrames > 0 ? Math.min(lastFrameOfFilm(), wanted) : wanted;
    if (audio && audio.readyState >= 1) audio.currentTime = clamped / (timing.fps || 30);
    frame = clamped;
    resetClock();
    emit("frameupdate", frame);
  };
  // The film's own last frame (a seek may leave the loop range; playback returns to it).
  const lastFrameOfFilm = () => Math.max(0, timing.durationFrames - 1);

  // Starts the soundtrack at the playhead once it can play; the page clock covers until then.
  const startAudio = () => {
    if (!audio) return;
    try {
      ensureGraph();
    } catch (error) {
      console.warn("[Preview] Using direct audio playback without Web Audio", error);
    }
    void context?.resume().catch((error) => console.warn("[Preview] Audio resume failed", error));
    audio.currentTime = frame / (timing.fps || 30);
    void audio.play().catch((error) => {
      if (error?.name !== "AbortError") console.warn("[Preview] Continuing without audio", error);
    });
  };

  const controller: PreviewController = {
    play: () => {
      if (playing) return;
      if (timing.durationFrames <= 0) {
        playWanted = true;
        return;
      }
      playWanted = false;
      if (frame >= lastFrame() || frame < firstFrame()) {
        frame = firstFrame();
        emit("frameupdate", frame);
      }
      playing = true;
      resetClock();
      startAudio();
      emit("play");
      raf = requestAnimationFrame(tick);
    },
    pause: () => {
      playWanted = false;
      if (!playing) return;
      // Settle on the frame the clock is at now, not the one the last animation frame saw, so picture and sound stop together.
      const fps = timing.fps || 30;
      const at = audioLeads() ? Math.floor(audio!.currentTime * fps + FRAME_EPSILON) : clockFrame + Math.floor(((performance.now() - clockStart) / 1000) * fps + FRAME_EPSILON);
      setFrame(Math.max(firstFrame(), Math.min(lastFrame(), at)));
      stop();
    },
    toggle: () => (playing || playWanted ? controller.pause() : controller.play()),
    isPlaying: () => playing,
    seekToFrame: (target) => seek(target),
    getCurrentFrame: () => frame,
    getDurationFrames: () => timing.durationFrames,
    getFps: () => timing.fps,
    getContainerNode: () => container,
    getSessionId: () => session,
    setMuted: (next) => {
      muted = next;
      if (gain) gain.gain.value = muted ? 0 : 1;
      else if (audio) audio.muted = muted;
    },
    isMuted: () => muted,
    onFrameUpdate: (listener) => on("frameupdate", listener as (value?: unknown) => void),
    onPlay: (listener) => on("play", listener),
    onPause: (listener) => on("pause", listener),
    onEnded: (listener) => on("ended", listener),
    onSession: (listener) => on("session", listener as (value?: unknown) => void),
    bind: {
      setTiming: (next) => {
        // An absent (or undefined) range means the whole film.
        timing = { fps: next.fps, durationFrames: next.durationFrames, inFrame: next.inFrame ?? 0, outFrame: next.outFrame ?? -1, loop: next.loop ?? false };
        if (frame > lastFrameOfFilm() && timing.durationFrames > 0) seek(lastFrameOfFilm());
        if (playWanted && timing.durationFrames > 0) controller.play();
      },
      setContainer: (node) => {
        container = node;
      },
      setAudio: (next) => {
        if (next === audio) return;
        audio?.pause();
        audio = next;
        if (audio && playing) startAudio();
      },
      setSession: (next) => {
        if (next === session) return;
        session = next;
        emit("session", session);
      },
    },
    release: () => {
      if (playing) stop();
      source?.disconnect();
      void context?.close().catch((error) => console.warn("[Preview] Audio close failed", error));
      context = null;
      gain = null;
      source = null;
      graphFor = null;
    },
  };
  return controller;
}

/** A controller that lives as long as the component that owns it (created once; paused and its audio graph closed on unmount). */
export function usePreviewController(initialFrame = 0): PreviewController {
  const ref = useRef<PreviewController | null>(null);
  ref.current ??= createPreviewController(initialFrame);
  useEffect(() => {
    const controller = ref.current!;
    return () => controller.release();
  }, []);
  return ref.current;
}
