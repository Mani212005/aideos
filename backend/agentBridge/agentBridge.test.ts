/**
 * File Description: Comprehensive unit and integration tests for the Aideos Agent Bridge Hub.
 * Tests task queue lifecycle, dispatch to the agent the Studio runs (and the task that nobody takes), MCP tools, and hybrid timeout fallback.
 * Inputs and outputs: agent bridge task dispatch and queue fixtures -> test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  TaskQueue,
  taskQueue,
  buildTaskContext,
  dispatchTask,
  reachedAgent,
} from "./index";

test("TaskQueue creates, stores, and retrieves tasks with rich context", () => {
  const queue = new TaskQueue();
  const context = {
    filmId: "test-slug",
    filmTitle: "Test Film",
    scriptText: "# Test Script",
    durationSec: 42,
    shotCount: 5,
  };

  const task = queue.createTask({
    eventType: "design_film",
    filmId: "test-slug",
    filmTitle: "Test Film",
    prompt: "Directing prompt for test",
    context,
    dispatchedChannels: ["mcp_queue", "agent_run"],
  });

  assert.ok(task.id.startsWith("task-"));
  assert.equal(task.status, "pending");
  assert.equal(task.filmId, "test-slug");
  assert.equal(task.filmTitle, "Test Film");
  assert.deepEqual(task.dispatchedChannels, ["mcp_queue", "agent_run"]);

  const retrieved = queue.getTask(task.id);
  assert.deepEqual(retrieved, task);
});

test("TaskQueue lists pending tasks with optional slug filtering", () => {
  const queue = new TaskQueue();
  const t1 = queue.createTask({
    eventType: "design_film",
    filmId: "film-a",
    filmTitle: "Film A",
    prompt: "Prompt A",
    context: { filmId: "film-a", filmTitle: "Film A" },
    dispatchedChannels: ["mcp_queue"],
  });
  queue.createTask({
    eventType: "reel_cut",
    filmId: "film-b",
    filmTitle: "Film B",
    prompt: "Prompt B",
    context: { filmId: "film-b", filmTitle: "Film B" },
    dispatchedChannels: ["mcp_queue"],
  });

  const allPending = queue.listPendingTasks();
  assert.equal(allPending.length, 2);

  const filmAPending = queue.listPendingTasks("film-a");
  assert.equal(filmAPending.length, 1);
  assert.equal(filmAPending[0].id, t1.id);
});

test("TaskQueue transitions status cleanly across the full lifecycle", () => {
  const queue = new TaskQueue();
  const task = queue.createTask({
    eventType: "design_film",
    filmId: "film-lifecycle",
    filmTitle: "Lifecycle Test",
    prompt: "Test lifecycle",
    context: { filmId: "film-lifecycle", filmTitle: "Lifecycle Test" },
    dispatchedChannels: ["mcp_queue"],
  });

  assert.equal(task.status, "pending");

  // Claim
  const claimed = queue.claimTask(task.id, "crewmate-1");
  assert.equal(claimed.status, "claimed");
  assert.equal(claimed.claimedBy, "crewmate-1");
  assert.ok(claimed.claimedAt);

  // Claiming again should throw
  assert.throws(() => queue.claimTask(task.id, "crewmate-2"), /cannot be claimed/);

  // Complete
  const completed = queue.completeTask(task.id, { shotsAdded: 3 });
  assert.equal(completed.status, "completed");
  assert.ok(completed.completedAt);
  assert.deepEqual(completed.result, { shotsAdded: 3 });
});

test("TaskQueue emits lifecycle events to registered listeners", () => {
  const queue = new TaskQueue();
  const events: string[] = [];

  const unsubscribe = queue.addListener((event, t) => {
    events.push(`${event}:${t.id}`);
  });

  const task = queue.createTask({
    eventType: "design_film",
    filmId: "film-listener",
    filmTitle: "Listener Test",
    prompt: "Listener prompt",
    context: { filmId: "film-listener", filmTitle: "Listener Test" },
    dispatchedChannels: ["mcp_queue"],
  });

  queue.claimTask(task.id, "agent-listener");
  queue.completeTask(task.id, { ok: true });

  assert.equal(events.length, 3);
  assert.equal(events[0], `created:${task.id}`);
  assert.equal(events[1], `claimed:${task.id}`);
  assert.equal(events[2], `completed:${task.id}`);

  unsubscribe();
});

test("buildTaskContext resolves existing video package files", () => {
  const context = buildTaskContext({
    eventType: "design_film",
    filmId: "sample-explainer",
    filmTitle: "Sample Explainer",
  });

  assert.equal(context.filmId, "sample-explainer");
  assert.equal(context.filmTitle, "Sample Explainer");
  assert.ok(context.film);
  assert.ok(context.durationSec && context.durationSec > 0);
  assert.ok(context.shotCount && context.shotCount > 0);
});

test("buildTaskContext reports a voiceover word file it cannot parse instead of dropping it silently", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-context-words-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pkg = path.join(root, "videos", "words-film");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "voiceover_words.json"), "{not json", "utf8");
  const warn = t.mock.method(console, "warn", () => {});

  const context = buildTaskContext({ eventType: "design_film", filmId: "words-film", filmTitle: "Words Film" }, root);

  assert.equal(context.voiceoverWords, undefined);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /voiceover word timings for "words-film"/);
});

test("a task that no agent takes stays in the queue, is not marked as sent and keeps the same plain message", async () => {
  taskQueue.clear();

  const res = await dispatchTask({ eventType: "design_film", filmId: "untaken-task-test", filmTitle: "Untaken Task Test" });

  assert.equal(res.ok, true);
  assert.ok(res.taskId.startsWith("task-"));
  assert.deepEqual(res.channels, ["mcp_queue"], "only the queue holds it");
  assert.deepEqual(res.task.dispatchedChannels, ["mcp_queue"]);
  assert.equal(reachedAgent(res.channels), false, "nobody will act on it, so the Studio does not call it sent");
  assert.equal(res.message, `Task ${res.taskId} waits: nobody took it`);

  // The queue still lets an agent that connects later claim it.
  const claimed = taskQueue.claimTask(res.taskId, "later-agent");
  assert.equal(claimed.status, "claimed");
  assert.equal(claimed.claimedBy, "later-agent");
});

test("buildTaskContext handles non-conforming film identifiers without throwing exceptions", () => {
  assert.doesNotThrow(() => {
    const context = buildTaskContext({
      eventType: "design_film",
      filmId: "Invalid Slug With Spaces & UPPERCASE!",
      filmTitle: "Non Conforming Film",
    });

    assert.equal(context.filmId, "Invalid Slug With Spaces & UPPERCASE!");
    assert.equal(context.filmTitle, "Non Conforming Film");
    assert.equal(context.film, null);
  });
});
