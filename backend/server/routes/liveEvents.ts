/**
 * File Description: Single multiplexed Server-Sent Events endpoint (GET /api/events) carrying film updates, film list changes, agent trace steps, Test Swim snapshots, and (on local Studio only) team work and saved version updates over one HTTP connection per browser.
 * Inputs and outputs: GET /api/events HTTP request and local-Studio predicate -> SSE stream of connected, step, film_updated, films_changed, test_swim and (local only) team_work and versions_changed events, cleaning up every subscription on close.
 * Used by: backend/server/studioServer.ts, backend/server/routes/liveEvents.test.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { liveActivity } from "../../agentBridge/liveActivity";
import { traceBus } from "../../agentBridge/traceBus";
import { testSwimRunner, type TestSwimRunner } from "../../filmCheck/testSwimRunner";
import { teamRunner } from "../../team/studioTeam";
import type { TeamRunner } from "../../team/teamRunner";

const HEARTBEAT_MS = 15_000;

let openStreams = 0;

/** Number of currently open GET /api/events SSE streams on this server process. */
export function activeLiveEventStreams(): number {
  return openStreams;
}

/** Optional overrides used by unit tests; production passes only `isLocal`. */
export interface LiveEventsDeps {
  isLocal: (req: IncomingMessage) => boolean;
  team?: () => TeamRunner;
  testSwim?: () => TestSwimRunner;
}

/** Handles GET /api/events by multiplexing all live Studio event streams over one SSE connection. */
export function handleLiveEventsRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  deps: LiveEventsDeps,
): boolean {
  if (url !== "/api/events" || req.method !== "GET") return false;

  const local = deps.isLocal(req);
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  });

  openStreams += 1;
  let closed = false;

  const writeEvent = (eventName: string, payload: unknown): void => {
    if (closed || res.destroyed || res.writableEnded) return;
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {
      res.destroy();
    }
  };

  const writeRaw = (chunk: string): void => {
    if (closed || res.destroyed || res.writableEnded) return;
    try {
      res.write(chunk);
    } catch {
      res.destroy();
    }
  };

  writeEvent("connected", { ok: true, timestamp: new Date().toISOString(), local });

  for (const step of traceBus.getRecentSteps()) {
    writeEvent("step", step);
  }

  const unsubs: Array<() => void> = [
    traceBus.subscribe((step) => writeEvent("step", step)),
    traceBus.onFilmUpdate((update) => writeEvent("film_updated", update)),
    traceBus.onFilmListChange((change) => writeEvent("films_changed", change)),
    (deps.testSwim ?? testSwimRunner)().subscribeAll((snapshot) => writeEvent("test_swim", snapshot)),
  ];

  // Team work and saved versions belong strictly to the owner's local Studio (matches their 403 boundary on hosted Studio).
  if (local) {
    unsubs.push((deps.team ?? teamRunner)().listenAll((filmId, work) => writeEvent("team_work", { filmId, work })));
    unsubs.push(liveActivity.subscribeAll((activity) => writeEvent("live_activity", activity)));
    unsubs.push(traceBus.onVersionsChange((change) => writeEvent("versions_changed", change)));
    unsubs.push(traceBus.onStoryboardChange((change) => writeEvent("storyboard_updated", change)));
  }

  const heartbeat = setInterval(() => writeRaw(": heartbeat\n\n"), HEARTBEAT_MS);

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    openStreams = Math.max(0, openStreams - 1);
    clearInterval(heartbeat);
    for (const unsub of unsubs.splice(0)) unsub();
  };

  res.once("close", cleanup);
  res.once("error", cleanup);
  return true;
}
