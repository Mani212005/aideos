/**
 * File Description: Exercise the channel rule conflict decision made when a film starts.
 * Inputs and outputs: Stored channel rules and a conflicting request -> enforced setting, named decision and proof keys.
 * Used by: backend/journeys/formatReaders.journey.ts.
 */
import assert from "node:assert/strict";
import { ruleSettingsShape } from "../../src/dl/productionControls";
import { CREATIVE_AREAS } from "../../src/toolbox/card";
import { RULE_SETTINGS, type RuleSettings } from "../channels/rules";
import { initChannelProfile, updateChannelRules, buildChannelDirectorNote, resolveChannelDefaults, formatChannelDetail } from "../channels/store";
import { CHANNEL_ASPECTS, CHANNEL_CADENCES, CHANNEL_IDENTITY_MODES, CHANNEL_VOICE_PROVIDERS } from "../channels/schema";
import { readFilm } from "../pipeline/filmStore";
import { deliveredOutputWarnings } from "../pipeline/verifyStage";
import { filmContextText } from "../filmContext";
import { settleProductionRequest } from "../pipeline/settleRequest";
import { saveVision } from "../vision/store";
import fs from "node:fs";
import path from "node:path";
import { settleFilm } from "../filmSettings";
import { answersFor } from "../testSupport/visionAnswers";

export function checkRules() {
  const slug = "proof-channel";
  const { profile, profilePath } = initChannelProfile(slug, "multi-style-lab");
  const answers = answersFor(slug);
  const keys = new Set(["channel.rules", "channel.rules{}.sets"]);
  function conflict(area: string, setting: keyof RuleSettings, value: string | number, other: string | number) {
    const request = { [setting]: other };
    updateChannelRules(slug, () => ({}));
    const before = settleFilm(answers, request);
    assert.equal(before.controls?.[setting], other);
    assert.deepEqual(before.notes, []);
    updateChannelRules(slug, () => ({ [area]: { rule: "Follow this channel.", sets: { [setting]: value } } }));
    const after = settleFilm(answers, request);
    assert.equal(after.controls?.[setting], value, `${area}.${setting}`);
    assert.equal(after.notes.length, 1);
    assert(after.notes[0].includes(`${setting} is ${value}`) && after.notes[0].includes(`the ${area} rule`), after.notes[0]);
  }
  for (const area of Object.keys(CREATIVE_AREAS)) {
    conflict(area, "cta", "on", "off");
    keys.add(`channel.rules{key}="${area}"`);
  }
  for (const setting of RULE_SETTINGS) {
    const field = `channel.rules{}.sets.${setting}`;
    const schema = ruleSettingsShape[setting].unwrap();
    const values = "options" in schema ? schema.options : [1, 1.2];
    for (const value of values) {
      const other = values.find(v => v !== value);
      assert(other !== undefined, field);
      conflict("look", setting, value, other);
      if ("options" in schema) keys.add(`${field}=${JSON.stringify(value)}`);
    }
    keys.add(field);
  }
  saveVision("letters", answers, "an agent");
  const before = filmContextText("letters");
  updateChannelRules(slug, () => ({ camera: { rule: "Use a steady camera.", allowed: ["camera/hold"] } }));
  const after = filmContextText("letters");
  for (const [name, phrase] of [["rule", "Use a steady camera."], ["allowed", "Only: camera/hold."]]) {
    assert(!before.includes(phrase) && after.includes(phrase), name);
    keys.add("channel.rules{}." + name);
  }
  const plan = () => settleProductionRequest({ slug: "letters", script: "Blue sky.", channel: slug, exemptFromOwnerApproval: true });
  function prove(name: string, value: string) {
    keys.add("channel." + name);
    keys.add(`channel.${name}=${JSON.stringify(value)}`);
  }
  for (const mode of CHANNEL_IDENTITY_MODES) {
    fs.writeFileSync(profilePath, JSON.stringify({ ...profile, identityMode: mode, displayName: "Blue sky" }));
    const note = buildChannelDirectorNote(resolveChannelDefaults(slug).profile);
    assert(note.includes(`Blue sky (${slug}, mode: ${mode})`));
    prove("identityMode", mode);
  }
  keys.add("channel.displayName");
  for (const aspect of CHANNEL_ASPECTS) {
    fs.writeFileSync(profilePath, JSON.stringify({ ...profile, format: { defaultAspect: aspect } }));
    assert.deepEqual(plan().formats, [aspect === "9:16" ? "reel" : "long"]);
    prove("format.defaultAspect", aspect);
  }
  keys.add("channel.format");
  for (const provider of CHANNEL_VOICE_PROVIDERS) {
    const audio = { ...profile.audio, voiceProvider: provider, voiceId: "blue" };
    fs.writeFileSync(profilePath, JSON.stringify({ ...profile, audio }));
    const request = plan();
    assert.equal(request.effectiveTtsBackend, provider);
    assert.equal(request.effectiveVoice, "blue");
    prove("audio.voiceProvider", provider);
  }
  keys.add("channel.audio");
  keys.add("channel.audio.voiceId");
  for (const cadence of CHANNEL_CADENCES) {
    fs.writeFileSync(profilePath, JSON.stringify({ ...profile, visual: { ...profile.visual, cadence } }));
    assert.equal(plan().production?.cadence, cadence);
    prove("visual.cadence", cadence);
  }
  const film = readFilm("code-cards");
  assert(film);
  for (const [allow, seconds, warning] of [[true, 4, false], [false, 4, true], [true, 2, true]] as const) {
    fs.writeFileSync(profilePath, JSON.stringify({
      ...profile, audio: { ...profile.audio, allowSilencePauses: allow }, qualityRubric: { minSilenceToleranceSec: seconds },
    }));
    const { allowSilencePauses, silenceToleranceSec } = resolveChannelDefaults(slug);
    const messages = deliveredOutputWarnings({
      film, format: "long", silences: [{ startSec: 1, durationSec: 3 }], allowSilencePauses, silenceToleranceSec,
      durationSec: 10, narrationSec: 10, renderFrames: [0, 299],
    });
    assert.deepEqual(messages, warning ? ["long has 3.0s of silence at 1.0s"] : []);
  }
  keys.add("channel.audio.allowSilencePauses");
  keys.add("channel.qualityRubric");
  keys.add("channel.qualityRubric.minSilenceToleranceSec");
  for (const defaultDirection of ["canvas", "cinema"] as const) {
    fs.writeFileSync(profilePath, JSON.stringify({ ...profile, visual: { ...profile.visual, defaultDirection } }));
    assert.equal(plan().cinema, defaultDirection === "cinema");
    prove("visual.defaultDirection", defaultDirection);
  }
  fs.writeFileSync(profilePath, JSON.stringify({ ...profile, description: "Blue sky collection" }));
  const loaded = resolveChannelDefaults(slug);
  assert(formatChannelDetail(loaded.profile, profilePath).includes("Blue sky collection"));
  keys.add("channel.description");
  assert.equal(loaded.lens, "live-stage");
  assert.deepEqual(loaded.profile.visual.allowedLenses, ["live-stage"]);
  for (const [bad, reason] of [
    [{ ...profile, slug: "different" }, /does not match directory/],
    [{ ...profile, schema: "aideos.channel/99" }, /schema/],
    [{ ...profile, visual: { ...profile.visual, defaultLens: "missing" } }, /visual.defaultLens/],
    [{ ...profile, visual: { ...profile.visual, allowedLenses: ["missing"] } }, /visual.allowedLenses/],
  ] as const) {
    fs.writeFileSync(profilePath, JSON.stringify(bad));
    assert.throws(() => resolveChannelDefaults(slug), reason);
  }
  keys.add("channel.slug");
  prove("schema", "aideos.channel/1");
  prove("visual.defaultLens", "live-stage");
  keys.add("channel.visual.allowedLenses");
  keys.add('channel.visual.allowedLenses[]="live-stage"');
  keys.add("channel.visual");
  fs.writeFileSync(profilePath, JSON.stringify({ ...profile, visual: { ...profile.visual, visualBibleDir: "plates" } }));
  assert.equal(resolveChannelDefaults(slug).visualBiblePath, path.join(loaded.channelDir, "plates"));
  keys.add("channel.visual.visualBibleDir");
  console.log("Told to the agent, not enforced", [
    "channel.rules{}.rule", "channel.rules{}.allowed", "channel.displayName", "channel.identityMode",
  ].join(", "));
  return keys;
}
