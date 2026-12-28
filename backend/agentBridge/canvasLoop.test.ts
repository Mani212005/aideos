/**
 * File Description: Comprehensive end-to-end integration tests for the Aideos Bi-Directional Canvas & Edit Loop (Phase 4).
 * Verifies dispatch from the Canvas node surface,
 * real-time telemetry on the live TraceBus and instant studio hot-reload fan-out of film updates.
 * Inputs and outputs: canvas edit simulation and trace events -> test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Film, Shot } from "../../src/dl/schema";
import {
  dispatchTask,
  taskQueue,
  traceBus,
  buildDirectingPrompt,
  type FilmUpdateEvent,
  type TraceStep,
} from "./index";

/** Helper to construct a minimal valid test Film for canvas loop testing. */
function createTestFilm(id: string = "test-canvas-loop"): Film {
  return {
    id,
    title: "Test Canvas Loop Film",
    fps: 30,
    accent: "#635BFF",
    theme: {
      background: "dot-grid",
      fontFamily: "geist",
      storyStyle: "script-metaphor",
      cameraAngle: "isometric",
      accent: "#635BFF",
    },
    chapters: ["intro", "details"],
    canvas: {
      nodes: [
        { id: "node-1", label: "Root Station", x: 100, y: 100, w: 200, h: 80 },
        { id: "node-2", label: "Target Station", x: 400, y: 100, w: 200, h: 80 },
      ],
      edges: [{ from: "node-1", to: "node-2", dashed: false }],
    },
    shots: [
      {
        id: "shot-1",
        dur: 5,
        look: "node-1",
        move: "cut",
        stage: "anchor",
        zoom: 1,
        drift: false,
        blocks: [{ c: "Body", text: "Introduction to the spatial canvas architecture." }],
      } as Shot,
      {
        id: "shot-2",
        dur: 5,
        look: "node-2",
        move: "pan",
        stage: "anchor",
        zoom: 1,
        drift: false,
        blocks: [{ c: "ScaleBar", label: "Capacity Scale", value: 0.5, ticks: ["0%", "50%", "100%"], unit: "%" } as any],
      } as Shot,
    ],
  };
}

test("Surface 1: Canvas node additions dispatch to Agent Bridge with full context", async () => {
  const film = createTestFilm("canvas-add-node-film");
  const tempInbox = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-canvas-inbox-"));

  try {
    const actionDesc = 'User added canvas node "node-3" at (700, 100)';
    const updatedFilm: Film = {
      ...film,
      canvas: {
        ...film.canvas,
        nodes: [
          ...film.canvas.nodes,
          { id: "node-3", label: "New Node", x: 700, y: 100, w: 200, h: 80 },
        ],
      },
    };

    const dispatch = await dispatchTask({
      eventType: "custom_directive",
      filmId: updatedFilm.id,
      filmTitle: updatedFilm.title,
      customInstruction: actionDesc,
      inboxDir: tempInbox,
      metadata: { action: "add_node", nodeId: "node-3", totalNodes: 3 },
    });

    assert.ok(dispatch.ok);
    assert.equal(dispatch.task.eventType, "custom_directive");
    assert.equal(dispatch.task.filmId, film.id);
    assert.ok(dispatch.prompt.includes("User added canvas node"));

    // Verify task in TaskQueue
    const queuedTask = taskQueue.getTask(dispatch.taskId);
    assert.ok(queuedTask);
    assert.equal(queuedTask.status, "pending");

    // Verify Firstmate inbox message was written
    const inboxFiles = fs.readdirSync(tempInbox);
    assert.equal(inboxFiles.length, 1);
    const content = fs.readFileSync(path.join(tempInbox, inboxFiles[0]), "utf8");
    assert.ok(content.includes("custom_directive"));
    assert.ok(content.includes(film.id));
  } finally {
    fs.rmSync(tempInbox, { recursive: true, force: true });
  }
});

test("Instant studio hot-reload: traceBus.notifyFilmUpdated broadcasts to all subscribers in real time", () => {
  const film = createTestFilm("hot-reload-fanout-film");
  const receivedUpdates: FilmUpdateEvent[] = [];
  const receivedSteps: TraceStep[] = [];

  const unsubFilm = traceBus.onFilmUpdate((event) => {
    receivedUpdates.push(event);
  });

  const unsubSteps = traceBus.subscribe((step) => {
    receivedSteps.push(step);
  });

  try {
    const updatedFilm: Film = {
      ...film,
      title: "Updated Film Live State",
      shots: [
        ...film.shots,
        {
          id: "shot-3",
          dur: 4,
          look: "node-2",
          move: "zoom-in",
          stage: "anchor",
          zoom: 1.2,
          drift: false,
          blocks: [{ c: "TextReveal", text: "Payoff conclusion beat." }],
        } as Shot,
      ],
    };

    traceBus.notifyFilmUpdated(film.id, updatedFilm);

    assert.equal(receivedUpdates.length, 1);
    assert.equal(receivedUpdates[0].filmId, film.id);
    assert.equal(receivedUpdates[0].film.title, "Updated Film Live State");
    assert.equal(receivedUpdates[0].film.shots.length, 3);
    assert.equal(receivedUpdates[0].order, traceBus.getFilmUpdateOrder(film.id));

    // Verify automatic authoring trace step
    const updateSteps = receivedSteps.filter((s) => s.title === "Studio Film Updated" && s.filmId === film.id);
    assert.equal(updateSteps.length, 1);
    assert.ok(updateSteps[0].description.includes("3 shots"));
  } finally {
    unsubFilm();
    unsubSteps();
  }
});

test("Design Invariant: Generated task prompts and directing context contain zero em dashes or en dashes", () => {
  const film = createTestFilm("no-dash-film");

  const prompt = buildDirectingPrompt({
    eventType: "custom_directive",
    filmId: film.id,
    filmTitle: film.title,
    customInstruction: "Connected node-1 to node-2 with standard hyphen",
  });

  // Strict assertion: zero em dashes (\u2014) or en dashes (\u2013)
  assert.ok(!prompt.includes("\u2014"), "Prompt must not contain em dash (\\u2014)");
  assert.ok(!prompt.includes("\u2013"), "Prompt must not contain en dash (\\u2013)");
});
