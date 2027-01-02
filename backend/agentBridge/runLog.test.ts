/**
 * File Description: Unit and integration tests for the lasting per-film JSONL run log: single-line lock-free append, 5 MB rotation keeping one older file, deduplicated tool_call events, shared secret redaction, driver token capture, CLI timing summary, and proof that a growing runs/ folder is never treated as a change of the film (no undo copy, "The film did not change" stays true, putFilmBack/undo preserves the log, and the film watcher ignores it).
 * Inputs and outputs: temporary film packages and stand-in agent scripts -> assertions on run-log.jsonl, undo snapshots, film watcher, and CLI output.
 * Used by: npm test (found by glob under backend/).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { acpDriver } from "../agentRun/acpDriver";
import { claudeChatDriver } from "../agentRun/claudeChatDriver";
import { codexChatDriver } from "../agentRun/codexChatDriver";
import type { RunEvent } from "../agentRun/driver";
import { AgentRunner } from "../agentRun/runner";
import { copyFilm, putFilmBack, readCopy } from "../filmWatch/filmCopy";
import { WorkRecord } from "../filmWatch/workRecord";
import { isFilmFileName, packageDir, readPackageFilm, readStoredFilm, withFilmLock, writeFilm } from "../pipeline/filmStore";
import { startFilmWatcher } from "../server/studioFilms";
import { sendMessage, viewChat } from "../studioChat/chat";
import { writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { redactRecord, redactText } from "./redact";
import {
  RUN_LOG_SCHEMA,
  formatRunLogSummary,
  openRunLogSession,
  readRunLog,
  runLogPath,
  summarizeRunLog,
} from "./runLog";
import { traceBus } from "./traceBus";

const ROOT = path.resolve(__dirname, "../..");

function withTempVideosDir<T>(fn: (videosDir: string, filmId: string) => T): T {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-runlog-"));
  const videosDir = path.join(tmp, "videos");
  const filmId = "sample-runlog-film";
  fs.mkdirSync(path.join(videosDir, filmId), { recursive: true });
  const prev = process.env.AIDEOS_VIDEOS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = videosDir;
  try {
    return fn(videosDir, filmId);
  } finally {
    if (prev === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prev;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function withTempVideosDirAsync<T>(fn: (videosDir: string, filmId: string) => Promise<T>): Promise<T> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-runlog-async-"));
  const videosDir = path.join(tmp, "videos");
  const filmId = "sample-runlog-film";
  fs.mkdirSync(path.join(videosDir, filmId), { recursive: true });
  const prev = process.env.AIDEOS_VIDEOS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = videosDir;
  try {
    return await fn(videosDir, filmId);
  } finally {
    if (prev === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prev;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function makeFakeExecutable(dir: string, name: string, source: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\n${source}\n`, { mode: 0o755 });
  return file;
}

test("openRunLogSession appends single-line JSONL without duplicating tool_call, redacts secrets, and never blocks on film lock", () => {
  withTempVideosDir((_videosDir, filmId) => {
    let clockMs = Date.parse("2026-04-12T10:00:00.000Z");
    const now = () => new Date(clockMs).toISOString();

    // Hold the film lock while logging to prove run-log appends never wait for or block film writes.
    withFilmLock(packageDir(filmId), () => {
      const session = openRunLogSession({
        film: filmId,
        runId: "work-1",
        wishId: "wish-1",
        job: "pictures",
        source: "team",
        agent: "claude",
        model: "claude-sonnet-4-6",
        effort: "high",
        timeoutMs: 600_000,
        idleTimeoutMs: 120_000,
        silenceMs: 45_000,
        now,
      });

      clockMs += 5_000;
      session.onEvent({
        type: "tool",
        id: "t1",
        title: "aideos_write_storyboard_frame",
        status: "in_progress",
        input: {
          shotId: "shot-1",
          apiKey: "sk-ant-supersecretvalue123456",
          contact: "person@example.com",
          note: "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
        },
      });

      clockMs += 12_000;
      session.onEvent({
        type: "tool",
        id: "t1",
        title: "aideos_write_storyboard_frame",
        status: "completed",
        output: "Saved frame data:image/png;base64," + "A".repeat(80),
      });

      // Simulate a 65s silence gap before a blocked call and a retry.
      clockMs += 65_000;
      session.onEvent({ type: "blocked", title: "Bash" });
      session.recordRetry("Rate limit 429 for user@example.com");

      clockMs += 8_000;
      session.onEvent({ type: "tokens", tokens: { inputTokens: 1200, outputTokens: 340, cachedTokens: 600 } });
      session.finish({
        ok: false,
        stop: "timeout",
        exitCode: null,
        output: "",
        hint: "The model went silent for 2 minutes.",
        tokens: { inputTokens: 1200, outputTokens: 340, cachedTokens: 600 },
      });
    });

    const logFile = runLogPath(filmId);
    assert.ok(logFile && fs.existsSync(logFile), "run-log.jsonl should exist inside the film folder");

    const raw = fs.readFileSync(logFile, "utf8");
    assert.equal(raw.includes("sk-ant-supersecretvalue"), false, "API key must be redacted");
    assert.equal(raw.includes("person@example.com"), false, "Email must be redacted");
    assert.equal(raw.includes("user@example.com"), false, "Email in retry must be redacted");
    assert.equal(raw.includes("eyJhbGciOiJIUzI1NiIs"), false, "Bearer token must be redacted");
    assert.equal(raw.includes("A".repeat(64)), false, "Base64 image data must be omitted");

    // Append a broken last line to ensure readRunLog skips interrupted writes safely.
    fs.appendFileSync(logFile, "{\"schema\":\"aideos.runlog/1\",broken\n");

    const entries = readRunLog(filmId);
    assert.equal(entries.every((e) => e.schema === RUN_LOG_SCHEMA), true);
    assert.ok(entries.some((e) => e.type === "run_start" && e.model === "claude-sonnet-4-6" && e.effort === "high"));
    assert.ok(entries.some((e) => e.type === "step_start" && e.stepId === "t1"));
    assert.equal(entries.filter((e) => e.type === "tool_call" && e.toolId === "t1").length, 1, "one tool_call per finished tool");
    assert.equal(entries.some((e) => (e as { type: string }).type === "step_end"), false, "no duplicate step_end records");
    assert.ok(entries.some((e) => e.type === "silence" && e.silenceSec === 65));
    assert.ok(entries.some((e) => e.type === "tool_call" && e.status === "blocked" && e.tool === "Bash"));
    assert.ok(entries.some((e) => e.type === "retry" && e.attempt === 2));
    assert.ok(entries.some((e) => e.type === "limit" && e.kind === "idle_timeout"));
    assert.ok(entries.some((e) => e.type === "run_end" && e.ok === false && e.durationMs === 90_000));

    const summaries = summarizeRunLog(entries);
    assert.equal(summaries.length, 1);
    const [summary] = summaries;
    assert.equal(summary.durationMs, 90_000);
    assert.equal(summary.toolTimeMs, 12_000);
    assert.equal(summary.thinkingAndWaitMs, 78_000);
    assert.equal(summary.silenceCount, 1);
    assert.equal(summary.longestSilenceSec, 65);
    assert.equal(summary.retries, 1);
    assert.equal(summary.limits[0]?.kind, "idle_timeout");
    assert.equal(summary.tokens?.inputTokens, 1200);
    assert.equal(summary.tokens?.outputTokens, 340);

    const text = formatRunLogSummary(filmId, summaries);
    assert.match(text, /Run time summary for "sample-runlog-film" \(1 run, total 1m 30s\)/);
    assert.match(text, /Thinking & waiting: 1m 18s \| Tools: 12s/);
    assert.match(text, /Silence gaps: 1 \(total 65s, longest 65s\)/);
    assert.match(text, /Limit \(idle_timeout\)/);
    assert.match(text, /Tokens: in 1,200, out 340, cached 600/);
    assert.match(text, /Tool aideos_write_storyboard_frame: 1x, 12s/);
  });
});

test("run-log.jsonl rotates when it reaches maxBytes, keeps at most one older file, and readRunLog reads both oldest first", () => {
  withTempVideosDir((_videosDir, filmId) => {
    let clockMs = Date.parse("2026-04-12T10:30:00.000Z");
    const now = () => {
      clockMs += 1_000;
      return new Date(clockMs).toISOString();
    };

    // Small threshold triggers multiple rotations across three runs.
    for (const runId of ["rot-1", "rot-2", "rot-3"]) {
      const session = openRunLogSession({ film: filmId, runId, source: "chat", agent: "claude", maxBytes: 450, now });
      session.onEvent({ type: "tool", id: `${runId}-t`, title: "aideos_get_film", status: "in_progress" });
      session.onEvent({ type: "tool", id: `${runId}-t`, title: "aideos_get_film", status: "completed", output: "ok ".repeat(40) });
      session.finish({ ok: true, stop: "end_turn", exitCode: 0, output: "done" });
    }

    const runsDir = path.join(packageDir(filmId), "runs");
    const files = fs.readdirSync(runsDir).sort();
    assert.deepEqual(files, ["run-log.jsonl", "run-log.prev.jsonl"], "only current and one older rotated log file are kept");

    const entries = readRunLog(filmId);
    assert.ok(entries.length > 0);
    assert.ok(entries.some((e) => e.runId === "rot-3"), "latest run is present");
    // Entries are in chronological order across prev + current.
    for (let i = 1; i < entries.length; i += 1) {
      assert.ok(Date.parse(entries[i].at) >= Date.parse(entries[i - 1].at), "entries across rotation stay oldest-first");
    }
  });
});

test("openRunLogSession closes dangling tools and detects allowance limits on finish", () => {
  withTempVideosDir((_videosDir, filmId) => {
    let clockMs = Date.parse("2026-04-12T11:00:00.000Z");
    const now = () => new Date(clockMs).toISOString();
    const session = openRunLogSession({
      film: filmId,
      runId: "work-quota",
      source: "chat",
      agent: "opencode",
      model: "opencode/crux-alpha-free",
      now,
    });
    session.onEvent({ type: "tool", id: "open-1", title: "aideos_get_film", status: "in_progress" });
    clockMs += 4_000;
    session.finish({
      ok: false,
      stop: "error",
      exitCode: 1,
      output: "",
      errorText: "HTTP 429 provider.free-limit reached",
    });

    const entries = readRunLog(filmId);
    assert.ok(entries.some((e) => e.type === "tool_call" && e.toolId === "open-1" && e.status === "failed" && e.durationMs === 4_000));
    assert.ok(entries.some((e) => e.type === "limit" && e.kind === "allowance"));
  });
});

test("a growing runs/ folder is never treated as a film change: no undo copy, chat says no change, putFilmBack/undo keep the log, and film watcher ignores it", async () => {
  await withTempVideosDirAsync(async (_videosDir, filmId) => {
    const baseFilm = readPackageFilm("hello-scene");
    assert.ok(baseFilm, "fixture hello-scene must be readable");
    writeFixtureFilm(filmId, { ...baseFilm, id: filmId });

    // Seed an initial log line before taking any undo snapshot.
    const seed = openRunLogSession({ film: filmId, runId: "seed-1", source: "chat", agent: "claude" });
    seed.finish({ ok: true, stop: "end_turn", exitCode: 0, output: "seeded" });
    const logFile = runLogPath(filmId)!;
    assert.ok(fs.existsSync(logFile));

    // 1. copyFilm (used by chat Undo and WorkRecord) must NOT copy runs/.
    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-copy-check-"));
    try {
      copyFilm(filmId, copyDir);
      assert.equal(fs.existsSync(path.join(copyDir, "runs")), false, "undo copy must not include runs/");

      // 2. Real chat turn that answers without editing film.json writes to runs/run-log.jsonl,
      //    yet message.change stays undefined ("The film did not change") and chat/before has no runs/.
      const fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-fake-claude-"));
      try {
        makeFakeExecutable(
          fakeBin,
          "claude",
          `
          console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "s-unchanged" }));
          console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Looks good already.", usage: { input_tokens: 50, output_tokens: 10 } }));
          `,
        );
        const runner = new AgentRunner(path.join(fakeBin, "choice.json"), {
          env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ""}` },
          chatDefault: "claude",
        });
        runner.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 1 });
        runner.choose("claude");
        const countBefore = readRunLog(filmId).length;
        sendMessage(filmId, { id: "m-no-change", text: "Just checking the pacing", pictures: [] }, runner);
        await runner.whenIdle();
        runner.cancel();

        const view = viewChat(filmId, runner);
        const msg = view.messages.find((m) => m.id === "m-no-change");
        assert.ok(msg, "chat message stored");
        assert.equal(msg.state, "answered");
        assert.equal(msg.change, undefined, '"The film did not change" must stay true even though runs/run-log.jsonl grew');
        assert.ok(readRunLog(filmId).length > countBefore, "chat turn wrote new entries to runs/run-log.jsonl");
        assert.equal(
          fs.existsSync(path.join(packageDir(filmId), "chat", "before", "m-no-change", "runs")),
          false,
          "chat undo snapshot must not copy runs/",
        );
      } finally {
        fs.rmSync(fakeBin, { recursive: true, force: true });
      }

      // 3. putFilmBack and WorkRecord.undo() must NOT delete, truncate, or roll back runs/run-log.jsonl.
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-workrecord-check-"));
      try {
        const record = new WorkRecord(filmId, workDir);
        record.before();
        const storedBefore = readStoredFilm(filmId)!;
        const edited = { ...storedBefore.film, title: "Temporarily Edited Title" };
        writeFilm(filmId, edited, { baseRev: storedBefore.rev, owner: false });
        const afterEditLog = openRunLogSession({ film: filmId, runId: "after-edit-run", source: "team", agent: "codex" });
        afterEditLog.finish({ ok: true, stop: "end_turn", exitCode: 0, output: "done" });
        const logBytesBeforeUndo = fs.readFileSync(logFile, "utf8");

        const change = record.after();
        assert.ok(change, "real film.json title change is still detected");
        assert.deepEqual(record.undo(), [], "WorkRecord.undo() succeeds cleanly");
        assert.equal(fs.readFileSync(logFile, "utf8"), logBytesBeforeUndo, "WorkRecord.undo() must not touch runs/run-log.jsonl");

        // Also verify direct putFilmBack preserves later run-log lines.
        const storedNow = readStoredFilm(filmId)!;
        writeFilm(filmId, { ...storedNow.film, title: "Second Edit" }, { baseRev: storedNow.rev, owner: false });
        const afterSecond = openRunLogSession({ film: filmId, runId: "after-second-edit", source: "chat", agent: "claude" });
        afterSecond.finish({ ok: true, stop: "end_turn", exitCode: 0, output: "done" });
        const logBytesBeforePutBack = fs.readFileSync(logFile, "utf8");
        const snap = readCopy(copyDir)!;
        putFilmBack(filmId, snap, readStoredFilm(filmId)!.rev);
        assert.equal(fs.readFileSync(logFile, "utf8"), logBytesBeforePutBack, "putFilmBack must not delete or roll back runs/run-log.jsonl");
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }

      // 4. The film watcher must never fire for writes or rotations under runs/.
      assert.equal(isFilmFileName(`${filmId}/runs/run-log.jsonl`), false);
      assert.equal(isFilmFileName(`${filmId}/runs/run-log.prev.jsonl`), false);
      const watcherEvents: string[] = [];
      const off = traceBus.onFilmUpdate((evt) => {
        if (evt.filmId === filmId) watcherEvents.push(evt.rev);
      });
      try {
        startFilmWatcher();
        const s = openRunLogSession({ film: filmId, runId: "watch-quiet", source: "team", agent: "claude", maxBytes: 200 });
        s.onEvent({ type: "tool", id: "w1", title: "aideos_get_film", status: "in_progress" });
        s.onEvent({ type: "tool", id: "w1", title: "aideos_get_film", status: "completed", output: "ok ".repeat(50) });
        s.finish({ ok: true, stop: "end_turn", exitCode: 0, output: "done" });
        await new Promise((resolve) => setTimeout(resolve, 250));
        assert.deepEqual(watcherEvents, [], "film watcher must not fire for runs/ writes or rotations");
      } finally {
        off();
      }
    } finally {
      fs.rmSync(copyDir, { recursive: true, force: true });
    }
  });
});

test("shared redactText strips secrets, emails, data URLs, and truncates long strings", () => {
  const out = redactText("key=sk-1234567890abcdef1234 mail=owner@test.org img=data:image/jpeg;base64," + "B".repeat(90));
  assert.equal(out.includes("sk-1234567890"), false);
  assert.equal(out.includes("owner@test.org"), false);
  assert.equal(out.includes("BBBBBBBB"), false);
  assert.match(out, /\[redacted\]/);
  assert.match(out, /\[redacted-email\]/);
  assert.match(out, /\[image data omitted\]/);
  assert.equal(redactText("x".repeat(50), 20).length, 20);
});

test("redactRecord recurses into arrays, bounds array length, and keeps secrets out of run-log.jsonl", () => {
  const bigImage = `data:image/png;base64,${"C".repeat(120)}`;
  const edits = [
    {
      op: "set_note",
      apiKey: "should-never-appear",
      text: "Contact owner@example.org with sk-secretvalue1234567890",
      image: bigImage,
    },
    ["nested owner2@example.org", { authToken: "raw-token-value", dataUrl: bigImage }],
    ...Array.from({ length: 30 }, (_, i) => ({ op: "noop", index: i })),
  ];

  const scrubbed = redactRecord({ film: "demo", edits });
  assert.ok(scrubbed);
  const scrubbedEdits = scrubbed.edits as unknown[];
  assert.equal(scrubbedEdits.length, 26, "caps array to 25 items plus one summary marker");
  assert.equal(scrubbedEdits[25], "[... 7 more items]");

  const serialized = JSON.stringify(scrubbed);
  assert.equal(serialized.includes("should-never-appear"), false);
  assert.equal(serialized.includes("raw-token-value"), false);
  assert.equal(serialized.includes("owner@example.org"), false);
  assert.equal(serialized.includes("owner2@example.org"), false);
  assert.equal(serialized.includes("sk-secretvalue1234567890"), false);
  assert.equal(serialized.includes("CCCCCCCC"), false);
  assert.match(serialized, /\[redacted\]/);
  assert.match(serialized, /\[redacted-email\]/);
  assert.match(serialized, /\[image data omitted\]/);

  withTempVideosDir((_videosDir, filmId) => {
    const session = openRunLogSession({
      film: filmId,
      runId: "run-array-redact",
      source: "chat",
      agent: "claude",
    });
    session.onEvent({
      type: "tool",
      id: "t-edit",
      title: "aideos_edit_film",
      status: "in_progress",
      input: { film: filmId, edits },
    });
    session.onEvent({
      type: "tool",
      id: "t-edit",
      title: "aideos_edit_film",
      status: "completed",
      output: "ok",
    });
    session.finish({ ok: true, stop: "end_turn", exitCode: 0, output: "done" });

    const rawLog = fs.readFileSync(runLogPath(filmId)!, "utf8");
    assert.equal(rawLog.includes("should-never-appear"), false);
    assert.equal(rawLog.includes("raw-token-value"), false);
    assert.equal(rawLog.includes("owner@example.org"), false);
    assert.equal(rawLog.includes("owner2@example.org"), false);
    assert.equal(rawLog.includes("sk-secretvalue1234567890"), false);
    assert.equal(rawLog.includes("CCCCCCCC"), false);
    assert.match(rawLog, /\[\.\.\. 7 more items\]/);
  });
});

test("claudeChatDriver captures reported usage tokens from result line", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-claude-tokens-"));
  try {
    makeFakeExecutable(
      tmp,
      "claude",
      `
      console.log(JSON.stringify({ type: "system", session_id: "sess-1" }));
      console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Done.", usage: { input_tokens: 420, output_tokens: 88, cache_read_input_tokens: 150 } }));
      `,
    );
    const events: RunEvent[] = [];
    const outcome = await claudeChatDriver.run(
      {
        agent: "claude",
        prompt: "hi",
        mcpUrl: "http://127.0.0.1:1/mcp",
        scratch: tmp,
        env: { ...process.env, PATH: `${tmp}:${process.env.PATH ?? ""}` },
        timeoutMs: 10_000,
        killGraceMs: 1_000,
        cancelWaitMs: 1_000,
        idleTimeoutMs: 10_000,
      },
      (e) => events.push(e),
      new AbortController().signal,
    );
    assert.equal(outcome.ok, true);
    assert.deepEqual(outcome.tokens, { inputTokens: 420, outputTokens: 88, cachedTokens: 150 });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("codexChatDriver captures reported thread/tokenUsage/updated tokens", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-codex-tokens-"));
  try {
    makeFakeExecutable(
      tmp,
      "codex",
      `
      const rl = require("node:readline").createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          console.log(JSON.stringify({ id: msg.id, result: {} }));
        } else if (msg.method === "thread/start") {
          console.log(JSON.stringify({ id: msg.id, result: { thread: { id: "th-1" } } }));
        } else if (msg.method === "mcpServerStatus/list") {
          console.log(JSON.stringify({ id: msg.id, result: { data: [{ name: "aideos", tools: { aideos_edit_film: {} } }] } }));
        } else if (msg.method === "turn/start") {
          console.log(JSON.stringify({ id: msg.id, result: { turn: { id: "turn-1" } } }));
          console.log(JSON.stringify({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "m1", delta: "All set." } }));
          console.log(JSON.stringify({ method: "item/completed", params: { threadId: "th-1", turnId: "turn-1", item: { id: "m1", type: "agentMessage", text: "All set." } } }));
          console.log(JSON.stringify({ method: "thread/tokenUsage/updated", params: { threadId: "th-1", turnId: "turn-1", tokenUsage: { last: { inputTokens: 900, outputTokens: 110, reasoningOutputTokens: 40, cachedInputTokens: 300, totalTokens: 1050 } } } }));
          console.log(JSON.stringify({ method: "turn/completed", params: { threadId: "th-1", turnId: "turn-1", turn: { id: "turn-1", status: "completed" } } }));
        }
      });
      `,
    );
    const events: RunEvent[] = [];
    const outcome = await codexChatDriver.run(
      {
        agent: "codex",
        prompt: "hi",
        mcpUrl: "http://127.0.0.1:1/mcp",
        scratch: tmp,
        env: { ...process.env, PATH: `${tmp}:${process.env.PATH ?? ""}` },
        timeoutMs: 10_000,
        killGraceMs: 1_000,
        cancelWaitMs: 1_000,
        idleTimeoutMs: 10_000,
      },
      (e) => events.push(e),
      new AbortController().signal,
    );
    assert.equal(outcome.ok, true, outcome.errorText ?? outcome.stop);
    assert.deepEqual(outcome.tokens, {
      inputTokens: 900,
      outputTokens: 110,
      thinkingTokens: 40,
      cachedTokens: 300,
      totalTokens: 1050,
    });
    assert.ok(events.some((e) => e.type === "tokens" && e.tokens.totalTokens === 1050));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("acpDriver captures ACP usage_update tokens", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-acp-tokens-"));
  try {
    makeFakeExecutable(
      tmp,
      "opencode",
      `
      if (process.argv.includes("--version")) {
        console.log("2.5.1");
        process.exit(0);
      }
      const rl = require("node:readline").createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } }));
        } else if (msg.method === "session/new") {
          console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s-1", models: { currentModelId: "opencode/demo", availableModels: [{ modelId: "opencode/demo", name: "Demo" }] } } }));
        } else if (msg.method === "session/set_model" || msg.method === "session/set_config_option") {
          console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
        } else if (msg.method === "session/prompt") {
          console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "usage_update", used: 2450, size: 128000 } } }));
          console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } }));
          console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }));
        }
      });
      `,
    );
    const events: RunEvent[] = [];
    const outcome = await acpDriver.run(
      {
        agent: "opencode",
        model: "opencode/demo",
        prompt: "hi",
        mcpUrl: "http://127.0.0.1:1/mcp",
        scratch: tmp,
        env: { ...process.env, PATH: `${tmp}:${process.env.PATH ?? ""}` },
        timeoutMs: 10_000,
        killGraceMs: 1_000,
        cancelWaitMs: 1_000,
        idleTimeoutMs: 10_000,
      },
      (e) => events.push(e),
      new AbortController().signal,
    );
    assert.equal(outcome.ok, true, outcome.errorText ?? outcome.stop);
    assert.deepEqual(outcome.tokens, { totalTokens: 2450 });
    assert.ok(events.some((e) => e.type === "tokens" && e.tokens.totalTokens === 2450));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI `runs <film>` prints timing summary and supports --json", () => {
  withTempVideosDir((videosDir, filmId) => {
    let clockMs = Date.parse("2026-04-12T12:00:00.000Z");
    const now = () => new Date(clockMs).toISOString();
    const session = openRunLogSession({
      film: filmId,
      runId: "run-cli-1",
      job: "script",
      source: "team",
      agent: "codex",
      model: "gpt-5.4",
      now,
    });
    clockMs += 2_000;
    session.onEvent({ type: "tool", id: "c1", title: "aideos_write_script", status: "in_progress" });
    clockMs += 3_000;
    session.onEvent({ type: "tool", id: "c1", title: "aideos_write_script", status: "completed", output: "ok" });
    clockMs += 5_000;
    session.finish({ ok: true, stop: "end_turn", exitCode: 0, output: "Wrote script." });

    const plain = spawnSync(process.execPath, ["--import", "tsx", "backend/cli.ts", "runs", filmId], {
      cwd: ROOT,
      env: { ...process.env, AIDEOS_VIDEOS_DIR: videosDir },
      encoding: "utf8",
    });
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(plain.stdout, /Run time summary for "sample-runlog-film" \(1 run, total 10s\)/);
    assert.match(plain.stdout, /Tool aideos_write_script: 1x, 3s/);

    const asJson = spawnSync(process.execPath, ["--import", "tsx", "backend/cli.ts", "runs", filmId, "--json"], {
      cwd: ROOT,
      env: { ...process.env, AIDEOS_VIDEOS_DIR: videosDir },
      encoding: "utf8",
    });
    assert.equal(asJson.status, 0, asJson.stderr);
    const parsed = JSON.parse(asJson.stdout) as { film: string; runs: Array<{ runId: string; durationMs: number; toolTimeMs: number }> };
    assert.equal(parsed.film, filmId);
    assert.equal(parsed.runs[0]?.runId, "run-cli-1");
    assert.equal(parsed.runs[0]?.durationMs, 10_000);
    assert.equal(parsed.runs[0]?.toolTimeMs, 3_000);
  });
});
