/**
 * File Description: Journey of the owner's makers through the single Fish Tank window: first start, automatic sign-in completion, switching makers on/off with keyboard navigation, empty allowance failover, choosing models and thinking depth from top right, Start box and chat (proving all three open the exact same fixed-size window with the same choice), exact typed model names, and backward compatibility with saved seats that omit effort ("usual").
 * Inputs and outputs: stand-in claude and codex executables with an empty home folder -> assertions on the page, window geometry, saved files and command arguments.
 * Used by: scripts/run_node_tests.ts.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { getVideosDir } from "../videoPackageLoader";
import { findChromeBinary } from "../scene/chromeBinary";
import { installFakeClaude, installFakeCodex, installFakeOpencode, onlyFakeClaude } from "../testSupport/fakeClaude";
import { startEditor, StudioPage } from "../testSupport/studioDriver";
import { journey, REPO_ROOT } from "./harness";

// The Studio keeps the choice beside the code, so whoever runs this starts without one and gets their own back.
function withoutChoice(): () => void {
  const file = path.join(REPO_ROOT, ".aideos/agent.json");
  const before = fs.existsSync(file) ? fs.readFileSync(file) : null;
  fs.rmSync(file, { force: true });
  return () => {
    fs.rmSync(file, { force: true });
    if (before) fs.writeFileSync(file, before);
  };
}

// Types a message into the film chat and sends it once Send is ready.
async function send(page: StudioPage, text: string): Promise<void> {
  await page.focus('[data-testid="chat-field"]');
  await page.typeText(text);
  await page.waitFor(`document.querySelector('[aria-label="Send"]')?.disabled === false`, "the message to be ready");
  await page.eval(`document.querySelector('[aria-label="Send"]').click()`);
}

// Clicks a button matching exact text or aria-label prefix inside `container`.
async function press(page: StudioPage, container: string, label: string): Promise<void> {
  const expr = `[...document.querySelectorAll(${JSON.stringify(`${container} button`)})].find((one) => one.innerText.trim() === ${JSON.stringify(label)} || one.ariaLabel?.startsWith(${JSON.stringify(label)}))`;
  await page.waitFor(`${expr} && !${expr}.disabled`, `the button ${label}`);
  await page.eval(`${expr}.click()`);
}

journey("Fish tank: first start, sign-in, keyboard subscriptions toggle, and single-agent model & depth", async (ctx) => {
  const chrome = findChromeBinary();
  if (!chrome) throw new Error("Chrome is needed for this journey");
  const bin = path.join(ctx.workDir, "bin");
  const calls = installFakeClaude(bin);
  fs.writeFileSync(path.join(bin, "signed-out"), "");
  const realMakersBack = onlyFakeClaude(bin);
  const choiceBack = withoutChoice();
  const server = await startEditor(getVideosDir());
  realMakersBack();
  const page = await StudioPage.open(chrome);
  const saved = () => JSON.parse(fs.readFileSync(path.join(bin, "home/.aideos/connections.json"), "utf8")) as { enabled: Record<string, boolean> };
  const dialog = `document.querySelector('[data-testid="fish-tank"] [role="dialog"]')`;
  try {
    await page.goto(`${server.url}#films`);
    await page.waitFor(`${dialog}?.innerText.includes("Who makes your films with you?") && ${dialog}.innerText.includes("Sign in")`, "the first start");
    assert.equal(await page.eval(`[...${dialog}.querySelectorAll("button")].find((b) => b.innerText.trim() === "Start")?.disabled`), true, "nobody is connected, so nothing can start");
    await press(page, '[role="dialog"]', "Sign in to Claude");
    await page.waitFor(`${dialog}.innerText.includes("Finish on the page that opened")`, "the sign-in to begin");
    await page.waitFor(`[...${dialog}.querySelectorAll("button")].find((b) => b.innerText.trim() === "Start with Claude")?.disabled === false`, "Claude to turn Connected by itself");

    // Who signs in from here wants to use it: the tick is saved before Start is pressed.
    const file = path.join(bin, "home/.aideos/connections.json");
    assert.equal(
      await page.eval<boolean>(`(async () => { for (let i = 0; i < 40; i++) { const all = await (await fetch("/api/connections")).json(); if (!all.first && all.connections[0].enabled) return true; await new Promise((next) => setTimeout(next, 200)); } return false; })()`),
      true,
      "the sign-in did not save a tick",
    );

    // A folder in the place of the file: nothing can be saved, so the screen stays and says so.
    fs.rmSync(file);
    fs.mkdirSync(file);
    await press(page, '[role="dialog"]', "Start with Claude");
    await page.waitFor(`${dialog}?.querySelector('[role="alert"]')`, "the screen to say that nothing was saved");
    fs.rmdirSync(file);
    await press(page, '[role="dialog"]', "Start with Claude");
    await page.waitFor(`!${dialog}`, "the first start to close");
    assert.equal(saved().enabled.claude, true);

    await page.reload();
    await page.waitFor(`document.querySelector('header')?.innerText.includes("Claude")`, "Claude to be the one who works");
    assert.equal(await page.eval(`Boolean(${dialog})`), false, "the first start came a second time");

    // Open a film and work from the chat settings button using keyboard and Subscriptions inside Fish Tank.
    await page.eval(`localStorage.setItem("aideos_active_film_id", "code-cards")`);
    await page.goto(`${server.url}#cut`);
    await page.reload();
    const opener = `document.querySelector('[aria-label="Choose who does the work"]')`;
    await page.waitFor(`${opener} && document.querySelector('[data-testid="film-chat"][aria-label="Talk to Claude"][data-maker-state="ready"]')`, "the chat to be ready");
    await page.eval(`${opener}.focus()`);
    await page.key("Enter");
    await page.waitFor(`${dialog}`, "Fish Tank to open from chat settings");
    await press(page, '[role="dialog"]', "Subscriptions");
    await press(page, '[role="dialog"]', "Stop using Claude");
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]').innerText.includes("Not connected")`, "the chat to say nobody is connected");
    assert.equal(saved().enabled.claude, false);
    await press(page, '[role="dialog"]', "Use Claude");
    await page.waitFor(`document.querySelector('[data-testid="film-chat"][aria-label="Talk to Claude"][data-maker-state="ready"]')`, "Claude to work again");
    assert.equal(saved().enabled.claude, true);
    // Escape returns from Subscriptions to Team, then closes the dialog and restores focus to the opener.
    await page.key("Escape");
    await page.waitFor(`${dialog}?.querySelector('[data-fish-job]')`, "back to the fish grid");
    await page.key("Escape");
    await page.waitFor(`!${dialog} && document.activeElement === ${opener}`, "focus to return to the opener button");

    // Saved seat without model/effort ("usual") keeps working; choosing Opus + High sends --model opus --effort high.
    const picker = `document.querySelector('[data-testid="film-chat"] form [data-testid="team-button"]')`;
    const say = async (text: string) => {
      await send(page, text);
      await page.waitFor(`document.querySelector('[data-testid="film-chat"]').innerText.includes(${JSON.stringify(`You said: ${text}`)})`, `the answer to ${text}`);
      const { args } = calls().slice(-1)[0];
      return ["--model", "--effort"].map((flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null));
    };
    assert.deepEqual(await say("first"), [null, null], "a model was named though none was chosen");

    await page.focus('[data-testid="film-chat"] form [data-testid="team-button"]');
    await page.key("Enter");
    await page.waitFor(`${dialog}?.querySelector('[data-fish-job="orchestrator"]')`, "Fish Tank in One agent mode");
    await page.eval(`${dialog}.querySelector('[data-fish-job="orchestrator"]').click()`);
    await page.waitFor(`${dialog}?.querySelector('[role="option"][aria-label="Opus"]')`, "Opus bubble");
    await page.eval(`${dialog}.querySelector('[role="option"][aria-label="Opus"]').click()`);
    await page.waitFor(`${dialog}?.querySelector('[aria-label="Thinking depth"]')`, "Depth stepper for Opus");
    // Unversioned fake Claude starts with no level lit ("not set" for screen readers) and never says "Usual".
    assert.equal(await page.eval(`${dialog}.innerText.includes("Usual")`), false, "Usual must not appear");
    await press(page, '[role="dialog"]', "Think more");
    await page.waitFor(`${dialog}.querySelector('[aria-label="Thinking depth"]').innerText.includes("Low")`, "first press sets real level");
    await press(page, '[role="dialog"]', "Think more");
    await page.waitFor(`${dialog}.querySelector('[aria-label="Thinking depth"]').innerText.includes("High")`, "High to be chosen");
    await page.key("Escape");
    await page.waitFor(`${dialog}?.querySelector('[data-fish-job="orchestrator"]')`, "back to fish grid");
    await page.key("Escape");
    await page.waitFor(`!${dialog} && document.activeElement === ${picker}`, "focus back to team button");
    await page.waitFor(`${picker}.innerText.includes("Opus") && ${picker}.title.includes("High")`, "button to show Opus with High");

    await page.reload();
    await page.waitFor(`${picker}?.innerText.includes("Opus") && ${picker}?.title.includes("High")`, "choice to stay after reload");
    assert.deepEqual(await say("second"), ["opus", "high"]);
  } finally {
    await page.close();
    server.stop();
    choiceBack();
  }
});

journey("Two makers: an empty one stays named with the reason, and the other takes the message over", async (ctx) => {
  const chrome = findChromeBinary();
  if (!chrome) throw new Error("Chrome is needed for this journey");
  const bin = path.join(ctx.workDir, "bin");
  const claudeRuns = installFakeClaude(bin), codexRuns = installFakeCodex(bin);
  const realMakersBack = onlyFakeClaude(bin);
  fs.mkdirSync(path.join(bin, "home/.aideos"), { recursive: true });
  fs.writeFileSync(path.join(bin, "home/.aideos/connections.json"), JSON.stringify({ enabled: { claude: true, codex: true } }));
  const choiceBack = withoutChoice();
  const server = await startEditor(getVideosDir());
  realMakersBack();
  const page = await StudioPage.open(chrome);
  const chat = `document.querySelector('[data-testid="film-chat"]')`;
  const says = (text: string) => `${chat}?.innerText.includes(${JSON.stringify(text)})`;
  const picker = `${chat}.querySelector('form [data-testid="team-button"]')`;
  const dialog = `document.querySelector('[data-testid="fish-tank"] [role="dialog"]')`;
  const lines = () => page.eval<string[]>(`[...document.querySelectorAll('[data-testid="chat-takes-over"]')].map((line) => line.innerText)`);
  try {
    await page.goto(`${server.url}#cut`);
    await page.eval(`localStorage.setItem("aideos_active_film_id", "attention-arcs")`);
    await page.reload();
    await page.waitFor(`document.querySelector('[data-testid="film-chat"][aria-label="Talk to Claude"][data-maker-state="ready"]')`, "Claude to be ready");
    await send(page, "first");
    await page.waitFor(says("You said: first"), "Claude's answer");
    assert.deepEqual(await lines(), [], "nobody took over yet");

    // Claude's allowance ends. Nobody takes over unasked; button reports why Claude cannot work.
    const back = new Date(Date.now() + 3_600_000);
    back.setSeconds(0, 0);
    fs.writeFileSync(path.join(bin, "empty"), back.toISOString());
    await send(page, "second");
    await page.waitFor(says("Use ChatGPT instead"), "the offer of the other maker");
    await page.waitFor(`${picker}?.innerText.startsWith("Claude, back ")`, "the button to say that Claude is empty");
    assert.equal(codexRuns().length, 0, "ChatGPT was started though nobody asked for it");
    await page.reload();
    await page.waitFor(`${picker}?.innerText.startsWith("Claude, back ")`, "the button to say it after a reload too");
    const before = claudeRuns().length;
    await page.clickButton("Use ChatGPT instead");
    await page.waitFor(says("ChatGPT heard: second"), "ChatGPT's answer to the same message");
    assert.deepEqual(await lines(), ["ChatGPT answers from here"]);
    assert.equal(await page.eval(says("Use ChatGPT instead")), false, "the offer is still there");
    assert.equal(claudeRuns().length, before, "Claude was asked again");
    assert.match(codexRuns()[0].prompt, /first/, "ChatGPT was not told what was said before");

    // The allowance is back, and the owner picks Claude again through the Fish Tank.
    fs.rmSync(path.join(bin, "empty"));
    await page.eval(`fetch("/api/connections/claude/check", { method: "POST" })`);
    await page.reload();
    await page.waitFor(`${picker}`, "team button after reload");
    await page.eval(`${picker}.click()`);
    await page.waitFor(`${dialog}?.querySelector('[data-fish-job="orchestrator"]')`, "Fish Tank open");
    await page.eval(`${dialog}.querySelector('[data-fish-job="orchestrator"]').click()`);
    await page.waitFor(`${dialog}?.querySelector('[role="tab"]')`, "maker tabs");
    await page.eval(`[...${dialog}.querySelectorAll('[role="tab"]')].find((t) => t.innerText.startsWith("Claude")).click()`);
    await page.waitFor(`${dialog}?.querySelector('[role="option"][aria-label="Opus"]')`, "Claude Opus bubble");
    await page.eval(`${dialog}.querySelector('[role="option"][aria-label="Opus"]').click()`);
    await press(page, '[role="dialog"]', "Done");
    await press(page, '[role="dialog"]', "Done");
    await page.waitFor(`!${dialog}`, "Fish Tank closed");
    await send(page, "third");
    await page.waitFor(says("You said: third"), "Claude's answer after switching back");
    assert.deepEqual(await lines(), ["ChatGPT answers from here", "Claude answers from here"]);
  } finally {
    await page.close();
    server.stop();
    choiceBack();
  }
});

journey("Fish tank: same window and 0 px size change from top right, Start box and chat, plus saved usual team and typed model", async (ctx) => {
  const chrome = findChromeBinary();
  if (!chrome) throw new Error("Chrome is needed for this journey");
  const bin = path.join(ctx.workDir, "bin");
  const claudeRuns = installFakeClaude(bin), codexRuns = installFakeCodex(bin);
  const realMakersBack = onlyFakeClaude(bin);
  fs.mkdirSync(path.join(bin, "home/.aideos"), { recursive: true });
  fs.writeFileSync(path.join(bin, "home/.aideos/connections.json"), JSON.stringify({ enabled: { claude: true, codex: true } }));
  // Old saved team with omitted effort ("usual") must keep working cleanly.
  fs.writeFileSync(
    path.join(bin, "home/.aideos/team.json"),
    JSON.stringify({
      team: {
        orchestrator: { agent: "claude", model: "opus" },
        script: { agent: "claude", model: "opus" },
        pictures: { agent: "codex", model: "gpt" },
        flow: { agent: "claude", model: "opus" },
        review: { agent: "codex", model: "gpt" },
      },
    }),
  );
  const choiceBack = withoutChoice();
  const server = await startEditor(getVideosDir());
  realMakersBack();
  const page = await StudioPage.open(chrome);
  const dialog = `document.querySelector('[data-testid="fish-tank"] [role="dialog"]')`;
  const home = '[data-testid="films-home"] form';
  const chat = '[data-testid="film-chat"] form';
  const rect = () => page.eval<{ width: number; height: number }>(`(() => { const r = ${dialog}.getBoundingClientRect(); return { width: Math.round(r.width), height: Math.round(r.height) }; })()`);

  try {
    await page.goto(`${server.url}#films`);
    await page.eval(`localStorage.setItem("aideos_active_film_id", "distributions")`);
    await page.reload();
    await page.waitFor(`document.querySelector('header')?.innerText.includes("Claude")`, "top-right maker button");

    // 1. Open from TOP RIGHT header button: verify 0 px size change across Team -> Fish -> Subscriptions -> Team.
    await page.eval(`[...document.querySelectorAll('header button')].find((b) => b.innerText.includes("Claude")).click()`);
    // Nothing picked yet, so the picked model does every job; the owner picks the team in the window.
    await page.waitFor(`${dialog}?.querySelector('[data-fish-job="orchestrator"][aria-label^="All jobs:"]')`, "Fish Tank from top right");
    await press(page, '[role="dialog"]', "Team");
    await page.waitFor(`${dialog}?.querySelector('[data-fish-job="script"]')`, "the team in the Fish Tank");
    const sizeTeam = await rect();
    assert.equal(await page.eval(`${dialog}.innerText.includes("Usual")`), false, "saved usual seat must not show Usual");

    // Edit Words fish: pick ChatGPT GPT -> set High -> switch to Haiku (no levels) -> switch to Opus -> set High.
    await page.eval(`${dialog}.querySelector('[data-fish-job="script"]').click()`);
    await page.waitFor(`${dialog}?.querySelector('[role="tab"]')`, "fish editor");
    assert.deepEqual(await rect(), sizeTeam, "window changed size on fish editor step");

    await page.eval(`[...${dialog}.querySelectorAll('[role="tab"]')].find((t) => t.innerText.startsWith("ChatGPT")).click()`);
    await page.waitFor(`${dialog}?.querySelector('[role="option"][aria-label="GPT"]')`, "GPT bubble");
    await page.eval(`${dialog}.querySelector('[role="option"][aria-label="GPT"]').click()`);
    await page.waitFor(`${dialog}?.querySelector('[aria-label="Thinking depth"]')`, "Depth stepper for GPT");
    await press(page, '[role="dialog"]', "Think more");
    await press(page, '[role="dialog"]', "Think more");
    await page.waitFor(`${dialog}.querySelector('[aria-label="Thinking depth"]').innerText.includes("High")`, "High chosen on GPT");

    await page.eval(`[...${dialog}.querySelectorAll('[role="tab"]')].find((t) => t.innerText.startsWith("Claude")).click()`);
    await page.waitFor(`${dialog}?.querySelector('[role="option"][aria-label="Haiku"]')`, "Haiku bubble");
    await page.eval(`${dialog}.querySelector('[role="option"][aria-label="Haiku"]').click()`);
    await page.waitFor(`!${dialog}.querySelector('[aria-label="Thinking depth"]')`, "Depth hidden for Haiku");

    await page.eval(`${dialog}.querySelector('[role="option"][aria-label="Opus"]').click()`);
    await page.waitFor(`${dialog}?.querySelector('[aria-label="Thinking depth"]')`, "Depth shown for Opus");
    await press(page, '[role="dialog"]', "Think more");
    await press(page, '[role="dialog"]', "Think more");
    await page.waitFor(`${dialog}.querySelector('[aria-label="Thinking depth"]').innerText.includes("High")`, "High chosen on Opus");

    // Subscriptions step keeps exact same size.
    await press(page, '[role="dialog"]', "Subscriptions");
    await page.waitFor(`${dialog}.innerText.includes("Where the fish work")`, "Subscriptions step");
    assert.deepEqual(await rect(), sizeTeam, "window changed size on Subscriptions step");
    await press(page, '[role="dialog"]', "Team");
    await page.waitFor(`${dialog}?.querySelector('[data-fish-job="script"][aria-label^="Words: Claude \u00b7 Opus \u00b7 High"]')`, "Words shows Claude Opus High");
    assert.deepEqual(await rect(), sizeTeam, "window changed size returning to Team");
    await press(page, '[role="dialog"]', "Done");
    await page.waitFor(`!${dialog}`, "Fish Tank closed");

    const { team } = JSON.parse(fs.readFileSync(path.join(bin, "home/.aideos/team.json"), "utf8")) as { team: Record<string, unknown> };
    assert.deepEqual(team.script, { agent: "claude", model: "opus", effort: "high" });

    // 2. Open the SAME Fish Tank from the START BOX: proves same window & same Words choice, then set One agent to GPT High.
    await page.eval(`document.querySelector('${home} [data-testid="team-button"]').click()`);
    await page.waitFor(`${dialog}?.querySelector('[data-fish-job="script"][aria-label^="Words: Claude \u00b7 Opus \u00b7 High"]')`, "Start box opens the exact same Fish Tank with the same team");
    await press(page, '[role="dialog"]', "One agent");
    await page.waitFor(`${dialog}?.querySelector('[data-fish-job="orchestrator"][aria-label^="All jobs:"]')`, "One agent mode");
    await page.eval(`${dialog}.querySelector('[data-fish-job="orchestrator"]').click()`);
    await page.eval(`[...${dialog}.querySelectorAll('[role="tab"]')].find((t) => t.innerText.startsWith("ChatGPT")).click()`);
    await page.waitFor(`${dialog}?.querySelector('[role="option"][aria-label="GPT"]')`, "GPT bubble for One agent");
    await page.eval(`${dialog}.querySelector('[role="option"][aria-label="GPT"]').click()`);
    await page.waitFor(`${dialog}?.querySelector('[aria-label="Thinking depth"]')`, "Depth for GPT in One agent");
    await press(page, '[role="dialog"]', "Think more");
    await press(page, '[role="dialog"]', "Think more");
    await page.waitFor(`${dialog}.querySelector('[aria-label="Thinking depth"]').innerText.includes("High")`, "High chosen for One agent");
    await press(page, '[role="dialog"]', "Done");
    await press(page, '[role="dialog"]', "Done");
    await page.waitFor(`!${dialog}`, "closed from Start box");
    await page.waitFor(`document.querySelector('${home} [data-testid="team-button"]').innerText.includes("GPT")`, "Start box button shows GPT");

    // 3. Open the SAME Fish Tank from the CHAT: proves same window & same choice, sends to ChatGPT, then tests typed exact model.
    await page.goto(`${server.url}#cut`);
    await page.reload();
    await page.waitFor(`document.querySelector('${chat} [data-testid="team-button"]')?.innerText.includes("GPT")`, "chat button has the same GPT choice");
    await send(page, "hello there");
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]').innerText.includes("ChatGPT heard: hello there")`, "ChatGPT answered");
    assert.deepEqual([codexRuns()[0].model, codexRuns()[0].effort], ["gpt", "high"]);

    // Open from chat, switch to Claude and type an exact custom model name.
    await page.eval(`document.querySelector('${chat} [data-testid="team-button"]').click()`);
    await page.waitFor(`${dialog}?.querySelector('[data-fish-job="orchestrator"]')`, "same Fish Tank opened from chat");
    await page.eval(`${dialog}.querySelector('[data-fish-job="orchestrator"]').click()`);
    await page.eval(`[...${dialog}.querySelectorAll('[role="tab"]')].find((t) => t.innerText.startsWith("Claude")).click()`);
    await press(page, '[role="dialog"]', "Another model...");
    await page.waitFor(`document.activeElement?.getAttribute("aria-label") === "Exact name of the model"`, "exact model input focused");
    await page.typeText("claude-opus-5-6");
    await page.key("Enter");
    await page.waitFor(`${dialog}.innerText.includes("claude-opus-5-6")`, "typed model selected");
    await press(page, '[role="dialog"]', "Done");
    await press(page, '[role="dialog"]', "Done");
    await page.waitFor(`!${dialog}`, "closed from chat");

    await send(page, "and now you");
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]').innerText.includes("You said: and now you")`, "Claude answered");
    const { args } = claudeRuns().slice(-1)[0];
    assert.equal(args[args.indexOf("--model") + 1], "claude-opus-5-6");
    assert.equal(args.includes("--effort"), false, "no effort was sent for custom unlisted model");
  } finally {
    await page.close();
    server.stop();
    choiceBack();
  }
});

journey("OpenCode free models: Free badge, privacy link, paid no-money recovers via Use a free model, and choice survives refresh", async (ctx) => {
  const chrome = findChromeBinary();
  if (!chrome) throw new Error("Chrome is needed for this journey");
  const bin = path.join(ctx.workDir, "bin");
  installFakeClaude(bin);
  const opencodeRuns = installFakeOpencode(bin);
  const realMakersBack = onlyFakeClaude(bin);
  fs.mkdirSync(path.join(bin, "home/.aideos"), { recursive: true });
  fs.writeFileSync(path.join(bin, "home/.aideos/connections.json"), JSON.stringify({ enabled: { claude: true, opencode: true } }));
  const choiceBack = withoutChoice();
  const server = await startEditor(getVideosDir());
  realMakersBack();
  const page = await StudioPage.open(chrome);
  const dialog = `document.querySelector('[data-testid="fish-tank"] [role="dialog"]')`;
  const chat = '[data-testid="film-chat"]';

  try {
    await page.goto(`${server.url}#films`);
    await page.eval(`localStorage.setItem("aideos_active_film_id", "code-cards")`);
    await page.goto(`${server.url}#cut`);
    await page.reload();
    await page.waitFor(`document.querySelector('${chat} [data-testid="team-button"]')`, "chat maker button");

    // Open Fish Tank from chat, pick OpenCode tab: free models come first, marked Free, with honest privacy notice + link.
    await page.eval(`document.querySelector('${chat} [data-testid="team-button"]').click()`);
    await page.waitFor(`${dialog}?.querySelector('[data-fish-job="orchestrator"]')`, "Fish Tank opened");
    await page.eval(`${dialog}.querySelector('[data-fish-job="orchestrator"]').click()`);
    await page.waitFor(`[...${dialog}.querySelectorAll('[role="tab"]')].some((t) => t.innerText.startsWith("OpenCode"))`, "OpenCode tab");
    await page.eval(`[...${dialog}.querySelectorAll('[role="tab"]')].find((t) => t.innerText.startsWith("OpenCode")).click()`);
    await page.waitFor(`${dialog}?.querySelector('[data-testid="opencode-privacy-note"] a[href="https://opencode.ai/docs/zen/#privacy"]')`, "OpenCode privacy notice with link");
    const firstOptionText = await page.eval<string>(`${dialog}.querySelector('[role="option"]')?.innerText ?? ""`);
    assert.match(firstOptionText, /DeepSeek V4\.1 Flash/i, "DeepSeek V4.1 Flash Free is first");
    assert.match(firstOptionText, /\bFree\b/, "free model is marked Free");

    // Pick paid deepseek/deepseek-flash from All models, close Fish Tank.
    await press(page, '[role="dialog"]', "All 4 models");
    await page.waitFor(`${dialog}?.querySelector('[role="option"][title*="DeepSeek V4.1 Flash 1214"]:not([title*="Free"])')`, "paid model option");
    await page.eval(`${dialog}.querySelector('[role="option"][title*="DeepSeek V4.1 Flash 1214"]:not([title*="Free"])').click()`);
    await press(page, '[role="dialog"]', "Done");
    await press(page, '[role="dialog"]', "Done");
    await page.waitFor(`!${dialog}`, "Fish Tank closed");

    // Send a message that hits Insufficient Balance on the paid model -> shows plain message, "Use a free model" first, plus Claude.
    await send(page, "broke, make it orange");
    await page.waitFor(`document.querySelector('${chat}').innerText.includes("This model costs money")`, "paid balance error shown");
    const buttons = await page.eval<string[]>(`[...document.querySelectorAll('${chat} [data-chat-state="failed"] > div:last-child button')].map((b) => b.innerText.trim())`);
    assert.equal(buttons[0], "Use a free model", "Use a free model is the first button");
    assert.ok(buttons.includes("Use Claude instead"), "Claude stays as another button");

    // Click "Use a free model" -> resends the same message on DeepSeek V4.1 Flash Free and edits the film through MCP tools.
    await press(page, `${chat} [data-chat-state="failed"]`, "Use a free model");
    await page.waitFor(`document.querySelector('${chat}').innerText.includes("The colour is orange now.")`, "free model edited film");
    const promptModels = opencodeRuns().filter((c) => c.method === "session/prompt").map((c) => c.model);
    assert.deepEqual(promptModels, ["deepseek/deepseek-flash", "opencode/deepseek-v4.1-flash-free"]);

    // Choice persists after a full page reload, and OpenCode stays connected.
    await page.reload();
    await page.waitFor(`document.querySelector('${chat} [data-testid="team-button"]')?.innerText.includes("DeepSeek V4.1 Flash Free")`, "free model kept after refresh");
    assert.equal(await page.eval<boolean>(`Boolean(document.querySelector('${chat}[aria-label="Talk to OpenCode"][data-maker-state="ready"]'))`), true, "OpenCode stays ready, not empty");
  } finally {
    await page.close();
    server.stop();
    choiceBack();
  }
});
