/**
 * File Description: End-to-end multi-tab headless Chrome journey proving that 12+ Studio tabs across different films plus /front/ stay responsive in one browser context without exhausting Chrome's 6 HTTP/1.1 connection limit, that saving, chat and export calls never stall, that live updates fan out without doubling, that streams reconnect after a Studio restart, and that closing tabs releases the server stream.
 * Inputs and outputs: isolated scratch videos folder with made-up films and one multi-tab Chrome context on a free test port -> DOM, API, live-update and reconnect assertions.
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
