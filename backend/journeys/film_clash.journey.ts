/**
 * File Description: Two writers on one film. The owner saves in the real Studio while the real MCP edit tool is still
 * planning a change to the same film. The owner's version must always stay: an agent edit that touches something else is
 * applied on top of it, one that touches the same thing is refused in plain words, and a Studio save that is itself out
 * of date is refused with the film now on disk.
 * Inputs and outputs: a scratch copy of hello-scene, the Studio server and the MCP server -> the film left on disk and what each writer was told.
 * Used by: The test:journeys suite and CI journey shards.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Film } from "../../src/dl/schema";
import { createMcpServer } from "../mcp/server";
import { FILMS_DIR } from "../pipeline/filmStore";
import { startEditor } from "../testSupport/studioDriver";
import { getVideosDir } from "../videoPackageLoader";
import { journey, REPO_ROOT } from "./harness";

/** What the MCP edit tool answers, as far as these journeys read it. */
interface EditAnswer {
  applied: boolean;
  error?: string;
  code?: string;
  warnings?: string[];
}

interface Desk {
  filmFile: string;
  /** Saves the film the way the Studio does: read it, change it, post it with the revision it was read at. */
  ownerSaves(change: (film: Film) => Film): Promise<void>;
  /** Posts a film with a given revision and returns the raw answer. */
  post(film: Film, baseRev: string): Promise<Response>;
  read(): Promise<{ film: Film; rev: string }>;
  /** Edits the film the way an agent does: read it, plan, apply; `whileThinking` runs while it is planning. */
  agentEdits(ops: unknown[], whileThinking: () => Promise<void>): Promise<EditAnswer>;
}

// Opens a scratch copy of hello-scene in a real Studio server and beside it a real MCP server, and cleans both up.
async function withTwoWriters(slug: string, body: (desk: Desk) => Promise<void>): Promise<void> {
  const videosDir = getVideosDir();
  const pkg = path.join(videosDir, slug);
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), pkg, { recursive: true });
  const filmFile = path.join(pkg, "film.json");
  fs.writeFileSync(filmFile, fs.readFileSync(filmFile, "utf8").replace(/videos\/hello-scene\//g, `videos/${slug}/`).replace('"id": "hello-scene"', `"id": "${slug}"`));

  const studio = await startEditor(videosDir);
  const origin = new URL(studio.url).origin;
  const api = new URL(`/api/films/${slug}`, studio.url);
  const mcp = createMcpServer();
  const client = new Client({ name: "film-clash", version: "1.0.0" });
  const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();

  const read = async () => (await (await fetch(api, { headers: { origin } })).json()) as { film: Film; rev: string };
  const post = (film: Film, baseRev: string) =>
    fetch(api, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ film, baseRev }) });
  try {
    await Promise.all([mcp.connect(serverEnd), client.connect(clientEnd)]);
    await body({
      filmFile, read, post,
      ownerSaves: async (change) => {
        const { film, rev } = await read();
        const saved = await post(change(film), rev);
        assert.equal(saved.status, 200, await saved.text());
      },
      agentEdits: async (planned, whileThinking) => {
        // Reads the JSON one tool answers with.
        const call = async <T>(name: string, args: Record<string, unknown>) =>
          JSON.parse(((await client.callTool({ name, arguments: { slug, ...args } })).content as Array<{ text: string }>)[0].text) as T;
        const { rev } = await call<{ rev: string }>("aideos_edit_context", {});
        await whileThinking();
        return call<EditAnswer>("aideos_edit_film", { rev, request: "make the planned edit", plan: "the planned edit", ops: planned });
      },
    });
  } finally {
    await client.close();
    await mcp.close();
    studio.stop();
    fs.rmSync(pkg, { recursive: true, force: true });
    fs.rmSync(path.join(FILMS_DIR, `${slug}.ts`), { force: true });
  }
}

// Reads the film the way any program finds it on disk.
const onDisk = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as Film;

journey("Two writers: an agent edit that was planned on an older film keeps the title the owner saved meanwhile", async () => {
  await withTwoWriters("clash-other-field", async (desk) => {
    const answer = await desk.agentEdits([{ op: "set_accent", hex: "#ff6b00" }], () =>
      desk.ownerSaves((film) => ({ ...film, title: "The owner's title", shots: film.shots.map((shot, i) => (i === 1 ? { ...shot, scriptText: "The owner's line." } : shot)) })));
    const film = onDisk(desk.filmFile);
    assert.equal(film.title, "The owner's title", "the owner's save survives the agent's save");
    assert.equal(film.shots[1].scriptText, "The owner's line.");
    assert.equal(answer.applied, true, answer.error ?? "applied");
    assert.equal(film.accent?.toLowerCase(), "#ff6b00", "the agent's edit is applied on top of it");
    assert.match(answer.warnings?.join(" ") ?? "", /title/, "the agent is told what changed meanwhile");
  });
});

journey("Two writers: an agent edit to the thing the owner just changed is refused, and the owner's version stays", async () => {
  await withTwoWriters("clash-same-field", async (desk) => {
    const answer = await desk.agentEdits([{ op: "set_accent", hex: "#ff6b00" }], () => desk.ownerSaves((film) => ({ ...film, accent: "#00aa55" })));
    assert.equal(onDisk(desk.filmFile).accent, "#00aa55");
    assert.equal(answer.applied, false);
    assert.equal(answer.code, "stale_revision");
    assert.match(answer.error ?? "", /accent/, "the clash names what both changed");

    // A cut planned on the old timeline would land at the wrong words of the new one, so any change to the timeline is a clash.
    const cut = await desk.agentEdits([{ op: "trim_range", fromSec: 7, toSec: 8 }], () =>
      desk.ownerSaves((film) => ({ ...film, shots: film.shots.map((shot, i) => (i === 0 ? { ...shot, dur: shot.dur + 1 } : shot)) })));
    assert.equal(cut.applied, false);
    assert.equal(cut.code, "stale_revision");
    assert.deepEqual(onDisk(desk.filmFile).shots.map((shot) => shot.dur), [4, 3.5, 3.5]);
  });
});

journey("Two writers: a Studio save based on an older film is refused with the film now on disk", async () => {
  await withTwoWriters("clash-studio-save", async (desk) => {
    const opened = await desk.read();
    const edited = await desk.agentEdits([{ op: "set_accent", hex: "#ff6b00" }], async () => {});
    assert.equal(edited.applied, true, edited.error ?? "applied");
    const before = fs.readFileSync(desk.filmFile, "utf8");

    const refused = await desk.post({ ...opened.film, title: "Saved from an old tab" }, opened.rev);
    assert.equal(refused.status, 409);
    const body = (await refused.json()) as { code: string; film: Film; rev: string };
    assert.equal(body.code, "stale_revision");
    assert.equal(body.film.accent?.toLowerCase(), "#ff6b00");
    assert.equal(fs.readFileSync(desk.filmFile, "utf8"), before, "a refused save writes nothing");

    const saved = await desk.post({ ...body.film, title: "Saved again" }, body.rev);
    assert.equal(saved.status, 200, await saved.text());
    assert.equal(onDisk(desk.filmFile).title, "Saved again");
  });
});
