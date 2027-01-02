/**
 * File Description: Tests for building a film again from the Studio chat, as the owner meets it: their own edits stay, a clash changes nothing and names both versions, a failed or unfinished build takes back only the agent's files, one Undo gives back every file, the music AIDeos chose follows the new timing with the levels the owner set, a drawing that would break the film is refused, an old conversation learns the new rules, and a painted picture comes only from the run's own folder. A stand-in claude works through the real tools.
 * Inputs and outputs: copies of fixture packages in the throwaway videos directory, messages to the chat -> the film's files and what the panel shows.
 * Used by: npm test (found by glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../../src/dl/convertFilm";
import { DEFAULT_CAPTION_PLACEMENT_BY_FORMAT } from "../../src/dl/captionPlacement";
import { soundtrackMixDefault, type Film } from "../../src/dl/schema";
import { loadAudioLibrary } from "../audioLibrary/library";
import { prepareDefaultSoundtrack, scoreDefaultSoundtrack } from "../defaultSoundtrack";
import { buildDesign } from "../designSpec/build";
import { designInputHash } from "../designSpec/buildRecord";
import { rebuildStudioSoundtrack } from "../designSpec/soundtrackStudio";
import { createChatMcpServer } from "../mcp/chatTools";
import { addPicture, pictureTakes, pinPictureTake } from "../pictures/cli";
import { encodePng } from "../pictures/png";
import { REPO_ROOT } from "../paths";
import { buildFilmPartsFromScript, isDesigned, withBuiltScenes } from "../scriptToFilm";
import { changeFilm, readFilm, readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { writeFilm as studioSave } from "../server/studioFilms";
import { chatDesk } from "../testSupport/chatDesk";
import { designedFilm, filesOf, voiceWav } from "../testSupport/designedFilm";
import { closeLeftWork } from "../team/studioTeam";
import { filmFrom } from "../testSupport/fixtureFilms";
import { picturesFilm, pngFile } from "../testSupport/pictureFixtures";
import { describeChange } from "./changes";
import { addComment } from "./comments";
import { readConversation, writeConversation } from "./store";
import { sendComments, sendMessage, undoMessage, viewChat } from "./chat";

type Step = [tool: string, input: unknown];
interface Design { accent?: string; brief: { concept: string }; camera: Array<{ at: string; zoom?: number }>; clips: Array<{ id: string; start: string | number; end: string | number }>; soundtrack?: unknown }

// The desk with the designed film on it.
async function rebuildDesk(t: test.TestContext) {
  const desk = await chatDesk(t, () => designedFilm(t));
  const read = (rel: string) => fs.readFileSync(path.join(desk.pkg, rel), "utf8");
  // The design with one change in it, as the agent would write it.
  const designWith = (change: (design: Design) => void): string => {
    const design = JSON.parse(read("design/design.json")) as Design;
    change(design);
    return JSON.stringify(design, null, 2);
  };
  const write = (rel: string, content: string): Step => ["aideos_write_file", { path: rel, content }];
  const build: Step = ["aideos_design_build", {}];
  return { ...desk, read, designWith, write, build, use: (...steps: Step[]) => desk.say(`use the tools ${JSON.stringify(steps)}`), stored: () => readStoredFilm(desk.film)! };
}

const closer = (design: Design) => { design.camera[2].zoom = 1.06; };

test("a camera change builds the film again, and one Undo gives back every file byte for byte", async (t) => {
  const { film, pkg, use, write, build, designWith, stored } = await rebuildDesk(t);
  const before = filesOf(pkg), camera = stored().film.scene?.camera;
  const message = await use(write("design/design.json", designWith(closer)), build);
  assert.equal(message.state, "answered", String(message.error));
  assert.match(message.answer ?? "", /PASS/);
  assert.notDeepEqual(stored().film.scene?.camera, camera);
  assert.ok(message.change);
  undoMessage(film, message.id);
  assert.deepEqual(filesOf(pkg), before);
});

test("Undo still works after an edit that was itself taken back, and then the next change finds no edit of the owner", async (t) => {
  const { film, pkg, use, write, build, designWith, stored } = await rebuildDesk(t);
  const before = filesOf(pkg);
  const recolour = (colour: string) => write("design/design.json", designWith((design) => { design.accent = colour; }));
  const message = await use(recolour("#654321"), build);
  assert.match(message.answer ?? "", /PASS/);
  // The Studio saves the edit and then the film from before it, in its own writing.
  const { film: made, text } = stored();
  studioSave(film, { ...made, title: "Tried" }, { owner: true, baseRev: stored().rev });
  studioSave(film, JSON.parse(JSON.stringify(made)) as Film, { owner: true, baseRev: stored().rev });
  fs.writeFileSync(path.join(pkg, "film.json"), `${stored().text}\n`);
  assert.notEqual(stored().text, text, "the same film in other bytes");
  undoMessage(film, message.id);
  assert.deepEqual(filesOf(pkg), before);
  assert.match((await use(recolour("#123456"), build)).answer ?? "", /PASS/);
});

test("what the owner changed stays through a rebuild: title, line, cut and caption place", async (t) => {
  const { film, use, write, build, designWith, stored } = await rebuildDesk(t);
  const { film: was, rev } = stored();
  writeFilm(film, {
    ...was, title: "Owner Custom Title",
    captionPlacement: { ...was.captionPlacement, long: { ...DEFAULT_CAPTION_PLACEMENT_BY_FORMAT.long, locked: true } },
    shots: was.shots.map((shot, i) => (i === 0 ? { ...shot, scriptText: "Owner custom line.", dur: shot.dur + 0.5 } : shot)),
  }, { owner: true, baseRev: rev });
  const message = await use(write("design/design.json", designWith((design) => { design.brief.concept = "Another idea."; })), build);
  assert.match(message.answer ?? "", /PASS/);
  const after = stored().film;
  assert.equal(after.title, "Owner Custom Title");
  assert.equal(after.shots[0].scriptText, "Owner custom line.");
  assert.equal(after.shots[0].dur, was.shots[0].dur + 0.5);
  assert.equal(after.captionPlacement?.long?.locked, true);
});

test("a clash changes nothing, and the agent is told both versions and to ask the owner", async (t) => {
  const { film, read, use, write, build, designWith, stored } = await rebuildDesk(t);
  writeFilm(film, { ...stored().film, accent: "#123456" }, { owner: true, baseRev: stored().rev });
  const [filmBefore, designBefore] = [read("film.json"), read("design/design.json")];
  const message = await use(write("design/design.json", designWith((design) => { design.accent = "#654321"; })), build);
  assert.match(message.answer ?? "", /#123456[^]*#654321[^]*aideos_ask_owner/);
  assert.doesNotMatch(message.answer ?? "", /older version/);
  assert.equal(read("film.json"), filmBefore);
  assert.equal(read("design/design.json"), designBefore, "the design that belongs to the film is back");
  assert.equal(message.change, undefined);
});

test("a build that fails in the second step takes back only that step", async (t) => {
  const { read, use, write, build, designWith, stored } = await rebuildDesk(t);
  const good = designWith(closer);
  const message = await use(
    write("design/design.json", good), build,
    write("design/design.json", good.replace('"at": "beat-03"', '"at": "no-such-beat"')), write("visuals/unused.svg", "<svg/>"), build,
  );
  assert.match(message.answer ?? "", /PASS[^]*FAIL[^]*were taken back/);
  assert.doesNotMatch(message.answer ?? "", /older version/, "the film was fine; the change was wrong");
  assert.equal(read("design/design.json"), good);
  assert.throws(() => read("visuals/unused.svg"), /ENOENT/);
  assert.equal(JSON.parse(read("design/status.json")).state, "passed", "the record of the last good build is back too");
  assert.ok(message.change, "the first step is in the film and can be undone");
  assert.equal(stored().film.scene?.camera?.keyframes.some(({ zoom }) => zoom === 1.06), true);
});

test("an edit the owner saves while a build fails is never taken back", async (t) => {
  const { film, pkg, bin, runner, read, write, build, designWith, stored, last } = await rebuildDesk(t);
  const bad = designWith((design) => { design.brief.concept = "The owner's idea."; design.camera[1].at = "no-such-beat"; });
  const steps: Step[] = [["wait for", "go-on"], write("design/design.json", bad), build];
  sendMessage(film, { id: "m-owner-meanwhile", text: `use the tools ${JSON.stringify(steps)}`, pictures: [] }, runner);
  while (!fs.existsSync(path.join(bin, "waiting-for-go-on"))) await new Promise((resolve) => setTimeout(resolve, 20));
  const own = read("visuals/chip.svg").replace("</svg>", "<!-- the owner's --></svg>");
  writeFilm(film, { ...stored().film, title: "Saved meanwhile" }, { owner: true, baseRev: stored().rev });
  fs.writeFileSync(path.join(pkg, "visuals/chip.svg"), own);
  const ownDesign = designWith((design) => { design.brief.concept = "The owner's idea."; });
  fs.writeFileSync(path.join(pkg, "design/design.json"), ownDesign);
  fs.writeFileSync(path.join(bin, "go-on"), "");
  await runner.whenIdle();
  assert.match(last().answer ?? "", /FAIL[^]*were taken back/);
  assert.equal(stored().film.title, "Saved meanwhile");
  assert.equal(read("visuals/chip.svg"), own);
  assert.equal(read("design/design.json"), ownDesign);
});

test("a design written but never built does not stay behind", async (t) => {
  const { pkg, use, write, designWith } = await rebuildDesk(t);
  const before = filesOf(pkg);
  const message = await use(write("design/design.json", designWith(closer)), write("visuals/new-one.svg", "<svg/>"));
  assert.equal(message.change, undefined);
  assert.deepEqual(filesOf(pkg), before);
});

test("a Studio that was killed in the middle of a message: the next one takes the unbuilt design back", async (t) => {
  const { film, pkg, runner, read, designWith, write } = await rebuildDesk(t);
  const good = read("design/design.json"), half = designWith(closer), killed = `${pkg}-killed`;
  t.after(() => fs.rmSync(killed, { recursive: true, force: true }));
  sendMessage(film, { id: "m-killed", text: `use the tools ${JSON.stringify([write("design/design.json", half), ["wait for", "never"]])}`, pictures: [] }, runner);
  while (!fs.existsSync(path.join(pkg, "chat/unbuilt.json"))) await new Promise((resolve) => setTimeout(resolve, 20));
  // What the disk holds at the moment of the kill.
  fs.cpSync(pkg, killed, { recursive: true });
  runner.cancel("m-killed");
  await runner.whenIdle();
  assert.deepEqual([read("design/design.json"), fs.existsSync(path.join(pkg, "chat/unbuilt.json"))], [good, false]);

  fs.rmSync(pkg, { recursive: true, force: true });
  fs.cpSync(killed, pkg, { recursive: true });
  assert.equal(read("design/design.json"), half);
  closeLeftWork();
  assert.equal(read("design/design.json"), good);
});

test("a drawing of the film shows at once with either tool, and one that would break the film is refused with either", async (t) => {
  const { film, read, use, write } = await rebuildDesk(t);
  const chip = read("visuals/chip.svg"), other = chip.replace("</svg>", "<!-- other --></svg>");
  const message = await use(write("visuals/chip.svg", other));
  assert.equal(read("visuals/chip.svg"), other, "it is not taken back at the end");
  assert.ok(message.change, "the owner reads that the film changed");
  undoMessage(film, message.id);
  assert.equal(read("visuals/chip.svg"), chip);
  const broken = chip.replace('id="chip"', 'id="lost"');
  assert.notEqual(broken, chip);
  const refused = await use(write("visuals/chip.svg", broken), ["aideos_change_file", { path: "visuals/chip.svg", changes: [{ old: 'id="chip"', new: 'id="lost"' }] }]);
  assert.equal((refused.answer ?? "").match(/refused: .*does not work with this drawing/g)?.length, 2, String(refused.answer));
  assert.equal(read("visuals/chip.svg"), chip);
  assert.equal(refused.change, undefined);
});

test("only a film whose own design no longer passes is called old", async (t) => {
  const { film, pkg, read, use, write, build, designWith } = await rebuildDesk(t);
  // What an older version accepted, today's check refuses.
  fs.writeFileSync(path.join(pkg, "design/design.json"), designWith((design) => { design.camera[1].at = "no-such-beat"; }));
  fs.writeFileSync(path.join(pkg, "design/status.json"), JSON.stringify({ ...JSON.parse(read("design/status.json")), inputHash: designInputHash(film) }));
  const message = await use(write("design/design.json", designWith(closer)), build);
  assert.match(message.answer ?? "", /FAIL[^]*older version/);
});

test("a conversation begun under earlier rules gets the new ones once, in its own session", async (t) => {
  const { film, say, calls } = await rebuildDesk(t);
  await say("hello");
  await say("hello again");
  assert.doesNotMatch(calls()[1].prompt, /HOW TO WORK/, "rules it knows are not sent again");
  const conversation = readConversation(film);
  delete conversation.session!.rulesHash;
  writeConversation(film, conversation);
  await say("and again");
  assert.match(calls()[2].prompt, /These rules replace the earlier ones[^]*HOW TO WORK[^]*aideos_design_build/);
  assert.equal(calls()[2].args[calls()[2].args.indexOf("--resume") + 1], conversation.session!.id, "the conversation goes on");
  await say("once more");
  assert.doesNotMatch(calls()[3].prompt, /HOW TO WORK/);
});

// Gives the film the music and effects AIDeos chooses itself, as every finished film has them.
async function scored(film: string): Promise<Film> {
  return changeFilm(film, (now) => prepareDefaultSoundtrack(now, "long", assert.fail), { owner: false, generated: true });
}
const levels = (film: Film) => film.soundtrack!.sections.map(({ volume }) => volume);

test("music and effects AIDeos chose are chosen again for the new timing, also after the owner saved something else", async (t) => {
  const { film, read, use, write, build, designWith, stored } = await rebuildDesk(t);
  const before = await scored(film);
  assert.ok(before.soundtrack?.defaultScore && before.soundtrack.sfx.length > 0);
  const layered = convertFilmToLayeredFilm(before);
  studioSave(film, convertLayeredFilmToFilm({ ...layered, title: "My title" }, before), { owner: true, baseRev: stored().rev });
  assert.equal("soundtrack" in JSON.parse(read("design/design.json")), false, "a title is no choice of music");
  const message = await use(write("design/design.json", designWith((design) => { design.camera[2].at = "beat-04@0.3"; })), build);
  assert.match(message.answer ?? "", /PASS/);
  const after = stored().film;
  assert.equal(after.title, "My title");
  assert.ok(after.soundtrack?.defaultScore);
  assert.notDeepEqual(after.soundtrack!.sfx.map(({ timeSec }) => timeSec), before.soundtrack.sfx.map(({ timeSec }) => timeSec));
  const { soundtrack: _old, ...silent } = after;
  assert.deepEqual(after.soundtrack!.sfx, scoreDefaultSoundtrack(silent, "long").soundtrack!.sfx);
});

test("the owner's own levels stay through a camera change, set in the Mix panel or on the timeline", async (t) => {
  const { film, use, write, build, designWith, stored } = await rebuildDesk(t);
  const before = await scored(film);
  studioSave(film, await rebuildStudioSoundtrack(before, { kind: "level", channel: "music", volume: 0.4 }, "long"), { owner: true, baseRev: stored().rev });
  assert.match((await use(write("design/design.json", designWith(closer)), build)).answer ?? "", /PASS/);
  assert.ok(levels(stored().film).every((volume) => volume === 0.4), String(levels(stored().film)));

  const second = await rebuildDesk(t);
  const chosen = await scored(second.film);
  const layered = convertFilmToLayeredFilm(chosen);
  const clips = layered.clips.map((clip) => (/^clip-music-section-/.test(clip.id) ? { ...clip, volume: 0.4 } : clip.id === "clip-soundtrack-sfx-1" ? { ...clip, volume: 0 } : clip));
  // As the chat's own edit steps save it, which leaves the design alone.
  writeFilm(second.film, convertLayeredFilmToFilm({ ...layered, clips }, chosen), { owner: false, baseRev: second.stored().rev });
  assert.match((await second.use(second.write("design/design.json", second.designWith(closer)), second.build)).answer ?? "", /PASS/);
  const after = second.stored().film;
  assert.ok(levels(after).every((volume) => volume === 0.4), String(levels(after)));
  assert.equal(after.soundtrack!.sfx[1].volume, 0, "the effect that was switched off stays off");
  assert.equal(after.soundtrack!.sfx.length, chosen.soundtrack!.sfx.length);
});

test("the owner can swap in any library music track regardless of its suggested roles", async (t) => {
  const { film } = await rebuildDesk(t);
  const before = await scored(film);
  const tensionFilm: Film = {
    ...before,
    soundtrack: {
      ...before.soundtrack!,
      sections: before.soundtrack!.sections.map((section, index) => (index === 0 ? { ...section, role: "tension" } : section)),
    },
  };
  // test-music-a has roles ["hook", "explain", "payoff", "outro", "reel"] (no "tension"); roles are advice, not a rule.
  const swapped = await rebuildStudioSoundtrack(tensionFilm, { kind: "swap", section: 0, item: "test-music-a" }, "long");
  assert.equal(swapped.soundtrack!.sections[0].item, "test-music-a");
  assert.equal(swapped.soundtrack!.sections[0].role, "tension");
});

test("a soundtrack somebody wrote stays as it is through a rebuild", async (t) => {
  const { film, use, write, build, designWith, stored } = await rebuildDesk(t);
  const library = loadAudioLibrary(), item = (kind: "music" | "sfx") => library.items.find((one) => one.kind === kind)!.id;
  const src = `videos/${film}/assets/voice.wav`;
  writeFilm(film, { ...stored().film, soundtrack: {
    sections: [{ role: "explain", item: item("music"), src, from: 0, to: 1, offsetSec: 0, crossfadeSec: 0, volume: 0.7, duckUnderVoiceover: true }],
    sfx: [{ item: item("sfx"), src, timeSec: 0.5, gainDb: -1, volume: 1 }], speech: [], mix: soundtrackMixDefault, credits: ["Owner"],
  } }, { owner: true, baseRev: stored().rev });
  const { sections, sfx } = stored().film.soundtrack!;
  assert.match((await use(write("design/design.json", designWith(closer)), build)).answer ?? "", /PASS/);
  assert.deepEqual([stored().film.soundtrack!.sections, stored().film.soundtrack!.sfx], [sections, sfx]);
  assert.equal(stored().film.soundtrack!.defaultScore, undefined);
});

test("the owner moved a sound, and the design adds another one: both are in the film", async (t) => {
  const { film, use, write, build, designWith, stored } = await rebuildDesk(t);
  const sounds = (...sfx: Array<{ item: string; at: string }>) => write("design/design.json", designWith((design) => { design.soundtrack = { sections: [], sfx }; }));
  const old = [{ item: "shut-lock", at: "beat-02@0.5" }, { item: "whoosh-soft", at: "beat-03@0.5" }];
  assert.match((await use(sounds(...old), build)).answer ?? "", /PASS/);
  const { film: made, rev } = stored(), [lock, whoosh] = made.soundtrack!.sfx;
  // Before the others and of a kind that is there already, so neither its place in the list nor its name tells it apart.
  writeFilm(film, { ...made, soundtrack: { ...made.soundtrack!, sfx: [lock, { ...whoosh, timeSec: whoosh.timeSec + 1 }] } }, { owner: false, baseRev: rev });
  const message = await use(sounds({ item: "whoosh-soft", at: "beat-01@0.5" }, ...old), build);
  assert.match(message.answer ?? "", /PASS/);
  const after = stored().film.soundtrack!.sfx;
  assert.equal(after.length, 3);
  assert.deepEqual(after.slice(1).map(({ item, timeSec }) => [item, timeSec]), [["shut-lock", lock.timeSec], ["whoosh-soft", whoosh.timeSec + 1]]);
});

test("after a clash the owner chooses the new version, and it is carried out; without a question nothing of theirs is replaced", async (t) => {
  const { film, use, write, build, designWith, stored } = await rebuildDesk(t);
  const zoom = () => stored().film.scene!.camera!.keyframes[2].zoom;
  const now = stored(), camera = structuredClone(now.film.scene!);
  camera.camera!.keyframes[2].zoom = 1.2;
  writeFilm(film, { ...now.film, title: "Owner Custom Title", scene: camera }, { owner: true, baseRev: now.rev });
  const again: Step[] = [write("design/design.json", designWith(closer)), ["aideos_design_build", { ownerChoseNew: true }]];
  assert.match((await use(...again)).answer ?? "", /nobody asked/, "the owner was never asked");
  assert.equal(zoom(), 1.2);
  assert.match((await use(write("design/design.json", designWith(closer)), build, ["aideos_ask_owner", { answers: ["The new one", "Mine"] }])).answer ?? "", /FAIL[^]*ownerChoseNew/);
  assert.match((await use(...again)).answer ?? "", /PASS/);
  assert.equal(zoom(), 1.06);
  assert.equal(stored().film.title, "Owner Custom Title", "what did not clash stays");
});

// The desk with a film finished before transition sounds had a setting of their own: its design chose the sound, somebody speaks over it, and the setting is missing.
async function finishedEarlier(t: test.TestContext, sound: string) {
  const desk = await rebuildDesk(t);
  fs.writeFileSync(path.join(desk.pkg, "assets/voice.wav"), voiceWav(60, 8000));
  fs.writeFileSync(path.join(desk.pkg, "design/design.json"), desk.designWith((design) => {
    design.soundtrack = { sections: [], sfx: [{ item: sound, at: "beat-02@0.5" }] };
  }));
  const built = buildDesign(desk.film, "agent");
  assert.equal(built.state, "passed", built.errors.join("\n"));
  const { film, rev } = desk.stored(), soundtrack = film.soundtrack!;
  assert.ok(soundtrack.speech.length > 0);
  const { transitionDuckDb, ...mix } = soundtrack.mix;
  assert.equal(transitionDuckDb, 0, "a film made now has the setting");
  const earlier = { ...film, soundtrack: { ...soundtrack, mix } };
  writeFilm(desk.film, earlier, { owner: false, baseRev: rev, uneditedFilm: earlier });
  return desk;
}

test("a camera change in a film finished earlier leaves its sounds alone, and the card does not name them", async (t) => {
  const { use, write, build, designWith, stored } = await finishedEarlier(t, "whoosh-soft");
  const message = await use(write("design/design.json", designWith(closer)), build);
  assert.match(message.answer ?? "", /PASS/);
  assert.equal(stored().film.soundtrack!.mix.transitionDuckDb, undefined, "the transition still steps back under the voice as far as the music");
  assert.ok(message.change);
  assert.doesNotMatch(message.change.title, /music/);
});

test("scenes built from the script take the design out of the film, and saving the film as it was gives back every file", async (t) => {
  const { film: id, pkg, stored } = await finishedEarlier(t, "whoosh-soft");
  const save = (film: Film) => { studioSave(id, film, { owner: true, baseRev: stored().rev }); };
  const design = filesOf(pkg)["design/design.json"], designed = stored().film;
  save(designed);
  const before = filesOf(pkg);
  assert.equal(before["design/design.json"], design, "sounds the design already gives are not written into it again");
  assert.equal(isDesigned(designed), true);
  save(withBuiltScenes(designed, buildFilmPartsFromScript("## Part 1\n[NARRATION]\nPaper moves over the table and stays in your hands for a while.\n\n## Part 2\n[NARRATION]\nThen the lamp goes out and the room is quiet again.\n")));
  assert.equal(isDesigned(stored().film), false);
  assert.equal(filesOf(pkg)["design/design.json"], design, "its cues still name the shots of the design");
  save(designed);
  assert.deepEqual(filesOf(pkg), before);
});

test("the card names the sounds only when something is heard differently", async (t) => {
  const { stored } = await finishedEarlier(t, "whoosh-soft");
  const was = stored().film;
  const speech = [{ startSec: 0, endSec: 60 }];
  const sounds = (item: string, mix: object = {}, spoken = speech, event = "camera-pan"): Film => ({ ...was, soundtrack: {
    ...was.soundtrack!, speech: spoken, sfx: [{ item, timeSec: 2, gainDb: 0, event }], mix: { ...was.soundtrack!.mix, ...mix },
  } });
  const written = { transitionDuckDb: 0 };
  assert.equal(describeChange(sounds("shut-lock"), sounds("shut-lock", written)), null, "no sound of the film uses the setting");
  assert.equal(describeChange(sounds("whoosh-soft", {}, []), sounds("whoosh-soft", written, [])), null, "nobody speaks over the transition");
  assert.equal(describeChange(sounds("whoosh-soft"), sounds("whoosh-soft", { transitionDuckDb: -18 })), null, "the default written out");
  assert.equal(describeChange(sounds("shut-lock"), sounds("shut-lock", {}, speech, "scene-change")), null, "a label is not heard");
  assert.equal(describeChange(sounds("whoosh-soft"), sounds("whoosh-soft", written))?.title, "The music and sounds", "a transition under the voice is louder now");
  assert.equal(describeChange(sounds("shut-lock"), sounds("shut-lock", { duckDb: -12 }))?.title, "The music and sounds");
});

test("a comment can ask for a camera change: it is done when the film shows it there, and open again after Undo", async (t) => {
  const { film, runner, write, build, designWith } = await rebuildDesk(t);
  const design = designWith((one) => { one.camera[0].zoom = 1.05; one.camera[1].zoom = 1.05; });
  const steps: Step[] = [write("design/design.json", design), build, ["aideos_comments_done", { numbers: [1] }]];
  addComment(film, { id: "c-camera", text: `use the tools ${JSON.stringify(steps)}`, atSec: 1, format: "long", spot: { kind: "point", x: 0.5, y: 0.5 } });
  sendComments(film, "m-camera", ["c-camera"], runner);
  await runner.whenIdle();
  assert.equal(viewChat(film, runner).comments[0].state, "done", viewChat(film, runner).messages[0].answer ?? "");
  undoMessage(film, "m-camera");
  assert.equal(viewChat(film, runner).comments[0].state, "open");
});

// The desk with a film that shows pictures, whose orb has a second take that is not the chosen one.
async function pictureDesk(t: test.TestContext) {
  const desk = await chatDesk(t, () => {
    const { id, pkg } = picturesFilm(t, "chat-takes");
    const file = path.join(pkg, "film.json");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").split("pictures-stage").join(id));
    // The stored files and not newly drawn ones: another JavaScript engine packs a PNG into other bytes, and the design names the hash.
    fs.cpSync(path.join(REPO_ROOT, "backend/testSupport/fixtures/packages/pictures-stage/visuals/generated"), path.join(pkg, "visuals/generated"), { recursive: true });
    addPicture(id, "orb", pngFile(t, "chip").file, { seconds: 1, replace: true });
    pinPictureTake(id, "orb", 1);
    const built = buildDesign(id, "agent");
    assert.equal(built.state, "passed", built.errors.join("\n"));
    return { film: id, pkg };
  });
  const takes = () => pictureTakes(desk.film, "orb").map(({ take, current, pinned }) => ({ take, current, pinned }));
  return { ...desk, takes, use: (...steps: Step[]) => desk.say(`use the tools ${JSON.stringify(steps)}`) };
}
const picturesOf = (pkg: string) => Object.fromEntries(Object.entries(filesOf(pkg)).filter(([name]) => name.startsWith("visuals/generated/")));
// An image nobody has stored yet.
const otherImage = (pkg: string): string => {
  const file = path.join(pkg, "other.png");
  fs.writeFileSync(file, encodePng({ width: 2, height: 2, rgba: new Uint8Array(16) }));
  return file;
};

test("the chosen take goes back after a failed build, after a stopped run and after one that never built", async (t) => {
  const { film, pkg, bin, runner, use, takes } = await pictureDesk(t);
  const first = [{ take: 1, current: true, pinned: true }, { take: 2, current: false, pinned: false }];
  assert.deepEqual(takes(), first);
  const pin: Step = ["aideos_pin_take", { pictureId: "orb", take: 2 }];
  const design = fs.readFileSync(path.join(pkg, "design/design.json"), "utf8");
  const failed = await use(pin, ["aideos_write_file", { path: "design/design.json", content: design.replace('"at": "orb@0.5"', '"at": "no-such-beat"') }], ["aideos_design_build", {}]);
  assert.match(failed.answer ?? "", /FAIL[^]*also the choice of a picture, were taken back/);
  assert.deepEqual(takes(), first);
  await use(pin);
  assert.deepEqual(takes(), first);
  sendMessage(film, { id: "m-stopped", text: `use the tools ${JSON.stringify([pin, ["wait for", "never"]])}`, pictures: [] }, runner);
  while (!fs.existsSync(path.join(bin, "waiting-for-never"))) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(takes()[1].current, true);
  runner.cancel("m-stopped");
  await runner.whenIdle();
  assert.deepEqual(takes(), first);
  assert.equal(buildDesign(film, "agent", { checkOnly: true }).state, "passed", "the film can still be drawn and built");
});

test("Undo brings the chosen take back and deletes no picture, also one that came from outside meanwhile", async (t) => {
  const { film, pkg, use, takes } = await pictureDesk(t);
  const before = filesOf(pkg);
  const message = await use(["aideos_pin_take", { pictureId: "orb", take: 2 }], ["aideos_design_build", {}]);
  assert.match(message.answer ?? "", /PASS/);
  assert.deepEqual(takes().map(({ current }) => current), [false, true]);
  addPicture(film, "orb", otherImage(pkg), { seconds: 1, replace: true });
  fs.writeFileSync(path.join(pkg, "visuals/generated/from-elsewhere.png"), "x");
  fs.rmSync(path.join(pkg, "visuals/generated", Object.keys(before).find((name) => name.includes("generated/"))!.split("/").pop()!));
  const present = Object.keys(picturesOf(pkg));
  undoMessage(film, message.id);
  const after = filesOf(pkg);
  for (const [name, bytes] of Object.entries(before)) assert.equal(after[name], bytes, name);
  for (const name of present) assert.ok(name in after, name);
  assert.deepEqual(takes(), [{ take: 1, current: true, pinned: true }, { take: 2, current: false, pinned: false }, { take: 3, current: false, pinned: false }]);
});

test("Undo with a copy an earlier Studio made leaves the pictures and both records as they are", async (t) => {
  const { film, pkg, say, accent } = await pictureDesk(t);
  const colour = accent();
  const message = await say("make it orange");
  const copy = path.join(pkg, "chat/before", message.id);
  const { text, handEdited } = JSON.parse(fs.readFileSync(path.join(copy, "before.json"), "utf8"));
  fs.writeFileSync(path.join(copy, "before.json"), JSON.stringify({ text, handEdited }));
  for (const rel of ["visuals/generated", "design/unedited-film.json", "design/status.json"]) fs.rmSync(path.join(copy, rel), { recursive: true });
  const now = filesOf(pkg);
  undoMessage(film, message.id);
  assert.equal(accent(), colour);
  const { "film.json": _changed, ...rest } = now, { "film.json": _back, ...after } = filesOf(pkg);
  assert.deepEqual(after, rest);
});

test("the chat takes painted pictures only from its run's folder, and no video clips", async (t) => {
  const { id, pkg } = filmFrom(t, "pictures-stage", "chat-picture");
  fs.writeFileSync(path.join(pkg, "film.json"), fs.readFileSync(path.join(pkg, "film.json"), "utf8").split("pictures-stage").join(id));
  const [run, outside] = ["run", "outside"].map((name) => path.join(pkg, name));
  for (const dir of [run, outside]) {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "a.png"), encodePng({ width: 2, height: 2, rgba: new Uint8Array(16) }));
  }
  const server = createChatMcpServer(id, { handoverDirs: [run] });
  const tools = (server as unknown as { _registeredTools: Record<string, { handler: (args: object, extra: object) => Promise<{ content: Array<{ text?: string }>; isError?: boolean }> }> })._registeredTools;
  assert.equal(tools.aideos_add_clip, undefined);
  const add = (dir: string) => tools.aideos_add_picture.handler({ filmId: id, pictureId: "orb", file: path.join(dir, "a.png") }, {});
  assert.match(String((await add(outside)).content[0].text), /outside this run's folder/);
  assert.equal((await add(run)).isError, undefined);
  assert.ok(readFilm(id));
});

test("aideos_design_build fills default music and sound effects on a new Studio film that has no defaultScore yet", async (t) => {
  const { film, pkg, use, write, build, designWith, stored } = await rebuildDesk(t);
  // Start undesigned with no prior build record or soundtrack, matching a brand-new film created in Studio.
  fs.rmSync(path.join(pkg, "design/base-film.json"), { force: true });
  const { scene: _sc, design: _de, soundtrack: _s, music: _m, audio: _a, sfx: _sfx, ...withoutSound } = stored().film;
  writeFilm(film, withoutSound, { owner: false, baseRev: stored().rev });
  assert.equal(stored().film.soundtrack, undefined);

  const message = await use(write("design/design.json", designWith(closer)), build);
  assert.match(message.answer ?? "", /PASS/);
  const after = stored().film;
  assert.ok(after.soundtrack?.defaultScore, "new Studio film must receive defaultScore on aideos_design_build");
  assert.ok((after.soundtrack?.sections.length ?? 0) > 0, "new Studio film must receive default music");
  assert.ok((after.soundtrack?.sfx.length ?? 0) > 0, "new Studio film must receive default sound effects");
});
