/**
 * File Description: Unit tests for the Aideos MCP Server, production tools, editing tools, and agent task tools.
 * Verifies tool registration, input validation, task queue operations, and dry-run execution.
 * Inputs and outputs: MCP tool requests -> test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import { toolText, withMcpClient } from "../testSupport/mcpClient";
import fs from "node:fs";
import path from "node:path";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import type { ProductionRequest } from "../pipeline/types";
import { readFilm } from "../pipeline/filmStore";
import { removeFilmPackage, writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { writeDesignFile } from "./designTools";
import { loadFixtureFilm } from "../testSupport/fixtureFilms";
import { saveVision } from "../vision/store";
import { NO_CHANNEL, YOU_DECIDE } from "../../src/vision";

test("MCP look tools expose an executable look-first contract and produce defaults to inline", async () => {
  await withMcpClient({}, async (client) => {
    const { tools } = await client.listTools();
    const brief = tools.find((tool) => tool.name === "aideos_look_brief");
    const check = tools.find((tool) => tool.name === "aideos_look_check");
    const produce = tools.find((tool) => tool.name === "aideos_produce_film");
    assert.ok(brief);
    assert.ok(check);
    assert.ok(produce);
    assert.match(brief.description ?? "", /before creating any picture assets/);
    assert.match(check.description ?? "", /aideos_produce_film again/);
    assert.match(check.description ?? "", /every cue is spoken in its shot/);
    assert.equal((produce.inputSchema.properties as Record<string, { default?: string }>).design.default, "inline");
    assert.match(produce.description ?? "", /write look\.json following LOOK_BRIEF\.md/);

    const filmId = "speculative-decoding-designed";
    const briefResult = await client.callTool({ name: "aideos_look_brief", arguments: { filmId } });
    assert.match(toolText(briefResult), /Every tool there is/);
    const checkResult = await client.callTool({ name: "aideos_look_check", arguments: { filmId } });
    assert.match(toolText(checkResult), /^PASS speculative-decoding-designed/m);
    assert.ok(fs.existsSync(path.join(TEST_VIDEOS_DIR, filmId, "design/LOOK.md")));
  });
});

test("MCP produce resumes inline after a checked fixture look and reports needs_look then needs_design", async () => {
  let production: ReturnType<typeof runProduction> | undefined;
  const filmId = `mcp-look-${Date.now().toString(36)}`;
  const packageDir = path.join(TEST_VIDEOS_DIR, filmId);
  try {
    await withMcpClient({
      runProduction: (...args) => {
        production = runProduction(...args);
        return production;
      },
    }, async (client) => {
    // Starts through MCP and reads the terminal status after the real pipeline settles.
    const produce = async () => {
      const previous = production;
      const started = await client.callTool({ name: "aideos_produce_film", arguments: {
        script: "# MCP Look Test\n\n## Opening\n[NARRATION] A cache keeps useful data close to the processor.\n\n[NARRATION] When the processor asks again, the cache answers without fetching the data from memory.\n\n[NARRATION] That saves time because the processor spends less of each cycle waiting for a slow transfer.",
        title: "MCP Look Test",
        slug: filmId,
        ttsBackend: "vcd",
        design: "inline",
        stopAfter: "design",
      } });
      const { runId } = JSON.parse(toolText(started));
      const running = production;
      assert.ok(running, "the produce tool started the pipeline");
      assert.notEqual(running, previous, "the produce tool started a new pipeline run");
      await Promise.race([
        Promise.allSettled([running]),
        once(AbortSignal.timeout(10_000), "abort").then(() => assert.fail("MCP production run did not finish within ten seconds")),
      ]);
      const status = await client.callTool({ name: "aideos_run_status", arguments: { runId } });
      const record = JSON.parse(toolText(status));
      assert.ok(record.state === "done" || record.state === "failed", JSON.stringify(record));
      return record;
    };

    const first = await produce();
    assert.ok(first.result, JSON.stringify(first));
    assert.equal(first.result.status, "needs_look");
    assert.ok(first.result.nextSteps.some((step: string) => step.endsWith(`design/LOOK_BRIEF.md`)));
    assert.ok(first.result.nextSteps.includes(`Run aideos look check ${filmId}`));

    const film = JSON.parse(fs.readFileSync(path.join(packageDir, "film.json"), "utf8"));
    const shotIds = film.shots.map((shot: { id: string }) => shot.id);
    const lookPlan = {
      schema: "aideos.look/1",
      decidedBy: { agent: "fixture", model: "test", at: new Date().toISOString() },
      film: {
        mode: "scene",
        stage: "One persistent stage with a carrier moving between the cache and processor.",
        cast: [{ id: "carrier", what: "a visible cache data tile", enters: shotIds[0], changes: [] }],
        camera: [
          { at: shotIds[0], pose: "wide establishing view", why: "show the whole stage" },
          { at: shotIds[shotIds.length - 1], pose: "wide payoff view", why: "show the resolved system" },
        ],
        palette: { bg: "#0A0A0B", accent: "#635BFF", extra: {} },
        captions: { position: "bottom", kineticColumn: false },
        headlines: "none",
      },
      shots: film.shots.map((shot: { id: string; scriptText?: string }) => ({
        id: shot.id, treatment: "scene", carries: ["carrier"], cue: (shot.scriptText ?? "cache").split(/\s+/)[0],
        criterion: "1-mechanism", why: "the carrier makes the narrated mechanism visible",
      })),
    };
    const wrote = await client.callTool({ name: "aideos_write_file", arguments: {
      filmId, path: "design/look.json", content: JSON.stringify(lookPlan),
    } });
    assert.match(toolText(wrote), /wrote videos\//);
    const checked = await client.callTool({ name: "aideos_look_check", arguments: { filmId } });
    assert.match(toolText(checked), /^PASS /m);

    const second = await produce();
    assert.equal(second.result.status, "needs_design");
    assert.ok(second.result.nextSteps.includes(`Run aideos design build ${filmId}`));
    });
  } finally {
    removeFilmPackage(filmId);
  }
});

test("MCP produce is a draft by default: only finalExport lifts the assemble stop", async () => {
  const requests: ProductionRequest[] = [];
  await withMcpClient({
    runProduction: async (request) => {
      requests.push(request);
      return new Promise<never>(() => {});
    },
  }, async (client) => {
    const produce = (args: Record<string, unknown>) =>
      client.callTool({ name: "aideos_produce_film", arguments: { script: "## A\n[NARRATION] Hello.", ...args } });
    await produce({});
    await produce({ finalExport: true });
    await produce({ stopAfter: "design" });
    await produce({ stopAfter: "design", finalExport: true });
    assert.deepEqual(requests.map((r) => r.stopAfter), ["assemble", undefined, "design", "design"]);
    assert.ok(requests.every((r) => !("finalExport" in r)));
  });
});

test("MCP edit surfaces a warning when an existing transcript is corrupt, and stays silent when there is none", async () => {
  const filmId = "speculative-decoding-designed";
  const wordsPath = path.join(TEST_VIDEOS_DIR, filmId, "voiceover_words.json");
  try {
    await withMcpClient({}, async (client) => {
      const planWarnings = async (): Promise<string[]> => {
        const { rev } = JSON.parse(toolText(await client.callTool({ name: "aideos_edit_context", arguments: { slug: filmId } }))) as { rev: string };
        const result = await client.callTool({ name: "aideos_edit_film", arguments: { slug: filmId, rev, request: "trim the start", plan: "Trim the start.", ops: [{ op: "trim_range", fromSec: 0, toSec: 1 }], dryRun: true } });
        return (JSON.parse(toolText(result)) as { warnings: string[] }).warnings;
      };
      assert.equal((await planWarnings()).some((w) => w.includes("voiceover_words.json")), false, "a missing transcript is not a warning");

      fs.writeFileSync(wordsPath, "{ not json");
      const warnings = await planWarnings();
      assert.equal(warnings.filter((w) => /voiceover_words\.json exists but could not be read/.test(w)).length, 1);
      assert.match(warnings[0], /planning without a transcript/);
    });
  } finally {
    fs.rmSync(wordsPath, { force: true });
  }
});

test("MCP edits the film's caption size in one step", async () => {
  const slug = "node-graph-paper";
  await withMcpClient({}, async (client) => {
    const context = async () => JSON.parse(toolText(await client.callTool({ name: "aideos_edit_context", arguments: { slug } })));
    const { rev } = await context();
    const result = await client.callTool({ name: "aideos_edit_film", arguments: {
      slug, rev, request: "Bigger captions", plan: "Enlarge the captions.", ops: [{ op: "set_caption_size", size: "large" }],
    } });
    assert.equal(JSON.parse(toolText(result)).applied, true);
    assert.equal((await context()).captionSize, "large");
  });
});

test("MCP set_theme refuses drawn, Cinema, and footage films without writing", async () => {
  const base = readFilm("node-graph-paper");
  assert.ok(base);
  const stamp = Date.now().toString(36);
  const cinemaSlug = `mcp-set-theme-cinema-${stamp}`;
  const footageSlug = `mcp-set-theme-footage-${stamp}`;
  const drawnSlug = "speculative-decoding-designed";
  writeFixtureFilm(cinemaSlug, { ...base, id: cinemaSlug, production: { ...base.production, direction: "cinema" } });
  writeFixtureFilm(footageSlug, {
    ...base,
    id: footageSlug,
    shots: [{
      ...base.shots[0],
      dur: 10,
      blocks: [{ c: "AnalogyInset" as const, src: "media/clip.mp4", caption: "Clip", fullScreenHero: true as const }],
    }],
  });
  try {
    await withMcpClient({}, async (client) => {
      const checks: Array<{ slug: string; match: RegExp }> = [
        { slug: drawnSlug, match: /own drawings.*design\/design\.json|visuals\/\*\.svg/i },
        { slug: cinemaSlug, match: /manifest.*cinema\/manifest\.json/i },
        { slug: footageSlug, match: /footage clips/i },
      ];
      for (const { slug, match } of checks) {
        const filmFile = path.join(TEST_VIDEOS_DIR, slug, "film.json");
        const beforeBytes = fs.readFileSync(filmFile, "utf8");
        const { rev } = JSON.parse(toolText(await client.callTool({ name: "aideos_edit_context", arguments: { slug } }))) as { rev: string };
        const res = JSON.parse(toolText(await client.callTool({
          name: "aideos_edit_film",
          arguments: {
            slug,
            rev,
            request: "Make background paper",
            plan: "Switch background preset.",
            ops: [{ op: "set_theme", partialTheme: { background: "paper-white" } }],
          },
        }))) as { applied: boolean; problems?: string[]; error?: string };
        assert.equal(res.applied, false, `expected set_theme to be refused for ${slug}`);
        assert.ok((res.problems ?? []).some((p) => match.test(p)), `unexpected problems for ${slug}: ${JSON.stringify(res)}`);
        assert.equal(fs.readFileSync(filmFile, "utf8"), beforeBytes, `expected film.json unchanged for ${slug}`);
      }
    });
  } finally {
    removeFilmPackage(cinemaSlug);
    removeFilmPackage(footageSlug);
  }
});

test("a drawing that gives two parts one id is refused when it is written", () => {
  const slug = "mcp-drawing-ids";
  writeFixtureFilm(slug, { ...loadFixtureFilm("fixture-canvas-a"), id: slug });
  try {
    const rel = "visuals/twice.svg";
    assert.throws(() => writeDesignFile(slug, rel, '<svg xmlns="http://www.w3.org/2000/svg"><g id="near"/><g id="far"/><g id="near"/></svg>'), /same id: near\./);
    assert.equal(fs.existsSync(path.join(TEST_VIDEOS_DIR, slug, rel)), false);
    writeDesignFile(slug, rel, '<svg xmlns="http://www.w3.org/2000/svg"><g id="near"/><g id="far"/></svg>');
  } finally {
    removeFilmPackage(slug);
  }
});

test("MCP design check reminds agents of the owner's visual brief when vision.json sets a style, and vision.json is readable", async () => {
  const slug = `mcp-vision-check-${Date.now().toString(36)}`;
  writeFixtureFilm(slug, { ...loadFixtureFilm("fixture-canvas-a"), id: slug });
  try {
    const style = "Grounded studio diagrams with rich lighting and texture, not bare flat icons";
    saveVision(slug, {
      channel: NO_CHANNEL,
      voice: "own-recording",
      feeling: YOU_DECIDE,
      audience: YOU_DECIDE,
      style,
      music: YOU_DECIDE,
      shape: YOU_DECIDE,
      extra: YOU_DECIDE,
    }, "the owner in the Studio");

    await withMcpClient({}, async (client) => {
      const readRes = await client.callTool({ name: "aideos_read_file", arguments: { filmId: slug, path: "vision.json" } });
      assert.equal(readRes.isError, undefined);
      assert.ok(toolText(readRes).includes(style));

      const checkRes = await client.callTool({ name: "aideos_design_check", arguments: { filmId: slug } });
      const checkText = toolText(checkRes);
      assert.match(checkText, /Owner's visual brief \(vision\.json\):/);
      assert.ok(checkText.includes(style));
      assert.match(checkText, /mechanical PASS does not mean flat icons or easy work meet what the owner asked for/i);

      saveVision(slug, { style: YOU_DECIDE }, "the owner in the Studio");
      const undecidedRes = await client.callTool({ name: "aideos_design_check", arguments: { filmId: slug } });
      assert.doesNotMatch(toolText(undecidedRes), /Owner's visual brief \(vision\.json\):/);
    });
  } finally {
    removeFilmPackage(slug);
  }
});
