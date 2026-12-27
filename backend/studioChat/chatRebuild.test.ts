/**
 * File Description: Tests for rebuilding a film from the Studio chat: owner edits surviving a rebuild, clashes writing nothing and naming both versions, byte-for-byte Undo across film/design/visuals/unedited record, failed/stopped builds reverting only agent-written files since the last good step while preserving earlier good steps and concurrent owner edits (and reverting pins while leaving painted files as unused takes), film confinement, default soundtrack re-scoring vs authored soundtrack retention, recorded voice retention, and prompt guidance by maker paint capability.
 * Inputs and outputs: copies of fixture packages in the throwaway videos directory -> assertions on film.json, design/, visuals/, Undo, and tool responses.
 * Used by: npm test (found by glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { DEFAULT_CAPTION_PLACEMENT_BY_FORMAT } from "../../src/dl/captionPlacement";
import { soundtrackMixDefault } from "../../src/dl/schema";
import { buildDesign } from "../designSpec/build";
import { scoreDefaultSoundtrack } from "../defaultSoundtrack";
import { loadAudioLibrary, verifyAudioItem } from "../audioLibrary/library";
import { createChatMcpServer } from "../mcp/chatTools";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { filmFrom } from "../testSupport/fixtureFilms";
import { getVideosDir } from "../videoPackageLoader";
import { encodePng } from "../pictures/png";
import { isDrawingInFilm, writeDesignFile } from "../mcp/designTools";
import { readDesignState, readSnapshot, restoreAgentDesignWrites, restoreDesign, takeSnapshot } from "./store";
import { addComment, markSent, showComments } from "./comments";
import { describeChange } from "./changes";
import { chatPrompt, chatRulesHash } from "./prompt";

type RegisteredTool = {
  handler: (args: Record<string, unknown>, extra: unknown) => Promise<{ content: Array<{ text?: string }>; isError?: boolean }>;
};

function chatToolsOf(filmId: string): Record<string, RegisteredTool> {
  const server = createChatMcpServer(filmId);
  return (server as unknown as { _registeredTools: Record<string, RegisteredTool> })._registeredTools;
}

function readAllDesignFiles(pkg: string): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  for (const rel of ["film.json", "design/design.json", "design/look.json", "design/base-film.json", "design/unedited-film.json", "design/status.json"]) {
    const full = path.join(pkg, rel);
    if (fs.existsSync(full)) out[rel] = fs.readFileSync(full);
  }
  for (const sub of ["visuals", "visuals/generated"]) {
    const dir = path.join(pkg, sub);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith(".svg") || name.endsWith(".png") || name.endsWith(".json")) {
        out[path.join(sub, name)] = fs.readFileSync(path.join(dir, name));
      }
    }
  }
  return out;
}

function patchFixtureId(pkg: string, id: string, oldId: string): void {
  fs.rmSync(path.join(pkg, "design/look.json"), { force: true });
  fs.rmSync(path.join(pkg, "design/status.json"), { force: true });
  const filmFile = path.join(pkg, "film.json");
  fs.writeFileSync(filmFile, fs.readFileSync(filmFile, "utf8").split(oldId).join(id));
  const baseFile = path.join(pkg, "design/base-film.json");
  if (fs.existsSync(baseFile)) {
    fs.writeFileSync(baseFile, fs.readFileSync(baseFile, "utf8").split(oldId).join(id));
  }
}

test("chat rebuild tools are allowed for the open film, refuse other films, and undo restores film/design/visuals/unedited record byte for byte", async (t) => {
  const { id, pkg } = filmFrom(t, "speculative-decoding-designed", "chat-rebuild");
  patchFixtureId(pkg, id, "speculative-decoding-designed");
  // Ensure initial build exists so base-film.json and unedited-film.json match today's schema.
  const initial = buildDesign(id, "agent");
  assert.equal(initial.state, "passed", initial.errors.join("\n"));

  const beforeFiles = readAllDesignFiles(pkg);
  takeSnapshot(id, "m-rebuild-1");
  const tools = chatToolsOf(id);

  // Confinement: rebuilding or writing another film is refused.
  const otherBuild = await tools.aideos_design_build.handler({ filmId: "another-film" }, {});
  assert.equal(otherBuild.isError, true);
  assert.match(String(otherBuild.content[0]?.text), /may not touch/);

  // Modify design/design.json and rebuild through the chat toolset.
  const designFile = path.join(pkg, "design/design.json");
  const design = JSON.parse(fs.readFileSync(designFile, "utf8")) as { brief: { concept: string }; camera?: unknown[] };
  design.brief.concept = "Updated concept from chat rebuild test.";
  const written = await tools.aideos_write_file.handler({ filmId: id, path: "design/design.json", content: JSON.stringify(design, null, 2) }, {});
  assert.equal(written.isError, undefined, String(written.content[0]?.text));

  const built = await tools.aideos_design_build.handler({ filmId: id }, {});
  assert.equal(built.isError, undefined, String(built.content[0]?.text));
  assert.match(String(built.content[0]?.text), /PASS/);

  // Byte-for-byte Undo restores film.json, design/*, unedited-film.json, status.json, visuals/*.svg, visuals/generated/*.
  const snap = readSnapshot(id, "m-rebuild-1")!;
  assert.ok(snap);
  restoreDesign(id, snap);
  fs.writeFileSync(path.join(pkg, "film.json"), snap.text);
  assert.deepEqual(readAllDesignFiles(pkg), beforeFiles);
});

test("owner title, line, cut, caption place, and recorded voice survive a rebuild from the chat", async (t) => {
  const { id, pkg } = filmFrom(t, "speculative-decoding-designed", "chat-keep-edits");
  patchFixtureId(pkg, id, "speculative-decoding-designed");
  assert.equal(buildDesign(id, "agent").state, "passed");

  const stored = readStoredFilm(id)!;
  const firstShot = stored.film.shots[0];
  writeFilm(id, {
    ...stored.film,
    title: "Owner Custom Title",
    captionPlacement: { ...stored.film.captionPlacement, long: { ...DEFAULT_CAPTION_PLACEMENT_BY_FORMAT.long, locked: true } },
    shots: stored.film.shots.map((s, i) => (i === 0 ? { ...s, scriptText: "Owner custom line.", dur: firstShot.dur + 0.5 } : s)),
  }, { owner: true, baseRev: stored.rev });

  const tools = chatToolsOf(id);
  const designFile = path.join(pkg, "design/design.json");
  const design = JSON.parse(fs.readFileSync(designFile, "utf8")) as { brief: { concept: string } };
  design.brief.concept = "Rebuilt concept while keeping owner edits.";
  assert.equal((await tools.aideos_write_file.handler({ filmId: id, path: "design/design.json", content: JSON.stringify(design, null, 2) }, {})).isError, undefined);

  const built = await tools.aideos_design_build.handler({ filmId: id }, {});
  assert.equal(built.isError, undefined, String(built.content[0]?.text));

  const after = readStoredFilm(id)!.film;
  assert.equal(after.title, "Owner Custom Title");
  assert.equal(after.shots[0].scriptText, "Owner custom line.");
  assert.equal(after.shots[0].dur, firstShot.dur + 0.5);
  assert.equal(after.captionPlacement?.long?.x, DEFAULT_CAPTION_PLACEMENT_BY_FORMAT.long.x);
  assert.equal(after.captionPlacement?.long?.locked, true);
});

test("a rebuild clash writes nothing and asks the owner to choose with both versions", async (t) => {
  const { id, pkg } = filmFrom(t, "speculative-decoding-designed", "chat-clash");
  patchFixtureId(pkg, id, "speculative-decoding-designed");
  assert.equal(buildDesign(id, "agent").state, "passed");

  const stored = readStoredFilm(id)!;
  writeFilm(id, { ...stored.film, accent: "#123456" }, { owner: true, baseRev: stored.rev });
  const beforeText = fs.readFileSync(path.join(pkg, "film.json"), "utf8");

  const designFile = path.join(pkg, "design/design.json");
  const design = JSON.parse(fs.readFileSync(designFile, "utf8")) as { accent?: string };
  design.accent = "#654321";
  fs.writeFileSync(designFile, JSON.stringify(design, null, 2));

  const tools = chatToolsOf(id);
  const built = await tools.aideos_design_build.handler({ filmId: id }, {});
  assert.equal(built.isError, true);
  const reply = String(built.content[0]?.text);
  assert.match(reply, /#123456/);
  assert.match(reply, /#654321/);
  assert.match(reply, /aideos_ask_owner/);
  assert.equal(fs.readFileSync(path.join(pkg, "film.json"), "utf8"), beforeText, "clash must write nothing to film.json");
});

test("failed build reverts only agent-written design files (including a pin), keeping earlier good SVG steps and concurrent owner edits", async (t) => {
  const { id, pkg } = filmFrom(t, "speculative-decoding-designed", "chat-rollback");
  patchFixtureId(pkg, id, "speculative-decoding-designed");
  assert.equal(buildDesign(id, "agent").state, "passed");

  const svgFile = path.join(pkg, "visuals/canvas.svg");
  const designFile = path.join(pkg, "design/design.json");
  const lookFile = path.join(pkg, "design/look.json");
  const origDesign = fs.readFileSync(designFile);
  const origSvg = fs.readFileSync(svgFile, "utf8");

  // Good Step 1: drawing change committed to goodDesign.
  const goodDesign = readDesignState(id);
  const step1Svg = origSvg.replace("</svg>", "<!-- step1 --></svg>");
  fs.writeFileSync(svgFile, step1Svg);
  goodDesign.set(path.join("visuals", "canvas.svg"), Buffer.from(step1Svg));

  // Step 2: agent writes design.json (e.g. a pin) AND writes look.json, then owner edits look.json concurrently.
  const pendingDesign = new Map<string, Buffer | null>();
  const agentDesignBytes = Buffer.from(origDesign.toString("utf8").replace('"accent":', '"accent": "#112233", "x_old":'));
  fs.writeFileSync(designFile, agentDesignBytes);
  pendingDesign.set(path.join("design", "design.json"), agentDesignBytes);

  const agentLookBytes = Buffer.from('{"agent":true}\n');
  fs.writeFileSync(lookFile, agentLookBytes);
  pendingDesign.set(path.join("design", "look.json"), agentLookBytes);
  // Concurrent owner edit overwrites look.json after the agent wrote it.
  const ownerLookBytes = Buffer.from('{"owner":true}\n');
  fs.writeFileSync(lookFile, ownerLookBytes);

  // Unused painted take file added during failed step stays on disk.
  const genDir = path.join(pkg, "visuals/generated");
  fs.mkdirSync(genDir, { recursive: true });
  const unusedTake = path.join(genDir, "unused-take.png");
  fs.writeFileSync(unusedTake, "take-bytes");

  // Roll back failed Step 2.
  restoreAgentDesignWrites(id, goodDesign, pendingDesign);
  assert.deepEqual(fs.readFileSync(designFile), origDesign, "agent-written design.json (and any pin) reverts to last good state");
  assert.equal(fs.readFileSync(svgFile, "utf8"), step1Svg, "good step 1 SVG stays intact");
  assert.deepEqual(fs.readFileSync(lookFile), ownerLookBytes, "concurrent owner edit is never overwritten");
  assert.equal(fs.readFileSync(unusedTake, "utf8"), "take-bytes", "painted file stays as an unused take");
});

test("chat prompt distinguishes makers that can paint from makers that draw SVG only", () => {
  const film = readStoredFilm("no-such-film");
  void film;
  const dummyFilm = {
    id: "prompt-test",
    title: "Prompt Test",
    fps: 30 as const,
    chapters: [],
    shots: [{ id: "s1", dur: 3, look: ["n1"], stage: "none" as const }],
    canvas: { nodes: [{ id: "n1", label: "A", x: 0, y: 0, w: 100, h: 50 }], edges: [] },
  } as unknown as Parameters<typeof chatPrompt>[0];
  const msg = { id: "m1", at: new Date().toISOString(), text: "Paint scene 1", pictures: [], state: "working" as const };
  const painter = chatPrompt(dummyFilm, msg, [], false, { paints: true });
  const nonPainter = chatPrompt(dummyFilm, msg, [], false, { paints: false });
  assert.match(painter, /own image generation tool/i);
  assert.match(painter, /aideos_add_picture/);
  assert.match(nonPainter, /do not have an image generation tool/i);
  assert.match(nonPainter, /draw it as an SVG/i);
  assert.doesNotMatch(painter, /cannot be built again/i);
  assert.doesNotMatch(nonPainter, /cannot be built again/i);
  void getVideosDir;
});

test("authored soundtrack survives a rebuild without spec.soundtrack, and a default soundtrack is re-scored for the new timing", async (t) => {
  const { id, pkg } = filmFrom(t, "speculative-decoding-designed", "chat-authored-sfx");
  patchFixtureId(pkg, id, "speculative-decoding-designed");
  assert.equal(buildDesign(id, "agent").state, "passed");

  const library = loadAudioLibrary();
  const musicItem = library.items.find((i) => i.kind === "music");
  const sfxItem = library.items.find((i) => i.kind === "sfx");
  assert.ok(musicItem && sfxItem, "expected audio library items");

  const stored = readStoredFilm(id)!;
  const srcAudio = path.join(pkg, "assets/owner-track.wav");
  fs.mkdirSync(path.dirname(srcAudio), { recursive: true });
  // Minimal valid 1-second silent mono PCM WAV so prepareSoundtrack can probe channels.
  const wav = Buffer.alloc(44 + 8000 * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(8000 * 2, 40);
  fs.writeFileSync(srcAudio, wav);
  const authored = {
    sections: [{ role: "explain" as const, item: musicItem.id, src: `videos/${id}/assets/owner-track.wav`, from: 0, to: 1, offsetSec: 0, crossfadeSec: 0, volume: 0.7, duckUnderVoiceover: true }],
    sfx: [{ item: sfxItem.id, src: `videos/${id}/assets/owner-track.wav`, timeSec: 0.5, gainDb: -1, volume: 1 }],
    speech: [],
    mix: soundtrackMixDefault,
    credits: ["Owner"],
  };
  const voiceover = stored.film.voiceover ? { ...stored.film.voiceover, src: `videos/${id}/assets/owner-track.wav` } : undefined;
  writeFilm(id, { ...stored.film, ...(voiceover ? { voiceover } : {}), soundtrack: authored }, { owner: true, baseRev: stored.rev });

  const designFile = path.join(pkg, "design/design.json");
  const design = JSON.parse(fs.readFileSync(designFile, "utf8")) as { soundtrack?: unknown; brief: { concept: string } };
  delete design.soundtrack;
  design.brief.concept = "Rebuild without soundtrack block.";
  fs.writeFileSync(designFile, JSON.stringify(design, null, 2));

  const built = buildDesign(id, "agent");
  assert.equal(built.state, "passed", built.errors.join("\n"));
  const after = readStoredFilm(id)!.film;
  assert.equal(after.soundtrack?.sections[0]?.item, musicItem.id);
  assert.equal(after.soundtrack?.sfx[0]?.item, sfxItem.id);
  assert.equal(after.soundtrack?.defaultScore, undefined);

  // Default soundtrack case: verify scoreDefaultSoundtrack re-scores to the new timing when cached items exist on disk.
  const hasCachedMusic = library.items.some((i) => i.kind === "music" && verifyAudioItem(i).status === "valid");
  if (hasCachedMusic) {
    const fresh = filmFrom(t, "speculative-decoding-designed", "chat-default-sfx");
    patchFixtureId(fresh.pkg, fresh.id, "speculative-decoding-designed");
    // Give the fixture copy a real local wav so prepareSoundtrack can probe channels.
    const freshWav = path.join(fresh.pkg, "assets/owner-track.wav");
    fs.mkdirSync(path.dirname(freshWav), { recursive: true });
    fs.writeFileSync(freshWav, wav);
    const localVo = `videos/${fresh.id}/assets/owner-track.wav`;
    for (const file of [path.join(fresh.pkg, "film.json"), path.join(fresh.pkg, "design/base-film.json")]) {
      const f = JSON.parse(fs.readFileSync(file, "utf8")) as { voiceover?: { src?: string } };
      if (f.voiceover) f.voiceover.src = localVo;
      fs.writeFileSync(file, JSON.stringify(f, null, 2));
    }
    assert.equal(buildDesign(fresh.id, "agent").state, "passed");
    const cur = readStoredFilm(fresh.id)!;
    const oldScored = scoreDefaultSoundtrack({ ...cur.film, soundtrack: undefined }, "long", library);
    const sfxBefore = oldScored.soundtrack!.sfx.map((s) => s.timeSec);
    // Extend first shot by 2s and rebuild without spec.soundtrack; default soundtrack must stay and re-score effects for the new timing.
    const design2File = path.join(fresh.pkg, "design/design.json");
    const design2 = JSON.parse(fs.readFileSync(design2File, "utf8")) as { soundtrack?: unknown; brief: { concept: string } };
    delete design2.soundtrack;
    design2.brief.concept = "Rebuild default soundtrack for longer timing.";
    fs.writeFileSync(design2File, JSON.stringify(design2, null, 2));
    writeFilm(fresh.id, oldScored, { owner: false, generated: true, baseRev: cur.rev });
    const withScore = readStoredFilm(fresh.id)!;
    writeFilm(fresh.id, {
      ...withScore.film,
      shots: withScore.film.shots.map((s, i) => (i === 0 ? { ...s, dur: s.dur + 2 } : s)),
    }, { owner: true, baseRev: withScore.rev });
    const rebuilt = buildDesign(fresh.id, "agent");
    assert.equal(rebuilt.state, "passed", rebuilt.errors.join("\n"));
    const afterDefault = readStoredFilm(fresh.id)!.film;
    assert.ok(afterDefault.soundtrack?.defaultScore, "default soundtrack must remain present after rebuild");
    const sfxAfter = afterDefault.soundtrack!.sfx.map((s) => s.timeSec);
    assert.notDeepEqual(sfxAfter, sfxBefore, "default soundtrack effects must be re-scored for the new shot timing");
  }
});

test("chat exposes picture hand-over tools confined to handoverDirs and a comment that rebuilds closes when the film changes", async (t) => {
  const { id, pkg } = filmFrom(t, "pictures-stage", "chat-pic-comment");
  patchFixtureId(pkg, id, "pictures-stage");
  const runDir = fs.mkdtempSync(path.join(pkg, "run-"));
  const outsideDir = fs.mkdtempSync(path.join(getVideosDir(), "outside-"));
  t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));
  const insideFile = path.join(runDir, "a.png");
  const outsideFile = path.join(outsideDir, "b.png");
  const tinyPng = encodePng({ width: 2, height: 2, rgba: new Uint8Array(16) });
  fs.writeFileSync(insideFile, tinyPng);
  fs.writeFileSync(outsideFile, tinyPng);

  const server = createChatMcpServer(id, { handoverDirs: [runDir] });
  const tools = (server as unknown as { _registeredTools: Record<string, RegisteredTool> })._registeredTools;
  assert.ok(tools.aideos_add_picture && tools.aideos_list_takes && tools.aideos_pin_take);
  assert.ok(!tools.aideos_add_clip, "video clip hand-over stays out of film chat");

  const refused = await tools.aideos_add_picture.handler({ filmId: id, pictureId: "orb", file: outsideFile }, {});
  assert.equal(refused.isError, true);
  assert.match(String(refused.content[0]?.text), /outside this run's folder/i);

  // Must hold 7: a comment requesting a rebuild change closes when the rebuild changes the film, and reopens on Undo.
  const rebuildFilm = filmFrom(t, "speculative-decoding-designed", "chat-comment-rebuild");
  patchFixtureId(rebuildFilm.pkg, rebuildFilm.id, "speculative-decoding-designed");
  assert.equal(buildDesign(rebuildFilm.id, "agent").state, "passed");
  const before = readStoredFilm(rebuildFilm.id)!.film;
  addComment(rebuildFilm.id, { id: "c-cam-1", text: "Frame scene 1 a bit closer", atSec: 1, format: "long", spot: { kind: "point", x: 0.5, y: 0.5 } });
  const rebuildTools = chatToolsOf(rebuildFilm.id);
  const designFile = path.join(rebuildFilm.pkg, "design/design.json");
  const design = JSON.parse(fs.readFileSync(designFile, "utf8")) as { camera: Array<{ zoom?: number }>; brief: { concept: string } };
  design.camera[0].zoom = (design.camera[0].zoom ?? 1) * 1.15;
  assert.equal((await rebuildTools.aideos_write_file.handler({ filmId: rebuildFilm.id, path: "design/design.json", content: JSON.stringify(design, null, 2) }, {})).isError, undefined);
  const built = await rebuildTools.aideos_design_build.handler({ filmId: rebuildFilm.id }, {});
  assert.equal(built.isError, undefined, String(built.content[0]?.text));
  const after = readStoredFilm(rebuildFilm.id)!.film;
  const change = describeChange(before, after, []);
  assert.ok(change, "rebuilt camera must report a real change in the film");
  const message = {
    id: "m-cam-1",
    at: new Date().toISOString(),
    text: "Comment 1 at 0:01: Frame scene 1 a bit closer",
    pictures: [],
    state: "answered" as const,
    comments: [{ number: 1, id: "c-cam-1", text: "Frame scene 1 a bit closer", atSec: 1, format: "long" as const, spot: { kind: "point" as const, x: 0.5, y: 0.5 } }],
    carriedOut: [1],
    change: { ...change, afterRev: readStoredFilm(rebuildFilm.id)!.rev },
  };
  markSent(rebuildFilm.id, ["c-cam-1"], message.id);
  assert.equal(showComments(rebuildFilm.id, [message]).comments[0].state, "done");
  const undoneMessage = { ...message, change: { ...message.change, undone: true } };
  assert.equal(showComments(rebuildFilm.id, [undoneMessage]).comments[0].state, "open");
});

test("broken drawings are refused, drawing-in-film checks work for any write tool, rules hash resends updated rules, and new films do not get the older-film note", async (t) => {
  const { id, pkg } = filmFrom(t, "speculative-decoding-designed", "chat-guards");
  patchFixtureId(pkg, id, "speculative-decoding-designed");
  assert.equal(buildDesign(id, "agent").state, "passed");

  // 1) Breaking an id in a drawing the film uses is refused and the original bytes stay intact.
  const film = readStoredFilm(id)!.film;
  const usedSvgRel = [film.scene?.background, ...(film.scene?.props ?? [])]
    .map((asset) => (asset && "svgSource" in asset ? asset.svgSource : undefined))
    .find((src): src is string => Boolean(src && src.endsWith(".svg")))!;
  const relPath = usedSvgRel.replace(`videos/${id}/`, "");
  assert.equal(isDrawingInFilm(film, id, relPath), true);
  assert.equal(isDrawingInFilm(film, id, "visuals/unused-new.svg"), false);
  const fullSvg = path.join(pkg, relPath);
  const origSvg = fs.readFileSync(fullSvg, "utf8");
  const firstId = /id="([^"]+)"/.exec(origSvg)?.[1];
  if (firstId) {
    assert.throws(() => writeDesignFile(id, relPath, origSvg.replace(`id="${firstId}"`, "")), /does not work with this drawing/);
    assert.equal(fs.readFileSync(fullSvg, "utf8"), origSvg);
  }

  // 3) Rules hash changes with paints capability, and continued sessions resend when replacedRules is true.
  assert.notEqual(chatRulesHash(true), chatRulesHash(false));
  const msg = { id: "m-rules", at: new Date().toISOString(), text: "Hello", pictures: [], state: "working" as const };
  const resent = chatPrompt(film, msg, [], true, { paints: true, replacedRules: true });
  assert.match(resent, /These updated rules replace the earlier rules/);
  assert.match(resent, /Never place a bare dark square/);
  const unchanged = chatPrompt(film, msg, [], true, { paints: true, replacedRules: false });
  assert.doesNotMatch(unchanged, /These updated rules replace/);

  // 7) A new valid film whose rebuild fails through the agent's own mistake must NOT get the older-film note.
  const tools = chatToolsOf(id);
  const designFile = path.join(pkg, "design/design.json");
  const design = JSON.parse(fs.readFileSync(designFile, "utf8")) as { camera: Array<{ at: string }> };
  design.camera[0].at = "does-not-exist";
  fs.writeFileSync(designFile, JSON.stringify(design, null, 2));
  const failed = await tools.aideos_design_build.handler({ filmId: id }, {});
  assert.equal(failed.isError, true);
  assert.doesNotMatch(String(failed.content[0]?.text), /older version/i);
});

test("owner volume level on a default soundtrack survives a rebuild", async (t) => {
  const { id, pkg } = filmFrom(t, "speculative-decoding-designed", "chat-default-level");
  patchFixtureId(pkg, id, "speculative-decoding-designed");
  const library = loadAudioLibrary();
  const hasCachedMusic = library.items.some((i) => i.kind === "music" && verifyAudioItem(i).status === "valid");
  if (!hasCachedMusic) return;

  const wav = Buffer.alloc(44 + 16000);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(16000, 40);
  const wp = path.join(pkg, "assets/owner-track.wav");
  fs.mkdirSync(path.dirname(wp), { recursive: true });
  fs.writeFileSync(wp, wav);
  for (const file of [path.join(pkg, "film.json"), path.join(pkg, "design/base-film.json")]) {
    const f = JSON.parse(fs.readFileSync(file, "utf8")) as { voiceover?: { src?: string } };
    if (f.voiceover) f.voiceover.src = `videos/${id}/assets/owner-track.wav`;
    fs.writeFileSync(file, JSON.stringify(f, null, 2));
  }
  assert.equal(buildDesign(id, "agent").state, "passed");

  const cur = readStoredFilm(id)!;
  const scored = scoreDefaultSoundtrack({ ...cur.film, soundtrack: undefined }, "long", library);
  // Owner sets music to 40% and mutes the first effect on the default score.
  const tuned = {
    ...scored,
    soundtrack: {
      ...scored.soundtrack!,
      sections: scored.soundtrack!.sections.map((s) => ({ ...s, volume: 0.4 })),
      sfx: scored.soundtrack!.sfx.map((e, i) => (i === 0 ? { ...e, volume: 0 } : e)),
    },
  };
  writeFilm(id, tuned, { owner: true, baseRev: cur.rev });

  const designFile = path.join(pkg, "design/design.json");
  const design = JSON.parse(fs.readFileSync(designFile, "utf8")) as { soundtrack?: unknown; brief: { concept: string } };
  delete design.soundtrack;
  design.brief.concept = "Camera tweak after owner tuned default soundtrack.";
  fs.writeFileSync(designFile, JSON.stringify(design, null, 2));
  const rebuilt = buildDesign(id, "agent");
  assert.equal(rebuilt.state, "passed", rebuilt.errors.join("\n"));

  const after = readStoredFilm(id)!.film;
  assert.ok(after.soundtrack?.defaultScore);
  assert.ok(after.soundtrack!.sections.every((s) => s.volume === 0.4), "music level 40% must survive rebuild");
  assert.equal(after.soundtrack!.sfx[0]?.volume, 0, "muted first effect must survive rebuild");
});
