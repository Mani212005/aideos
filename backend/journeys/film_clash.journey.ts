/**
 * File Description: Two writers on one film. The owner saves in the real Studio while the real MCP edit tool is still
 * planning a change to the same film. The owner's version must always stay: an agent edit that touches something else is
 * applied on top of it, one that touches the same thing is refused in plain words, and a Studio save that is itself out
 * of date is refused with the film now on disk. The same holds for a design rebuild, which makes the film anew from the
 * script and the design: what was edited since the last build stays, and a clash is refused and named.
 * Inputs and outputs: a scratch copy of hello-scene or of a designed fixture film, the Studio server and the MCP server -> the film left on disk and what each writer was told.
 * Used by: The test:journeys suite and CI journey shards.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../../src/dl/convertFilm";
import type { Film } from "../../src/dl/schema";
import { applyEditProgram } from "../editPlanner/interpreter";
import { editProgramSchema } from "../editPlanner/schema";
import { createMcpServer } from "../mcp/server";
import { filmEditState } from "../filmAcceptance/store";
import { FILMS_DIR, readStoredFilm, restoreFilmFile, writeFilm } from "../pipeline/filmStore";
import { filmFromModule } from "../pipeline/generatedFiles";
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
  /** Changes design/design.json through the MCP file tool and builds it with the MCP build tool, as an agent in the Studio does. */
  agentRebuilds(change: (design: Design) => Design): Promise<{ passed: boolean; said: string }>;
}

/** The parts of design.json these journeys change. */
interface Design {
  brief: string;
  shots: Record<string, { blocks: Film["shots"][number]["blocks"] }>;
  clips: Array<{ from: number; to: number; property: string }>;
}

// Opens a scratch copy of a package (hello-scene, or a fixture film) in a real Studio server and beside it a real MCP server, and cleans both up.
async function withTwoWriters(slug: string, body: (desk: Desk) => Promise<void>, source = "examples/hello-scene"): Promise<void> {
  const videosDir = getVideosDir();
  const pkg = path.join(videosDir, slug), was = path.basename(source);
  fs.cpSync(path.join(REPO_ROOT, source), pkg, { recursive: true });
  const filmFile = path.join(pkg, "film.json");
  for (const file of [filmFile, path.join(pkg, "design/base-film.json")].filter((one) => fs.existsSync(one))) {
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").split(`videos/${was}/`).join(`videos/${slug}/`).replace(`"id": "${was}"`, `"id": "${slug}"`));
  }
  // The designed fixture's look plan names pictures this copy does not have; a package without one builds directly.
  fs.rmSync(path.join(pkg, "design/look.json"), { force: true });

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
      agentRebuilds: async (change) => {
        const design = change(JSON.parse(fs.readFileSync(path.join(pkg, "design/design.json"), "utf8")) as Design);
        const wrote = await client.callTool({ name: "aideos_write_file", arguments: { filmId: slug, path: "design/design.json", content: JSON.stringify(design, null, 2) } });
        assert.ok(!wrote.isError, JSON.stringify(wrote.content));
        const built = await client.callTool({ name: "aideos_design_build", arguments: { filmId: slug } });
        return { passed: !built.isError, said: (built.content as Array<{ text: string }>)[0].text };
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

journey("Studio reports a moved film.json without recreating it from the generated copy", async () => {
  await withTwoWriters("clash-moved", async (desk) => {
    await desk.ownerSaves((film) => ({ ...film, title: "Before the move" }));
    const { film, rev } = await desk.read();
    fs.renameSync(desk.filmFile, desk.filmFile + ".moved");
    assert.throws(() => restoreFilmFile(film.id, JSON.stringify(film), rev), /film\.json.*missing/i);
    const refused = await desk.post({ ...film, title: "After the move" }, rev);
    assert.equal(refused.status, 409);
    const body = await refused.json() as { error: string; film: Film | null };
    assert.match(body.error, /film\.json.*missing/i);
    assert.equal(body.film, null);
    assert.throws(() => writeFilm(film.id, film, { owner: true, baseRev: rev }), /film\.json.*missing/i);
    assert.equal(fs.existsSync(desk.filmFile), false);

    // Moving the whole package folder reports the same error without recreating the old directory.
    const pkg = path.dirname(desk.filmFile), movedPkg = pkg + ".moved";
    fs.renameSync(pkg, movedPkg);
    try {
      assert.throws(() => restoreFilmFile(film.id, JSON.stringify(film), rev), /film\.json.*missing/i);
      assert.equal(fs.existsSync(pkg), false);
    } finally {
      fs.rmSync(movedPkg, { recursive: true, force: true });
    }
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

journey("Two writers: a second writer cannot step in between a film and the copies written beside it", async () => {
  await withTwoWriters("clash-race", async (desk) => {
    const pkg = path.dirname(desk.filmFile), shadow = path.join(FILMS_DIR, "clash-race.ts");
    // Saves the film the way any program on this machine does.
    const save = (title: string) => { const { film, rev } = readStoredFilm("clash-race")!; writeFilm("clash-race", { ...film, title }, { owner: true, baseRev: rev }); };
    const write = fs.writeFileSync;
    let tried = 0;
    // The moment the first save writes one of the copies, the second one starts, if the lock on the film lets it.
    fs.writeFileSync = ((file: fs.PathOrFileDescriptor, ...rest: [string, fs.WriteFileOptions?]) => {
      if (tried === 0 && file === shadow) {
        tried++;
        if (!lockfile.checkSync(pkg, { realpath: false, lockfilePath: path.join(pkg, ".film.lock") })) save("The second save");
      }
      write(file, ...rest);
    }) as typeof fs.writeFileSync;
    try {
      save("The first save");
    } finally {
      fs.writeFileSync = write;
    }
    assert.equal(tried, 1, "the first save writes its shadow copy");
    assert.equal(filmFromModule(fs.readFileSync(shadow, "utf8")).title, onDisk(desk.filmFile).title, "the shadow copy is the film on disk");
    assert.equal(filmEditState(pkg), "clean", "the film on disk is known as a tool's own, not as a hand edit");
  });
});

/** A film with a finished design, and the scene whose heading that design writes. */
const DESIGNED = "test_fixtures/packages/speculative-decoding-designed";
const DESIGNED_SCENE = "beat-13";

// Changes one scene of a film.
const inScene = (film: Film, id: string, change: Partial<Film["shots"][number]>): Film => ({ ...film, shots: film.shots.map((shot) => (shot.id === id ? { ...shot, ...change } : shot)) });
// Writes a scene's heading.
const heading = (text: string): Film["shots"][number]["blocks"] => [{ c: "TextReveal", text, size: "headline" }];
// Gives one scene of a design a new heading.
const designHeading = (design: Design, id: string, text: string): Design => ({ ...design, shots: { ...design.shots, [id]: { ...design.shots[id], blocks: heading(text) } } });
// Finds a scene of a film.
const sceneOf = (film: Film, id: string) => film.shots.find((shot) => shot.id === id)!;

journey("Rebuild: a new design keeps the title, the line and the heading the owner changed in the Studio", async () => {
  await withTwoWriters("rebuild-keeps", async (desk) => {
    const first = await desk.agentRebuilds((design) => design);
    assert.ok(first.passed, first.said);
    await desk.ownerSaves((film) => inScene(inScene({ ...film, title: "The owner's title" }, "beat-02", { blocks: heading("The owner's heading") }), "beat-03", { scriptText: "The owner's line." }));

    const again = await desk.agentRebuilds((design) => designHeading(design, DESIGNED_SCENE, "Check all five together"));
    const film = onDisk(desk.filmFile);
    assert.ok(again.passed, again.said);
    assert.equal(film.title, "The owner's title");
    assert.deepEqual(sceneOf(film, "beat-02").blocks, heading("The owner's heading"));
    assert.equal(sceneOf(film, "beat-03").scriptText, "The owner's line.");
    assert.deepEqual(sceneOf(film, DESIGNED_SCENE).blocks, heading("Check all five together"), "the agent's design is in the film");
    assert.match(again.said, /kept.*title/i, "the agent is told what was kept");

    // The owner's change is still the owner's on the build after that, and an override taken out of the design goes back.
    const third = await desk.agentRebuilds((design) => { const { [DESIGNED_SCENE]: _dropped, ...shots } = design.shots; return { ...design, shots }; });
    assert.ok(third.passed, third.said);
    assert.equal(onDisk(desk.filmFile).title, "The owner's title");
    assert.notDeepEqual(sceneOf(onDisk(desk.filmFile), DESIGNED_SCENE).blocks, heading("Check all five together"));
  }, DESIGNED);
});

journey("Rebuild: a design that changes the scene the owner changed is refused in plain words, and the owner's version stays", async () => {
  await withTwoWriters("rebuild-clash", async (desk) => {
    assert.ok((await desk.agentRebuilds((design) => design)).passed);
    await desk.ownerSaves((film) => inScene(film, DESIGNED_SCENE, { blocks: heading("The owner's heading") }));
    const before = fs.readFileSync(desk.filmFile, "utf8");

    const refused = await desk.agentRebuilds((design) => designHeading(design, DESIGNED_SCENE, "The agent's heading"));
    assert.equal(refused.passed, false, refused.said);
    assert.match(refused.said, /beat-13/, "the clash names the scene");
    assert.match(refused.said, /The owner's heading/, "and shows what the film has");
    assert.equal(fs.readFileSync(desk.filmFile, "utf8"), before, "a refused build writes nothing");

    const adopted = await desk.agentRebuilds((design) => designHeading(design, DESIGNED_SCENE, "The owner's heading"));
    assert.ok(adopted.passed, adopted.said);
    assert.deepEqual(sceneOf(onDisk(desk.filmFile), DESIGNED_SCENE).blocks, heading("The owner's heading"));
  }, DESIGNED);
});

journey("Rebuild: a film from before edits were recorded names everything the design replaces and keeps a copy", async () => {
  await withTwoWriters("rebuild-old", async (desk) => {
    assert.ok((await desk.agentRebuilds((design) => design)).passed);
    const design = path.join(path.dirname(desk.filmFile), "design");
    for (const file of ["unedited-film.json", "status.json"]) fs.rmSync(path.join(design, file));
    const designed = onDisk(desk.filmFile).scene!.camera!;
    const camera = { ...designed, keyframes: designed.keyframes.map((pose, i) => (i === 2 ? { ...pose, zoom: 1.05 } : pose)) };
    await desk.ownerSaves((film) => ({ ...inScene(film, "beat-02", { blocks: heading("The owner's heading") }), title: "The owner's title", scene: { ...film.scene!, camera } }));
    const owners = onDisk(desk.filmFile);

    const again = await desk.agentRebuilds((spec) => designHeading(spec, DESIGNED_SCENE, "Check all five together"));
    assert.ok(again.passed, again.said);
    const film = onDisk(desk.filmFile);
    assert.equal(film.title, "The owner's title", "a design never writes the title, so this is surely an edit");
    assert.deepEqual(film.scene!.camera, designed);
    assert.match(again.said, /cannot tell.*the camera moves.*scene beat-02 \(what it shows\)/, "what may have been an edit is named");
    assert.deepEqual(onDisk(path.join(design, "before-rebuild.json")), owners, "and the film as it was is kept");
  }, DESIGNED);
});

journey("Rebuild: a scene the owner cut in the Studio stays cut, and new artwork lands at the same words in the cut film", async () => {
  await withTwoWriters("rebuild-cut", async (desk) => {
    assert.ok((await desk.agentRebuilds((design) => design)).passed);
    await desk.ownerSaves((film) => {
      const cut = applyEditProgram(convertFilmToLayeredFilm(film), editProgramSchema.parse([{ op: "trim_range", fromSec: 9, toSec: 11 }]));
      assert.deepEqual(cut.rejected, []);
      return convertLayeredFilmToFilm(cut.film, film);
    });
    const owners = onDisk(desk.filmFile);

    const same = await desk.agentRebuilds((design) => designHeading(design, DESIGNED_SCENE, "Check all five together"));
    assert.ok(same.passed, same.said);
    const film = onDisk(desk.filmFile);
    assert.deepEqual(film.shots.map(({ id, dur }) => ({ id, dur })), owners.shots.map(({ id, dur }) => ({ id, dur })));
    assert.deepEqual(film.audioClips, owners.audioClips);
    assert.deepEqual(sceneOf(film, DESIGNED_SCENE).blocks, heading("Check all five together"));

    assert.deepEqual(film.scene, owners.scene, "an unchanged design leaves the artwork where the cut put it");

    const redesigned = await desk.agentRebuilds((design) => ({ ...design, clips: design.clips.slice(0, -1) }));
    assert.ok(redesigned.passed, redesigned.said);
    const made = onDisk(desk.filmFile), uncut = onDisk(path.join(path.dirname(desk.filmFile), "design/unedited-film.json"));
    assert.deepEqual(made.shots.map(({ id, dur }) => ({ id, dur })), owners.shots.map(({ id, dur }) => ({ id, dur })), "the cut stays");
    assert.notDeepEqual(made.scene, owners.scene, "the new artwork is in the film");
    const starts = (scene: Film["scene"]) => new Map([scene!.background, ...scene!.props].flatMap((asset) => (asset.animation?.clips ?? []).map((clip) => [`${asset.assetId}/${clip.clipId}`, clip.startFrame] as const)));
    const now = starts(made.scene);
    for (const [name, start] of starts(uncut.scene)) if (start >= 11 * uncut.fps) assert.equal(now.get(name), start - 2 * uncut.fps, name);

    const text = fs.readFileSync(desk.filmFile, "utf8");
    assert.ok((await desk.agentRebuilds((design) => design)).passed);
    assert.equal(fs.readFileSync(desk.filmFile, "utf8"), text, "building the same design again changes nothing");
  }, DESIGNED);
});
