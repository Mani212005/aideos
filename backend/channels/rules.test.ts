/**
 * File Description: Tests that encode the owner's decisions of 2026-12-25: the spoken request and the end card, 1.2x speech and
 * a change every few seconds belong only to films on channels that ask for them; the voice is the one named for the
 * film; and a film from before keeps the rules of its time.
 * Inputs and outputs: throwaway channels, vision answers and gate facts -> assertions on the settings and on what is refused.
 * Used by: bun run test / npm test (backend glob).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { Command } from "commander";
import { environment } from "../env";
import { answersFor as answers } from "../testSupport/visionAnswers";
import { evaluateExportGate, type GateFacts } from "../exportGate/gate";
import { settleFilm, startedBefore } from "../filmSettings";
import { packageDir } from "../pipeline/filmStore";
import { chosenVoiceFinding } from "../voiceOfChoice";
import { registerChannelCommands } from "./cli";
import { EXPLAINER_RULES } from "./rules";
import { initChannelProfile, resolveChannelProfilePath, updateChannelRules } from "./store";

const channels = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-rules-test-"));
const previous = environment.AIDEOS_CHANNELS_DIR;
environment.AIDEOS_CHANNELS_DIR = channels;
initChannelProfile("explainers", "tech-explainer");
updateChannelRules("explainers", () => EXPLAINER_RULES);
initChannelProfile("horror", "watercolor-horror");
initChannelProfile("letters", "tech-explainer");
updateChannelRules("letters", () => ({ ground: { rule: "Our films stand on plain paper.", sets: { background: "plain" } } }));

after(() => {
  for (const dir of [channels, packageDir("rules-old-film"), packageDir("rules-new-film")]) fs.rmSync(dir, { recursive: true, force: true });
  if (previous === undefined) delete environment.AIDEOS_CHANNELS_DIR;
  else environment.AIDEOS_CHANNELS_DIR = previous;
});

test("channel rule changes only rules, including when another tool saved extra settings", async () => {
  initChannelProfile("custom", "tech-explainer");
  const file = resolveChannelProfilePath("custom");
  const original = JSON.parse(fs.readFileSync(file, "utf8"));
  original.custom = { tags: ["one", "two"] };
  original.audio.custom = false;
  delete original.audio.voiceProvider;
  fs.writeFileSync(file, JSON.stringify(original));

  const program = new Command();
  registerChannelCommands(program);
  await program.parseAsync(["channel", "rule", "custom", "--explainer"], { from: "user" });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { ...original, rules: EXPLAINER_RULES });
});

test("only a channel that asks for them gets the closing request, 1.2x speech and the quick tempo", () => {
  const quick = settleFilm(answers("explainers"), { cta: "off" });
  assert.deepEqual(quick.controls, { cta: "on", tempo: "quick", narrationRate: 1.2, cadence: "cinema-30", narrator: "cloned" });
  assert.match(quick.notes.join(), /cta is on, not off: the ending rule of channel "explainers"/, "a rule changed the request in silence");
  assert.deepEqual(settleFilm(answers("horror"), undefined).controls, { cta: "off", tempo: "free", narrationRate: 1, cadence: "on-2s", narrator: "cloned" });
  assert.deepEqual(settleFilm(answers("none"), undefined).controls, { cta: "off", tempo: "free", narrationRate: 1, narrator: "cloned" });
  assert.deepEqual(settleFilm(undefined, { sfx: "off" }).controls, { sfx: "off" }, "a film from before the vision step got new settings");
});

test("a plain ground is the owner's word when he says so about the film or in its channel", () => {
  assert.equal(settleFilm(answers("letters"), undefined).controls?.background, "plain");
  assert.equal(settleFilm({ ...answers("none"), ground: "plain" }, undefined).controls?.background, "plain");
  assert.equal(settleFilm({ ...answers("none"), ground: "any" }, undefined).controls?.background, undefined);
  assert.equal(settleFilm({ ...answers("none"), music: "none" }, undefined).controls?.music, "off");
  assert.equal(settleFilm({ ...answers("none"), music: "warm acoustic" }, undefined).controls?.music, undefined);
});

test("a film started before keeps its settings, also when its owner answers the questions later", () => {
  const started = (slug: string, production: object): boolean => {
    fs.mkdirSync(packageDir(slug), { recursive: true });
    fs.writeFileSync(path.join(packageDir(slug), "run-state.json"), JSON.stringify({ production }));
    return startedBefore(slug);
  };
  assert.equal(started("rules-old-film", { cta: "on" }), true);
  assert.equal(started("rules-new-film", { cta: "on", tempo: "free" }), false);
  assert.equal(startedBefore("rules-no-film"), false);
});

test("the export gate lets a slow, silent film without a request finish, and still refuses it on a quick channel", () => {
  const slow: GateFacts = {
    subject: "The well", title: "The well", format: "long", direction: "canvas", storySec: 60,
    sentences: { value: [{ text: "Nobody came back.", startSec: 50, endSec: 52 }] },
    events: { value: [] }, captionSec: { value: [] }, sound: { missing: "not measured" }, declaredEffects: 0,
    delivery: { value: [] }, switchedOff: {},
  };
  const failing = (facts: GateFacts) => evaluateExportGate(facts).checks.filter((check) => check.status === "fail").map((check) => check.key);
  assert.deepEqual(failing(slow), ["spoken-cta", "opening", "pace", "sound-effects"]);
  const free = evaluateExportGate({ ...slow, switchedOff: { cta: "off", tempo: "free" } });
  assert.equal(free.finished, true, JSON.stringify(free.checks));
});

test("a film is held to the voice its owner chose", () => {
  assert.equal(chosenVoiceFinding({ ttsBackend: "kokoro:af_heart" }, "other"), null);
  assert.equal(chosenVoiceFinding({ ttsBackend: "vcd:me:auto" }, "cloned"), null);
  assert.equal(chosenVoiceFinding({ ttsBackend: "vcd:me:auto" }, "other")?.severity, "error");
  assert.equal(chosenVoiceFinding({ ttsBackend: "kokoro:af_heart" }, "cloned")?.severity, "error");
  assert.equal(chosenVoiceFinding({ ttsBackend: "vcd:me:auto" }, "owner")?.severity, "warning", "a stand-in passes without a word");
  assert.equal(chosenVoiceFinding({ ttsBackend: "vcd:me:auto", ownRecording: true }, "owner"), null);
});
