/**
 * File Description: Per-tab live events client sharing one browser-wide /api/events SSE stream via a SharedWorker (with an automatic single-stream EventSource fallback when SharedWorker is unavailable), preventing HTTP/1.1 connection exhaustion across many open Studio tabs.
 * Inputs and outputs: event name and listener callback -> unsubscribe function; handles tab close cleanup, reconnect fan-out, and cached step replay without doubling events.
 * Used by: editor/src/state/useFilmStream.ts, editor/src/state/useFilmTeam.ts, editor/src/components/shell/AgentSheet.tsx, editor/src/state/useTestSwim.ts.
 */

export type LiveEventName =
  | "connected"
  | "reconnected"
  | "step"
  | "film_updated"
  | "films_changed"
  | "team_work"
  | "test_swim";

export type LiveEventListener = (data: string) => void;

export interface SubscribeLiveEventOptions {
  /** When true and the stream is already connected, delivers the latest connected payload once to this listener. */
  replayConnected?: boolean;
  /** When true, replays cached recent trace steps to this listener on subscribe. */
  replaySteps?: boolean;
}

interface WorkerMessage {
  type: "ready" | "ping" | "event";
  event?: LiveEventName;
  data?: string;
}

const STREAM_URL = "/api/events";
const INITIAL_RECONNECT_MS = 500;
const MAX_RECONNECT_MS = 4000;
const MAX_RECENT_STEPS = 40;
const FALLBACK_SERVER_EVENTS: readonly Exclude<LiveEventName, "reconnected">[] = [
  "connected",
  "step",
  "film_updated",
  "films_changed",
  "team_work",
  "test_swim",
];

const listeners = new Map<LiveEventName, Set<LiveEventListener>>();
const recentSteps: Array<{ id: string | null; data: string }> = [];

let port: MessagePort | null = null;
let workerReady = false;
let workerSubscribed = false;
let unloadWired = false;

let fallbackSource: EventSource | null = null;
let fallbackTimer: number | null = null;
let fallbackDelayMs = INITIAL_RECONNECT_MS;
let fallbackHasConnected = false;
let useFallback = false;

let isConnected = false;
let lastConnectedData = JSON.stringify({ ok: true });

// Counts all active listeners in this tab across every event type.
function totalListenerCount(): number {
  let count = 0;
  for (const set of listeners.values()) count += set.size;
  return count;
}

// Caches up to MAX_RECENT_STEPS trace steps locally so opening AgentSheet later sees recent steps immediately.
function rememberStep(data: string): void {
  let id: string | null = null;
  try {
    const parsed = JSON.parse(data) as { id?: unknown };
    if (typeof parsed.id === "string") id = parsed.id;
  } catch {
    // Keep malformed step data without an id.
  }
  if (id !== null) {
    const idx = recentSteps.findIndex((item) => item.id === id);
    if (idx !== -1) {
      recentSteps[idx] = { id, data };
      return;
    }
  }
  recentSteps.unshift({ id, data });
  if (recentSteps.length > MAX_RECENT_STEPS) recentSteps.length = MAX_RECENT_STEPS;
}

// Dispatches one event once to every currently registered listener for that event.
function dispatchEvent(event: LiveEventName, data: string): void {
  if (event === "connected") {
    isConnected = true;
    lastConnectedData = data;
  } else if (event === "step") {
    rememberStep(data);
  }
  const set = listeners.get(event);
  if (!set || set.size === 0) return;
  for (const listener of Array.from(set)) {
    try {
      listener(data);
    } catch (error) {
      console.warn(`[Studio] Live event listener for ${event} threw`, error);
    }
  }
}

// Closes the tab-local fallback EventSource and clears any pending reconnect timer.
function stopFallback(): void {
  if (fallbackTimer !== null) {
    window.clearTimeout(fallbackTimer);
    fallbackTimer = null;
  }
  if (fallbackSource) {
    fallbackSource.close();
    fallbackSource = null;
  }
  fallbackDelayMs = INITIAL_RECONNECT_MS;
  isConnected = false;
}

// Opens one tab-local EventSource(/api/events) when SharedWorker is unavailable or fails to boot.
function startFallback(): void {
  if (fallbackSource || totalListenerCount() === 0) return;
  if (fallbackTimer !== null) {
    window.clearTimeout(fallbackTimer);
    fallbackTimer = null;
  }
  const es = new EventSource(STREAM_URL);
  fallbackSource = es;

  for (const eventName of FALLBACK_SERVER_EVENTS) {
    es.addEventListener(eventName, (raw) => {
      if (fallbackSource !== es) return;
      const data = (raw as MessageEvent<string>).data;
      if (eventName === "connected") {
        const isReconnect = fallbackHasConnected;
        fallbackHasConnected = true;
        fallbackDelayMs = INITIAL_RECONNECT_MS;
        dispatchEvent("connected", data);
        if (isReconnect) dispatchEvent("reconnected", data);
        return;
      }
      dispatchEvent(eventName, data);
    });
  }

  es.onerror = () => {
    if (fallbackSource !== es) return;
    es.close();
    fallbackSource = null;
    isConnected = false;
    if (totalListenerCount() === 0) return;
    const wait = fallbackDelayMs;
    fallbackDelayMs = Math.min(MAX_RECONNECT_MS, fallbackDelayMs * 2);
    fallbackTimer = window.setTimeout(() => {
      fallbackTimer = null;
      startFallback();
    }, wait);
  };
}

// Tears down the SharedWorker port and switches cleanly to the single tab-local EventSource fallback.
function switchToFallback(): void {
  useFallback = true;
  workerReady = false;
  workerSubscribed = false;
  if (port) {
    try {
      port.postMessage({ type: "bye" });
      port.close();
    } catch {
      // Already closed.
    }
    port = null;
  }
  if (totalListenerCount() > 0) startFallback();
}

// Registers tab close handlers once so closing a tab always notifies the SharedWorker immediately.
function ensureUnloadHandlers(): void {
  if (unloadWired || typeof window === "undefined") return;
  unloadWired = true;
  const goodbye = () => {
    if (port) {
      try {
        port.postMessage({ type: "bye" });
        port.close();
      } catch {
        // Ignore errors while unloading.
      }
      port = null;
      workerReady = false;
      workerSubscribed = false;
    }
    stopFallback();
  };
  window.addEventListener("pagehide", goodbye);
  window.addEventListener("beforeunload", goodbye);
}

// Connects this tab to the shared browser-wide live-events worker, or falls back safely if unavailable.
function ensureConnected(): void {
  ensureUnloadHandlers();
  if (useFallback) {
    startFallback();
    return;
  }
  if (port) {
    if (!workerSubscribed) {
      workerSubscribed = true;
      port.postMessage({ type: "subscribe" });
    }
    return;
  }
  if (typeof SharedWorker !== "function") {
    switchToFallback();
    return;
  }
  try {
    const worker = new SharedWorker(new URL("./liveEvents.worker.ts", import.meta.url), {
      type: "module",
      name: "aideos-live-events",
    });
    const nextPort = worker.port;
    port = nextPort;
    worker.onerror = () => {
      if (!workerReady) switchToFallback();
    };
    nextPort.onmessage = (msgEvent: MessageEvent<WorkerMessage>) => {
      const msg = msgEvent.data;
      if (!msg || typeof msg.type !== "string") return;
      if (msg.type === "ready") {
        workerReady = true;
        return;
      }
      if (msg.type === "ping") {
        try {
          nextPort.postMessage({ type: "pong" });
        } catch {
          switchToFallback();
        }
        return;
      }
      if (msg.type === "event" && msg.event && typeof msg.data === "string") {
        dispatchEvent(msg.event, msg.data);
      }
    };
    nextPort.onmessageerror = () => switchToFallback();
    nextPort.start();
    workerSubscribed = true;
    nextPort.postMessage({ type: "subscribe" });
  } catch {
    switchToFallback();
  }
}

// Tells the SharedWorker (or fallback stream) when this tab has no remaining active listeners.
function releaseIfUnused(): void {
  if (totalListenerCount() > 0) return;
  if (port && workerSubscribed) {
    workerSubscribed = false;
    isConnected = false;
    try {
      port.postMessage({ type: "unsubscribe" });
    } catch {
      // Ignore if already closed.
    }
  }
  stopFallback();
}

/** Subscribes one listener to the shared browser-wide /api/events stream and returns its unsubscribe function. */
export function subscribeLiveEvent(
  event: LiveEventName,
  listener: LiveEventListener,
  options: SubscribeLiveEventOptions = {},
): () => void {
  let set = listeners.get(event);
  if (!set) {
    set = new Set();
    listeners.set(event, set);
  }
  set.add(listener);

  let active = true;
  ensureConnected();

  if (options.replayConnected && event === "connected" && isConnected) {
    const snapshot = lastConnectedData;
    queueMicrotask(() => {
      if (active) listener(snapshot);
    });
  }
  if (options.replaySteps && event === "step" && recentSteps.length > 0) {
    const buffered = recentSteps.map((item) => item.data).reverse();
    queueMicrotask(() => {
      if (!active) return;
      for (const item of buffered) {
        if (!active) break;
        listener(item);
      }
    });
  }

  return () => {
    active = false;
    set?.delete(listener);
    releaseIfUnused();
  };
}

/** Clears cached trace steps in this tab and in the SharedWorker after DELETE /api/agent/trace. */
export function clearLiveTraceSteps(): void {
  recentSteps.length = 0;
  if (port) {
    try {
      port.postMessage({ type: "clear_steps" });
    } catch {
      // Ignore if already closed.
    }
  }
}
