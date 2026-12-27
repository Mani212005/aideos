/**
 * File Description: The owner changes a spoken line by writing in the Studio chat (owner's wish 2026-12-26). They read the old and the new words before anything happens; then only that line is spoken again, by the film's computer voice, or by the owner themselves when the film plays their recording. Captions, cuts, pictures and effects after it move along, everything they edited stays, and Undo brings all of it back.
 * Inputs and outputs: the packet fixture through runProduction with a tone voice, a stand-in claude, the real Studio in Chrome and made-up Booth takes -> checks on the panel, the narration's samples, the script, the captions and film.json.
 * Used by: npm run test:journeys (the CI journeys job).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after } from "node:test";
import { captionWordsForFilm } from "../../src/dl/captionsParser";
import { buildTimeline } from "../../src/dl/camera";
import type { Film } from "../../src/dl/schema";
import { buildDesign } from "../designSpec/build";
import { decodeWav, encodeWav } from "../pcm";
import { FILMS_DIR, readFilm, readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { attachVoiceBoothTake } from "../preview/voiceBoothRoutes";
import { findChromeBinary } from "../scene/renderStill";
import { installFakeClaude, onlyFakeClaude } from "../testSupport/fakeClaude";
import { createFakeVcdFetch } from "../testSupport/fakeVcd";
import { runFixtureProduction } from "../testSupport/fixtureProduction";
import { startEditor, StudioPage } from "../testSupport/studioDriver";
import { getVideosDir } from "../videoPackageLoader";
import { journey } from "./harness";
import { journeyRequest, SCENE_BEATS, writeSceneDesign } from "./sceneFilm";

const RATE = 48000;
const NEW_LINE = "It arrives at the listening port. The latch closes, and nothing can shake the payload loose again.";
const packageOf = (slug: string) => path.join(getVideosDir(), slug);
const samplesOf = (slug: string) => decodeWav(fs.readFileSync(path.join(packageOf(slug), "voiceover.wav")));
const wordsOf = (slug: string) => (JSON.parse(fs.readFileSync(path.join(packageOf(slug), "voiceover_words.json"), "utf8")) as { words: Array<{ word: string; punctuated_word?: string; start: number; end: number }> }).words;
const shown = (film: Film) => captionWordsForFilm(film).map((word) => word.text).join(" ");
const slugs: string[] = [];
after(() => slugs.forEach((slug) => fs.rmSync(path.join(FILMS_DIR, `${slug}.ts`), { force: true })));

/** Every file that says what the film is and what it says. */
function filesOf(slug: string): Record<string, string> {
  const names = ["film.json", "voiceover.wav", "voiceover_words.json", "captions.vtt", "narration.json", "script.md", "design/base-film.json", "design/unedited-film.json"];
  return Object.fromEntries(names.map((name) => [name, fs.readFileSync(path.join(packageOf(slug), name), "base64")]));
}

// Makes a designed film in the stand-in computer voice.
async function designedFilm(slug: string): Promise<void> {
  slugs.push(slug);
  const request = journeyRequest(slug, { formats: ["long"], stopAfter: "assemble" });
  await runFixtureProduction({ ...request, stopAfter: "look" });
  writeSceneDesign(slug);
  assert.equal(buildDesign(slug, "hand-built").state, "passed");
  assert.equal((await runFixtureProduction(request)).status, "stopped");
}

// The owner's own changes: a title over the last scene and another accent colour.
function ownerEdits(slug: string): void {
  const { film, rev } = readStoredFilm(slug)!;
  const at = buildTimeline(film, film.voiceover?.durationSec)[2].from / film.fps + 1;
  writeFilm(slug, {
    ...film, accent: "#ff5500",
    overlayClips: [{ id: "owner-title", kind: "text", position: at, start: 0, end: 2, opacity: 1, payload: { text: "Wait for it", size: "headline" } }],
  }, { owner: true, baseRev: rev });
}

// Records made-up lines, a tone for every word, as a finished Booth take.
function record(slug: string, lines: string[], hz: number) {
  const words: Array<{ word: string; start: number; end: number }> = [];
  let clock = 0.3;
  for (const line of lines) {
    for (const word of line.split(" ")) {
      words.push({ word, start: clock, end: clock + 0.45 });
      clock += 0.5;
    }
    clock += 0.6;
  }
  const samples = new Float32Array(Math.round(clock * RATE));
  for (const { start, end } of words) for (let i = Math.round(start * RATE); i < end * RATE; i += 1) samples[i] = 0.2 * Math.sin((2 * Math.PI * hz * i) / RATE);
  const takeId = `long-20261226T1200${String(hz).slice(0, 2)}Z-abcde${hz % 10}`;
  const dir = path.join(packageOf(slug), "voice-booth", "takes", takeId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "master.wav"), encodeWav(samples, RATE));
  fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({ takeId, source: "recording" }));
  return { takeId, words };
}

// Checks that only the second line changed: the rest is heard sample for sample, everything after it is moved by one amount, and what the owner chose is still there.
// It puts the film back as the change left it and builds it, so it runs only after the Studio is closed: an open Studio takes both for somebody else's edits, and its Undo arrows then have other steps.
function checkFollowed(slug: string, before: { film: Film; words: ReturnType<typeof wordsOf>; wav: ReturnType<typeof samplesOf> }, said: Record<string, string>, owner = false): void {
  for (const [name, bytes] of Object.entries(said)) fs.writeFileSync(path.join(packageOf(slug), name), Buffer.from(bytes, "base64"));
  const [film, words, wav] = [readFilm(slug)!, wordsOf(slug), samplesOf(slug)];
  const count = (text: string) => text.split(" ").length;
  const [first, oldEnd, newEnd] = [count(SCENE_BEATS[0]), count(SCENE_BEATS[0]) + count(SCENE_BEATS[1]), count(SCENE_BEATS[0]) + count(NEW_LINE)];
  assert.equal(words.slice(first, newEnd).map((word) => word.punctuated_word).join(" "), NEW_LINE, "the voice does not say the new line");
  const shift = words[newEnd].start - before.words[oldEnd].start;
  assert.ok(Math.abs(shift) > 0.1, "the fixture must change the length of the line");
  assert.deepEqual(words.slice(0, first), before.words.slice(0, first));
  words.slice(newEnd).forEach((word, i) => assert.ok(Math.abs(word.start - before.words[oldEnd + i].start - shift) < 0.002, `"${word.word}" is not moved with the rest`));
  const { sampleRate: rate } = wav, lead = Math.floor(before.words[first - 1].end * rate), tail = Math.floor((before.wav.samples.length / rate - before.words[oldEnd].start) * rate);
  assert.deepEqual(wav.samples.slice(0, lead), before.wav.samples.slice(0, lead), "the first line is not the old recording any more");
  assert.deepEqual(wav.samples.slice(-tail), before.wav.samples.slice(-tail), "the last line is not the old recording any more");

  assert.equal(film.shots[1].scriptText, NEW_LINE);
  assert.equal(shown(film), [SCENE_BEATS[0], NEW_LINE, SCENE_BEATS[2]].join(" "), "the captions do not show the new line");
  assert.match(fs.readFileSync(path.join(packageOf(slug), "script.md"), "utf8"), new RegExp(NEW_LINE));
  const near = (now: number, then: number, what: string) => assert.ok(Math.abs(now - then - shift) < 0.04, `${what} moved by ${(now - then).toFixed(3)} s, the voice by ${shift.toFixed(3)} s`);
  const [was, is] = [before.film, film].map((one) => buildTimeline(one, one.voiceover?.durationSec));
  // The computer voice starts the line at the very same moment, so its scene does too. The owner's new recording brings its own pause, and the cut keeps its place in that pause, to the frame.
  const [quiet, spoke, speaks] = [before.words[first - 1].end, before.words[first].start, words[first].start];
  if (!owner) assert.equal(speaks, spoke, "the new line starts elsewhere");
  const cut = speaks === spoke ? was[1].from : Math.round((quiet + ((was[1].from / film.fps - quiet) * (speaks - quiet)) / (spoke - quiet)) * film.fps);
  assert.equal(is[1].from, cut, "the scene of the line starts elsewhere");
  near(is[2].from / film.fps, was[2].from / film.fps, "the next scene");
  const lastMoves = (one: Film, from: number) => one.scene!.props.flatMap((prop) => prop.animation?.clips ?? []).filter((clip) => clip.startFrame >= from);
  const [old, now] = [lastMoves(before.film, was[2].from), lastMoves(film, is[2].from)];
  assert.ok(old.length > 0 && old.length === now.length, "the pictures of the last scene are not the same ones");
  now.forEach((clip, i) => {
    near(clip.startFrame / film.fps, old[i].startFrame / film.fps, `the movement ${clip.clipId}`);
    assert.equal(clip.durationFrames, old[i].durationFrames);
  });
  assert.equal(film.accent, "#ff5500");
  near(film.overlayClips![0].position, before.film.overlayClips![0].position, "the owner's title");
  // Building the artwork again later still finds the edits as edits.
  const built = buildDesign(slug, "hand-built");
  assert.equal(built.state, "passed", JSON.stringify([built.errors, built.findings.filter((finding) => finding.severity === "error")]));
  assert.equal(readFilm(slug)!.accent, "#ff5500");
  assert.equal(readFilm(slug)!.overlayClips?.[0].payload && "text" in readFilm(slug)!.overlayClips![0].payload, true);
}

// Serves the tests' stand-in voice on a port, because the Studio is a process of its own.
async function standInVoice(): Promise<{ url: string; close: () => void }> {
  const answer = createFakeVcdFetch();
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const reply = await answer(new URL(req.url ?? "/", "http://127.0.0.1:8740"), { method: req.method, ...(chunks.length ? { body: Buffer.concat(chunks).toString("utf8") } : {}) });
    res.writeHead(reply.status, Object.fromEntries(reply.headers));
    res.end(Buffer.from(await reply.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

// The owner takes a moment to read: far longer than the 3 s after its message in which the Studio counts film updates as the agent's.
const ownerReads = () => new Promise((resolve) => setTimeout(resolve, 10_000));

// Waits for the Studio to have written something.
async function waitUntil(done: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 20_000; !done(); await new Promise((resolve) => setTimeout(resolve, 100))) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}

// Opens the film in the real Studio with the stand-in claude on its PATH.
async function inStudio(workDir: string, slug: string, body: (desk: { page: StudioPage; ask: (text: string) => Promise<void>; says: (text: string) => string }) => Promise<void>): Promise<void> {
  const chrome = findChromeBinary();
  if (!chrome) throw new Error("Chrome is needed for this journey");
  installFakeClaude(path.join(workDir, "bin"));
  const voice = await standInVoice();
  const realMakersBack = onlyFakeClaude(path.join(workDir, "bin"));
  const { AIDEOS_VCD_URL: voiceBefore } = process.env;
  Object.assign(process.env, { AIDEOS_VCD_URL: voice.url });
  const server = await startEditor(getVideosDir());
  Object.assign(process.env, { AIDEOS_VCD_URL: voiceBefore });
  realMakersBack();
  const page = await StudioPage.open(chrome);
  const says = (text: string) => `document.querySelector('[data-testid="film-chat"]')?.innerText.includes(${JSON.stringify(text)})`;
  try {
    await page.goto(server.url);
    await page.eval(`localStorage.setItem('aideos_active_film_id', ${JSON.stringify(slug)})`);
    await page.goto(`${server.url}#cut`);
    await page.reload();
    await page.waitFor(says("Claude, ready"), "the panel to say that Claude is ready", 60_000);
    await body({
      page, says,
      ask: async (text) => {
        await page.focus('[data-testid="chat-field"]');
        await page.typeText(text);
        await page.clickButton("Send (Enter)");
        await page.waitFor(`document.querySelector('[data-testid="chat-spoken"]')`, "the new line to be shown", 30_000);
      },
    });
  } finally {
    await page.close();
    server.stop();
    voice.close();
  }
}

journey("Spoken words in the chat: the computer voice says only the new line, the film follows with every edit, and Undo brings it all back", async (ctx) => {
  const slug = "chat-words-computer";
  await designedFilm(slug);
  ownerEdits(slug);
  const start = filesOf(slug), before = { film: readFilm(slug)!, words: wordsOf(slug), wav: samplesOf(slug) };
  let said: Record<string, string> = {};
  await inStudio(ctx.workDir, slug, async ({ page, ask, says }) => {
    await ask(`change "${SCENE_BEATS[1]}" to "${NEW_LINE}"`);
    for (const text of [SCENE_BEATS[1], NEW_LINE, "The same voice says only this line again."]) assert.ok(await page.eval(says(text)), `the panel does not show: ${text}`);
    assert.deepEqual(filesOf(slug), start, "the film changed before the owner agreed");
    // The owner reads the card before agreeing, and the change before taking it back, longer than the agent's message lasts.
    await ownerReads();
    await page.clickButton("Change it");
    await page.waitFor(`document.querySelector('[data-testid="chat-change"], [data-testid="chat-spoken"] [role="alert"]')`, "the change to be shown", 60_000);
    assert.ok(await page.eval(says("Scene 2: its words")), String(await page.eval(`document.querySelector('[data-testid="film-chat"]').innerText`)));
    said = filesOf(slug);
    await ownerReads();
    await page.eval(`[...document.querySelectorAll('[data-testid="chat-change"] button')].find((button) => button.innerText.includes("Undo")).click()`);
    await page.waitFor(says("Undone. The film is as it was before."), "the Undo");
    assert.deepEqual(filesOf(slug), start, "Undo did not bring everything back");

    // The arrows at the top know the step as undone: Redo says the new line again, Undo takes it back, and the voice goes with the film both times.
    const voiceFiles = ["voiceover.wav", "voiceover_words.json", "captions.vtt", "narration.json", "script.md"];
    for (const [arrow, line, files] of [["Redo", NEW_LINE, said], ["Undo", SCENE_BEATS[1], start]] as const) {
      await page.waitFor(`document.querySelector('button[aria-label="${arrow}"]')?.disabled === false`, `the ${arrow} arrow`);
      await page.eval(`document.querySelector('button[aria-label="${arrow}"]').click()`);
      await waitUntil(() => readFilm(slug)!.shots[1].scriptText === line, `the ${arrow} arrow to change the film`);
      const now = filesOf(slug);
      for (const name of voiceFiles) assert.equal(now[name], files[name], `${name} did not follow the film on ${arrow}`);
    }
  });
  checkFollowed(slug, before, said);
});

journey("Spoken words in the chat: with the owner's own recording only they say the new line, once, and no computer voice does", async (ctx) => {
  const slug = "chat-words-own";
  await designedFilm(slug);
  const take = record(slug, SCENE_BEATS, 220);
  assert.equal((await attachVoiceBoothTake({ filmId: slug, takeId: take.takeId, align: () => take.words })).captions.status, "retimed");
  ownerEdits(slug);
  const start = filesOf(slug), before = { film: readFilm(slug)!, words: wordsOf(slug), wav: samplesOf(slug) };
  const { "script.md": _script, ...voiceAndFilm } = start;
  let said: Record<string, string> = {};
  await inStudio(ctx.workDir, slug, async ({ page, ask, says }) => {
    await ask(`change "${SCENE_BEATS[1]}" to "${NEW_LINE}"`);
    assert.ok(await page.eval(says("Your own voice speaks this film, so you record only this line.")));
    assert.equal(await page.eval(`[...document.querySelectorAll('[data-testid="chat-spoken"] button')].some((button) => button.innerText.includes("Change it"))`), false, "a button would replace the owner's voice");
    await page.clickButton("Record this line");
    await page.waitFor(`document.body.innerText.includes("One line still needs your voice.")`, "the Voice Booth to ask for the line", 30_000);
    const { "script.md": _waiting, ...untouched } = filesOf(slug);
    assert.deepEqual(untouched, voiceAndFilm, "the film changed before the line was recorded");

    // The Booth's own recording needs a microphone; a made-up take of that one line stands in for it.
    const line = record(slug, [NEW_LINE], 330);
    const attached = await attachVoiceBoothTake({ filmId: slug, takeId: line.takeId, readScript: `[NARRATION] ${NEW_LINE}`, align: () => line.words });
    assert.equal(attached.captions.status, "retimed", attached.captions.message);
    assert.equal(JSON.parse(fs.readFileSync(path.join(packageOf(slug), "narration.json"), "utf8")).ttsBackend, "own-recording");
    said = filesOf(slug);

    await page.eval("history.replaceState(null, '', location.pathname + '#cut')");
    await page.reload();
    await page.waitFor(says("Scene 2: its words"), "the change to be shown", 30_000);
    await page.eval(`[...document.querySelectorAll('[data-testid="chat-change"] button')].find((button) => button.innerText.includes("Undo")).click()`);
    await page.waitFor(says("Undone. The film is as it was before."), "the Undo");
    assert.deepEqual(filesOf(slug), start, "Undo did not bring everything back");
    assert.ok(fs.existsSync(path.join(packageOf(slug), "voice-booth/takes", line.takeId, "master.wav")), "the owner's recording of the new line is gone");
  });
  checkFollowed(slug, before, said, true);
});
