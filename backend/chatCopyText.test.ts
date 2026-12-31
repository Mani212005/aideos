/**
 * File Description: What the copy buttons of the Studio chat copy: the owner's message, an answer of the model and an error.
 * Inputs and outputs: stored messages -> the plain text of each item.
 * Used by: the backend unit suite.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { answerCopyText, errorCopyText, messageCopyText } from "../editor/src/components/chat/copyText";
import type { SentComment } from "./studioChat/types";

test("a copy of the owner's message holds their words and comments, never the moment", () => {
  assert.equal(messageCopyText({ text: "Make it blue.\nThen louder." }), "Make it blue.\nThen louder.");
  const comments = [{ number: 1, text: "Bigger sun" }, { number: 2, text: "No cloud" }] as SentComment[];
  assert.equal(messageCopyText({ text: "Bigger sun No cloud, please", words: "Please", comments }), "Bigger sun\nNo cloud\nPlease");
  assert.equal(messageCopyText({ text: "Bigger sun No cloud", comments }), "Bigger sun\nNo cloud");
});

test("a copy of an answer is its plain text as it reads, without marks", () => {
  assert.equal(
    answerCopyText("## Script\nThe **sky** is `blue`.\n\n1. Sun\n2. _Air_\n\n- [done](https://example.com)"),
    "Script\n\nThe sky is blue.\n\n1. Sun\n2. Air\n\n- done",
  );
});

test("a copy of an error is its sentence alone", () => {
  assert.equal(errorCopyText({ error: "OpenCode's free usage limit was reached.\n" }), "OpenCode's free usage limit was reached.");
});
