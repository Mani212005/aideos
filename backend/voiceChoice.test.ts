/**
 * File Description: Who speaks a script on the Script page: the choice of each script, and what the answer of the start form starts it with.
 * Inputs and outputs: a remembered choice and a film's narrator -> the choice shown and the key it is kept under.
 * Used by: the backend unit suite.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { madeVoiceName, voiceChoiceKey, voiceChoiceOf } from "../editor/src/components/paper/voiceChoice";

test("each script of each film keeps its own choice", () => {
  const keys = [voiceChoiceKey("a", "long"), voiceChoiceKey("a", "reel"), voiceChoiceKey("b", "long")];
  assert.equal(new Set(keys).size, 3);
});

test("a script starts from the start form's answer and then keeps what the owner chose", () => {
  assert.equal(voiceChoiceOf(null, "owner"), "record");
  assert.equal(voiceChoiceOf(null, "cloned"), "voice");
  assert.equal(voiceChoiceOf(null, "other"), "voice");
  assert.equal(voiceChoiceOf(null, undefined), "record", "a film from before the question records, as it did");
  assert.equal(voiceChoiceOf("record", "cloned"), "record");
  assert.equal(voiceChoiceOf("voice", "owner"), "voice");
});

test("the bar says which voice speaks when it is not the owner's clone", () => {
  assert.deepEqual(madeVoiceName("vcd-my-voice", "My voice"), { side: "My cloned voice", speaks: null });
  assert.deepEqual(madeVoiceName("kokoro-af_heart", "Kokoro: Heart (Default Narrative - Female)"), { side: "Computer voice", speaks: "Kokoro: Heart" });
});
