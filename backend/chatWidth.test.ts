/**
 * File Description: The chat panel's width: its limits in small and large windows, and that the browser remembers the choice.
 * Inputs and outputs: widths, window widths and a storage -> asserted widths.
 * Used by: npm test (node --test glob over backend/**).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { clampChatWidth, keepChatWidth, maxChatWidth, MIN_CHAT_WIDTH, readChatWidth } from "../editor/src/state/chatWidth";

test("the chat stays between its smallest width and half the window", () => {
  assert.equal(clampChatWidth(100, 1400), MIN_CHAT_WIDTH);
  assert.equal(clampChatWidth(500, 1400), 500);
  assert.equal(clampChatWidth(5000, 1400), 700);
  assert.equal(clampChatWidth(5000, 3000), 720);
  assert.equal(clampChatWidth(5000, 800), 400);
  assert.equal(maxChatWidth(400), MIN_CHAT_WIDTH, "a tiny window never asks for less than the smallest width");
});

test("a chosen width is remembered and forgetting it brings the normal one back", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
  assert.equal(readChatWidth(storage), null);
  keepChatWidth(storage, 512);
  assert.equal(readChatWidth(storage), 512);
  keepChatWidth(storage, null);
  assert.equal(readChatWidth(storage), null);
  for (const [value, width] of [["rubbish", null], ["12", null], ["99999", 720]] as const) {
    kept.set("aideos.chatWidth", value);
    assert.equal(readChatWidth(storage), width, value);
  }
});
