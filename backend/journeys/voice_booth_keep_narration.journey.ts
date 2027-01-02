/**
 * File Description: Browser journeys for the unified Paper Page Script & Voice experience: microphone recording & stream release, keeping every take untouched until explicit "Use for <film>", single-shape Short links without a shape switch, and Short with its own independent script recorded alone and exported.
 * Inputs and outputs: Scratch copies of hello-scene with demo scripts and WAV takes on the real Paper Page in Chrome -> byte-level checks of voiceover.wav, reel/voiceover.wav, reel/script.md, reel/film.json, every take file, and exported Short MP4.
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
const SCRIPT = "[NARRATION]\nA short line to read aloud.\n\n[NARRATION]\nAnd one more line to finish.\n";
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

// Hands a WAV to the Paper Page's hidden upload input the way Settings -> Upload audio would, then fires change.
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
  assert.ok(ok, "the Script page has no upload input");
}

// The visible text of the Paper Page frame.
async function paperText(page: StudioPage): Promise<string> {
  return page.eval<string>(`document.querySelector('[data-testid="paper-frame"]')?.innerText ?? ""`);
}

// Waits until the inline Take bar shows a raw take preview and returns its take id (read from the audio source URL).
async function waitForRawTakeBar(page: StudioPage, previousId: string | null): Promise<string> {
  await page.waitFor(
    `(() => { const a = document.querySelector('[data-testid="pp-take-bar"] audio'); const btn = document.querySelector('[data-testid="pp-use-this-take"]'); return Boolean(btn) && a && /voice-booth\\/audio\\/.*\\/raw\\.wav$/.test(a.getAttribute('src') || '') && ${previousId ? `!(a.getAttribute('src') || '').includes(${JSON.stringify(previousId)})` : "true"}; })()`,
    "the inline raw take bar preview",
  );
  const src = await page.eval<string>(`document.querySelector('[data-testid="pp-take-bar"] audio').getAttribute('src')`);
  const match = /voice-booth\/audio\/[^/]+\/([^/]+)\//.exec(src);
  assert.ok(match, `the raw take bar audio source names no take: ${src}`);
  return match[1];
}

// Waits until the inline Take bar shows a processed take preview (with Use for <film>) and returns its take id.
async function waitForTakeBar(page: StudioPage, previousId: string | null): Promise<string> {
  await page.waitFor(
    `(() => { const a = document.querySelector('[data-testid="pp-take-bar"] audio'); const btn = document.querySelector('[data-testid="pp-use-take"]'); return Boolean(btn) && a && /voice-booth\\/audio\\/.*\\/master\\.wav$/.test(a.getAttribute('src') || '') && ${previousId ? `!(a.getAttribute('src') || '').includes(${JSON.stringify(previousId)})` : "true"}; })()`,
    "the inline processed take bar preview",
  );
  const src = await page.eval<string>(`document.querySelector('[data-testid="pp-take-bar"] audio').getAttribute('src')`);
  const match = /voice-booth\/audio\/[^/]+\/([^/]+)\//.exec(src);
  assert.ok(match, `the take bar audio source names no take: ${src}`);
  return match[1];
}

// Opens the fixture film directly on the Paper Page (#script).
async function openScriptPage(page: StudioPage, url: string): Promise<void> {
  await page.goto(url);
  await page.eval(`localStorage.setItem("aideos_active_film_id", ${JSON.stringify(FILM)})`);
  await page.goto(`${url}#script`);
  await page.reload();
  await page.waitFor(`document.querySelector('[data-testid="paper-frame"]') && document.querySelector('textarea[aria-label="Line 1"]')`, "the Paper Page script editor");
}

journey("Paper Page microphone releases a late permission grant after leaving Script", async ({ workDir }) => {
  const chrome = chromeForJourney("the Paper Page microphone journey");
  if (!chrome) return;
  const film = path.join(workDir, FILM);
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), film, { recursive: true });
  fs.writeFileSync(path.join(film, "voiceover.wav"), syntheticTake(220));
  fs.writeFileSync(path.join(film, "script.md"), SCRIPT);
  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await openScriptPage(page, server.url);
    // Hold the microphone request until the reader leaves Script. Chrome still runs the real recorder.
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
    await page.eval(`document.querySelector('[data-testid="pp-record-btn"]').click()`);
    await page.waitFor('typeof window.allowMicrophone === "function"', "the pending microphone request");
    await page.eval('location.hash = "#cut"');
    await page.waitFor(`!document.querySelector('[data-testid="paper-frame"]')`, "leaving Script");
    await page.eval("window.allowMicrophone()");
    assert.deepEqual(await page.eval("[window.lateStarts, window.lateTrack.readyState]"), [0, "ended"]);
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});

journey("Paper Page microphone records the active script and releases the stream on stop", async ({ workDir }) => {
  const chrome = chromeForJourney("the Paper Page microphone journey");
  if (!chrome) return;
  const film = path.join(workDir, FILM);
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), film, { recursive: true });
  fs.writeFileSync(path.join(film, "voiceover.wav"), syntheticTake(220));
  fs.writeFileSync(path.join(film, "script.md"), SCRIPT);
  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await openScriptPage(page, server.url);
    await page.eval(`document.querySelector('[data-testid="pp-settings-btn"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="pp-settings-popover"]')`, "Settings popover");
    await page.clickButton("Set speed");
    await page.eval(`document.querySelector('button[aria-label="Close settings"]').click()`);
    // Supply a synthetic microphone and constant room readings during the first 18 frames.
    await page.eval(`(() => {
      AnalyserNode.prototype.getFloatTimeDomainData = (samples) => samples.fill(0.1);
      navigator.mediaDevices.getUserMedia = async ({audio}) => {
        window.micSettings = audio;
        const context = new AudioContext();
        const tone = context.createOscillator();
        const output = context.createMediaStreamDestination();
        tone.connect(output);
        tone.start();
        window.micTrack = output.stream.getAudioTracks()[0];
        await context.resume();
        return output.stream;
      };
    })()`);
    const sentSave: string[] = [];
    const sentProcess: string[] = [];
    await page.intercept("POST", "/api/voice-booth/save", ({ body }) => {
      sentSave.push(body ?? "");
      return { status: 422, json: { error: "Raw recording reached the Studio." } };
    });
    await page.intercept("POST", "/api/voice-booth/process", ({ body }) => {
      sentProcess.push(body ?? "");
      return { status: 500, json: { error: "Process must not run before approval." } };
    });
    await page.key("r");
    await page.waitFor(`document.querySelector('[data-testid="pp-rec-timer"]')?.innerText.match(/0:0[1-9]/)`, "the live recording timer");
    // While recording runs, Paper Page keeps /api/voice-booth/recording active so another window cannot delete the film mid-take.
    const blockedDelete = await page.eval<{ status: number; body: { error?: string } }>(
      `fetch(${JSON.stringify(`/api/films/${FILM}`)}, { method: "DELETE" }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }))`,
    );
    assert.equal(blockedDelete.status, 409, `DELETE during recording must be refused: ${JSON.stringify(blockedDelete)}`);
    assert.match(blockedDelete.body.error ?? "", /being recorded/i);
    assert.ok(fs.existsSync(path.join(film, "film.json")), "the film folder must stay intact while recording");
    await page.clickButton("Stop", { exact: true });
    await page.waitFor(`document.body.innerText.includes("Raw recording reached the Studio.") || document.body.innerText.includes("before any sound was captured")`, "the Studio's reply after stop");
    assert.deepEqual(await page.eval("window.micSettings"), {
      sampleRate: { ideal: 48000 }, channelCount: { ideal: 1 },
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
    });
    assert.equal(await page.eval("window.micTrack.readyState"), "ended");
    assert.equal(sentProcess.length, 0, "stopping a recording must never call /api/voice-booth/process before user approval");
    if (sentSave.length > 0) {
      const take = JSON.parse(sentSave[0]);
      assert.equal(take.filmId, FILM);
      assert.equal(take.takeKind, "long");
      assert.ok(take.audioBase64.length > 0);
      assert.deepEqual(take.expectedLines, ["A short line to read aloud.", "And one more line to finish."]);
    }
    // Once stopped, the Paper Page sends active:false to /api/voice-booth/recording so deleting the film is allowed again.
    await page.waitFor(
      `fetch(${JSON.stringify(`/api/films/${FILM}`)}, { method: "DELETE" }).then((r) => r.status === 200)`,
      "recording lock release after stop",
    );
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});

journey("Paper Page keeps every take and never changes the open film's narration until Use for <film>", async ({ workDir }) => {
  const chrome = chromeForJourney("the Paper Page narration journey");
  if (!chrome) return;
  const film = path.join(workDir, FILM);
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), film, { recursive: true });
  const title = (JSON.parse(fs.readFileSync(path.join(film, "film.json"), "utf8")) as { title: string }).title;
  const original = syntheticTake(220);
  fs.writeFileSync(path.join(film, "script.md"), SCRIPT);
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
    await openScriptPage(page, server.url);

    // Take 1: saved raw first (nothing cleaned, cut, transcribed or used yet).
    await uploadTake(page, syntheticTake(330), "take-one.wav");
    const first = await waitForRawTakeBar(page, null);
    const takes = path.join(film, "voice-booth", "takes");
    assert.ok(fs.existsSync(path.join(takes, first, "raw.wav")), "take 1 raw.wav must be safe on disk immediately");
    assert.equal(fs.existsSync(path.join(takes, first, "master.wav")), false, "take 1 must not be cleaned before Use this take");
    assert.equal(fs.existsSync(path.join(takes, first, "words.json")), false, "take 1 must not be transcribed before Use this take");
    assert.equal(sha(path.join(film, "voiceover.wav")), narrationBefore, "saving take 1 replaced the open film's narration (voiceover.wav)");
    assert.equal(sha(path.join(film, "reel", "voiceover.wav")), reelBefore, "saving take 1 replaced the open film's reel narration");

    // Approve take 1 via "Use this take" -> processes take 1 while leaving the film untouched.
    await page.eval(`document.querySelector('[data-testid="pp-use-this-take"]').click()`);
    const firstProcessed = await waitForTakeBar(page, null);
    assert.equal(firstProcessed, first, "processing must keep take 1 under its own takeId");
    assert.equal(sha(path.join(film, "voiceover.wav")), narrationBefore, "processing take 1 replaced the open film's narration (voiceover.wav)");
    assert.equal(sha(path.join(film, "reel", "voiceover.wav")), reelBefore, "processing take 1 replaced the open film's reel narration");

    const firstRaw = sha(path.join(takes, first, "raw.wav"));
    const firstMaster = sha(path.join(takes, first, "master.wav"));

    // Retake: take 2 lands raw under its own name, then "Record again" keeps take 2 raw untouched while take 3 is approved.
    await page.eval(`document.querySelector('button[aria-label="Retake"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="pp-record-btn"]')`, "idle Record state after Retake");
    await uploadTake(page, syntheticTake(440), "take-two.wav");
    const secondRawId = await waitForRawTakeBar(page, first);
    assert.notEqual(secondRawId, first, "the retake reused the first take's name");
    assert.equal(fs.existsSync(path.join(takes, secondRawId, "master.wav")), false, "take 2 must stay raw before Use this take");
    const secondRawSha = sha(path.join(takes, secondRawId, "raw.wav"));

    // Choose "Record again" on raw take 2 -> take 2 raw stays safe and untouched on disk.
    await page.eval(`document.querySelector('[data-testid="pp-record-again"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="pp-record-btn"]')`, "idle Record state after Record again");
    await uploadTake(page, syntheticTake(480), "take-three.wav");
    const thirdRawId = await waitForRawTakeBar(page, secondRawId);
    assert.equal(sha(path.join(takes, secondRawId, "raw.wav")), secondRawSha, "Record again overwrote take 2's raw file");
    assert.equal(fs.existsSync(path.join(takes, secondRawId, "master.wav")), false, "skipped raw take 2 must never be cleaned");

    // Approve take 3 via "Use this take" -> processes take 3 and leaves take 1 byte for byte.
    await page.eval(`document.querySelector('[data-testid="pp-use-this-take"]').click()`);
    const second = await waitForTakeBar(page, first);
    assert.equal(second, thirdRawId);
    assert.equal(sha(path.join(takes, first, "raw.wav")), firstRaw, "the retake overwrote take 1's raw file");
    assert.equal(sha(path.join(takes, first, "master.wav")), firstMaster, "the retake overwrote take 1's cleaned file");
    assert.ok(fs.existsSync(path.join(takes, second, "raw.wav")) && fs.existsSync(path.join(takes, second, "master.wav")), "take 3 files are missing");
    assert.equal(sha(path.join(film, "voiceover.wav")), narrationBefore, "the retake replaced the open film's narration");
    assert.match(await paperText(page), new RegExp(`Use for ${title}`), "no clear Use for <film> action in the take bar");

    // Attaching is the one explicit action that changes narration, goes straight to the Film page, and keeps what was there.
    await page.clickButton(`Use for ${title}`);
    await page.waitFor(`location.hash === "#cut" && document.querySelector('[data-testid="vb-attached"]')`, "the Film page with the attach result notice");
    assert.equal(sha(path.join(film, "voiceover.wav")), sha(path.join(takes, second, "master.wav")), "Use for <film> did not attach the cleaned take");
    assert.equal(sha(path.join(film, "reel", "voiceover.wav")), reelBefore, "attaching the long take changed the reel narration");
    const replaced = listFiles(path.join(film, "voice-booth", "replaced"));
    assert.equal(replaced.length, 1, `the earlier narration was not kept exactly once: ${replaced.join(", ")}`);
    assert.equal(sha(path.join(film, "voice-booth", "replaced", replaced[0], "voiceover.wav")), narrationBefore, "the kept file is not the earlier narration");
    const text = await page.eval<string>(`document.querySelector('[data-testid="vb-attached"]')?.innerText ?? ""`);
    assert.match(text, /Earlier narration kept/i, "the page did not say the earlier narration was kept");
    assert.match(text, /Captions are out of date/i, "the page did not say captions are out of date");
    assert.match(text, /re-timed or rebuilt/i, "the page did not say the film still needs re-timing");
    assert.doesNotMatch(text, /Captions updated/i, "the page claimed captions were updated");
    assert.equal(fs.readFileSync(path.join(film, "captions.vtt"), "utf8"), OLD_CAPTIONS, "stale captions were rewritten without word timings");
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});

journey("A film link opens the Paper Page on the named single-shape Short with no shape switch", async ({ workDir }) => {
  const chrome = chromeForJourney("the Paper Page single-shape journey");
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
    await page.waitFor(`document.querySelector('textarea[aria-label="Line 1"]')?.value.includes("A short line")`, "the linked Short's script on the Paper Page");
    const hasSwitch = await page.eval<boolean>(`Boolean(document.querySelector('[data-testid="pp-shape-switch"]'))`);
    assert.equal(hasSwitch, false, "single-shape Short must not show a Full film / Short switch");
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});

journey("Short with its own words, recorded alone, builds scenes for its words, exports, and leaves the wide film untouched", async ({ workDir }) => {
  const chrome = chromeForJourney("the Short-alone Paper Page journey");
  if (!chrome) return;
  const film = path.join(workDir, FILM);
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), film, { recursive: true });
  const filmPath = path.join(film, "film.json");
  const fixture = JSON.parse(fs.readFileSync(filmPath, "utf8"));
  delete fixture.voiceover;
  fixture.theme = { background: "blueprint" };
  fixture.production = { formats: ["long", "reel"], music: "off", sfx: "off", cta: "off" };
  fs.writeFileSync(filmPath, JSON.stringify(fixture, null, 2));
  const fullScript = "[NARRATION]\nFull film opening sentence.\n";
  fs.writeFileSync(path.join(film, "script.md"), fullScript);

  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await openScriptPage(page, server.url);

    // Switch to Short, write completely different Short words from nothing.
    await page.eval(`document.querySelector('[data-testid="pp-shape-short"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="pp-start-from-full"]')`, "empty Short hint with Start from full film");
    const shortLine = "One flash across the dark harbour.";
    await page.focus('textarea[aria-label="Line 1"]');
    await page.typeText(shortLine);

    // Wait for reel/script.md autosave, and verify script.md (Full film) was NOT changed!
    const reelScriptPath = path.join(film, "reel", "script.md");
    const deadline = Date.now() + 10_000;
    while ((!fs.existsSync(reelScriptPath) || !fs.readFileSync(reelScriptPath, "utf8").includes(shortLine)) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(fs.readFileSync(reelScriptPath, "utf8").includes(shortLine), "Short words were not saved to reel/script.md");
    assert.equal(fs.readFileSync(path.join(film, "script.md"), "utf8"), fullScript, "editing Short modified Full film script.md");

    // Upload a recording for the Short alone -> hear raw take -> click Use this take -> apply with Use for <film>.
    await uploadTake(page, syntheticTake(330), "short-only.wav");
    await waitForRawTakeBar(page, null);
    await page.eval(`document.querySelector('[data-testid="pp-use-this-take"]').click()`);
    await waitForTakeBar(page, null);
    await page.clickButton(`Use for ${fixture.title}`);
    await page.waitFor(`location.hash === "#cut" && document.querySelector('[data-testid="film-processing-screen"]')`, "Film processing screen after Short attach");

    // Verify reel/voiceover.wav and reel/film.json exist with scenes for the Short's words, while wide film has NO voice.
    assert.ok(fs.existsSync(path.join(film, "reel", "voiceover.wav")), "reel/voiceover.wav was not written");
    assert.equal(fs.existsSync(path.join(film, "voiceover.wav")), false, "wide film voiceover.wav must stay absent");
    const wideFilm = JSON.parse(fs.readFileSync(filmPath, "utf8"));
    assert.equal(wideFilm.voiceover, undefined, "wide film.json must remain without voiceover");
    const reelFilm = JSON.parse(fs.readFileSync(path.join(film, "reel", "film.json"), "utf8")) as { voiceover?: { src?: string }; shots: Array<{ scriptText?: string }> };
    assert.equal(reelFilm.voiceover?.src, `videos/${FILM}/reel/voiceover.wav`);
    assert.ok(reelFilm.shots.some((s) => (s.scriptText ?? "").includes("One flash")), `reel/film.json shots do not match Short words: ${JSON.stringify(reelFilm.shots)}`);

    // Watch the rough draft (Tall preview) and export the Short through Studio's real export route.
    await page.clickButton("Watch the rough draft");
    await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "Tall Short preview ready", 30_000);
    // Switching to Wide view must say plainly that the wide film has no voice yet instead of breaking.
    await page.clickButton("Wide", { exact: true });
    await page.waitFor(`document.querySelector('[data-testid="missing-format-voice"]')?.innerText.includes("The wide film has no voice yet")`, "plain missing-voice message on Wide view");
    await page.clickButton("Watch the Short");
    await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "back on Tall Short preview", 30_000);

    // Trigger real Short export via Studio's export endpoint and wait for completion.
    const started = await page.eval<{ status: number; job?: { id: string } }>(`fetch("/api/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ film: ${JSON.stringify(reelFilm)}, format: "reel" }) }).then(async (r) => ({ status: r.status, ...(await r.json()) }))`);
    assert.equal(started.status, 202, JSON.stringify(started));
    const jobId = started.job?.id;
    assert.ok(jobId, "export job id missing");
    let jobStatus = "queued";
    let deliveredPath: string | null = null;
    const exportDeadline = Date.now() + 90_000;
    while (jobStatus !== "done" && jobStatus !== "failed" && jobStatus !== "cancelled" && Date.now() < exportDeadline) {
      await new Promise((r) => setTimeout(r, 400));
      const cur = await page.eval<{ job?: { status: string; error?: string; delivery?: { path?: string } } }>(`fetch(${JSON.stringify(`/api/export/${jobId}`)}).then((r) => r.json())`);
      jobStatus = cur.job?.status ?? "unknown";
      deliveredPath = cur.job?.delivery?.path ?? null;
      if (jobStatus === "failed") throw new Error(`Short export failed: ${cur.job?.error}`);
    }
    assert.equal(jobStatus, "done", `Short export ended in status ${jobStatus}`);
    const exportedMp4 = deliveredPath ?? path.join(film, "renders", "reel.mp4");
    assert.ok(fs.existsSync(exportedMp4) && fs.statSync(exportedMp4).size > 10_000, `exported Short MP4 is missing or empty at ${exportedMp4}`);
    const dlStatus = await page.eval<number>(`fetch(${JSON.stringify(`/api/export/${jobId}/download`)}, { method: "HEAD" }).then((r) => r.status)`);
    assert.equal(dlStatus, 200, "exported Short download endpoint did not answer 200");
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});

journey("Reloading the Script page keeps a raw recording visible in the footer so the owner can still use it", async ({ workDir }) => {
  const chrome = chromeForJourney("the Paper Page raw-take reload journey");
  if (!chrome) return;
  const film = path.join(workDir, FILM);
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), film, { recursive: true });
  const title = (JSON.parse(fs.readFileSync(path.join(film, "film.json"), "utf8")) as { title: string }).title;
  fs.writeFileSync(path.join(film, "script.md"), SCRIPT);
  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await openScriptPage(page, server.url);
    await page.eval(`document.querySelector('[data-testid="pp-settings-btn"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="pp-settings-popover"]')`, "Settings popover");
    await page.clickButton("Set speed");
    await page.eval(`document.querySelector('button[aria-label="Close settings"]').click()`);
    // Record a real synthetic microphone take (WebM -> saved raw.wav on disk).
    await page.eval(`(() => {
      AnalyserNode.prototype.getFloatTimeDomainData = (samples) => samples.fill(0.05);
      navigator.mediaDevices.getUserMedia = async () => {
        const context = new AudioContext();
        const tone = context.createOscillator();
        tone.frequency.value = 260;
        const gain = context.createGain();
        gain.gain.value = 0.2;
        const output = context.createMediaStreamDestination();
        tone.connect(gain);
        gain.connect(output);
        tone.start();
        await context.resume();
        return output.stream;
      };
    })()`);
    await page.key("r");
    await page.waitFor(`document.querySelector('[data-testid="pp-rec-timer"]')?.innerText.match(/0:0[1-9]/)`, "live recording timer");
    await page.clickButton("Stop", { exact: true });
    const rawId = await waitForRawTakeBar(page, null);
    const takesDir = path.join(film, "voice-booth", "takes", rawId);
    assert.ok(fs.existsSync(path.join(takesDir, "raw.wav")), "raw.wav must exist on disk after Stop");
    assert.equal(fs.existsSync(path.join(takesDir, "master.wav")), false, "master.wav must not exist before Use this take");

    // Reload the Script page: the raw take must still stand in the footer with Use this take and Record again.
    await page.reload();
    const restoredId = await waitForRawTakeBar(page, null);
    assert.equal(restoredId, rawId, "reload must restore the exact same raw take in the footer");
    assert.ok(
      await page.eval<boolean>(`Boolean(document.querySelector('[data-testid="pp-use-this-take"]') && document.querySelector('[data-testid="pp-record-again"]'))`),
      "restored raw take bar must offer Use this take and Record again",
    );

    // Approve and use the restored raw take -> processes and attaches cleanly to the film.
    await page.eval(`document.querySelector('[data-testid="pp-use-this-take"]').click()`);
    const processedId = await waitForTakeBar(page, null);
    assert.equal(processedId, rawId, "Use this take must process the restored take in place");
    assert.ok(fs.existsSync(path.join(takesDir, "master.wav")), "master.wav must be written after Use this take");

    await page.clickButton(`Use for ${title}`);
    await page.waitFor(`location.hash === "#cut" && document.querySelector('[data-testid="vb-attached"]')`, "Film page after attaching restored take");
    assert.equal(sha(path.join(film, "voiceover.wav")), sha(path.join(takesDir, "master.wav")), "attached film narration must match the restored take's master");
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});
