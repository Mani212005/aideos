/**
 * File Description: Repeatable real-model proof recorder for the storyboard workflow in an isolated test Studio: creates an invented 16-scene film, lets a real connected model draw, stops mid-draw, presses "Draw N missing pictures", comments on picture 2 and verifies only picture 2 changes while the other 15 stay identical byte for byte, then presses "Yes, make the film" and encodes a continuous H.264 proof video stamped with HEAD.
 * Inputs and outputs: CLI args [model] [agent] [effort] [outDir] -> real-storyboard-proof.mp4, key screenshots, timings.json, and exact output-video timestamps.
 * Used by: Contributors proving real-model storyboard behavior on a Mac with an existing maker sign-in or free OpenCode model.
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { environment } from "../../backend/env";
import { freePort } from "../../backend/freePort";
import { callerWorkingDirectory } from "../../backend/paths";
import { chromeForJourney, startEditor, StudioPage } from "../../backend/testSupport/studioDriver";

const modelArg = process.argv[2] || "gemini-4-neon";
const agentArg = (process.argv[3] || "agy") as "opencode" | "agy";
const effortArg = process.argv[4] || (agentArg === "agy" ? "low" : "");
const outDir = process.argv[5] || path.join(os.tmpdir(), "aideos-real-storyboard-proof");

const LINES = [
  "Twice every day, the entire ocean breathes in and out along every coastline on Earth.",
  "Most people assume the Moon pulls only one bulge of water straight toward itself.",
  "Yet there is always a second high tide on the exact opposite side of the planet.",
  "To understand both bulges, picture gravity weakening slightly across Earth's diameter.",
  "Water nearest the Moon feels a stronger tug than the solid rock at Earth's core.",
  "Water on the far side feels a weaker tug, so it lags behind as the planet is pulled away.",
  "Together, those two differences stretch the oceans into a gentle oval shell.",
  "As Earth spins once every twenty-four hours, coastlines rotate through both water bulges.",
  "Because the Moon also orbits forward, each tide arrives about fifty minutes later every day.",
  "The Sun adds its own smaller gravitational pull, roughly half as strong as the Moon's.",
  "At new moon and full moon, Sun and Moon line up to create extra-high spring tides.",
  "At quarter moons, they pull at right angles, producing calmer neap tides.",
  "Real coastlines are not smooth spheres, so continents funnel tides into dramatic waves.",
  "In the Bay of Fundy, a narrow funnel amplifies the tide to sixteen meters.",
  "Slow friction from moving water gradually brakes Earth's spin by milliseconds each century.",
  "Every tide at the beach is visible proof of gravity sculpting an entire planet in real time.",
];

interface StoryboardFile {
  state: string;
  round: number;
  plannedCount?: number;
  error?: string;
  frames: Array<{ id: string; order: number; imageFile: string; sha256: string; round: number; scriptLine: string }>;
}

interface FrameRecord {
  file: string;
  elapsedMs: number;
  phase: string;
  fastWait: boolean;
}

function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function fmtClock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function findBinary(name: string): string {
  const candidates = [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return name;
}

async function main() {
  const chrome = chromeForJourney("real storyboard proof");
  if (!chrome) throw new Error("Chrome not found");

  fs.mkdirSync(outDir, { recursive: true });
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-real-sb-"));
  const videosDir = path.join(tmpRoot, "videos");
  const fakeHome = path.join(tmpRoot, "home");
  const stateDir = path.join(fakeHome, ".aideos");
  const framesDir = path.join(tmpRoot, "frames");
  fs.mkdirSync(videosDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(path.join(stateDir, "channels"), { recursive: true });
  fs.mkdirSync(path.join(stateDir, "settings"), { recursive: true });
  fs.mkdirSync(framesDir, { recursive: true });

  fs.writeFileSync(
    path.join(stateDir, "connections.json"),
    JSON.stringify({
      enabled: {
        claude: false,
        codex: false,
        agy: agentArg === "agy",
        opencode: agentArg === "opencode",
      },
    }),
  );

  const prevHome = environment.HOME;
  if (agentArg === "opencode") {
    environment.HOME = fakeHome;
    const ocPort = await freePort();
    execFileSync("opencode", ["service", "set", "port", String(ocPort)], { env: { ...environment, HOME: fakeHome }, stdio: "pipe" });
  }
  environment.AIDEOS_VIDEOS_DIR = videosDir;
  environment.AIDEOS_STATE_DIR = stateDir;
  environment.AIDEOS_CHANNELS_DIR = path.join(stateDir, "channels");
  environment.AIDEOS_SETTINGS_DIR = path.join(stateDir, "settings");

  const tStart = Date.now();
  const log = (msg: string) => console.log(`[+${fmtClock(Date.now() - tStart)}] ${msg}`);
  const timings: Record<string, unknown> = {
    agent: agentArg,
    model: modelArg,
    effort: effortArg || undefined,
    startedAt: new Date().toISOString(),
    steps: [],
  };
  const addStep = (name: string, detail: Record<string, unknown>) => {
    (timings.steps as unknown[]).push({ name, elapsedSec: Number(((Date.now() - tStart) / 1000).toFixed(1)), ...detail });
  };

  let server: Awaited<ReturnType<typeof startEditor>> | null = null;
  let page: StudioPage | null = null;
  const captured: FrameRecord[] = [];
  let currentPhase = "1. Drawing storyboard";
  let fastWait = false;
  let recording = false;
  let pumpPromise: Promise<void> | null = null;

  const stopRecording = async () => {
    recording = false;
    if (pumpPromise) await pumpPromise;
  };

  try {
    log(`Starting isolated Studio (agent=${agentArg}, model=${modelArg}, effort=${effortArg || "default"})...`);
    server = await startEditor(videosDir);
    log(`Studio up at ${server.url}`);

    const tProbe = Date.now();
    const connRes = await fetch(`${server.url}api/connections/${agentArg}/check`, {
      method: "POST",
      headers: { Origin: server.url.slice(0, -1), "Sec-Fetch-Site": "same-origin" },
    });
    const connData = (await connRes.json()) as { connection?: { id: string; state: string; message?: string; models?: Array<{ id: string }> } };
    const maker = connData.connection;
    log(`Connection check (${((Date.now() - tProbe) / 1000).toFixed(1)}s): ${JSON.stringify({ id: maker?.id, state: maker?.state, modelCount: maker?.models?.length })}`);
    addStep("probe", { durationSec: Number(((Date.now() - tProbe) / 1000).toFixed(1)), state: maker?.state });
    if (maker?.state !== "connected") {
      throw new Error(`Maker ${agentArg} not connected: ${JSON.stringify(maker)}`);
    }

    const putAgent = await fetch(`${server.url}api/agent`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Origin: server.url.slice(0, -1), "Sec-Fetch-Site": "same-origin" },
      body: JSON.stringify({ agent: agentArg, model: modelArg, ...(effortArg ? { effort: effortArg } : {}) }),
    });
    const putBody = (await putAgent.json()) as { agent?: string; model?: string; effort?: string };
    if (!putAgent.ok) throw new Error(`PUT /api/agent failed: ${JSON.stringify(putBody)}`);
    log(`Selected maker: ${JSON.stringify(putBody)}`);

    const slug = "ocean-tides";
    const createRes = await fetch(`${server.url}api/projects/new`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url.slice(0, -1), "Sec-Fetch-Site": "same-origin" },
      body: JSON.stringify({
        id: slug,
        title: "Why Earth Has Two Ocean Tides",
        script: LINES.join("\n\n"),
        autoCompile: true,
        vision: {
          channel: "none",
          voice: "no-voice",
          feeling: "Clear and curious science explainer",
          audience: "General curious viewers",
          style: "Clean illustrated diagrams on warm paper",
          music: "You decide",
          shape: "wide",
          extra: "Draw all 16 scenes cleanly.",
        },
      }),
    });
    if (!createRes.ok) throw new Error(`POST /api/projects/new failed: ${await createRes.text()}`);
    log(`Created film "${slug}" with 16 script paragraphs.`);

    page = await StudioPage.open(chrome);
    await page.goto(`${server.url}#cut`);
    await page.eval(`document.documentElement.dataset.theme = "light";`);
    await page.waitFor(`Boolean(document.querySelector('[data-testid="processing-start"]:not([disabled])'))`, "processing-start button", 20000);
    await new Promise((r) => setTimeout(r, 600));

    let frameNo = 0;
    recording = true;
    const captureOne = async () => {
      if (!page) return;
      const buf = await page.screenshot("body");
      frameNo += 1;
      const file = path.join(framesDir, `f-${String(frameNo).padStart(5, "0")}.png`);
      fs.writeFileSync(file, buf);
      captured.push({ file, elapsedMs: Date.now() - tStart, phase: currentPhase, fastWait });
    };
    pumpPromise = (async () => {
      while (recording) {
        const t0 = Date.now();
        try {
          await captureOne();
        } catch {
          break;
        }
        const interval = fastWait ? 1000 : 350;
        const sleepMs = Math.max(50, interval - (Date.now() - t0));
        await new Promise((r) => setTimeout(r, sleepMs));
      }
    })();

    const sbFile = path.join(videosDir, slug, "storyboard", "long", "storyboard.json");
    const framesFolder = path.join(videosDir, slug, "storyboard", "long", "frames");
    const readSb = (): StoryboardFile | null => {
      try {
        return JSON.parse(fs.readFileSync(sbFile, "utf8")) as StoryboardFile;
      } catch {
        return null;
      }
    };

    const tDrawStart = Date.now();
    await page.eval(`document.querySelector('[data-testid="processing-start"]').click()`);
    log("Clicked [data-testid=processing-start].");

    fastWait = true;
    const STOP_AFTER_FRAMES = 4;
    const STALL_MS = 180_000;
    let lastCount = 0;
    let lastProgressAt = Date.now();
    let stoppedMidDraw = false;
    const frameTimes: Array<{ order: number; elapsedSec: number }> = [];

    while (Date.now() - lastProgressAt < STALL_MS) {
      const doc = readSb();
      const count = doc?.frames.length ?? 0;
      if (count > lastCount) {
        for (const f of doc!.frames.slice(lastCount)) {
          const sec = Number(((Date.now() - tDrawStart) / 1000).toFixed(1));
          frameTimes.push({ order: f.order, elapsedSec: sec });
          log(`Frame #${f.order} (${f.id}) drawn at +${sec}s (${count}/${doc?.plannedCount ?? "?"})`);
        }
        lastCount = count;
        lastProgressAt = Date.now();
      }
      if (doc && (doc.state === "failed" || doc.state === "review")) break;
      if (count >= STOP_AFTER_FRAMES) {
        fastWait = false;
        currentPhase = "2. Stopped mid-draw";
        await new Promise((r) => setTimeout(r, 800));
        const tStop = Date.now();
        await page.eval(`document.querySelector('[data-testid="storyboard-stop"]').click()`);
        await page.waitFor(
          `document.querySelector('[data-testid="storyboard-view"]')?.getAttribute('data-storyboard-state') === 'failed'`,
          "storyboard settled after Stop",
          30000,
        );
        const stopSettleSec = Number(((Date.now() - tStop) / 1000).toFixed(1));
        await new Promise((r) => setTimeout(r, 1400));
        const afterStop = await page.eval(`(() => ({
          heading: document.querySelector('[data-testid="storyboard-heading"]')?.textContent || "",
          subtitle: document.querySelector('[data-testid="storyboard-view"] [role="status"]')?.textContent || "",
          spinners: document.querySelectorAll('[data-testid="storyboard-view"] .animate-spin').length,
          retryText: document.querySelector('[data-testid="storyboard-retry"]')?.textContent?.trim() || "",
        }))()`);
        log(`AFTER STOP (${stopSettleSec}s): ${JSON.stringify(afterStop)}`);
        fs.writeFileSync(path.join(outDir, "real-stopped.png"), await page.screenshot("body"));
        addStep("stop_mid_draw", {
          drawDurationSec: Number(((tStop - tDrawStart) / 1000).toFixed(1)),
          stopSettleSec,
          frameTimes,
          afterStop,
        });
        stoppedMidDraw = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }

    if (!stoppedMidDraw) throw new Error(`Did not reach ${STOP_AFTER_FRAMES} frames (count=${lastCount})`);

    const preResumeDoc = readSb()!;
    const preResumeHashes = new Map<string, string>();
    for (const f of preResumeDoc.frames) {
      preResumeHashes.set(f.id, sha256File(path.join(framesFolder, f.imageFile)));
    }

    currentPhase = "3. Drawing missing pictures";
    const tResume = Date.now();
    await page.eval(`document.querySelector('[data-testid="storyboard-retry"]').click()`);
    log("Clicked Draw missing pictures.");
    fastWait = true;
    lastCount = preResumeDoc.frames.length;
    lastProgressAt = Date.now();

    while (Date.now() - lastProgressAt < STALL_MS) {
      const doc = readSb();
      const count = doc?.frames.length ?? 0;
      if (count > lastCount) {
        log(`Resume progress: ${count}/${doc?.plannedCount ?? "?"} pictures at +${((Date.now() - tResume) / 1000).toFixed(1)}s`);
        lastCount = count;
        lastProgressAt = Date.now();
      }
      if (doc?.state === "review") break;
      if (doc?.state === "failed" && Date.now() - tResume > 5000) {
        throw new Error(`Resume failed: ${doc.error}`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }

    const reviewDoc = readSb()!;
    if (reviewDoc.state !== "review") throw new Error(`Resume did not reach review (state=${reviewDoc.state})`);
    fastWait = false;
    await new Promise((r) => setTimeout(r, 1200));
    fs.writeFileSync(path.join(outDir, "real-review.png"), await page.screenshot("body"));

    const changedDuringResume: string[] = [];
    for (const [id, oldHash] of preResumeHashes) {
      const f = reviewDoc.frames.find((x) => x.id === id);
      const nowHash = f ? sha256File(path.join(framesFolder, f.imageFile)) : "MISSING";
      if (nowHash !== oldHash) changedDuringResume.push(id);
    }
    log(`Review reached (${reviewDoc.frames.length} pictures) in ${((Date.now() - tResume) / 1000).toFixed(1)}s; pre-resume changed=${changedDuringResume.length}`);
    addStep("draw_missing", {
      durationSec: Number(((Date.now() - tResume) / 1000).toFixed(1)),
      totalFrames: reviewDoc.frames.length,
      changedDuringResume,
    });

    const beforeReviseBytes = new Map<string, Buffer>();
    for (const f of reviewDoc.frames) {
      beforeReviseBytes.set(f.id, fs.readFileSync(path.join(framesFolder, f.imageFile)));
    }

    currentPhase = "4. Commenting on picture 2";
    const targetFrame = reviewDoc.frames[1] ?? reviewDoc.frames[0];
    await page.eval(`document.querySelector('[data-testid="storyboard-tile-${targetFrame.order}"]').click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-testid="storyboard-modal"]'))`, "modal open", 10000);
    await new Promise((r) => setTimeout(r, 700));
    await page.eval(`(() => {
      const pic = document.querySelector('[data-testid="storyboard-modal-picture"]');
      const r = pic.getBoundingClientRect();
      pic.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width * 0.78, clientY: r.top + r.height * 0.25 }));
    })()`);
    await page.focus('[data-testid="storyboard-comment-input"]');
    await page.typeText("Add a bright yellow crescent moon in the top right and make the pull arrows much thicker.");
    await new Promise((r) => setTimeout(r, 700));
    fs.writeFileSync(path.join(outDir, "real-comment-modal.png"), await page.screenshot("body"));
    await page.eval(`document.querySelector('[data-testid="storyboard-save-comment"]').click()`);
    await page.waitFor(`!document.querySelector('[data-testid="storyboard-modal"]')`, "modal closed", 10000);
    await new Promise((r) => setTimeout(r, 700));

    currentPhase = "5. Redrawing picture 2 only";
    const tRevise = Date.now();
    await page.eval(`document.querySelector('[data-testid="storyboard-primary-action"]').click()`);
    log(`Clicked Change 1 picture for ${targetFrame.id}.`);
    fastWait = true;
    lastProgressAt = Date.now();

    while (Date.now() - lastProgressAt < STALL_MS) {
      const doc = readSb();
      if (doc && doc.state === "review" && doc.round >= 2) break;
      if (doc && doc.state === "failed" && Date.now() - tRevise > 5000) {
        fs.writeFileSync(path.join(outDir, "real-revise-failed.png"), await page.screenshot("body"));
        throw new Error(`Revision failed: ${doc.error}`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }

    const afterReviseDoc = readSb()!;
    if (afterReviseDoc.state !== "review" || afterReviseDoc.round < 2) {
      throw new Error(`Revision did not finish: state=${afterReviseDoc.state}, round=${afterReviseDoc.round}`);
    }
    fastWait = false;
    await new Promise((r) => setTimeout(r, 1400));
    fs.writeFileSync(path.join(outDir, "real-revised.png"), await page.screenshot("body"));

    let targetChanged = false;
    const untouchedDiffs: string[] = [];
    for (const f of afterReviseDoc.frames) {
      const nowBuf = fs.readFileSync(path.join(framesFolder, f.imageFile));
      const oldBuf = beforeReviseBytes.get(f.id);
      const identical = Boolean(oldBuf && nowBuf.equals(oldBuf));
      if (f.id === targetFrame.id) targetChanged = !identical;
      else if (!identical) untouchedDiffs.push(f.id);
    }
    log(`Revision done in ${((Date.now() - tRevise) / 1000).toFixed(1)}s: targetChanged=${targetChanged}, untouchedIdentical=${afterReviseDoc.frames.length - 1 - untouchedDiffs.length}/${afterReviseDoc.frames.length - 1}`);
    addStep("revise_one_picture", {
      durationSec: Number(((Date.now() - tRevise) / 1000).toFixed(1)),
      targetFrameId: targetFrame.id,
      targetChanged,
      untouchedCount: afterReviseDoc.frames.length - 1,
      untouchedDiffs,
    });
    if (!targetChanged || untouchedDiffs.length > 0) {
      throw new Error(`Byte-for-byte check failed: targetChanged=${targetChanged}, untouchedDiffs=${untouchedDiffs.join(",")}`);
    }

    currentPhase = "6. Yes, make the film";
    const tApprove = Date.now();
    await page.eval(`document.querySelector('[data-testid="storyboard-primary-action"]').click()`);
    await page.waitFor(`!document.querySelector('[data-testid="storyboard-view"]')`, "left storyboard after approve", 20000);
    await new Promise((r) => setTimeout(r, 2000));
    const approvedDoc = readSb()!;
    fs.writeFileSync(path.join(outDir, "real-approved.png"), await page.screenshot("body"));
    log(`Approved (state=${approvedDoc.state}) in ${((Date.now() - tApprove) / 1000).toFixed(1)}s.`);
    addStep("approve", { durationSec: Number(((Date.now() - tApprove) / 1000).toFixed(1)), state: approvedDoc.state });

    const teamList = (await fetch(`${server.url}api/films/${slug}/work`).then((r) => r.json())) as { work?: Array<{ id: string; state: string }> };
    for (const w of teamList.work ?? []) {
      if (w.state === "working" || w.state === "waiting") {
        await fetch(`${server.url}api/films/${slug}/work/${w.id}/stop`, {
          method: "POST",
          headers: { Origin: server.url.slice(0, -1), "Sec-Fetch-Site": "same-origin" },
        }).catch(() => {});
      }
    }

    await stopRecording();

    const videoFramesDir = path.join(tmpRoot, "vid-frames");
    fs.mkdirSync(videoFramesDir, { recursive: true });
    const waitTotal = captured.filter((c) => c.fastWait).length;
    const waitStride = Math.max(1, Math.ceil(waitTotal / 65));
    const selected: Array<FrameRecord & { speedLabel: string }> = [];
    let waitCounter = 0;
    for (const item of captured) {
      if (item.fastWait) {
        waitCounter += 1;
        if (waitStride > 1 && waitCounter % waitStride !== 1) continue;
        selected.push({ ...item, speedLabel: `${waitStride * 4}x wait` });
      } else {
        selected.push({ ...item, speedLabel: "1x" });
      }
    }

    const targetDurSec = Math.min(48, Math.max(18, Math.round(selected.length / 4)));
    const fps = Math.max(3, Math.min(8, Math.round(selected.length / targetDurSec)));
    const phaseStarts: Record<string, string> = {};
    for (let i = 0; i < selected.length; i++) {
      const item = selected[i];
      if (!phaseStarts[item.phase]) {
        phaseStarts[item.phase] = fmtClock((i / fps) * 1000);
      }
      const dst = path.join(videoFramesDir, `v-${String(i + 1).padStart(5, "0")}.png`);
      const label = `${item.phase} | Real ${fmtClock(item.elapsedMs)} | ${item.speedLabel} | ${modelArg}`;
      const safeLabel = label.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const overlay = Buffer.from(
        `<svg width="1280" height="720" xmlns="http://www.w3.org/2000/svg">
          <rect x="14" y="676" width="${Math.min(1252, safeLabel.length * 8.6 + 26)}" height="32" rx="6" fill="#1d1917" fill-opacity="0.86"/>
          <text x="26" y="697" font-family="Menlo, monospace" font-size="14" fill="#fffcf8">${safeLabel}</text>
        </svg>`,
      );
      await sharp(item.file)
        .resize(1280, 720, { fit: "contain", background: "#f5efe6" })
        .composite([{ input: overlay, top: 0, left: 0 }])
        .png()
        .toFile(dst);
    }

    const headSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const outMp4 = path.join(outDir, "real-storyboard-proof.mp4");
    execFileSync(
      findBinary("ffmpeg"),
      [
        "-y",
        "-loglevel",
        "error",
        "-framerate",
        String(fps),
        "-i",
        path.join(videoFramesDir, "v-%05d.png"),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-metadata",
        `comment=${headSha}`,
        outMp4,
      ],
      { stdio: "inherit" },
    );

    timings.totalWallSec = Number(((Date.now() - tStart) / 1000).toFixed(1));
    timings.videoDurationSec = Number((selected.length / fps).toFixed(1));
    timings.phaseStarts = phaseStarts;
    timings.headSha = headSha;
    fs.writeFileSync(path.join(outDir, "timings.json"), JSON.stringify(timings, null, 2));
    log(`DONE! ${selected.length} frames at ${fps}fps (${timings.videoDurationSec}s) -> ${outMp4}`);
    log(`VIDEO TIMESTAMPS: ${JSON.stringify(phaseStarts)}`);
  } finally {
    await stopRecording().catch(() => {});
    await page?.close().catch(() => {});
    server?.stop();
    if (agentArg === "opencode") {
      try {
        execFileSync("opencode", ["service", "stop"], { env: { ...environment, HOME: fakeHome }, stdio: "pipe", timeout: 5000 });
      } catch {
        // Ignore if service was not running.
      }
    }
    if (prevHome !== undefined) environment.HOME = prevHome;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(path.join(callerWorkingDirectory(), ".aideos"), { recursive: true, force: true });
  }
}

void main();
