/**
 * File Description: Journey of the owner's makers: the very first start asks once who makes the films, a sign-in turns to Connected by itself, a tick decides who works and stays after a reload, the keyboard alone is enough, and the model chosen under the message is the one that answers. A model and its thinking level can be chosen for the team, in the Start box and by an exact name, and reach the program that starts. When a maker is out of allowance the chat says so and another one takes over.
 * Inputs and outputs: a stand-in claude that is signed out and an empty home folder -> assertions on the page, on the saved ticks and on how claude is started.
 * Used by: scripts/run_node_tests.ts.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { getVideosDir } from "../videoPackageLoader";
import { findChromeBinary } from "../scene/chromeBinary";
import { installFakeClaude, installFakeCodex, onlyFakeClaude } from "../testSupport/fakeClaude";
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

journey("Connect: the first start asks once, a sign-in shows by itself, and a tick decides who works, and the chosen model answers", async (ctx) => {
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
  const dialog = "document.querySelector('[role=\"dialog\"]')";
  const button = (label: string) => `[...document.querySelectorAll('[role="dialog"] button')].find((one) => (one.ariaLabel ?? one.innerText).startsWith(${JSON.stringify(label)}))`;
  const press = async (key: string, code: number, text?: string) => {
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key, code: key === " " ? "Space" : key, windowsVirtualKeyCode: code, ...(type === "keyDown" && text ? { text } : {}) });
  };
  try {
    await page.goto(`${server.url}#films`);
    await page.waitFor(`${dialog}?.innerText.includes("Who makes your films with you?") && ${button("Sign in")}`, "the first start");
    assert.equal(await page.eval(`${button("Start")}.disabled`), true, "nobody is connected, so nothing can start");
    await page.eval(`${button("Sign in")}.click()`);
    await page.waitFor(`${dialog}.innerText.includes("Finish on the page that opened")`, "the sign-in to begin");
    await page.waitFor(`${button("Start with Claude")}?.disabled === false`, "the row to turn to Connected by itself");
    // Who signs in from here wants to use it: the tick is saved before Start is pressed.
    assert.equal(await page.eval(`(async () => { for (let i = 0; i < 40; i++) { const all = await (await fetch("/api/connections")).json(); if (!all.first && all.connections[0].enabled) return true; await new Promise((next) => setTimeout(next, 250)); } return false; })()`), true, "the sign-in did not save a tick");
    // A folder in the place of the file: nothing can be saved, so the screen stays and says so.
    const file = path.join(bin, "home/.aideos/connections.json");
    fs.rmSync(file);
    fs.mkdirSync(file);
    await page.eval(`${button("Start with Claude")}.click()`);
    await page.waitFor(`${dialog}?.querySelector('[role="alert"]')`, "the screen to say that nothing was saved");
    await new Promise((next) => setTimeout(next, 4_000));
    assert.equal(await page.eval(`Boolean(${dialog}?.querySelector('[role="alert"]'))`), true, "the sentence went away though nothing was saved");
    fs.rmdirSync(file);
    await page.eval(`${button("Start with Claude")}.click()`);
    await page.waitFor(`!${dialog}`, "the first start to close");
    assert.equal(saved().enabled.claude, true);

    await page.reload();
    await page.waitFor(`document.querySelector('header')?.innerText.includes("Claude")`, "Claude to be the one who works");
    assert.equal(await page.eval(`Boolean(${dialog})`), false, "the first start came a second time");

    // A film of the test's own folder is open, so the chat has a film to work on.
    await page.eval(`localStorage.setItem("aideos_active_film_id", "code-cards")`);
    // From here the keyboard only.
    await page.goto(`${server.url}#cut`);
    await page.reload();
    const opener = `document.querySelector('[aria-label="Choose who does the work"]')`;
    await page.waitFor(`${opener} && document.querySelector('[data-testid="film-chat"]').innerText.includes("Claude, ready")`, "the chat to be ready");
    await page.eval(`${opener}.focus()`);
    await press("Enter", 13, "\r");
    const claude = `${dialog}?.querySelector('[role="checkbox"]')`;
    await page.waitFor(`${claude}?.ariaChecked === "true"`, "the tick at Claude");
    await press("Tab", 9);
    await press("Tab", 9);
    assert.equal(await page.eval(`document.activeElement === ${claude}`), true, "the second Tab does not reach the first maker");
    await press(" ", 32, " ");
    await page.waitFor(`${claude}.ariaChecked === "false"`, "the tick to go");
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]').innerText.includes("Not connected")`, "the chat to say that nobody is connected");
    assert.equal(saved().enabled.claude, false);
    await press(" ", 32, " ");
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]').innerText.includes("Claude, ready")`, "Claude to work again");
    // A press on the name shows the models and never turns the subscription off, as one press once did.
    const name = `${claude}.parentElement.querySelector('[aria-expanded]')`;
    await page.eval(`${name}.click()`);
    await page.waitFor(`${dialog}.querySelector('[aria-label="The models of Claude"]')?.innerText.includes("Haiku")`, "the models of Claude");
    assert.equal(await page.eval(`${claude}.ariaChecked`), "true", "a press on the name took the tick away");
    assert.equal(saved().enabled.claude, true);
    await press("Escape", 27);
    await page.waitFor(`!${dialog} && document.activeElement === ${opener}`, "the focus to come back to the button");

    // Who types nothing gets the maker's own choice; a choice counts from the next message on, also after a reload.
    const picker = `document.querySelector('[data-testid="film-chat"] form [aria-haspopup="dialog"]')`;
    const say = async (text: string) => {
      await page.focus('[data-testid="chat-field"]');
      await page.typeText(text);
      await page.waitFor(`document.querySelector('[aria-label="Send"]')?.disabled === false`, "the message to be ready");
      await page.eval(`document.querySelector('[aria-label="Send"]').click()`);
      await page.waitFor(`document.querySelector('[data-testid="film-chat"]').innerText.includes(${JSON.stringify(`You said: ${text}`)})`, `the answer to ${text}`);
      const { args } = calls().slice(-1)[0];
      return ["--model", "--effort"].map((flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null));
    };
    assert.deepEqual(await say("first"), [null, null], "a model was named though none was chosen");
    await page.focus('[data-testid="film-chat"] form [aria-haspopup="dialog"]');
    await press("Enter", 13, "\r");
    await page.waitFor(`document.activeElement?.role === "radio"`, "the choice to open");
    await press("ArrowRight", 39);
    await press("ArrowDown", 40);
    await press("Enter", 13, "\r");
    await page.waitFor(`${picker}.innerText.includes("Opus")`, "Opus to be chosen");
    await press("ArrowRight", 39);
    await press("ArrowDown", 40);
    await press("ArrowDown", 40);
    await press("Enter", 13, "\r");
    await page.waitFor(`${picker}.innerText.includes("Opus, High")`, "High to be chosen");
    await press("Escape", 27);
    await page.waitFor(`document.activeElement === ${picker}`, "the focus to come back to the choice");
    await page.reload();
    await page.waitFor(`${picker}?.innerText.includes("Opus, High")`, "the choice to stay after a reload");
    assert.deepEqual(await say("second"), ["opus", "high"]);
    await page.eval(`${picker}.click()`);
    await page.eval(`[...document.querySelectorAll('[role="radio"]')].find((one) => one.innerText.startsWith("Claude chooses")).click()`);
    await page.waitFor(`!${picker}.innerText.includes("Opus")`, "the choice to go back to Claude");
    assert.deepEqual(await say("third"), [null, null], "the old choice still counted");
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
  const picker = `${chat}.querySelector('form [aria-haspopup="dialog"]')`;
  const lines = () => page.eval<string[]>(`[...document.querySelectorAll('[data-testid="chat-takes-over"]')].map((line) => line.innerText)`);
  const send = async (text: string) => {
    await page.focus('[data-testid="chat-field"]');
    await page.typeText(text);
    await page.waitFor(`document.querySelector('[aria-label="Send"]')?.disabled === false`, "the message to be ready");
    await page.eval(`document.querySelector('[aria-label="Send"]').click()`);
  };
  try {
    await page.goto(`${server.url}#cut`);
    // Another film than the journey before, whose conversation is still there.
    await page.eval(`localStorage.setItem("aideos_active_film_id", "attention-arcs")`);
    await page.reload();
    await page.waitFor(says("Claude, ready"), "Claude to be ready");
    assert.equal(await page.eval(`document.querySelectorAll('[data-chat-state]').length`), 0, "the film has a conversation already");
    await send("first");
    await page.waitFor(says("You said: first"), "Claude's answer");
    assert.deepEqual(await lines(), [], "nobody took over yet");

    // Claude's allowance ends. Nobody was chosen, but the conversation is Claude's, so nobody takes over unasked.
    const back = new Date(Date.now() + 3_600_000);
    back.setSeconds(0, 0);
    fs.writeFileSync(path.join(bin, "empty"), back.toISOString());
    await send("second");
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
    await page.waitFor(`${picker}.innerText.startsWith("ChatGPT")`, "the button to name ChatGPT");
    assert.equal(claudeRuns().length, before, "Claude was asked again");
    assert.match(codexRuns()[0].prompt, /first/, "ChatGPT was not told what was said before");

    // The allowance is back, and the owner chooses Claude again in the same chat.
    fs.rmSync(path.join(bin, "empty"));
    await page.eval(`fetch("/api/connections/claude/check", { method: "POST" })`);
    await page.reload();
    await page.waitFor(`${picker}?.innerText.startsWith("ChatGPT")`, "the choice to stay after a reload");
    await page.eval(`${picker}.click()`);
    await page.waitFor(`[...document.querySelectorAll('[role="radio"]')].some((one) => one.innerText === "Claude" && !one.disabled)`, "Claude to be free again");
    await page.eval(`[...document.querySelectorAll('[role="radio"]')].find((one) => one.innerText === "Claude").click()`);
    await page.waitFor(`${picker}.innerText.trim() === "Claude"`, "Claude to be chosen");
    await send("third");
    await page.waitFor(says("You said: third"), "Claude's answer after the change back");
    assert.deepEqual(await lines(), ["ChatGPT answers from here", "Claude answers from here"]);
  } finally {
    await page.close();
    server.stop();
    choiceBack();
  }
});

journey("Model and thinking level: chosen for the team and in the Start box, kept after a reload, and told to the program that starts", async (ctx) => {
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
  // Presses the button of a part of the page by its whole text or its spoken name.
  const press = async (part: string, name: string) => {
    const button = `[...document.querySelectorAll(${JSON.stringify(`${part} button`)})].find((one) => one.innerText.trim() === ${JSON.stringify(name)} || one.ariaLabel?.startsWith(${JSON.stringify(name)}))`;
    await page.waitFor(`${button} && !${button}.disabled`, `the button ${name}`);
    await page.eval(`${button}.click()`);
  };
  const levels = () => page.eval<string[]>(`[...document.querySelectorAll('[aria-label="Thinking"] button')].map((one) => one.innerText.trim())`);
  const picker = (part: string) => `document.querySelector('${part} [aria-haspopup="dialog"]')`;
  const home = '[data-testid="films-home"] form', chat = '[data-testid="film-chat"] form';
  const say = async (text: string) => {
    await page.focus('[data-testid="chat-field"]');
    await page.typeText(text);
    await page.waitFor(`document.querySelector('[aria-label="Send"]')?.disabled === false`, "the message to be ready");
    await page.eval(`document.querySelector('[aria-label="Send"]').click()`);
  };
  try {
    await page.goto(`${server.url}#films`);
    // Another film than the journeys before, whose conversations are still there.
    await page.eval(`localStorage.setItem("aideos_active_film_id", "distributions")`);
    await page.reload();
    const openTeam = async () => {
      await press(home, "The team. Change");
      await press(home, "Who does what");
    };
    await openTeam();
    await press('[role="dialog"]', "Words:");
    await press('[role="dialog"]', "GPT");
    await page.waitFor(`document.querySelector('[role="dialog"] [aria-label="Thinking"]')`, "the thinking levels of GPT");
    assert.deepEqual(await levels(), ["Usual", "Low", "High"]);
    await press('[role="dialog"]', "High");
    await page.waitFor(`document.querySelector('[role="dialog"] [aria-label="Thinking"] [aria-pressed="true"]')?.innerText.trim() === "High"`, "High to be chosen");
    // Haiku thinks as it does, so there is nothing to choose, and the level of GPT does not go along.
    await press('[role="dialog"]', "Haiku");
    await page.waitFor(`!document.querySelector('[role="dialog"] [aria-label="Thinking"]')`, "the levels to go");
    await press('[role="dialog"]', "Opus");
    await press('[role="dialog"]', "High");
    await press('[role="dialog"]', "Done");
    await page.waitFor(`document.querySelector('[role="dialog"] [aria-label^="Words: Claude Opus, High"]')`, "the team to show the choice");
    await page.reload();
    await openTeam();
    await page.waitFor(`document.querySelector('[role="dialog"] [aria-label^="Words: Claude Opus, High"]')`, "the choice to stay after a reload");
    const { team } = JSON.parse(fs.readFileSync(path.join(bin, "home/.aideos/team.json"), "utf8")) as { team: Record<string, unknown> };
    assert.deepEqual(team.script, { agent: "claude", model: "opus", effort: "high" });
    await press('[role="dialog"]', "Done");

    // One agent alone in the Start box: the same choice works in the chat.
    await press(home, "The team. Change");
    await page.eval(`[...document.querySelectorAll('${home} [role="radio"]')].find((one) => one.innerText.includes("alone")).click()`);
    await page.waitFor(picker(home), "the choice beside the one agent");
    await page.eval(`${picker(home)}.click()`);
    for (const name of ["ChatGPT", "GPT", "High"]) await press(home, name);
    await page.waitFor(`${picker(home)}.innerText.includes("GPT, High")`, "the choice to be taken");
    await page.goto(`${server.url}#cut`);
    await page.reload();
    await page.waitFor(`${picker(chat)}?.innerText.includes("GPT, High")`, "the chat to have the same choice");
    await say("hello there");
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]').innerText.includes("ChatGPT heard: hello there")`, "the answer of ChatGPT");
    assert.deepEqual([codexRuns()[0].model, codexRuns()[0].effort], ["gpt", "high"]);

    // A model the list does not carry: its exact name goes to the program as it was typed.
    await page.eval(`${picker(chat)}.click()`);
    await press(chat, "Claude");
    await page.waitFor(`${picker(chat)}.innerText.trim() === "Claude"`, "Claude to be chosen");
    await press(chat, "Another model...");
    await page.typeText("claude-opus-5-6");
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await page.waitFor(`${picker(chat)}.innerText.includes("claude-opus-5-6")`, "the typed name to be chosen");
    await say("and now you");
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]').innerText.includes("You said: and now you")`, "the answer of Claude");
    const { args } = claudeRuns().slice(-1)[0];
    assert.equal(args[args.indexOf("--model") + 1], "claude-opus-5-6");
    assert.equal(args.includes("--effort"), false, "a level nobody chose was named");
  } finally {
    await page.close();
    server.stop();
    choiceBack();
  }
});
