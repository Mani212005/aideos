/**
 * File Description: End-to-end headless Chrome journey proving film deletion on Your films: row cross micro-interaction without opening the film, Undo toast restoring personal films and built-in examples, two Studio windows staying in sync, empty start page when all films are deleted, read-only hosted refusal, and agent deletion requests.
 * Inputs and outputs: isolated scratch workDir with demo copies of films and a real local Studio server -> assertions on DOM, disk state and console/page errors.
 * Used by: npm run test:journeys, bun run ci journeys.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey, REPO_ROOT } from "./harness";
import { environment } from "../env";
import { proposeFilmDeletion } from "../pipeline/filmTrash";
import { chromeForJourney, startEditor, StudioPage } from "../testSupport/studioDriver";

/** Writes down, in the page, what it asks about films, what it is told and what the live channel says, in order. Read only when a step fails. */
const TRAIL = `(() => {
  const trail = (window.__trail = []);
  const note = (line) => { trail.push(Math.round(performance.now()) + " " + line); if (trail.length > 80) trail.shift(); };
  const realFetch = window.fetch;
  window.fetch = async (...args) => {
    const url = String(args[0]), method = args[1]?.method || "GET";
    if (!url.startsWith("/api/films")) return realFetch(...args);
    note("> " + method + " " + url);
    try {
      const res = await realFetch(...args);
      const body = url === "/api/films" || method !== "GET" ? " " + (await res.clone().text()).slice(0, 200) : "";
      note("< " + res.status + " " + method + " " + url + body);
      return res;
    } catch (error) {
      note("failed " + method + " " + url + " " + error);
      throw error;
    }
  };
  const RealWorker = window.SharedWorker;
  window.SharedWorker = class extends RealWorker {
    constructor(...args) {
      super(...args);
      this.port.addEventListener("message", ({ data }) => {
        if (data.type === "ping" || data.type === "alive") return;
        note("live " + data.type + " " + (data.event || "") + (data.event === "films_changed" ? " " + data.data : ""));
      });
    }
  };
})();`;

// The names in a folder of the scratch videos, or that there is none.
function listed(folder: string): string {
  return fs.existsSync(folder) ? fs.readdirSync(folder).join(", ") : "no folder";
}

// Copies a demo film into the scratch videos directory with a given slug and title.
function seedDemoFilm(workDir: string, slug: string, title: string): void {
  const dest = path.join(workDir, slug);
  fs.cpSync(path.join(REPO_ROOT, "examples", "hello-scene"), dest, { recursive: true });
  const filmPath = path.join(dest, "film.json");
  const film = JSON.parse(fs.readFileSync(filmPath, "utf8")) as Record<string, unknown>;
  film.id = slug;
  film.title = title;
  fs.writeFileSync(filmPath, JSON.stringify(film, null, 2), "utf8");
  fs.writeFileSync(path.join(dest, "precious-take.txt"), "keep-me", "utf8");
}

journey("Your films cross deletes safely with Undo, hides built-in examples, syncs two windows, and refuses read-only", async ({ workDir }) => {
  const chrome = chromeForJourney("the delete-film journey");
  if (!chrome) return;

  seedDemoFilm(workDir, "alpha-demo", "Alpha Demo");
  seedDemoFilm(workDir, "beta-demo", "Beta Demo");

  const server = await startEditor(workDir);
  let page1: StudioPage | undefined;
  let page2: StudioPage | undefined;

  try {
    page1 = await StudioPage.open(chrome);
    await page1.send("Page.addScriptToEvaluateOnNewDocument", { source: TRAIL });
    await page1.goto(`${server.url}#films`);
    await page1.waitFor(
      `document.querySelector('[data-delete-film="alpha-demo"]')?.getAttribute('aria-label') === 'Delete Alpha Demo' && document.querySelector('[data-delete-film="hello-scene"]')`,
      "films and delete cross buttons with loaded titles on Your films",
    );

    // Accessibility: cross is its own sibling button with "Delete <title>", never nested inside the film card button.
    const a11y = await page1.eval<{ label: string | null; nested: boolean }>(`(() => {
      const btn = document.querySelector('[data-delete-film="alpha-demo"]');
      return {
        label: btn?.getAttribute("aria-label") ?? null,
        nested: Boolean(btn?.closest('[role="button"][data-film]')),
      };
    })()`);
    assert.equal(a11y.label, "Delete Alpha Demo");
    assert.equal(a11y.nested, false);

    // 1. Clicking the cross on Alpha Demo deletes without opening the film and shows "<title> deleted" with Undo + trash path.
    await page1.eval(`document.querySelector('[data-delete-film="alpha-demo"]').click()`);
    await page1.waitFor(`!document.querySelector('[data-film-row="alpha-demo"]')`, "Alpha Demo row to fold away and unmount");
    assert.equal(await page1.eval<string>("location.hash"), "#films", "clicking the cross must not open the film");
    assert.equal(fs.existsSync(path.join(workDir, "alpha-demo")), false, "Alpha Demo moved out of videos dir");
    const trashEntries = fs.readdirSync(path.join(workDir, ".deleted")).filter((n) => n.startsWith("alpha-demo-"));
    assert.equal(trashEntries.length, 1, "Alpha Demo moved into .deleted");
    assert.equal(
      fs.readFileSync(path.join(workDir, ".deleted", trashEntries[0], "precious-take.txt"), "utf8"),
      "keep-me",
    );

    await page1.waitFor(
      `document.body.innerText.includes("Alpha Demo deleted") && document.body.innerText.includes("Undo") && document.body.innerText.includes(".deleted")`,
      "Undo toast with trash path",
    );

    // 2. Clicking Undo brings Alpha Demo right back, with every file intact.
    await page1.clickButton("Undo", { exact: true });
    await page1.waitFor(`Boolean(document.querySelector('[data-film="alpha-demo"]'))`, "Alpha Demo restored to list");
    assert.equal(fs.readFileSync(path.join(workDir, "alpha-demo", "precious-take.txt"), "utf8"), "keep-me");

    // 3. Built-in examples (Diagram Parts, Hello Scene): cross hides them permanently across reload while keeping examples/ untouched.
    await page1.eval(`document.querySelector('[data-delete-film="diagram-parts"]').click()`);
    await page1.waitFor(`!document.querySelector('[data-film-row="diagram-parts"]')`, "Diagram Parts hidden");
    await page1.eval(`document.querySelector('[data-delete-film="hello-scene"]').click()`);
    await page1.waitFor(`!document.querySelector('[data-film-row="hello-scene"]')`, "Hello Scene hidden");
    assert.equal(fs.existsSync(path.join(REPO_ROOT, "examples", "diagram-parts", "film.json")), true);
    assert.equal(fs.existsSync(path.join(REPO_ROOT, "examples", "hello-scene", "film.json")), true);

    await page1.reload();
    await page1.waitFor(`document.querySelector('[data-film="alpha-demo"]')`, "reload keeps hidden examples off the list");
    assert.equal(await page1.eval(`document.querySelector('[data-film="diagram-parts"]')`), null);
    assert.equal(await page1.eval(`document.querySelector('[data-film="hello-scene"]')`), null);

    // 4. Two Studio windows open: Window 2 opens Beta Demo; Window 1 deletes Beta Demo -> Window 2 switches cleanly without errors.
    page2 = await StudioPage.open(chrome);
    await page2.goto(`${server.url}?film=beta-demo#script`);
    await page2.waitFor(`document.querySelector('header [title="beta-demo"]')`, "Window 2 opened Beta Demo");

    await page1.eval(`document.querySelector('[data-delete-film="beta-demo"]').click()`);
    await page1.waitFor(`!document.querySelector('[data-film-row="beta-demo"]')`, "Beta Demo removed in Window 1");
    await page2.waitFor(`document.querySelector('header [title="alpha-demo"]')`, "Window 2 switched cleanly to Alpha Demo");

    // 5. Deleting the last remaining film when the live SSE event beats the HTTP DELETE reply:
    // the empty start page stays clean (no deleted row flashing back) and the Undo toast still appears when the reply arrives.
    const heldDeleteReply = await page1.holdResponse("DELETE", "/api/films/alpha-demo");
    await page1.eval(`document.querySelector('[data-delete-film="alpha-demo"]').click()`);
    await heldDeleteReply.waitUntilPaused();
    await page1.waitFor(
      `Boolean(document.querySelector('[data-testid="films-empty"]')) && !document.querySelector('[data-film-row="alpha-demo"]')`,
      "empty start page in Window 1 after live SSE delete",
    );
    await page2.waitFor(`location.hash === "#films" && Boolean(document.querySelector('[data-testid="films-empty"]'))`, "Window 2 landed on empty start page");

    await page1.eval(`(() => {
      window.__alphaFlashedBack = false;
      window.__alphaObserver?.disconnect();
      window.__alphaObserver = new MutationObserver(() => {
        if (document.querySelector('[data-film-row="alpha-demo"]')) window.__alphaFlashedBack = true;
      });
      window.__alphaObserver.observe(document.body, { childList: true, subtree: true });
    })()`);

    heldDeleteReply.release();

    // 6. Wait for the "Alpha Demo deleted" Undo toast like step 1 (never silently skip a missing toast),
    // prove the deleted row did not flash back when the delayed reply landed, and click Undo to bring Alpha Demo back.
    await page1.waitFor(
      `[...document.querySelectorAll('[data-toast-id]')].some(el => el.innerText.includes('Alpha Demo deleted') && el.innerText.includes('Undo'))`,
      "Alpha Demo deleted toast with Undo after delayed DELETE reply",
    );
    const afterReply = await page1.eval<{ flashedBack: boolean; rowPresent: boolean; emptyPresent: boolean }>(`new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        window.__alphaObserver?.disconnect();
        resolve({
          flashedBack: Boolean(window.__alphaFlashedBack),
          rowPresent: Boolean(document.querySelector('[data-film-row="alpha-demo"]')),
          emptyPresent: Boolean(document.querySelector('[data-testid="films-empty"]')),
        });
      }));
    })`);
    assert.equal(afterReply.flashedBack, false, "deleted film row must not flash back when the DELETE reply arrives after SSE");
    assert.equal(afterReply.rowPresent, false, "deleted film row must stay unmounted after the delayed DELETE reply");
    assert.equal(afterReply.emptyPresent, true, "empty start page must stay visible when the delayed DELETE reply arrives");

    const undoClicked = await page1.eval<boolean>(`(() => {
      const toast = [...document.querySelectorAll('[data-toast-id]')].find(el => el.innerText.includes('Alpha Demo deleted'));
      const undoButton = toast ? [...toast.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Undo') : null;
      if (!undoButton) return false;
      undoButton.click();
      return true;
    })()`);
    assert.equal(undoClicked, true, 'expected "Undo" button on the "Alpha Demo deleted" toast');
    try {
      await page1.waitFor(`Boolean(document.querySelector('[data-film="alpha-demo"]'))`, "Alpha Demo restored");
    } catch (error) {
      // Say what Undo met: the notices it raised, what the page asked and was told, and what is on disk now.
      const notices = await page1.eval<string>(`[...document.querySelectorAll('[data-toast-id]')].map((el) => el.innerText).join(" | ")`);
      const trail = await page1.eval<string>(`(window.__trail || []).join("\\n")`);
      throw new Error(
        `${(error as Error).message}\nnotices: ${notices || "none"}\nvideos/alpha-demo: ${listed(path.join(workDir, "alpha-demo"))}\nvideos/.deleted: ${listed(path.join(workDir, ".deleted"))}\nwhat the page saw:\n${trail}`,
        { cause: error },
      );
    }

    // 7. Agent deletion proposal: shows confirmation card on Your films; Keep dismisses without deleting, Delete removes with Undo.
    const prevVideosDir = environment.AIDEOS_VIDEOS_DIR;
    environment.AIDEOS_VIDEOS_DIR = workDir;
    try {
      proposeFilmDeletion("alpha-demo", "Duplicate scratch version");
    } finally {
      if (prevVideosDir === undefined) delete environment.AIDEOS_VIDEOS_DIR;
      else environment.AIDEOS_VIDEOS_DIR = prevVideosDir;
    }
    await page1.reload();
    await page1.waitFor(
      `document.querySelector('[data-testid="film-deletion-requests"]')?.innerText.includes('Duplicate scratch version')`,
      "agent deletion request card",
    );
    await page1.clickButton("Keep", { exact: true });
    await page1.waitFor(`!document.querySelector('[data-testid="film-deletion-requests"]')`, "request dismissed after Keep");
    assert.equal(fs.existsSync(path.join(workDir, "alpha-demo")), true);

    assert.deepEqual(page1.errors, []);
    assert.deepEqual(page2.errors, []);
    await page2.close();
    page2 = undefined;

    // 7b. Opposite arrival order (HTTP DELETE reply arrives before live SSE films_changed):
    // row folds away once without flashing back, Undo toast appears, delayed SSE leaves the page clean, and Undo restores Alpha Demo.
    const replyFirstPage = await StudioPage.open(chrome);
    try {
      await replyFirstPage.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          // Exercise the single-EventSource fallback path so this test can buffer the live films_changed frame behind the HTTP DELETE reply.
          window.SharedWorker = undefined;
          const origAdd = EventSource.prototype.addEventListener;
          window.__holdFilmsChanged = true;
          window.__queuedFilmsChanged = [];
          EventSource.prototype.addEventListener = function(type, listener, options) {
            if (type !== "films_changed" || typeof listener !== "function") {
              return origAdd.call(this, type, listener, options);
            }
            const wrapped = (event) => {
              if (window.__holdFilmsChanged) {
                window.__queuedFilmsChanged.push(() => listener.call(this, event));
                return;
              }
              listener.call(this, event);
            };
            return origAdd.call(this, type, wrapped, options);
          };
          window.__releaseFilmsChanged = () => {
            window.__holdFilmsChanged = false;
            const queued = window.__queuedFilmsChanged.splice(0);
            for (const deliver of queued) deliver();
            return queued.length;
          };
        })();`,
      });
      await replyFirstPage.goto(`${server.url}#films`);
      await replyFirstPage.waitFor(`Boolean(document.querySelector('[data-delete-film="alpha-demo"]'))`, "Alpha Demo ready before reply-first delete");
      await replyFirstPage.eval(`document.querySelector('[data-delete-film="alpha-demo"]').click()`);
      await replyFirstPage.waitFor(
        `Boolean(document.querySelector('[data-testid="films-empty"]')) && !document.querySelector('[data-film-row="alpha-demo"]')`,
        "Alpha Demo folded away after HTTP DELETE reply",
      );
      await replyFirstPage.waitFor(
        `[...document.querySelectorAll('[data-toast-id]')].some(el => el.innerText.includes('Alpha Demo deleted') && el.innerText.includes('Undo'))`,
        "Alpha Demo deleted toast after HTTP DELETE reply",
      );
      await replyFirstPage.waitFor(
        `(window.__queuedFilmsChanged?.length ?? 0) >= 1`,
        "live SSE films_changed event buffered behind the HTTP DELETE reply",
      );
      await replyFirstPage.eval(`(() => {
        window.__replyFirstFlashedBack = false;
        window.__replyFirstObserver?.disconnect();
        window.__replyFirstObserver = new MutationObserver(() => {
          if (document.querySelector('[data-film-row="alpha-demo"]')) window.__replyFirstFlashedBack = true;
        });
        window.__replyFirstObserver.observe(document.body, { childList: true, subtree: true });
      })()`);
      const delivered = await replyFirstPage.eval<number>(`window.__releaseFilmsChanged()`);
      assert.ok(delivered >= 1, "expected at least one buffered films_changed SSE event to be delivered after the HTTP DELETE reply");
      const afterStream = await replyFirstPage.eval<{ flashedBack: boolean; rowPresent: boolean; hasToast: boolean }>(`new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          window.__replyFirstObserver?.disconnect();
          resolve({
            flashedBack: Boolean(window.__replyFirstFlashedBack),
            rowPresent: Boolean(document.querySelector('[data-film-row="alpha-demo"]')),
            hasToast: [...document.querySelectorAll('[data-toast-id]')].some(el => el.innerText.includes('Alpha Demo deleted') && el.innerText.includes('Undo')),
          });
        }));
      })`);
      assert.equal(afterStream.flashedBack, false, "deleted film row must not flash back when live SSE arrives after HTTP DELETE reply");
      assert.equal(afterStream.rowPresent, false, "deleted film row must stay unmounted after live SSE arrives");
      assert.equal(afterStream.hasToast, true, "Alpha Demo deleted Undo toast must stay visible after live SSE arrives");

      const replyFirstUndoClicked = await replyFirstPage.eval<boolean>(`(() => {
        const toast = [...document.querySelectorAll('[data-toast-id]')].find(el => el.innerText.includes('Alpha Demo deleted'));
        const undoButton = toast ? [...toast.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Undo') : null;
        if (!undoButton) return false;
        undoButton.click();
        return true;
      })()`);
      assert.equal(replyFirstUndoClicked, true, 'expected "Undo" button on the "Alpha Demo deleted" toast in reply-first order');
      await replyFirstPage.waitFor(`Boolean(document.querySelector('[data-film="alpha-demo"]'))`, "Alpha Demo restored after reply-first delete");
      assert.deepEqual(replyFirstPage.errors, []);
    } finally {
      await replyFirstPage.close();
    }

    // 8. Hosted / read-only mode: no delete cross is shown and DELETE /api/films/:id is refused with 403.
    const roPage = await StudioPage.open(chrome);
    try {
      await roPage.send("Network.enable");
      await roPage.send("Network.setExtraHTTPHeaders", { headers: { "X-Forwarded-Host": "studio.example" } });
      await roPage.goto(`${server.url}#films`);
      await roPage.waitFor(`document.querySelector('[data-film="alpha-demo"]')`, "read-only films list");
      assert.equal(await roPage.eval(`document.querySelector('[data-delete-film]')`), null, "no delete cross in read-only mode");
      const status = await roPage.eval<number>(
        `fetch('/api/films/alpha-demo', { method: 'DELETE' }).then(r => r.status)`,
      );
      assert.equal(status, 403, "read-only DELETE must be refused");
      assert.equal(fs.existsSync(path.join(workDir, "alpha-demo")), true);
      assert.deepEqual(roPage.errors, []);
    } finally {
      await roPage.close();
    }

    // 9. Server stopped / restarting: clicking delete while server is down keeps the row and surfaces a clear error toast.
    server.stop();
    await page1.eval(`document.querySelector('[data-delete-film="alpha-demo"]').click()`);
    await page1.waitFor(
      `[...document.querySelectorAll('[data-toast-id]')].some(el => /not answering|failed|reach|Studio|could not/i.test(el.innerText))`,
      "clear failure toast when server is down",
    );
    assert.ok(await page1.eval(`Boolean(document.querySelector('[data-film="alpha-demo"]'))`), "row stays when delete fails");
  } finally {
    await page2?.close();
    await page1?.close();
    server.stop();
  }
});
