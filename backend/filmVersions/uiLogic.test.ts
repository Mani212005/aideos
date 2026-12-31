/**
 * File Description: Unit tests for Saved Versions UI logic (race-safe lookAt and cross-film guards in filmVersionsController.ts, named-version delete confirmation rule, and different-length synchronized playback in compareSync.ts).
 * Inputs and outputs: deferred async HTTP stubs and fake preview controllers -> assertions proving no stale responses, no cross-film leaks, and longer film playback continuing past a shorter audible film.
 * Used by: bun test / npm test.
 */

import assert from "node:assert/strict";
import { enqueueToast } from "../../editor/src/state/toastQueue";
import { describe, it } from "node:test";
import type { Film } from "../../src/dl/schema";
import {
  applySingleSound,
  bindCompareSync,
  type ComparePreviewLike,
} from "../../editor/src/components/versions/compareSync";
import {
  createFilmVersionsController,
  initialVersionsControllerState,
  needsDeleteConfirm,
  type VersionsControllerState,
} from "../../editor/src/state/filmVersionsController";
import type { FilmVersion, FilmVersionsListResponse, VersionPreviewPayload, VersionRestoreReceipt } from "./types";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeVersion(id: string, name: string, kind: "named" | "auto" = "named"): FilmVersion {
  return {
    id,
    name,
    kind,
    createdAt: "2026-12-30T18:00:00.000Z",
    filmRev: `rev-${id}`,
    reelRev: null,
    hasShort: false,
    durationSec: 10,
    shortDurationSec: null,
    changeSummary: "Test change",
    hasThumb: true,
    hasShortThumb: false,
    realBytes: 1024,
    logicalBytes: 1024,
    voiceLabel: null,
    musicLabel: null,
    sceneCount: 2,
  };
}

function makePreview(id: string, name: string, filmId: string): VersionPreviewPayload {
  return {
    version: makeVersion(id, name),
    film: { id: filmId, title: name, fps: 30, accent: "#a63d2f", shots: [] } as unknown as Film,
    reelFilm: null,
  };
}

function makeListResponse(versions: FilmVersion[]): FilmVersionsListResponse {
  return {
    versions,
    disk: { totalRealBytes: 1024, totalLogicalBytes: 1024, freeBytes: 1_000_000_000, storageMode: "clone" },
    suggestedName: "Saved version",
    canSave: true,
    busyReason: null,
    recoveredNotice: null,
  };
}

function makeHarness(
  initialFilmId: string,
  fetchJson: (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; data: unknown }>,
) {
  let filmId = initialFilmId;
  let state: VersionsControllerState = initialVersionsControllerState();
  const notices: Array<{ tone: string; text: string }> = [];
  let refreshedCount = 0;
  let markedOwnCount = 0;
  let bumpedCount = 0;

  const controller = createFilmVersionsController({
    getFilmId: () => filmId,
    isReadOnly: () => false,
    getState: () => state,
    setState: (patch) => {
      state = { ...state, ...patch };
    },
    settleBeforeAction: async () => true,
    markOwnFilmChange: () => {
      markedOwnCount += 1;
    },
    refreshFilmSilently: async () => {
      refreshedCount += 1;
    },
    bumpPicture: () => {
      bumpedCount += 1;
    },
    notify: (tone, text) => {
      notices.push({ tone, text });
    },
    fetchJson,
  });

  return {
    controller,
    getState: () => state,
    switchFilm: (nextId: string) => {
      filmId = nextId;
      controller.resetForFilmChange();
    },
    notices,
    getRefreshedCount: () => refreshedCount,
    getMarkedOwnCount: () => markedOwnCount,
    getBumpedCount: () => bumpedCount,
  };
}

function makeFakePreview(durationFrames: number) {
  let frame = 0;
  let playing = false;
  let muted = false;
  const frameCbs = new Set<(f: number) => void>();
  const playCbs = new Set<() => void>();
  const pauseCbs = new Set<() => void>();
  const endCbs = new Set<() => void>();

  const api: ComparePreviewLike = {
    play: () => {
      playing = true;
      for (const cb of playCbs) cb();
    },
    pause: () => {
      if (!playing) return;
      playing = false;
      for (const cb of pauseCbs) cb();
    },
    seekToFrame: (next) => {
      frame = Math.max(0, Math.min(durationFrames - 1, Math.round(next)));
    },
    getCurrentFrame: () => frame,
    getDurationFrames: () => durationFrames,
    setMuted: (m) => {
      muted = m;
    },
    onFrameUpdate: (cb) => {
      frameCbs.add(cb);
      return () => frameCbs.delete(cb);
    },
    onPlay: (cb) => {
      playCbs.add(cb);
      return () => playCbs.delete(cb);
    },
    onPause: (cb) => {
      pauseCbs.add(cb);
      return () => pauseCbs.delete(cb);
    },
    onEnded: (cb) => {
      endCbs.add(cb);
      return () => endCbs.delete(cb);
    },
  };

  return {
    api,
    isPlaying: () => playing,
    isMuted: () => muted,
    emitFrame: (f: number) => {
      frame = f;
      for (const cb of frameCbs) cb(f);
    },
    emitEnded: () => {
      frame = durationFrames - 1;
      playing = false;
      for (const cb of endCbs) cb();
    },
  };
}

describe("Saved Versions UI controller & compare sync", () => {
  it("lookAt: only the latest click wins, and stopLooking or restore cancels a late answer", async () => {
    const req1 = deferred<{ ok: boolean; status: number; data: unknown }>();
    const req2 = deferred<{ ok: boolean; status: number; data: unknown }>();
    const req3 = deferred<{ ok: boolean; status: number; data: unknown }>();
    const req4 = deferred<{ ok: boolean; status: number; data: unknown }>();

    const h = makeHarness("coffee", (url) => {
      if (url.includes("/v1/preview")) return req1.promise;
      if (url.includes("/v2/preview")) return req2.promise;
      if (url.includes("/v3/preview")) return req3.promise;
      if (url.includes("/v4/preview")) return req4.promise;
      if (url.includes("/restore")) {
        const receipt: VersionRestoreReceipt & { versions: FilmVersion[] } = {
          restoredVersion: makeVersion("v2", "Second"),
          safetyVersion: makeVersion("s1", "Before going back, 19:17", "auto"),
          film: { id: "coffee", title: "Second", fps: 30, accent: "#a63d2f", shots: [] } as unknown as Film,
          reelFilm: null,
          rev: "rev-restored",
          order: 2,
          undoVersionId: "s1",
          undoLabel: "going back to Second",
          versions: [makeVersion("s1", "Before going back, 19:17", "auto"), makeVersion("v2", "Second")],
        };
        return Promise.resolve({ ok: true, status: 200, data: receipt });
      }
      return Promise.resolve({ ok: true, status: 200, data: makeListResponse([]) });
    });

    // Two quick clicks: v2 resolves first, slower v1 resolves later -> v2 MUST stay on screen.
    const p1 = h.controller.lookAt("v1");
    const p2 = h.controller.lookAt("v2");
    req2.resolve({ ok: true, status: 200, data: makePreview("v2", "Second", "coffee") });
    await p2;
    assert.equal(h.getState().viewing?.version.id, "v2");

    req1.resolve({ ok: true, status: 200, data: makePreview("v1", "First", "coffee") });
    await p1;
    assert.equal(h.getState().viewing?.version.id, "v2", "slower first click must not overwrite newer click");

    // stopLooking cancels an in-flight lookAt
    const p3 = h.controller.lookAt("v3");
    h.controller.stopLooking();
    req3.resolve({ ok: true, status: 200, data: makePreview("v3", "Third", "coffee") });
    await p3;
    assert.equal(h.getState().viewing, null, "stopLooking must cancel a late lookAt answer");

    // restoreVersion cancels an in-flight lookAt
    const p4 = h.controller.lookAt("v4");
    const restored = await h.controller.restoreVersion("v2");
    assert.equal(restored, true);
    req4.resolve({ ok: true, status: 200, data: makePreview("v4", "Fourth", "coffee") });
    await p4;
    assert.equal(h.getState().viewing, null, "restore must cancel a late lookAt answer");
  });

  it("switching films mid-flight cancels late save, restore, rename, delete, and refresh answers from the old film", async () => {
    const saveReq = deferred<{ ok: boolean; status: number; data: unknown }>();
    const restoreReq = deferred<{ ok: boolean; status: number; data: unknown }>();
    const renameReq = deferred<{ ok: boolean; status: number; data: unknown }>();
    const deleteReq = deferred<{ ok: boolean; status: number; data: unknown }>();
    const refreshReq = deferred<{ ok: boolean; status: number; data: unknown }>();

    const h = makeHarness("film-a", (url, init) => {
      if (url.endsWith("/versions") && init?.method === "POST") return saveReq.promise;
      if (url.endsWith("/versions") && !init?.method) return refreshReq.promise;
      if (url.endsWith("/restore")) return restoreReq.promise;
      if (url.endsWith("/rename")) return renameReq.promise;
      if (init?.method === "DELETE") return deleteReq.promise;
      return Promise.resolve({ ok: true, status: 200, data: makeListResponse([]) });
    });

    const pSave = h.controller.saveVersion("Old film cut");
    const pRestore = h.controller.restoreVersion("v1");
    const pRename = h.controller.renameVersion("v1", "Renamed");
    const pDelete = h.controller.deleteVersion("v1");
    const pRefresh = h.controller.refresh();

    // User switches to film-b while all five requests for film-a are still in flight!
    h.switchFilm("film-b");

    const staleList = makeListResponse([makeVersion("v-old", "From Film A")]);
    saveReq.resolve({ ok: true, status: 201, data: { ...staleList, version: makeVersion("v-old", "From Film A") } });
    restoreReq.resolve({
      ok: true,
      status: 200,
      data: {
        restoredVersion: makeVersion("v1", "From Film A"),
        safetyVersion: makeVersion("s-old", "Before going back, 19:00", "auto"),
        film: { id: "film-a", title: "Film A", fps: 30, accent: "#a63d2f", shots: [] },
        reelFilm: null,
        rev: "rev-a",
        order: 1,
        undoVersionId: "s-old",
        undoLabel: "going back to From Film A",
        versions: staleList.versions,
        disk: staleList.disk,
      },
    });
    renameReq.resolve({ ok: true, status: 200, data: { ...staleList, version: makeVersion("v1", "Renamed") } });
    deleteReq.resolve({ ok: true, status: 200, data: staleList });
    refreshReq.resolve({ ok: true, status: 200, data: staleList });

    await Promise.all([pSave, pRestore, pRename, pDelete, pRefresh]);

    assert.deepEqual(h.getState().versions, [], "film-a versions must never write into film-b");
    assert.equal(h.getState().lastUndo, null, "film-a undo handle must never leak into film-b");
    assert.equal(h.getState().viewing, null);
    assert.equal(h.getState().error, null);
    assert.equal(h.notices.length, 0, "film-a notices must never appear after switching to film-b");
    assert.equal(h.getRefreshedCount(), 0, "film-a restore must never refresh film-b");
  });

  it("compareSync: shorter audible film finishing does NOT stop the longer film, and enforces one sound at a time", () => {
    // Case A: Old is shorter (300 frames = 10s) and has sound on; Today is longer (480 frames = 16s).
    const oldP = makeFakePreview(300);
    const nowP = makeFakePreview(480);
    let reportedFrame = 0;
    let reportedPlaying = false;

    const boundA = bindCompareSync(
      oldP.api,
      nowP.api,
      { oldFallbackFrames: 300, nowFallbackFrames: 480, soundSource: "old", mutedAll: false },
      {
        onFrame: (f) => {
          reportedFrame = f;
        },
        onPlaying: (p) => {
          reportedPlaying = p;
        },
      },
    );

    boundA.startBoth(0);
    assert.equal(oldP.isPlaying(), true);
    assert.equal(nowP.isPlaying(), true);
    assert.equal(oldP.isMuted(), false, "old sound is on");
    assert.equal(nowP.isMuted(), true, "today sound is muted while old sound is on");

    // Advance in step to frame 299, then shorter old film reaches its end
    oldP.emitFrame(299);
    assert.equal(reportedFrame, 299);
    oldP.emitEnded();

    assert.equal(oldP.isPlaying(), false, "shorter old film stops at its end");
    assert.equal(nowP.isPlaying(), true, "longer Today film MUST keep playing after shorter audible Old ends");
    assert.equal(reportedPlaying, true, "shared play button stays in playing state while longer film continues");

    // Longer Today film advances past Old's length to frame 420 and then finishes at 479
    nowP.emitFrame(420);
    assert.equal(reportedFrame, 420, "shared clock follows the longer film once the shorter one ends");
    nowP.emitEnded();
    assert.equal(nowP.isPlaying(), false);
    assert.equal(reportedPlaying, false, "shared playback stops once the longer film reaches its end");

    // Seeking past Old's duration clamps Old to 299 and moves Today to 400
    boundA.seekBoth(400);
    assert.equal(oldP.api.getCurrentFrame(), 299);
    assert.equal(nowP.api.getCurrentFrame(), 400);
    assert.equal(reportedFrame, 400);

    // Single sound switching
    applySingleSound(oldP.api, nowP.api, "now", false);
    assert.equal(oldP.isMuted(), true);
    assert.equal(nowP.isMuted(), false);
    applySingleSound(oldP.api, nowP.api, "now", true);
    assert.equal(oldP.isMuted(), true);
    assert.equal(nowP.isMuted(), true);

    boundA.dispose();
  });

  it("named versions require confirmation before deleting via the bin icon while automatic versions do not", () => {
    assert.equal(needsDeleteConfirm(makeVersion("v1", "Before bright look", "named")), true);
    assert.equal(needsDeleteConfirm(makeVersion("v2", "Before going back, 19:17", "auto")), false);
  });
});


it("keeps a visible error when a save succeeds and replaces only passing notes", () => {
  const error = { id: 1, tone: "danger", text: "Disk full" };
  const saved = { id: 2, tone: "success", text: "Saved" };
  const notices = enqueueToast([error], saved);
  assert.deepEqual(notices, [error, saved]);
  const newer = { ...saved, id: 3 };
  assert.deepEqual(enqueueToast(notices, newer), [error, newer]);
});
