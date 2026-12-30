/**
 * File Description: Unit tests for GET /api/events multiplexing: verifies local vs hosted access boundaries (team_work stays local-only), event delivery without doubling, and clean unsubscribe + stream-count cleanup on close.
 * Inputs and outputs: synthetic HTTP requests/responses and fake TeamRunner/TestSwimRunner emitters -> SSE frame assertions and listener cleanup checks.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import test from "node:test";
import type { Film } from "../../../src/dl/schema";
import { traceBus } from "../../agentBridge/traceBus";
import type { TestSwimSnapshot } from "../../filmCheck/testSwimTypes";
import type { TestSwimRunner } from "../../filmCheck/testSwimRunner";
import { guardStudioApiRequest, resolveAllowedCorsOrigin } from "../../studioApiGuard";
import type { TeamRunner } from "../../team/teamRunner";
import type { Work } from "../../team/types";
import { activeLiveEventStreams, handleLiveEventsRoute } from "./liveEvents";

interface FakeRes extends EventEmitter {
  statusCode: number;
  headers: Record<string, string>;
  chunks: string[];
  destroyed: boolean;
  writableEnded: boolean;
  writeHead: (status: number, headers: Record<string, string>) => FakeRes;
  write: (chunk: string) => boolean;
  destroy: () => FakeRes;
}

function makeFakeRes(): FakeRes {
  const res = new EventEmitter() as FakeRes;
  res.statusCode = 0;
  res.headers = {};
  res.chunks = [];
  res.destroyed = false;
  res.writableEnded = false;
  res.writeHead = (status, headers) => {
    res.statusCode = status;
    res.headers = headers;
    return res;
  };
  res.write = (chunk) => {
    res.chunks.push(chunk);
    return true;
  };
  res.destroy = () => {
    res.destroyed = true;
    res.emit("close");
    return res;
  };
  return res;
}

function parseFrames(chunks: string[]): Array<{ event: string; data: unknown }> {
  return chunks
    .join("")
    .split("\n\n")
    .filter((block) => block.includes("event:"))
    .map((block) => {
      const event = /^event:\s*(.+)$/m.exec(block)?.[1]?.trim() ?? "";
      const rawData = /^data:\s*(.+)$/m.exec(block)?.[1]?.trim() ?? "null";
      return { event, data: JSON.parse(rawData) as unknown };
    });
}

test("GET /api/events multiplexes trace, film, team and test-swim events on local Studio and cleans up on close", () => {
  const beforeCount = activeLiveEventStreams();
  const teamListeners = new Set<(film: string, work: Work[]) => void>();
  const swimListeners = new Set<(snap: TestSwimSnapshot) => void>();
  const fakeTeam = {
    listenAll: (cb: (film: string, work: Work[]) => void) => {
      teamListeners.add(cb);
      return () => teamListeners.delete(cb);
    },
  } as unknown as TeamRunner;
  const fakeSwim = {
    subscribeAll: (cb: (snap: TestSwimSnapshot) => void) => {
      swimListeners.add(cb);
      return () => swimListeners.delete(cb);
    },
  } as unknown as TestSwimRunner;

  const req = { method: "GET", url: "/api/events", headers: { host: "127.0.0.1:3001" } } as IncomingMessage;
  const res = makeFakeRes();

  const handled = handleLiveEventsRoute(req, res as unknown as ServerResponse, "/api/events", {
    isLocal: () => true,
    team: () => fakeTeam,
    testSwim: () => fakeSwim,
  });
  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "text/event-stream");
  assert.equal(activeLiveEventStreams(), beforeCount + 1);
  assert.equal(teamListeners.size, 1);
  assert.equal(swimListeners.size, 1);

  traceBus.notifyFilmUpdated("alpha", { id: "alpha" } as unknown as Film, "rev-1");
  traceBus.notifyFilmListChanged("deleted", "beta", ["alpha"]);
  traceBus.notifyVersionsChanged("alpha", "saved", "v-1");
  for (const cb of teamListeners) cb("alpha", []);
  for (const cb of swimListeners) cb({ filmId: "alpha", format: "long", phase: "running" } as TestSwimSnapshot);

  const frames = parseFrames(res.chunks);
  assert.equal(frames.filter((f) => f.event === "connected").length, 1);
  assert.equal((frames.find((f) => f.event === "connected")!.data as { local: boolean }).local, true);
  assert.equal(frames.filter((f) => f.event === "film_updated").length, 1);
  assert.equal(frames.filter((f) => f.event === "films_changed").length, 1);
  assert.equal(frames.filter((f) => f.event === "team_work").length, 1);
  assert.equal(frames.filter((f) => f.event === "versions_changed").length, 1);
  assert.equal(frames.filter((f) => f.event === "test_swim").length, 1);

  // Closing the response releases every listener and decrements the open-stream count cleanly.
  res.emit("close");
  assert.equal(activeLiveEventStreams(), beforeCount);
  assert.equal(teamListeners.size, 0);
  assert.equal(swimListeners.size, 0);
});

test("GET /api/events omits local team_work on hosted Studio while keeping guard and CORS rules intact", () => {
  const teamListeners = new Set<(film: string, work: Work[]) => void>();
  const fakeTeam = {
    listenAll: (cb: (film: string, work: Work[]) => void) => {
      teamListeners.add(cb);
      return () => teamListeners.delete(cb);
    },
  } as unknown as TeamRunner;
  const fakeSwim = {
    subscribeAll: () => () => {},
  } as unknown as TestSwimRunner;

  const hostedReq = {
    method: "GET",
    url: "/api/events",
    headers: {
      host: "aideos-backend.onrender.com",
      "x-forwarded-host": "aideos.dev",
      origin: "https://aideos.dev",
    },
    socket: { remoteAddress: "10.0.0.1" },
  } as unknown as IncomingMessage;

  assert.equal(guardStudioApiRequest(hostedReq, "/api/events").allow, true);
  assert.equal(
    resolveAllowedCorsOrigin(hostedReq, { AIDEOS_ALLOWED_HOSTS: "aideos.dev" }),
    "https://aideos.dev",
  );
  assert.equal(
    resolveAllowedCorsOrigin(
      { ...hostedReq, headers: { ...hostedReq.headers, origin: "https://evil.example" } },
      { AIDEOS_ALLOWED_HOSTS: "aideos.dev" },
    ),
    null,
    "foreign origin must still be rejected on /api/events",
  );

  const res = makeFakeRes();
  handleLiveEventsRoute(hostedReq, res as unknown as ServerResponse, "/api/events", {
    isLocal: () => false,
    team: () => fakeTeam,
    testSwim: () => fakeSwim,
  });
  traceBus.notifyVersionsChanged("alpha", "saved", "v-hosted");
  const hostedFrames = parseFrames(res.chunks);
  const connected = hostedFrames.find((f) => f.event === "connected");
  assert.ok(connected);
  assert.equal((connected.data as { local: boolean }).local, false);
  assert.equal(teamListeners.size, 0, "hosted /api/events must never subscribe to local team_work");
  assert.equal(
    hostedFrames.filter((f) => f.event === "versions_changed").length,
    0,
    "hosted /api/events must never emit local versions_changed",
  );
  res.emit("close");
});
