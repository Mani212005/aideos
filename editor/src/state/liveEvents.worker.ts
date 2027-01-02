/**
 * File Description: SharedWorker owning a single EventSource (/api/events) connection for all open Studio tabs on the same origin, fanning live updates out over MessagePorts, answering tab liveness checks, reconnecting with backoff after Studio restarts, and closing the upstream stream as soon as the last tab closes.
 * Inputs and outputs: MessagePort subscribe/unsubscribe/pong/check/configure/bye/clear_steps messages from tabs and SSE frames from /api/events -> ready/event/ping/alive messages back to active tabs, and dropped to a tab it gave up on so the tab joins again.
 * Used by: editor/src/state/liveEvents.ts.
 */

type ServerEventName =
  | "connected"
  | "step"
  | "film_updated"
  | "films_changed"
  | "team_work"
  | "live_activity"
  | "versions_changed"
  | "storyboard_updated"
  | "test_swim";

interface TabMessage {
  type: "subscribe" | "unsubscribe" | "pong" | "check" | "configure" | "bye" | "clear_steps";
  id?: number;
  pingIntervalMs?: number;
}

interface WorkerMessage {
  type: "ready" | "ping" | "alive" | "event" | "dropped";
  id?: number;
  event?: ServerEventName;
  data?: string;
}

interface PortRecord {
  subscribed: boolean;
  missedPongs: number;
}

interface SharedWorkerScopeLike {
  onconnect: ((event: MessageEvent) => void) | null;
}

const STREAM_URL = "/api/events";
const INITIAL_RECONNECT_MS = 500;
const MAX_RECONNECT_MS = 4000;
const DEFAULT_PING_INTERVAL_MS = 10_000;
const MIN_PING_INTERVAL_MS = 50;
const MAX_PING_INTERVAL_MS = 60_000;
const MAX_MISSED_PONGS = 2;
const MAX_RECENT_STEPS = 40;
const SERVER_EVENTS: readonly ServerEventName[] = [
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

const ports = new Map<MessagePort, PortRecord>();
const recentSteps: Array<{ id: string | null; data: string }> = [];

let source: EventSource | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let pingIntervalMs = DEFAULT_PING_INTERVAL_MS;
let reconnectDelayMs = INITIAL_RECONNECT_MS;
let connected = false;
let lastConnectedData = JSON.stringify({ ok: true });

// Counts ports that currently have at least one active listener.
function subscribedPortCount(): number {
  let count = 0;
  for (const record of ports.values()) {
    if (record.subscribed) count += 1;
  }
  return count;
}

// Safely posts a message to a tab port, pruning the port if the channel is already dead.
function postToPort(port: MessagePort, msg: WorkerMessage): boolean {
  try {
    port.postMessage(msg);
    return true;
  } catch {
    removePort(port);
    return false;
  }
}

// Fans one live event out to every currently subscribed tab port.
function broadcastEvent(event: ServerEventName, data: string): void {
  for (const [port, record] of Array.from(ports.entries())) {
    if (!record.subscribed) continue;
    postToPort(port, { type: "event", event, data });
  }
}

// Caches up to MAX_RECENT_STEPS trace steps (deduplicated by id) for tabs that open AgentSheet later.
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

// Stops the upstream EventSource and all background timers when no tab is listening.
function disconnectStream(): void {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (source) {
    source.close();
    source = null;
  }
  connected = false;
  reconnectDelayMs = INITIAL_RECONNECT_MS;
  if (pingTimer !== null) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

// Starts periodic liveness pings so crashed tabs that skipped pagehide still release the stream.
function ensurePingTimer(): void {
  if (pingTimer !== null) return;
  pingTimer = setInterval(() => {
    for (const [port, record] of Array.from(ports.entries())) {
      if (!record.subscribed) continue;
      record.missedPongs += 1;
      if (record.missedPongs > MAX_MISSED_PONGS) {
        // A busy, throttled or frozen tab is silent but not gone. It reads this when it wakes and joins again.
        postToPort(port, { type: "dropped" });
        removePort(port);
        continue;
      }
      postToPort(port, { type: "ping" });
    }
    if (subscribedPortCount() === 0) disconnectStream();
  }, pingIntervalMs);
}

// Opens the single upstream EventSource(/api/events) and wires automatic reconnect after Studio restarts.
function connectStream(): void {
  if (source || subscribedPortCount() === 0) return;
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  ensurePingTimer();

  const es = new EventSource(STREAM_URL);
  source = es;

  for (const eventName of SERVER_EVENTS) {
    es.addEventListener(eventName, (raw) => {
      if (source !== es) return;
      const data = (raw as MessageEvent<string>).data;
      if (eventName === "connected") {
        connected = true;
        lastConnectedData = data;
        reconnectDelayMs = INITIAL_RECONNECT_MS;
        broadcastEvent("connected", data);
        return;
      }
      if (eventName === "step") {
        rememberStep(data);
      }
      broadcastEvent(eventName, data);
    });
  }

  es.onerror = () => {
    if (source !== es) return;
    es.close();
    source = null;
    connected = false;
    if (subscribedPortCount() === 0) {
      disconnectStream();
      return;
    }
    const wait = reconnectDelayMs;
    reconnectDelayMs = Math.min(MAX_RECONNECT_MS, reconnectDelayMs * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectStream();
    }, wait);
  };
}

// Removes a closed or dead port and tears down the upstream EventSource if it was the last subscriber.
function removePort(port: MessagePort): void {
  ports.delete(port);
  try {
    port.close();
  } catch {
    // Already closed.
  }
  if (subscribedPortCount() === 0) disconnectStream();
}

const workerScope = self as unknown as SharedWorkerScopeLike;
workerScope.onconnect = (event: MessageEvent) => {
  const port = event.ports[0];
  if (!port) return;
  const record: PortRecord = { subscribed: false, missedPongs: 0 };
  ports.set(port, record);

  port.onmessage = (msgEvent: MessageEvent<TabMessage>) => {
    if (!ports.has(port)) return;
    const msg = msgEvent.data;
    if (!msg || typeof msg.type !== "string") return;
    record.missedPongs = 0;

    if (msg.type === "configure") {
      if (typeof msg.pingIntervalMs === "number" && Number.isFinite(msg.pingIntervalMs)) {
        const next = Math.max(MIN_PING_INTERVAL_MS, Math.min(MAX_PING_INTERVAL_MS, Math.round(msg.pingIntervalMs)));
        if (next !== pingIntervalMs) {
          pingIntervalMs = next;
          if (pingTimer !== null) {
            clearInterval(pingTimer);
            pingTimer = null;
            ensurePingTimer();
          }
        }
      }
      return;
    }
    if (msg.type === "check") {
      if (record.subscribed) {
        postToPort(port, { type: "alive", id: msg.id });
      }
      return;
    }
    if (msg.type === "subscribe") {
      const wasSubscribed = record.subscribed;
      record.subscribed = true;
      if (!wasSubscribed && connected) {
        postToPort(port, { type: "event", event: "connected", data: lastConnectedData });
        for (let i = recentSteps.length - 1; i >= 0; i -= 1) {
          postToPort(port, { type: "event", event: "step", data: recentSteps[i].data });
        }
      }
      connectStream();
      return;
    }
    if (msg.type === "unsubscribe") {
      record.subscribed = false;
      if (subscribedPortCount() === 0) disconnectStream();
      return;
    }
    if (msg.type === "clear_steps") {
      recentSteps.length = 0;
      return;
    }
    if (msg.type === "bye") {
      removePort(port);
    }
  };

  port.onmessageerror = () => removePort(port);
  port.start();
  postToPort(port, { type: "ready" });
};
