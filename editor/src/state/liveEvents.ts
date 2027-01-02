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
  | "live_activity"
  | "versions_changed"
  | "storyboard_updated"
  | "test_swim";

export type LiveEventListener = (data: string) => void;

export interface SubscribeLiveEventOptions {
  /** When true and the stream is already connected, delivers the latest connected payload once to this listener. */
  replayConnected?: boolean;
  /** When true, replays cached recent trace steps to this listener on subscribe. */
  replaySteps?: boolean;
}

interface WorkerMessage {
  type: "ready" | "ping" | "alive" | "event" | "dropped";
  id?: number;
  event?: LiveEventName;
  data?: string;
}

const STREAM_URL = "/api/events";
const INITIAL_RECONNECT_MS = 500;
const MAX_RECONNECT_MS = 4000;
const ALIVE_CHECK_TIMEOUT_MS = 500;
const MIN_PING_INTERVAL_MS = 50;
const MAX_PING_INTERVAL_MS = 60_000;
const MAX_RECENT_STEPS = 40;
const FALLBACK_SERVER_EVENTS: readonly Exclude<LiveEventName, "reconnected">[] = [
  "connected",
  "step",
  "film_updated",
  "films_changed",
  "team_work",
  "live_activity",
  "versions_changed",
  "storyboard_updated",
  "test_swim",
];

const listeners = new Map<LiveEventName, Set<LiveEventListener>>();
const recentSteps: Array<{ id: string | null; data: string }> = [];

let port: MessagePort | null = null;
let workerReady = false;
let workerSubscribed = false;
let lifecycleWired = false;
let aliveCheckTimer: number | null = null;
let aliveCheckSeq = 0;
let pendingAliveCheckId: number | null = null;

let fallbackSource: EventSource | null = null;
let fallbackTimer: number | null = null;
let fallbackDelayMs = INITIAL_RECONNECT_MS;
let useFallback = false;

let isConnected = false;
let hasConnectedOnce = false;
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

// Delivers a connected frame and emits reconnected on every connection after this tab's first.
function handleConnectedEvent(data: string): void {
  const isReconnect = hasConnectedOnce;
  hasConnectedOnce = true;
  dispatchEvent("connected", data);
  if (isReconnect) dispatchEvent("reconnected", data);
}

// Reads an optional test override (?livePingMs=...) for the SharedWorker's liveness ping interval.
function readPingIntervalOverride(): number | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("livePingMs");
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < MIN_PING_INTERVAL_MS || parsed > MAX_PING_INTERVAL_MS) return null;
  return Math.round(parsed);
}

// Cancels any in-flight worker liveness probe.
function clearAliveCheck(): void {
  if (aliveCheckTimer !== null) {
    window.clearTimeout(aliveCheckTimer);
    aliveCheckTimer = null;
  }
  pendingAliveCheckId = null;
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
        fallbackDelayMs = INITIAL_RECONNECT_MS;
        handleConnectedEvent(data);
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

// Tears down a dead SharedWorker port and opens a fresh one if this tab still has listeners.
function reconnectPort(): void {
  clearAliveCheck();
  if (port) {
    try {
      port.close();
    } catch {
      // Already closed.
    }
    port = null;
  }
  workerReady = false;
  workerSubscribed = false;
  isConnected = false;
  if (totalListenerCount() > 0) ensureConnected();
}

// Tears down the SharedWorker port and switches cleanly to the single tab-local EventSource fallback.
function switchToFallback(): void {
  clearAliveCheck();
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

// Verifies the SharedWorker port (or fallback EventSource) is still alive after bfcache restore, freeze resume, or becoming visible.
function verifyConnectionAlive(reason: "pageshow" | "resume" | "visible"): void {
  if (totalListenerCount() === 0) return;
  if (useFallback) {
    if (reason === "pageshow" || reason === "resume") {
      stopFallback();
      startFallback();
      return;
    }
    if (!fallbackSource || fallbackSource.readyState === EventSource.CLOSED) {
      startFallback();
    }
    return;
  }
  if (!port) {
    ensureConnected();
    return;
  }
  if (!workerSubscribed) {
    workerSubscribed = true;
    try {
      port.postMessage({ type: "subscribe" });
    } catch {
      reconnectPort();
    }
    return;
  }
  if (aliveCheckTimer !== null) return;
  const checkId = ++aliveCheckSeq;
  pendingAliveCheckId = checkId;
  aliveCheckTimer = window.setTimeout(() => {
    if (pendingAliveCheckId !== checkId) return;
    reconnectPort();
  }, ALIVE_CHECK_TIMEOUT_MS);
  try {
    port.postMessage({ type: "check", id: checkId });
  } catch {
    reconnectPort();
  }
}

// Registers page lifecycle handlers once: bye only on pagehide, and liveness verification on pageshow persisted, resume, and visibilitychange.
function ensureLifecycleHandlers(): void {
  if (lifecycleWired || typeof window === "undefined") return;
  lifecycleWired = true;
  const onPageHide = () => {
    clearAliveCheck();
    if (port) {
      try {
        port.postMessage({ type: "bye" });
        port.close();
      } catch {
        // Ignore errors while unloading or entering back/forward cache.
      }
      port = null;
      workerReady = false;
      workerSubscribed = false;
    }
    isConnected = false;
    stopFallback();
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) verifyConnectionAlive("pageshow");
  };
  const onResume = () => {
    verifyConnectionAlive("resume");
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") verifyConnectionAlive("visible");
  };
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  document.addEventListener("resume", onResume);
  document.addEventListener("visibilitychange", onVisibilityChange);
}

// Connects this tab to the shared browser-wide live-events worker, or falls back safely if unavailable.
function ensureConnected(): void {
  ensureLifecycleHandlers();
  if (useFallback) {
    startFallback();
    return;
  }
  if (port) {
    if (!workerSubscribed) {
      workerSubscribed = true;
      try {
        port.postMessage({ type: "subscribe" });
      } catch {
        reconnectPort();
      }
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
      if (port !== nextPort) return;
      if (!workerReady) switchToFallback();
    };
    nextPort.onmessage = (msgEvent: MessageEvent<WorkerMessage>) => {
      if (port !== nextPort) return;
      const msg = msgEvent.data;
      if (!msg || typeof msg.type !== "string") return;
      if (msg.type === "ready") {
        workerReady = true;
        return;
      }
      if (msg.type === "dropped") {
        reconnectPort();
        return;
      }
      if (msg.type === "alive") {
        if (msg.id === pendingAliveCheckId) clearAliveCheck();
        return;
      }
      if (msg.type === "ping") {
        try {
          nextPort.postMessage({ type: "pong" });
        } catch {
          reconnectPort();
        }
        return;
      }
      if (msg.type === "event" && msg.event && typeof msg.data === "string") {
        if (msg.event === "connected") {
          handleConnectedEvent(msg.data);
          return;
        }
        dispatchEvent(msg.event, msg.data);
      }
    };
    nextPort.onmessageerror = () => {
      if (port !== nextPort) return;
      if (workerReady) reconnectPort();
      else switchToFallback();
    };
    nextPort.start();
    const pingOverride = readPingIntervalOverride();
    if (pingOverride !== null) {
      nextPort.postMessage({ type: "configure", pingIntervalMs: pingOverride });
    }
    workerSubscribed = true;
    nextPort.postMessage({ type: "subscribe" });
  } catch {
    switchToFallback();
  }
}

// Tells the SharedWorker (or fallback stream) when this tab has no remaining active listeners.
function releaseIfUnused(): void {
  if (totalListenerCount() > 0) return;
  clearAliveCheck();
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
