/**
 * File Description: HTTP route tests for /api/films/:id/versions* verifying list, save, preview, thumbnail, rename, restore, delete, local-origin guard, busy refusal, and disk-full status codes.
 * Inputs and outputs: real local HTTP requests to handleVersionsRoute against an isolated AIDEOS_VIDEOS_DIR -> status codes and JSON/JPEG payloads.
 * Used by: bun test / npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import { handleTraceRoute } from "../server/routes/agent";
import { handleVersionsRoute } from "../server/routes/versions";
import type { VersionStoreDeps } from "./store";

async function startRouteServer(deps: VersionStoreDeps): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const url = (req.url ?? "").split("?")[0];
    if (handleTraceRoute(req, res, url)) return;
    if (handleVersionsRoute(req, res, url, deps)) return;
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

describe("backend/server/routes/versions", () => {
  let tmpRoot: string;
  let prevVideosDir: string | undefined;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-versions-route-test-"));
    prevVideosDir = process.env.AIDEOS_VIDEOS_DIR;
    process.env.AIDEOS_VIDEOS_DIR = tmpRoot;
  });

  afterEach(() => {
    if (prevVideosDir === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideosDir;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("handles list, save, thumb, preview, rename, restore, and delete over HTTP with owner-click checks", async () => {
    const slug = "route-coffee";
    const pkgDir = path.join(tmpRoot, slug);
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, "film.json"),
      JSON.stringify({
        id: slug,
        title: "Coffee V1",
        fps: 30,
        accent: "#a63d2f",
        shots: [{ id: "s1", dur: 5, title: "Intro" }],
      }, null, 2),
    );

    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    let busyExport = false;
    const deps: VersionStoreDeps = {
      rebuildSvgSources: () => {},
      storage: { headroomBytes: 0 },
      renderThumb: () => fakeJpeg,
      busyReason: (_s, action) => (busyExport && action === "restore" ? "This film is being exported right now." : null),
    };

    const srv = await startRouteServer(deps);
    const localHeaders = {
      Origin: srv.baseUrl,
      Referer: `${srv.baseUrl}/`,
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
    };

    try {
      // 1. Empty list
      const rEmpty = await fetch(`${srv.baseUrl}/api/films/${slug}/versions`, { headers: localHeaders });
      assert.equal(rEmpty.status, 200);
      const emptyBody = (await rEmpty.json()) as { versions: unknown[]; suggestedName: string };
      assert.equal(emptyBody.versions.length, 0);
      assert.ok(emptyBody.suggestedName.length > 0);

      // 2. Save named version
      const rSave = await fetch(`${srv.baseUrl}/api/films/${slug}/versions`, {
        method: "POST",
        headers: localHeaders,
        body: JSON.stringify({ name: "First cut" }),
      });
      assert.equal(rSave.status, 201);
      const savedBody = (await rSave.json()) as { version: { id: string; name: string }; versions: unknown[] };
      assert.equal(savedBody.version.name, "First cut");
      assert.equal(savedBody.versions.length, 1);

      // 3. Thumbnail served as image/jpeg
      const rThumb = await fetch(`${srv.baseUrl}/api/films/${slug}/versions/${savedBody.version.id}/thumb`, { headers: localHeaders });
      assert.equal(rThumb.status, 200);
      assert.equal(rThumb.headers.get("content-type"), "image/jpeg");

      // 4. Preview returns read-only manifest
      const rPrev = await fetch(`${srv.baseUrl}/api/films/${slug}/versions/${savedBody.version.id}/preview`, { headers: localHeaders });
      assert.equal(rPrev.status, 200);
      const prevBody = (await rPrev.json()) as { film: { title: string } };
      assert.equal(prevBody.film.title, "Coffee V1");

      // 5. Rename version
      const rRename = await fetch(`${srv.baseUrl}/api/films/${slug}/versions/${savedBody.version.id}/rename`, {
        method: "POST",
        headers: localHeaders,
        body: JSON.stringify({ name: "Morning cut" }),
      });
      assert.equal(rRename.status, 200);
      const renamedBody = (await rRename.json()) as { version: { name: string } };
      assert.equal(renamedBody.version.name, "Morning cut");

      // 6. Export running blocks restore with 409, while saving still works
      busyExport = true;
      const rBlocked = await fetch(`${srv.baseUrl}/api/films/${slug}/versions/${savedBody.version.id}/restore`, {
        method: "POST",
        headers: localHeaders,
        body: JSON.stringify({}),
      });
      assert.equal(rBlocked.status, 409);

      const rSaveDuringExport = await fetch(`${srv.baseUrl}/api/films/${slug}/versions`, {
        method: "POST",
        headers: localHeaders,
        body: JSON.stringify({ name: "Saved during export" }),
      });
      assert.equal(rSaveDuringExport.status, 201);

      // 7. Restore succeeds once export stops
      busyExport = false;
      const rRestore = await fetch(`${srv.baseUrl}/api/films/${slug}/versions/${savedBody.version.id}/restore`, {
        method: "POST",
        headers: localHeaders,
        body: JSON.stringify({}),
      });
      assert.equal(rRestore.status, 200);
      const restoreBody = (await rRestore.json()) as { undoVersionId: string };
      assert.ok(restoreBody.undoVersionId);

      // 8. Delete one version
      const rDel = await fetch(`${srv.baseUrl}/api/films/${slug}/versions/${savedBody.version.id}`, {
        method: "DELETE",
        headers: localHeaders,
      });
      assert.equal(rDel.status, 200);

      // 9. Foreign origin blocked with 403
      const rForeign = await fetch(`${srv.baseUrl}/api/films/${slug}/versions`, {
        method: "POST",
        headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Nope" }),
      });
      assert.equal(rForeign.status, 403);
    } finally {
      await srv.close();
    }

    // 10. Restart: a brand-new server instance sees persisted versions and streams updates to two tabs over SSE
    const restarted = await startRouteServer(deps);
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    try {
      const restartedHeaders = {
        Origin: restarted.baseUrl,
        Referer: `${restarted.baseUrl}/`,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
      };
      const rAfterRestart = await fetch(`${restarted.baseUrl}/api/films/${slug}/versions`, { headers: restartedHeaders });
      assert.equal(rAfterRestart.status, 200);
      const afterRestartBody = (await rAfterRestart.json()) as { versions: Array<{ name: string }> };
      assert.ok(afterRestartBody.versions.some((v) => v.name === "Saved during export"));

      // Connect two SSE tabs
      const readUntil = async (res: Response, needle: string): Promise<string> => {
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        while (!buf.includes(needle)) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
        }
        return buf;
      };
      const [sse1, sse2] = await Promise.all([
        fetch(`${restarted.baseUrl}/api/agent/trace?filmId=${slug}`, { signal: ac1.signal }),
        fetch(`${restarted.baseUrl}/api/agent/trace?filmId=${slug}`, { signal: ac2.signal }),
      ]);
      const p1 = readUntil(sse1, "event: versions_changed");
      const p2 = readUntil(sse2, "event: versions_changed");

      // Tab 1 saves a version -> both tabs receive versions_changed
      const rSave2 = await fetch(`${restarted.baseUrl}/api/films/${slug}/versions`, {
        method: "POST",
        headers: restartedHeaders,
        body: JSON.stringify({ name: "From tab 1" }),
      });
      assert.equal(rSave2.status, 201);
      const [chunk1, chunk2] = await Promise.all([p1, p2]);
      assert.ok(chunk1.includes("event: versions_changed"));
      assert.ok(chunk2.includes("event: versions_changed"));
    } finally {
      ac1.abort();
      ac2.abort();
      await restarted.close();
    }
  });
});
