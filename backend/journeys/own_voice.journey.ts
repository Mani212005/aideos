/**
 * File Description: Reproduces how the owner's own recording was lost from a film: after "Use for this film" the film kept the timing of the voice before it, a run with another setting put the computer voice back, and one changed line threw the whole recording away (captain decision 2026-12-25).
 * Inputs and outputs: the packet fixture through runProduction, plus made-up Booth takes with known word times -> checks on voiceover.wav, the film's timing, the artwork's contact frame and the message that names the line to record.
 * Used by: npm run test:journeys (the CI journeys job).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after } from "node:test";
import { journey } from "./harness";
import { SCENE_BEATS, sceneScript, journeyRequest, writeSceneDesign } from "./sceneFilm";
import { sha256File } from "../audio/voiceBooth/takeWords";
import { buildDesign } from "../designSpec/build";
import { keptOwnNarration } from "../audio";
import { decodeWav, encodeWav } from "../pcm";
import { FILMS_DIR, readFilm } from "../pipeline/filmStore";
import type { ProductionRequest } from "../pipeline/types";
import { attachVoiceBoothTake, type VoiceBoothAttachResult } from "../preview/voiceBoothRoutes";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import { findChromeBinary } from "../scene/chromeBinary";
import { startEditor, StudioPage } from "../testSupport/studioDriver";
import { getVideosDir } from "../videoPackageLoader";
import { buildTimeline } from "../../src/dl/camera";

const RATE = 48000;
const packageOf = (slug: string) => path.join(getVideosDir(), slug);
const voiceOf = (slug: string) => fs.readFileSync(path.join(packageOf(slug), "voiceover.wav"));
const secondsOf = (slug: string) => readFilm(slug)!.shots.reduce((sum, shot) => sum + shot.dur, 0);
let takes = 0;
const slugs: string[] = [];
// A generated film left behind would be read as the film of the next run's empty package.
after(() => slugs.forEach((slug) => fs.rmSync(path.join(FILMS_DIR, `${slug}.ts`), { force: true })));

// Records made-up lines (a tone for every word, slower than the computer voice) as a finished Booth take and returns its id, audio and word times.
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
  const takeId = `long-20261225T12000${takes}Z-abcde${takes}`;
  takes += 1;
  const dir = path.join(packageOf(slug), "voice-booth", "takes", takeId);
  fs.mkdirSync(dir, { recursive: true });
  const master = encodeWav(samples, RATE);
  fs.writeFileSync(path.join(dir, "master.wav"), master);
  fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({ takeId, source: "recording" }));
  fs.writeFileSync(path.join(dir, "words.json"), JSON.stringify({ masterSha256: sha256File(path.join(dir, "master.wav")), words }));
  return { takeId, master, use: (): Promise<VoiceBoothAttachResult> => attachVoiceBoothTake({ filmId: slug, takeId, align: () => words }) };
}

// Makes a designed film in the computer voice and returns the request that made it.
async function filmInComputerVoice(slug: string): Promise<ProductionRequest> {
  slugs.push(slug);
  const request = journeyRequest(slug, { formats: ["long"], stopAfter: "assemble" });
  await runProduction({ ...request, stopAfter: "look" });
  writeSceneDesign(slug, (design) => {
    // The packet keeps travelling through a longer spoken lead-in until the arrival cue.
    design.clips.find((clip: { id: string }) => clip.id === "packet-travel").end = 'beat-02:"arrives"';
  });
  assert.equal(buildDesign(slug, "hand-built").state, "passed");
  assert.equal((await runProduction(request)).status, "stopped");
  return request;
}

// The frame the packet starts moving into the dock, and the frame the voice says "arrives".
function contact(slug: string): { artwork: number; spoken: number } {
  const { words } = JSON.parse(fs.readFileSync(path.join(packageOf(slug), "voiceover_words.json"), "utf8")) as { words: Array<{ word: string; start: number }> };
  return { artwork: readFilm(slug)!.scene!.props.flatMap((prop) => prop.animation?.clips ?? []).find((clip) => clip.clipId === "packet-arrive")!.startFrame, spoken: Math.round(words.find(({ word }) => word === "arrives")!.start * 30) };
}

journey("Own voice: using a recording times the film to it at once, and the same run again changes nothing", async () => {
  const slug = "own-voice-timing";
  const request = await filmInComputerVoice(slug);
  const take = record(slug, SCENE_BEATS, 220);
  const attached = await take.use();
  assert.equal(attached.captions.status, "retimed", attached.captions.message);
  const check = (when: string) => {
    assert.ok(voiceOf(slug).equals(take.master), `${when}: the voice is not the recording, sample for sample`);
    assert.ok(Math.abs(secondsOf(slug) - take.master.length / 2 / RATE) < 0.02, `${when}: the film lasts ${secondsOf(slug)} s, the recording ${take.master.length / 2 / RATE} s`);
    const { artwork, spoken } = contact(slug);
    assert.equal(artwork, spoken, `${when}: the arrival does not land on the spoken word`);
  };
  check("after Use for this film");
  const again = await runProduction(request);
  assert.equal(again.status, "stopped", JSON.stringify(again.warnings));
  check("after the same run again");
});

journey("Own voice: a run with another voice setting keeps the recording", async () => {
  const slug = "own-voice-setting";
  const request = await filmInComputerVoice(slug);
  const take = record(slug, SCENE_BEATS, 220);
  await take.use();
  for (const change of [{ speed: 1.1 }, { resume: false }] as const) {
    const result = await runProduction({ ...request, ...change });
    assert.equal(result.ttsBackend, "own-recording");
    assert.ok(voiceOf(slug).equals(take.master), `another voice replaced the recording after ${JSON.stringify(change)}`);
  }
});

journey("Own voice: a changed line asks for that line only, and its new recording goes into the old one", async () => {
  const slug = "own-voice-line";
  const request = await filmInComputerVoice(slug);
  const take = record(slug, SCENE_BEATS, 220);
  await take.use();
  const changed = SCENE_BEATS[1].replace("It arrives", "It crosses the bus and arrives");
  const script = sceneScript([SCENE_BEATS[0], changed, SCENE_BEATS[2]]);
  await assert.rejects(runProduction({ ...request, script }), (err: Error) => {
    assert.match(err.message, /line 2 \("It crosses the bus/);
    assert.doesNotMatch(err.message, /line [13] /);
    return true;
  });
  assert.ok(voiceOf(slug).equals(take.master), "the recording was touched while a line is missing");

  const line = record(slug, [changed], 330);
  const attached = await line.use();
  assert.equal(attached.linesToRecord, undefined, attached.captions.message);
  const result = await runProduction({ ...request, script });
  assert.equal(result.status, "stopped", JSON.stringify(result.warnings));
  const [old, now] = [take.master, voiceOf(slug)].map((wav) => decodeWav(wav).samples);
  // The first line up to the pause before the join, and the last line after it, are the first recording, sample for sample.
  const first = Math.round((0.3 + SCENE_BEATS[0].split(" ").length * 0.5) * RATE), last = Math.round((SCENE_BEATS[2].split(" ").length * 0.5 + 0.6) * RATE);
  assert.deepEqual(now.slice(0, first), old.slice(0, first), "the first line changed");
  assert.deepEqual(now.slice(-last), old.slice(-last), "the last line changed");
  assert.ok(Math.abs(secondsOf(slug) - now.length / RATE) < 0.02, "the film does not last as long as the joined recording");
  const { artwork, spoken } = contact(slug);
  assert.equal(artwork, spoken, "the arrival does not land on the word in the new line");
});

journey("Own voice: a Short cut from the film is spoken by the recording, and a line it words differently is asked for", async () => {
  const slug = "own-voice-short";
  await filmInComputerVoice(slug);
  const take = record(slug, SCENE_BEATS, 220);
  await take.use();
  // Whole sentences are cut out of the recording; a sentence nobody recorded is named, never spoken by another voice.
  const narration = await keptOwnNarration(packageOf(slug), [SCENE_BEATS[0].split(". ")[1], SCENE_BEATS[2]], "short");
  assert.equal(narration?.ttsBackend, "own-recording");
  const said = (text: string) => text.split(" ").length * 0.5;
  assert.ok(Math.abs(narration!.shotDurations[0] - said(SCENE_BEATS[0].split(". ")[1])) < 0.8, `the cut sentence lasts ${narration!.shotDurations[0]} s`);
  await assert.rejects(keptOwnNarration(packageOf(slug), [SCENE_BEATS[0], "Watch her catch it."], "short"), /This short is spoken by your own recording.*line 2 \("Watch her catch it\."\)/);
});

journey("Own voice: the Studio's voice button asks before it replaces the recording", async () => {
  const slug = "own-voice-button";
  await filmInComputerVoice(slug);
  const take = record(slug, SCENE_BEATS, 220);
  await take.use();
  const server = await startEditor(getVideosDir());
  try {
    const response = await fetch(new URL("/api/generate-voiceover", server.url), {
      method: "POST", headers: { "Content-Type": "application/json", Origin: new URL(server.url).origin },
      body: JSON.stringify({ projectId: slug, script: sceneScript() }),
    });
    assert.equal(response.status, 409);
    assert.equal(((await response.json()) as { code: string }).code, "own_recording");
    assert.ok(voiceOf(slug).equals(take.master), "the button replaced the recording without asking");
    // The Voice Booth offers the way that keeps the recording: only the line that changed.
    fs.writeFileSync(path.join(packageOf(slug), "script.md"), sceneScript([SCENE_BEATS[0], "It misses the port.", SCENE_BEATS[2]]));
    const { linesToRecord } = (await (await fetch(new URL(`/api/voice-booth/lines?filmId=${slug}`, server.url))).json()) as { linesToRecord: Array<{ line: number }> };
    assert.deepEqual(linesToRecord.map(({ line }) => line), [2]);
  } finally {
    server.stop();
  }
});

journey("Own voice: after scenes were moved in the Studio, a whole new recording times every scene to it, and one Undo brings film and voice back", async () => {
  const chrome = findChromeBinary();
  if (!chrome) throw new Error("Chrome is needed for this journey");
  const slug = "own-voice-moved";
  await filmInComputerVoice(slug);
  const names = ["film.json", "voiceover.wav", "voiceover_words.json", "captions.vtt", "narration.json", "script.md", "design/base-film.json", "design/unedited-film.json", "design/design.json", "design/look.json"];
  const files = () => Object.fromEntries(names.map((name) => [name, fs.readFileSync(path.join(packageOf(slug), name), "base64")]));
  const server = await startEditor(getVideosDir());
  const page = await StudioPage.open(chrome);
  const saved = () => page.waitFor(`[...document.querySelectorAll("button")].some((button) => (button.title || "").startsWith("Save the project") && button.textContent.trim() === "Saved")`, "the save", 15_000);
  try {
    await page.goto(server.url);
    await page.eval(`localStorage.setItem('aideos_active_film_id', ${JSON.stringify(slug)})`);
    await page.goto(`${server.url}#cut`);
    await page.reload();
    await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "the film");
    await page.clickButton("Edit by hand", { exact: true });
    const last = readFilm(slug)!.shots[2];
    await page.drag(`[data-clip-id="clip-anim-${last.id}"]`, 60, 0);
    await page.waitFor(`document.querySelector('header button[aria-label="Undo"]')?.disabled === false`, "the scene to move");
    await saved();
    const moved = readFilm(slug)!;
    assert.ok(moved.shots[2].position! > moved.shots[0].dur + moved.shots[1].dur + 0.2, `the last scene was not moved: ${JSON.stringify(moved.shots.map(({ position, dur }) => [position, dur]))}`);
    const before = files();

    // The request of the button "Use for this film". The words of the take are recognised already.
    const take = record(slug, SCENE_BEATS, 220);
    const attached = await page.eval<{ captions: { status: string; message: string } }>(`fetch("/api/voice-booth/attach", { method: "POST", headers: { "Content-Type": "application/json" }, body: ${JSON.stringify(JSON.stringify({ filmId: slug, takeId: take.takeId }))} }).then((answer) => answer.json())`);
    assert.equal(attached.captions?.status, "retimed", JSON.stringify(attached));
    assert.doesNotMatch(attached.captions.message, /could not be timed/);
    const film = readFilm(slug)!, { segments } = JSON.parse(fs.readFileSync(path.join(packageOf(slug), "narration.json"), "utf8")) as { segments: Array<{ startOffset: number }> };
    const shown = buildTimeline(film, film.voiceover!.durationSec);
    shown.forEach(({ from }, i) => assert.ok(Math.abs(from - segments[i].startOffset * film.fps) <= 1, `scene ${i + 1} starts at frame ${from}, its line at ${segments[i].startOffset} s`));
    assert.ok(Math.abs(shown[2].to / film.fps - take.master.length / 2 / RATE) < 0.05, "the film does not last as long as the recording");
    const { artwork, spoken } = contact(slug);
    assert.equal(artwork, spoken, "the arrival does not land on the spoken word");

    await page.eval(`document.querySelector('header button[aria-label="Undo"]').click()`);
    await page.confirmUndo();
    await saved();
    const back = files();
    assert.deepEqual(names.filter((name) => back[name] !== before[name]), [], "one Undo did not bring everything back");
    assert.ok(fs.existsSync(path.join(packageOf(slug), "voice-booth/takes", take.takeId, "master.wav")), "the recording is gone");
  } finally {
    await page.close();
    server.stop();
  }
});
