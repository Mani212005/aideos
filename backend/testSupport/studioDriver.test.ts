/**
 * File Description: Holds the Studio driver to one rule: closing a page settles every command that still waits, so nothing of a finished journey fails half a minute later inside another one.
 * Inputs and outputs: a page over a socket that never answers -> its waiting commands end when it is closed.
 * Used by: bun run test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { StudioPage } from "./studioDriver";

test("closing a Studio page ends the commands Chrome has not answered", async () => {
  const sent: string[] = [];
  const socket = { onmessage: (_event: { data: string }) => undefined as void, send: (text: string) => void sent.push((JSON.parse(text) as { method: string }).method), close: () => undefined };
  const browser = { once: (_event: string, exited: () => void) => exited(), kill: () => true };
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-driver-test-"));
  const page = Reflect.construct(StudioPage, [socket, browser, profile]) as StudioPage;

  // A request the journey lets through: the driver answers it and nobody waits for that.
  socket.onmessage({ data: JSON.stringify({ method: "Fetch.requestPaused", params: { requestId: "r1", request: { url: "http://localhost/api/films", method: "GET" } } }) });
  const waiting = assert.rejects(page.send("Page.reload"), /page was closed/);
  assert.deepEqual(sent, ["Fetch.continueRequest", "Page.reload"]);

  await page.close();
  await waiting;
  await assert.rejects(page.send("Page.reload"), /after the page was closed/);
  assert.deepEqual(page.errors, [], "an answer nobody needs any more is no error of the page");
});
