/**
 * File Description: Reproduces the owner's Voice Booth bug in real Chrome: recording takes while a film was open replaced that film's narration. The journey records two takes (a retake included) with synthetic audio, checks the open film's narration is untouched, then attaches with "Use for <film>" and checks the earlier narration is kept and stale captions are called out.
 * Inputs and outputs: a scratch copy of hello-scene with its own narration and captions, plus a synthetic microphone and WAV takes uploaded through the Booth -> byte-level checks of voiceover.wav, reel/voiceover.wav, every take file and the visible Booth text.
 * Used by: the test:journeys suite and CI journey shards (needs Chrome; AIDEOS_SMOKE_REQUIRED=1 turns a missing Chrome into a failure).
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { journey, REPO_ROOT } from "./harness";
import { encodeWav } from "../pcm";
import { chromeForJourney, startEditor, StudioPage } from "../testSupport/studioDriver";

const FILM = "hello-scene";
const SCRIPT = "[NARRATION] A short line to read aloud.\n[NARRATION] And one more line to finish.";
const OLD_CAPTIONS = "WEBVTT\n\n00:00.000 --> 00:01.000\nold caption\n";

// Synthesizes mono speech-like audio: silence, a tone burst, a pause and a second burst, so takes differ by pitch.
function syntheticTake(hz: number): Buffer {
  const rate = 16000;
  const samples = new Float32Array(rate * 3);
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    if ((t >= 0.4 && t <= 1.2) || (t >= 1.8 && t <= 2.5)) samples[i] = 0.3 * Math.sin(2 * Math.PI * hz * t);
  }
  return encodeWav(samples, rate);
}

// Hex SHA-256 of a file, so byte identity is compared instead of sizes.
function sha(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

// Lists the files directly inside a directory, or none when it does not exist yet.
function listFiles(dir: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
}

// Hands a WAV to the Booth's hidden upload input the way the file picker would, then fires the change event React listens to.
async function uploadTake(page: StudioPage, wav: Buffer, name: string): Promise<void> {
  const ok = await page.eval<boolean>(`(() => {
    const input = document.querySelector('input[type="file"][accept="audio/*"]');
    if (!input) return false;
    const bytes = Uint8Array.from(atob(${JSON.stringify(wav.toString("base64"))}), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], ${JSON.stringify(name)}, { type: "audio/wav" }));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  assert.ok(ok, "the Booth has no upload input on this step");
}

// The visible text of the Booth dialog.
async function boothText(page: StudioPage): Promise<string> {
  return page.eval<string>(`document.querySelector('[role="dialog"][aria-label="Guided Voice Booth"]')?.innerText ?? ""`);
}

// Waits until the preview step shows a processed take and returns its take id (read from the audio source URL).
async function waitForPreviewTake(page: StudioPage, previousId: string | null): Promise<string> {
  await page.waitFor(
    `(() => { const a = document.querySelector('[role="dialog"] audio'); return a && /voice-booth\\/audio\\//.test(a.getAttribute('src') || '') && ${previousId ? `!(a.getAttribute('src') || '').includes(${JSON.stringify(previousId)})` : "true"}; })()`,
    "the processed take preview",
  );
  const src = await page.eval<string>(`document.querySelector('[role="dialog"] audio').getAttribute('src')`);
  const match = /voice-booth\/audio\/[^/]+\/([^/]+)\//.exec(src);
  assert.ok(match, `the preview source names no take: ${src}`);
  return match[1];
}

// Opens the fixture film, prepares a script and enters the first recording step.
async function openRecordingStep(page: StudioPage, url: string): Promise<string | null> {
  await page.goto(url);
  await page.eval(`localStorage.setItem("aideos_active_film_id", ${JSON.stringify(FILM)})`);
  await page.goto(`${url}#look`);
  await page.reload();
  await page.waitFor(`document.body.innerText.includes("Scene 1") && [...document.querySelectorAll("button")].some((b) => b.innerText.includes("Voice Booth") && !b.disabled)`, "the opened film and its Voice Booth button");
  await page.clickButton("Voice Booth");
  await page.waitFor(`document.querySelector('[role="dialog"][aria-label="Guided Voice Booth"]')`, "the Voice Booth");

  // Before recording starts the Booth must say which film is open.
  const banner = await page.eval<string | null>(`document.querySelector('[data-testid="vb-open-film"]')?.innerText ?? null`);

  await page.focus("#vb-script-input");
  await page.eval('document.querySelector("#vb-script-input").select()');
  await page.typeText(SCRIPT);
  await page.waitFor(`[...document.querySelectorAll("button")].some((b) => b.innerText.includes("Start Take 1") && !b.disabled)`, "the Start Take 1 button");
  await page.clickButton("Start Take 1");
  await page.waitFor(`document.querySelector('input[type="file"][accept="audio/*"]')`, "the take 1 recording step");
  return banner;
}

journey("Voice Booth microphone records the selected deck and releases the stream on stop", async ({ workDir }) => {
  const chrome = chromeForJourney("the Voice Booth microphone journey");
  if (!chrome) return;
  const film = path.join(workDir, FILM);
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), film, { recursive: true });
  fs.writeFileSync(path.join(film, "voiceover.wav"), syntheticTake(220));
  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await openRecordingStep(page, server.url);
    await page.clickButton("Scroll at a set speed");
    // Supply a synthetic microphone and constant room readings during the first 18 frames.
    await page.eval(`(() => {
      AnalyserNode.prototype.getFloatTimeDomainData = (samples) => samples.fill(0.1);
      const context = new AudioContext();
      const tone = context.createOscillator();
      const output = context.createMediaStreamDestination();
      tone.connect(output);
      tone.start();
      window.micTrack = output.stream.getAudioTracks()[0];
      navigator.mediaDevices.getUserMedia = async ({audio}) => {
        window.micSettings = audio;
        await context.resume();
        return output.stream;
      };
    })()`);
    const sent: string[] = [];
    await page.intercept("POST", "/api/voice-booth/process", ({ body }) => {
      sent.push(body ?? "");
      return { status: 422, json: { error: "Recording reached the Studio." } };
    });
    await page.key("r");
    await page.waitFor(`/REC [1-9]/.test(document.body.innerText) && document.body.innerText.includes("Busy Room")`, "the timer and live room reading");
    await page.clickButton("Stop & Polish Take");
    await page.waitFor(`document.body.innerText.includes("Recording reached the Studio.")`, "the Studio's reply");
    assert.deepEqual(await page.eval("window.micSettings"), {
      sampleRate: { ideal: 48000 }, channelCount: { ideal: 1 },
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
    });
    assert.equal(await page.eval("window.micTrack.readyState"), "ended");
    assert.equal(sent.length, 1);
    const take = JSON.parse(sent[0]);
    assert.equal(take.filmId, FILM);
    assert.equal(take.takeKind, "long");
    assert.ok(take.audioBase64.length > 0);
    assert.deepEqual(take.expectedLines, ["A short line to read aloud.", "And one more line to finish."]);

    // Close the Booth while the browser is asking for permission on another take.
    await page.eval(`(() => {
      const stream = new AudioContext().createMediaStreamDestination().stream;
      window.lateTrack = stream.getAudioTracks()[0];
      navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => {
        window.allowMicrophone = () => resolve(stream);
      });
      const start = MediaRecorder.prototype.start;
      window.lateStarts = 0;
      MediaRecorder.prototype.start = function (...args) {
        window.lateStarts++;
        return start.apply(this, args);
      };
    })()`);
    await page.clickButton("Start Recording");
    await page.waitFor('typeof window.allowMicrophone === "function"', "the pending microphone request");
    await page.clickButton("Close Voice Booth");
    await page.waitFor(`!document.querySelector('[aria-label="Guided Voice Booth"]')`, "the closed Booth");
    await page.eval("window.allowMicrophone()");
    assert.deepEqual(await page.eval("[window.lateStarts, window.lateTrack.readyState]"), [0, "ended"]);
    assert.equal(sent.length, 1, "a late permission grant cannot create a second take");
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});

journey("Voice Booth keeps every take and never changes the open film's narration until Use for <film>", async ({ workDir }) => {
  const chrome = chromeForJourney("the Voice Booth journey");
  if (!chrome) return;
  const film = path.join(workDir, FILM);
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), film, { recursive: true });
  const title = (JSON.parse(fs.readFileSync(path.join(film, "film.json"), "utf8")) as { title: string }).title;
  const original = syntheticTake(220);
  fs.writeFileSync(path.join(film, "voiceover.wav"), original);
  fs.mkdirSync(path.join(film, "reel"), { recursive: true });
  fs.writeFileSync(path.join(film, "reel", "voiceover.wav"), original);
  fs.writeFileSync(path.join(film, "captions.vtt"), OLD_CAPTIONS);
  const narrationBefore = sha(path.join(film, "voiceover.wav"));
  const reelBefore = sha(path.join(film, "reel", "voiceover.wav"));

  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    const banner = await openRecordingStep(page, server.url);

    // Take 1: recorded (uploaded), cleaned, previewed. Recording alone must not touch the film.
    await uploadTake(page, syntheticTake(330), "take-one.wav");
    const first = await waitForPreviewTake(page, null);
    assert.equal(sha(path.join(film, "voiceover.wav")), narrationBefore, "recording take 1 replaced the open film's narration (voiceover.wav)");
    assert.equal(sha(path.join(film, "reel", "voiceover.wav")), reelBefore, "recording take 1 replaced the open film's reel narration");
    assert.match(banner ?? "", new RegExp(`Open film: ${title}`), "the Booth did not say which film is open before recording started");
    assert.match(banner ?? "", new RegExp(FILM), "the Booth did not show the open film's id before recording started");

    const takes = path.join(film, "voice-booth", "takes");
    const firstRaw = sha(path.join(takes, first, "raw.wav"));
    const firstMaster = sha(path.join(takes, first, "master.wav"));

    // Retake: a second take must land under its own name and leave take 1 byte for byte.
    await page.clickButton("Re-record Long");
    await page.waitFor(`document.querySelector('input[type="file"][accept="audio/*"]')`, "the retake recording step");
    await uploadTake(page, syntheticTake(440), "take-two.wav");
    const second = await waitForPreviewTake(page, first);
    assert.notEqual(second, first, "the retake reused the first take's name");
    assert.equal(sha(path.join(takes, first, "raw.wav")), firstRaw, "the retake overwrote take 1's raw file");
    assert.equal(sha(path.join(takes, first, "master.wav")), firstMaster, "the retake overwrote take 1's cleaned file");
    assert.ok(fs.existsSync(path.join(takes, second, "raw.wav")) && fs.existsSync(path.join(takes, second, "master.wav")), "take 2 files are missing");
    assert.equal(sha(path.join(film, "voiceover.wav")), narrationBefore, "the retake replaced the open film's narration");
    assert.match(await boothText(page), new RegExp(`Use for ${title}`), "no clear Use for <film> action in the preview");

    // Attaching is the one explicit action that changes narration, and it keeps what was there.
    await page.clickButton(`Use for ${title}`);
    await page.waitFor(`document.querySelector('[data-testid="vb-attached"]')`, "the attach result");
    assert.equal(sha(path.join(film, "voiceover.wav")), sha(path.join(takes, second, "master.wav")), "Use for <film> did not attach the cleaned take");
    assert.equal(sha(path.join(film, "reel", "voiceover.wav")), reelBefore, "attaching the long take changed the reel narration");
    const replaced = listFiles(path.join(film, "voice-booth", "replaced"));
    assert.equal(replaced.length, 1, `the earlier narration was not kept exactly once: ${replaced.join(", ")}`);
    assert.equal(sha(path.join(film, "voice-booth", "replaced", replaced[0], "voiceover.wav")), narrationBefore, "the kept file is not the earlier narration");
    const text = await boothText(page);
    assert.match(text, /Earlier narration kept/i, "the Booth did not say the earlier narration was kept");
    assert.match(text, /Captions are out of date/i, "the Booth did not say captions are out of date");
    assert.match(text, /re-timed or rebuilt/i, "the Booth did not say the film still needs re-timing");
    assert.doesNotMatch(text, /Captions updated/i, "the Booth claimed captions were updated");
    assert.equal(fs.readFileSync(path.join(film, "captions.vtt"), "utf8"), OLD_CAPTIONS, "stale captions were rewritten without word timings");
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});

journey("A film link opens the Voice Booth on the named Short with its own script", async ({ workDir }) => {
  const chrome = chromeForJourney("the Voice Booth journey");
  if (!chrome) return;
  const film = path.join(workDir, FILM);
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), film, { recursive: true });
  const file = path.join(film, "film.json");
  const fixture = JSON.parse(fs.readFileSync(file, "utf8"));
  fixture.production = { ...fixture.production, formats: ["reel"] };
  fs.writeFileSync(file, JSON.stringify(fixture));
  fs.writeFileSync(path.join(film, "script.md"), SCRIPT);
  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await page.goto(`${server.url}?film=${FILM}#voice-booth`);
    await page.waitFor(`document.querySelector("#vb-script-input")?.value.includes("A short line")`, "the linked Short's script");
    const text = await boothText(page);
    assert.ok(text.includes(`${fixture.title} (Short)`), text);
    assert.doesNotMatch(text, /Long Script|Long film|Full film|Take 2/i);
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});
