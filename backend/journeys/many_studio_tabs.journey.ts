/**
 * File Description: End-to-end multi-tab headless Chrome journeys proving that 12+ Studio tabs across different films plus /front/ stay responsive in one browser context without exhausting Chrome's 6 HTTP/1.1 connection limit, that saving, chat and export calls never stall, that live updates fan out without doubling, that streams survive Studio restarts, frozen background tabs, cancelled leaves, back/forward cache restores and late team work replies, and that closing tabs releases the server stream.
 * Inputs and outputs: isolated scratch videos folder with made-up films and one multi-tab Chrome context on a free test port -> DOM, API, live-update, lifecycle and reconnect assertions.
 * Used by: npm run test:journeys, bun run ci journeys.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey, REPO_ROOT } from "./harness";
import { chromeForJourney, startEditor, type DevServer, type StudioPage } from "../testSupport/studioDriver";

const STUDIO_TAB_COUNT = 12;
const TAB_LOAD_TIMEOUT_MS = 12_000;

// Seeds a made-up demo film into the scratch videos folder.
function seedFilm(workDir: string, slug: string, title: string): void {
  const dest = path.join(workDir, slug);
  fs.cpSync(path.join(REPO_ROOT, "examples", "hello-scene"), dest, { recursive: true });
  const filmPath = path.join(dest, "film.json");
  const film = JSON.parse(fs.readFileSync(filmPath, "utf8")) as Record<string, unknown>;
  film.id = slug;
  film.title = title;
  fs.writeFileSync(filmPath, JSON.stringify(film, null, 2), "utf8");
}

// Seeds a completed undoable team wish (with its before-snapshot) so POST /work/:id/undo emits a real team_work event.
function seedUndoableWork(workDir: string, slug: string): void {
  const dir = path.join(workDir, slug);
  const filmJson = fs.readFileSync(path.join(dir, "film.json"), "utf8");
  const snap = JSON.stringify({ text: filmJson, handEdited: false }, null, 2);
  fs.mkdirSync(path.join(dir, "team", "w-late", "without"), { recursive: true });
  fs.mkdirSync(path.join(dir, "team", "w-late", "left"), { recursive: true });
  fs.writeFileSync(path.join(dir, "team", "w-late", "without", "before.json"), snap, "utf8");
  fs.writeFileSync(path.join(dir, "team", "w-late", "left", "before.json"), snap, "utf8");
  const work = [
    {
      id: "w-late",
      job: "orchestrator",
      seat: { agent: "claude" },
      state: "done",
      what: "Polish the opening",
      result: "Opening polished",
      startedAt: "2026-12-30T10:00:00.000Z",
      endedAt: "2026-12-30T10:00:05.000Z",
      change: { title: "Opening polished", fromSec: 0, toSec: 2 },
    },
    {
      id: "w-job",
      by: "w-late",
      job: "pictures",
      seat: { agent: "claude" },
      state: "done",
      what: "Draw opening",
      result: "Drew opening",
      startedAt: "2026-12-30T10:00:01.000Z",
      endedAt: "2026-12-30T10:00:04.000Z",
      change: { title: "Drew opening", fromSec: 0, toSec: 2 },
    },
  ];
  fs.writeFileSync(path.join(dir, "work.json"), JSON.stringify(work, null, 2), "utf8");
}

// Updates one film title through the Studio HTTP API (with same-origin guard header) to emit a real film_updated event.
async function saveFilmTitle(serverUrl: string, slug: string, title: string): Promise<void> {
  const origin = new URL(serverUrl).origin;
  const loaded = (await (await fetch(`${serverUrl}api/films/${slug}`)).json()) as {
    film: Record<string, unknown>;
    rev: string;
  };
  const res = await fetch(`${serverUrl}api/films/${slug}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ film: { ...loaded.film, title }, baseRev: loaded.rev }),
  });
  assert.equal(res.status, 200, `saving ${slug} title "${title}" must succeed`);
}

journey("12 Studio tabs plus /front/ open and work in one Chrome context without stalling HTTP/1.1 connections", async ({ workDir }) => {
  const chrome = chromeForJourney("the many-studio-tabs journey");
  if (!chrome) return;

  const slugs = Array.from({ length: STUDIO_TAB_COUNT }, (_, i) => `film-${i + 1}`);
  for (let i = 0; i < slugs.length; i++) {
    seedFilm(workDir, slugs[i], `Film ${i + 1}`);
  }

  let server: DevServer = await startEditor(workDir);
  assert.notEqual(server.port, 3001, "test Studio must run on its own free port, never 3001");

  const tabs: StudioPage[] = [];
  let frontTab: StudioPage | undefined;

  try {
    const { StudioPage: PageClass } = await import("../testSupport/studioDriver");
    const rootTab = await PageClass.open(chrome);
    tabs.push(rootTab);

    // 1. Open 12 Studio film tabs inside the exact same Chrome browser context (sharing its 6-connection HTTP/1.1 pool).
    for (let i = 0; i < STUDIO_TAB_COUNT; i++) {
      const tab = i === 0 ? rootTab : await rootTab.openTab();
      if (i > 0) tabs.push(tab);
      const slug = slugs[i];
      await tab.goto(`${server.url}?film=${slug}#script`, 200);
      await tab.waitFor(
        `document.querySelector('header [title="${slug}"]')`,
        `Studio tab ${i + 1}/${STUDIO_TAB_COUNT} (${slug}) to open`,
        TAB_LOAD_TIMEOUT_MS,
      );
    }

    // 2. Open /front/ in a 13th tab in the same browser context: it must load immediately while all 12 Studio tabs stay open.
    frontTab = await rootTab.openTab();
    await frontTab.goto(`${server.url}front/`, 200);
    await frontTab.waitFor(
      `document.readyState === "complete" && (document.body?.innerText ?? "").trim().length > 40`,
      "/front/ tab to load while 12 Studio tabs are open",
      TAB_LOAD_TIMEOUT_MS,
    );

    // 3. Verify all 12 Studio tabs share exactly ONE upstream /api/events stream and saving, chat and export succeed promptly.
    const lastTab = tabs[STUDIO_TAB_COUNT - 1];
    const apiChecks = await lastTab.eval<{ saveStatus: number; chatStatus: number; exportStatus: number; healthStatus: number; liveStreams: number }>(`(async () => {
      const getRes = await fetch("/api/films/film-12");
      const loaded = await getRes.json();
      const saveRes = await fetch("/api/films/film-12", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ film: { ...loaded.film, title: "Film 12 Edited" }, baseRev: loaded.rev }),
      });
      const chatRes = await fetch("/api/chat/film-12");
      const exportRes = await fetch("/api/export/current");
      const healthRes = await fetch("/api/health");
      const health = await healthRes.json();
      return {
        saveStatus: saveRes.status,
        chatStatus: chatRes.status,
        exportStatus: exportRes.status,
        healthStatus: healthRes.status,
        liveStreams: health.liveStreams,
      };
    })()`);
    assert.equal(apiChecks.saveStatus, 200, "saving from tab 12 must succeed without waiting on a stuck connection");
    assert.equal(apiChecks.chatStatus, 200, "chat request from tab 12 must succeed without stalling");
    assert.equal(apiChecks.exportStatus, 200, "export status request from tab 12 must succeed without stalling");
    assert.equal(apiChecks.healthStatus, 200, "health request from tab 12 must succeed without stalling");
    assert.equal(apiChecks.liveStreams, 1, "all 12 Studio tabs must share exactly 1 upstream /api/events stream");

    // 4. Verify live event fan-out reaches open tabs without doubling: edit film-1 via API from tab 12 and check tab 1 reloads it.
    await lastTab.eval(`(async () => {
      const loaded = await (await fetch("/api/films/film-1")).json();
      const res = await fetch("/api/films/film-1", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ film: { ...loaded.film, title: "Film 1 Live Synced" }, baseRev: loaded.rev }),
      });
      if (!res.ok) throw new Error("save failed: " + res.status);
    })()`);
    await tabs[0].waitFor(
      `document.querySelector('header')?.innerText.includes("Film 1 Live Synced")`,
      "tab 1 to receive live film_updated from shared stream",
      TAB_LOAD_TIMEOUT_MS,
    );

    // 4b. Verify per-film routes use the tab's explicit filmId instead of the global active film:
    // set global active film to film-12, then run POST /api/caption-placement/check from tab 1 (film-1)
    // and confirm it answers 200 (never 409) and GET /api/export/current?filmId=film-1 returns 200.
    await lastTab.eval(`fetch("/api/active-film", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "film-12" }) })`);
    const tab1PerFilm = await tabs[0].eval<{ captionStatus: number; exportStatus: number }>(`(async () => {
      const loaded = await (await fetch("/api/films/film-1")).json();
      const capRes = await fetch("/api/caption-placement/check?filmId=film-1", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          film: loaded.film,
          previewFilm: loaded.film,
          format: "long",
          shotId: loaded.film.shots[0].id,
          frame: 0,
        }),
      });
      const expRes = await fetch("/api/export/current?filmId=film-1");
      return { captionStatus: capRes.status, exportStatus: expRes.status };
    })()`);
    assert.equal(tab1PerFilm.captionStatus, 200, "tab 1 caption placement check must succeed for film-1 even when film-12 is the active film");
    assert.equal(tab1PerFilm.exportStatus, 200, "tab 1 scoped export current check must succeed");

    // 5. Verify SharedWorker reconnects after a real Studio server restart on the same port and delivers live updates again.
    const port = server.port;
    server.stop();
    await new Promise((r) => setTimeout(r, 400));
    server = await startEditor(workDir, undefined, port);

    // Wait until the SharedWorker has re-established its single /api/events stream on the restarted server.
    const healthAfterRestart = async (): Promise<number> => {
      const res = await fetch(`${server.url}api/health`);
      const body = (await res.json()) as { liveStreams?: number };
      return body.liveStreams ?? -1;
    };
    const reconnectDeadline = Date.now() + 20_000;
    while (Date.now() < reconnectDeadline && (await healthAfterRestart()) !== 1) {
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(await healthAfterRestart(), 1, "SharedWorker must reconnect with exactly 1 /api/events stream after Studio restarts");

    await lastTab.eval(`(async () => {
      const loaded = await (await fetch("/api/films/film-2")).json();
      const res = await fetch("/api/films/film-2", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ film: { ...loaded.film, title: "Film 2 After Restart" }, baseRev: loaded.rev }),
      });
      if (!res.ok) throw new Error("post-restart save failed: " + res.status);
    })()`);
    await tabs[1].waitFor(
      `document.querySelector('header')?.innerText.includes("Film 2 After Restart")`,
      "tab 2 to sync after Studio server restart",
      TAB_LOAD_TIMEOUT_MS,
    );

    // Verify all 12 Studio tabs stay healthy with zero uncaught errors.
    for (let i = 0; i < tabs.length; i++) {
      assert.deepEqual(tabs[i].errors, [], `Studio tab ${i + 1} had browser errors`);
    }
    assert.deepEqual(frontTab.errors, [], "/front/ tab had browser errors");

    // 6. Close tabs 2..12 and navigate tab 1 away from Studio to /front/: with 0 Studio tabs open, the SharedWorker must close the upstream /api/events stream.
    for (let i = tabs.length - 1; i >= 1; i--) {
      await tabs[i].close();
      tabs.pop();
    }
    await tabs[0].goto(`${server.url}front/`, 200);
    const closeDeadline = Date.now() + 10_000;
    while (Date.now() < closeDeadline && (await healthAfterRestart()) !== 0) {
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(await healthAfterRestart(), 0, "closing all Studio tabs must close the shared /api/events stream on the server");
  } finally {
    await frontTab?.close();
    for (let i = tabs.length - 1; i >= 0; i--) {
      await tabs[i].close();
    }
    server.stop();
  }
});

journey("live stream survives frozen tab, cancelled leave, back/forward cache, and late team work reply", async ({ workDir }) => {
  const chrome = chromeForJourney("the live-stream lifecycle journey");
  if (!chrome) return;

  seedFilm(workDir, "film-1", "Film 1");
  seedFilm(workDir, "film-2", "Film 2");
  seedFilm(workDir, "film-3", "Film 3");
  seedUndoableWork(workDir, "film-3");

  const server = await startEditor(workDir);
  assert.notEqual(server.port, 3001, "test Studio must run on its own free port, never 3001");

  const { StudioPage: PageClass } = await import("../testSupport/studioDriver");
  const tab1 = await PageClass.open(chrome);
  const tab2 = await tab1.openTab();
  const tab3 = await tab1.openTab();

  try {
    const pingMs = 120;
    const liveStreamCount = async (): Promise<number> => {
      const res = await fetch(`${server.url}api/health`);
      const body = (await res.json()) as { liveStreams?: number };
      return body.liveStreams ?? -1;
    };

    // Open tab 1 and tab 2 with a shortened SharedWorker ping interval so pruning happens in < 0.5s.
    await tab1.goto(`${server.url}?film=film-1&livePingMs=${pingMs}#script`, 200);
    await tab1.waitFor(`document.querySelector('header [title="film-1"]')`, "tab 1 to open", TAB_LOAD_TIMEOUT_MS);
    await tab2.goto(`${server.url}?film=film-2&livePingMs=${pingMs}#script`, 200);
    await tab2.waitFor(`document.querySelector('header [title="film-2"]')`, "tab 2 to open", TAB_LOAD_TIMEOUT_MS);
    // The server learns that a stream closed a moment after the browser closes it, so the count may read 2 for an instant.
    // It must come to 1 quickly and then stay there, so a second stream that lives on still fails.
    const assertOneStream = async (why: string): Promise<void> => {
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && (await liveStreamCount()) !== 1) await new Promise((r) => setTimeout(r, 100));
      for (let sample = 0; sample < 10; sample += 1) {
        assert.equal(await liveStreamCount(), 1, why);
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    await assertOneStream("tab 1 and tab 2 must share 1 live stream");

    // A tab too busy to answer the pings is dropped by the worker and must join again, not stay silent for good.
    await tab1.eval(`(() => { const end = Date.now() + ${pingMs * 10}; while (Date.now() < end); })()`);
    await saveFilmTitle(server.url, "film-1", "Film 1 After Busy");
    await tab1.waitFor(
      `document.querySelector('header')?.innerText.includes("Film 1 After Busy")`,
      "tab 1 to rejoin after being too busy to answer",
      TAB_LOAD_TIMEOUT_MS,
    );

    // 1. Frozen tab: freeze hidden tab 1 longer than 3 ping intervals so the worker prunes its port,
    // mutate film-1 while frozen, unfreeze via CDP, and verify tab 1 both catches up and stays live.
    await tab2.send("Page.bringToFront");
    await tab1.waitFor(`document.visibilityState === "hidden"`, "tab 1 to become hidden behind tab 2", 5_000);
    await tab1.send("Page.setWebLifecycleState", { state: "frozen" });
    await new Promise((r) => setTimeout(r, pingMs * 6));
    await saveFilmTitle(server.url, "film-1", "Film 1 Missed While Frozen");
    await tab1.send("Page.setWebLifecycleState", { state: "active" });
    await tab1.waitFor(
      `document.querySelector('header')?.innerText.includes("Film 1 Missed While Frozen")`,
      "tab 1 to recover its dead port after unfreezing and re-read film-1",
      TAB_LOAD_TIMEOUT_MS,
    );
    await saveFilmTitle(server.url, "film-1", "Film 1 Live After Unfreeze");
    await tab1.waitFor(
      `document.querySelector('header')?.innerText.includes("Film 1 Live After Unfreeze")`,
      "tab 1 to receive subsequent live updates after unfreezing",
      TAB_LOAD_TIMEOUT_MS,
    );
    await assertOneStream("frozen-tab recovery must still share 1 upstream stream");

    // 2. Cancelled leave: firing beforeunload must not close the SharedWorker port.
    await tab1.send("Page.bringToFront");
    await tab1.eval(`window.dispatchEvent(new Event("beforeunload", { cancelable: true }))`);
    await saveFilmTitle(server.url, "film-1", "Film 1 After Cancelled Leave");
    await tab1.waitFor(
      `document.querySelector('header')?.innerText.includes("Film 1 After Cancelled Leave")`,
      "tab 1 to stay live after a cancelled beforeunload",
      TAB_LOAD_TIMEOUT_MS,
    );

    // 3. Back/forward cache: leave tab 2 to /front/, change film-2 while away, navigate back,
    // and verify recovery (and explicitly cover persisted pagehide -> pageshow if the runner skipped bfcache).
    await tab2.send("Page.bringToFront");
    await tab2.eval(`(() => {
      window.__persistedPageShows = [];
      window.addEventListener("pageshow", (event) => {
        if (event.persisted) window.__persistedPageShows.push(true);
      });
    })()`);
    await tab2.goto(`${server.url}front/`, 300);
    await tab2.waitFor(`location.pathname === "/front/" && document.readyState === "complete"`, "tab 2 on /front/", TAB_LOAD_TIMEOUT_MS);
    await saveFilmTitle(server.url, "film-2", "Film 2 Changed While Away");
    await tab2.eval(`window.history.back()`);
    await tab2.waitFor(
      `document.querySelector('header')?.innerText.includes("Film 2 Changed While Away")`,
      "tab 2 to restore and refresh film-2 after history.back()",
      TAB_LOAD_TIMEOUT_MS,
    );
    await saveFilmTitle(server.url, "film-2", "Film 2 Live After Back");
    await tab2.waitFor(
      `document.querySelector('header')?.innerText.includes("Film 2 Live After Back")`,
      "tab 2 to receive live updates after history.back()",
      TAB_LOAD_TIMEOUT_MS,
    );
    const hitRealBfcache = await tab2.eval<boolean>(`Array.isArray(window.__persistedPageShows) && window.__persistedPageShows.length > 0`);
    if (!hitRealBfcache) {
      await tab2.eval(`window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }))`);
      await new Promise((r) => setTimeout(r, 150));
      await saveFilmTitle(server.url, "film-2", "Film 2 Changed In Persisted Cache");
      await tab2.eval(`window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))`);
      await tab2.waitFor(
        `document.querySelector('header')?.innerText.includes("Film 2 Changed In Persisted Cache")`,
        "tab 2 to reconnect on pageshow persisted",
        TAB_LOAD_TIMEOUT_MS,
      );
      await saveFilmTitle(server.url, "film-2", "Film 2 Live After Persisted Show");
      await tab2.waitFor(
        `document.querySelector('header')?.innerText.includes("Film 2 Live After Persisted Show")`,
        "tab 2 to receive live updates after pageshow persisted",
        TAB_LOAD_TIMEOUT_MS,
      );
    }
    assert.equal(await liveStreamCount(), 1, "bfcache restore must keep sharing 1 upstream stream");

    // 4. Late readWork answer: delay initial GET /api/films/film-3/work, emit a newer live team_work
    // event via POST /work/w-late/undo, then release the stale GET reply and prove the live state wins.
    await tab3.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        const origFetch = window.fetch.bind(window);
        window.__heldWorkResolvers = [];
        window.fetch = function(input, init) {
          const url = typeof input === "string" ? input : (input instanceof URL ? input.href : input.url);
          const method = (init?.method || (typeof input !== "string" && !(input instanceof URL) ? input.method : "GET") || "GET").toUpperCase();
          if (method === "GET" && url.includes("/api/films/film-3/work") && !url.includes("/events")) {
            return origFetch(input, init).then((res) => new Promise((resolve) => {
              window.__heldWorkResolvers.push(() => resolve(res));
            }));
          }
          return origFetch(input, init);
        };
      })();`,
    });
    await tab3.goto(`${server.url}?film=film-3&livePingMs=${pingMs}#film`, 200);
    await tab3.waitFor(`(window.__heldWorkResolvers?.length ?? 0) >= 1`, "initial readWork GET /work to be in flight", TAB_LOAD_TIMEOUT_MS);
    const undoRes = await fetch(`${server.url}api/films/film-3/work/w-late/undo`, {
      method: "POST",
      headers: { Origin: new URL(server.url).origin },
    });
    assert.equal(undoRes.status, 200, "undoing seeded work must succeed and emit live team_work");
    await tab3.waitFor(
      `document.querySelector('[data-testid="team-card"]')?.innerText.includes("Taken back")`,
      "live team_work event to mark team card Taken back",
      TAB_LOAD_TIMEOUT_MS,
    );
    await tab3.eval(`window.__heldWorkResolvers.splice(0).forEach((resolve) => resolve())`);
    await new Promise((r) => setTimeout(r, 400));
    const cardTextAfterLateReply = await tab3.eval<string>(
      `document.querySelector('[data-testid="team-card"]')?.innerText ?? ""`,
    );
    assert.ok(
      cardTextAfterLateReply.includes("Taken back"),
      `stale GET /work reply must not overwrite newer live team_work state; saw: ${cardTextAfterLateReply}`,
    );
    assert.equal(
      await tab3.eval<boolean>(`Boolean(document.querySelector('[aria-label="Undo everything the team did"]'))`),
      false,
      "stale GET /work reply must not bring back the Undo button",
    );

    assert.deepEqual(tab1.errors, [], "tab 1 had browser errors");
    assert.deepEqual(tab2.errors, [], "tab 2 had browser errors");
    assert.deepEqual(tab3.errors, [], "tab 3 had browser errors");
  } finally {
    await tab3.close();
    await tab2.close();
    await tab1.close();
    server.stop();
  }
});
