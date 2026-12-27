/**
 * File Description: Comprehensive unit and integration tests for the Aideos Agent Bridge Hub.
 * Tests task queue lifecycle, multi-channel dispatch, Firstmate inbox formatting, MCP tools, and hybrid timeout fallback.
 * Inputs and outputs: agent bridge task dispatch and queue fixtures -> test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { filmGuide } from "../filmGuide";
import {
  TaskQueue,
  taskQueue,
  buildTaskContext,
  buildDirectingPrompt,
  writeFirstmateInboxMessage,
  dispatchTask,
  type AgentTask,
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
    eventType: "auto_build_scenes",
    filmId: "test-slug",
    filmTitle: "Test Film",
    prompt: "Directing prompt for test",
    context,
    dispatchedChannels: ["mcp_queue", "firstmate_inbox"],
  });

  assert.ok(task.id.startsWith("task-"));
  assert.equal(task.status, "pending");
  assert.equal(task.filmId, "test-slug");
  assert.equal(task.filmTitle, "Test Film");
  assert.deepEqual(task.dispatchedChannels, ["mcp_queue", "firstmate_inbox"]);

  const retrieved = queue.getTask(task.id);
  assert.deepEqual(retrieved, task);
});

test("TaskQueue lists pending tasks with optional slug filtering", () => {
  const queue = new TaskQueue();
  const t1 = queue.createTask({
    eventType: "auto_build_scenes",
    filmId: "film-a",
    filmTitle: "Film A",
    prompt: "Prompt A",
    context: { filmId: "film-a", filmTitle: "Film A" },
    dispatchedChannels: ["mcp_queue"],
  });
  queue.createTask({
    eventType: "voiceover_ready",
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
    eventType: "custom_directive",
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
    eventType: "auto_build_scenes",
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
    eventType: "auto_build_scenes",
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

  const context = buildTaskContext({ eventType: "auto_build_scenes", filmId: "words-film", filmTitle: "Words Film" }, root);

  assert.equal(context.voiceoverWords, undefined);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /voiceover word timings for "words-film"/);
});

test("buildDirectingPrompt formats structured markdown with package refs and rules", () => {
  const prompt = buildDirectingPrompt({
    eventType: "auto_build_scenes",
    filmId: "why-dit-replaced-unet",
    filmTitle: "Why DiT Replaced U-Net",
    durationSec: 64.5,
    shotCount: 8,
  });

  assert.ok(prompt.includes("🎬 [Aideos Studio Auto-Prompter]"));
  assert.ok(prompt.includes('for "Why DiT Replaced U-Net" (why-dit-replaced-unet)'));
  assert.ok(prompt.includes("videos/why-dit-replaced-unet/script.md"));
  assert.ok(prompt.includes("videos/why-dit-replaced-unet/film.json"));
  assert.ok(prompt.includes("videos/why-dit-replaced-unet/voiceover.wav"));
  assert.doesNotMatch(prompt, /DIRECTOR_GUIDE/, "the Studio agent cannot open the guide, so its look brief carries the text");
  assert.ok(prompt.includes(filmGuide()), "directing prompt carries the film guide text");
  assert.ok(prompt.includes("npm run validate:film videos/why-dit-replaced-unet/film.json"));
  assert.ok(prompt.indexOf("Look task first") < prompt.indexOf("Design task second"));
  assert.ok(prompt.includes("aideos look check why-dit-replaced-unet"));
  assert.doesNotMatch(prompt, /canvas stations/);
  assert.doesNotMatch(prompt, /rotate visual devices/);
});

test("writeFirstmateInboxMessage writes sequential message files to configured target directory", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-inbox-test-"));

  try {
    const fakeTask = {
      id: "task-test-1",
      eventType: "auto_build_scenes" as const,
      filmId: "test-slug",
      filmTitle: "Test Film",
      prompt: "Test Directing Prompt Content",
      context: {
        filmId: "test-slug",
        filmTitle: "Test Film",
        scriptPath: "videos/test-slug/script.md",
        filmPath: "videos/test-slug/film.json",
        durationSec: 30,
        shotCount: 4,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: "pending" as const,
      dispatchedChannels: ["firstmate_inbox" as const],
    };

    // First write should produce 001.msg
    const res1 = writeFirstmateInboxMessage(fakeTask, tempDir);
    assert.equal(res1.written, true);
    assert.ok(res1.filePath);
    assert.equal(path.basename(res1.filePath), "001.msg");

    const content1 = fs.readFileSync(res1.filePath, "utf8");
    assert.ok(content1.includes("# Aideos Studio Task Directive: auto_build_scenes"));
    assert.ok(content1.includes("**Task ID:** task-test-1"));
    assert.ok(content1.includes("Test Directing Prompt Content"));
    assert.ok(content1.includes("videos/test-slug/film.json"));

    // Second write should produce 002.msg
    const fakeTask2 = { ...fakeTask, id: "task-test-2" };
    const res2 = writeFirstmateInboxMessage(fakeTask2, tempDir);
    assert.equal(res2.written, true);
    assert.ok(res2.filePath);
    assert.equal(path.basename(res2.filePath), "002.msg");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("writeFirstmateInboxMessage degrades cleanly when no inbox directory is configured", () => {
  const oldEnv = process.env.FIRSTMATE_STEERING_INBOX;
  const oldAideosEnv = process.env.AIDEOS_AGENT_INBOX;
  delete process.env.FIRSTMATE_STEERING_INBOX;
  delete process.env.AIDEOS_AGENT_INBOX;

  try {
    const fakeTask: AgentTask = {
      id: "task-test-degrade",
      eventType: "voiceover_ready",
      filmId: "test-slug",
      filmTitle: "Test Film",
      prompt: "Prompt",
      context: { filmId: "test-slug", filmTitle: "Test Film" },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: "pending",
      dispatchedChannels: [],
    };

    const res = writeFirstmateInboxMessage(fakeTask);
    assert.equal(res.written, false);
  } finally {
    if (oldEnv) process.env.FIRSTMATE_STEERING_INBOX = oldEnv;
    if (oldAideosEnv) process.env.AIDEOS_AGENT_INBOX = oldAideosEnv;
  }
});

test("dispatchTask writes authentic generated task ID to Firstmate inbox message and enables claiming", async () => {
  taskQueue.clear();

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-dispatch-inbox-"));
  try {
    const res = await dispatchTask({
      eventType: "auto_build_scenes",
      filmId: "inbox-task-test",
      filmTitle: "Inbox Task Test",
      inboxDir: tempDir,
    });

    assert.equal(res.ok, true);
    assert.ok(res.taskId.startsWith("task-"));
    assert.ok(res.inboxMessagePath);
    assert.ok(fs.existsSync(res.inboxMessagePath));

    const content = fs.readFileSync(res.inboxMessagePath, "utf8");
    assert.ok(content.includes(`**Task ID:** ${res.taskId}`));
    assert.ok(!content.includes("**Task ID:** temp"));
    assert.ok(content.includes(`aideos_claim_task({ taskId: "${res.taskId}" })`));
    assert.ok(!content.includes('aideos_claim_task({ taskId: "temp" })'));

    const claimed = taskQueue.claimTask(res.taskId, "inbox-reader-agent");
    assert.equal(claimed.status, "claimed");
    assert.equal(claimed.claimedBy, "inbox-reader-agent");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("buildTaskContext handles non-conforming film identifiers without throwing exceptions", () => {
  assert.doesNotThrow(() => {
    const context = buildTaskContext({
      eventType: "auto_build_scenes",
      filmId: "Invalid Slug With Spaces & UPPERCASE!",
      filmTitle: "Non Conforming Film",
    });

    assert.equal(context.filmId, "Invalid Slug With Spaces & UPPERCASE!");
    assert.equal(context.filmTitle, "Non Conforming Film");
    assert.equal(context.film, null);
  });
});
