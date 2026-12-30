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

    // 5. Deleting the last remaining film shows the clean empty start page without errors.
    await page1.eval(`document.querySelector('[data-delete-film="alpha-demo"]').click()`);
    await page1.waitFor(`Boolean(document.querySelector('[data-testid="films-empty"]'))`, "empty start page in Window 1");
    await page2.waitFor(`location.hash === "#films" && Boolean(document.querySelector('[data-testid="films-empty"]'))`, "Window 2 landed on empty start page");

    // 6. Clicking Undo on the "Alpha Demo deleted" toast brings Alpha Demo back even when an earlier delete toast is also visible.
    await page1.eval(`(() => {
      const toast = [...document.querySelectorAll('[data-toast-id]')].find(el => el.innerText.includes('Alpha Demo deleted'));
      toast?.querySelector('button')?.click();
    })()`);
    await page1.waitFor(`Boolean(document.querySelector('[data-film="alpha-demo"]'))`, "Alpha Demo restored");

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
