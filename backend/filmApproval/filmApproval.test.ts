/**
 * File Description: Tests that encode the owner's rules of 2026-12-24 for the per-film approval record: no film is
 * authored until the owner approved its channel, style recipe and music; an agent can propose that record but never
 * approve it; the approved recipe then owns the film's direction, music and look; and a channel's default lens is
 * never the always-throwing miniature-set stub (audit finding F8).
 * Inputs and outputs: temporary AIDEOS_CHANNELS_DIR profiles and fixture film packages -> assertions on the intake
 * gate, the record, the MCP tools, the approve command and channel lens defaults.
 * Used by: bun run test / npm test (backend glob).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import "../testSupport/fixtureVideosDir";
import { environment } from "../env";
import { initChannelProfile, resolveChannelDefaults } from "../channels/store";
import { createProfileFromTemplate } from "../channels/templates/index";
import { createMcpServer } from "../mcp/server";
import { packageDir } from "../pipeline/filmStore";
import { runProduction } from "../pipeline/run";
import { cinemaPresetIssues } from "../pipeline/cinema";
import { ProductionError } from "../pipeline/types";
import { CINEMA_LOOK_PRESETS } from "../../src/dl/cinemaPresets";
import { approvalPath, proposeFilmApproval, readFilmApproval, requireFilmApproval, stampOwnerApproval } from "./record";

const REPO_ROOT = path.resolve(__dirname, "../..");
const SCRIPT = "# Approval Test\n\n## Opening\n[NARRATION] A cache keeps useful data close to the processor. Try it on your own laptop today.";

// Runs a callback with an isolated AIDEOS_CHANNELS_DIR holding one canvas channel, restoring the prior value afterwards.
async function withChannel<T>(fn: (channel: string, channelsDir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-approval-test-"));
  const previous = environment.AIDEOS_CHANNELS_DIR;
  environment.AIDEOS_CHANNELS_DIR = dir;
  try {
    initChannelProfile("approval-lab", "multi-style-lab");
    return await fn("approval-lab", dir);
  } finally {
    if (previous === undefined) delete environment.AIDEOS_CHANNELS_DIR;
    else environment.AIDEOS_CHANNELS_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Returns a fresh fixture film slug and removes its package afterwards.
async function withFilm<T>(fn: (slug: string) => Promise<T> | T): Promise<T> {
  const slug = `approval-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  try {
    return await fn(slug);
  } finally {
    fs.rmSync(packageDir(slug), { recursive: true, force: true });
  }
}

test("owner rule 2026-12-24: authoring refuses to start with no approval record and names what is missing", async () => {
  await withChannel(async (channel) => withFilm(async (slug) => {
    await assert.rejects(
      runProduction({ script: SCRIPT, slug, channel, ttsBackend: "vcd", skipAgent: true, broll: false }),
      (error: unknown) => {
        assert.ok(error instanceof ProductionError);
        assert.equal(error.stage, "intake");
        assert.match(error.message, /no approved channel, style recipe or music/);
        assert.match(error.message, new RegExp(`aideos approval propose ${slug} --channel ${channel}`));
        assert.match(error.message, new RegExp(`aideos approval approve ${slug}`));
        return true;
      },
    );
    assert.equal(fs.existsSync(path.join(packageDir(slug), "run-state.json")), false, "a refused run leaves no run state");
  }));
});

test("owner rule 2026-12-24: a proposed record without the owner's approval still blocks authoring", async () => {
  await withChannel(async (channel) => withFilm(async (slug) => {
    const proposed = proposeFilmApproval(slug, channel, "swiss-poster", "engine-score");
    assert.equal(proposed.approval, undefined);
    assert.equal(fs.existsSync(approvalPath(slug)), true, "the record is saved with the film");
    await assert.rejects(
      runProduction({ script: SCRIPT, slug, ttsBackend: "vcd", skipAgent: true, broll: false }),
      /missing the owner's approval of channel "approval-lab", style "swiss-poster" and music "engine-score"/,
    );
  }));
});

test("owner rule 2026-12-24: an agent can propose through MCP but no tool can approve, and MCP produce stays blocked", async () => {
  await withChannel(async (channel) => withFilm(async (slug) => {
    let production: Promise<unknown> | undefined;
    const server = createMcpServer({
      runProduction: (...args) => {
        const run = runProduction(...args);
        production = run;
        return run;
      },
    });
    const client = new Client({ name: "approval-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const { tools } = await client.listTools();
      const approvalTools = tools.map((tool) => tool.name).filter((name) => /approv/.test(name));
      assert.deepEqual(approvalTools, ["aideos_propose_film_approval"]);

      await client.callTool({ name: "aideos_propose_film_approval", arguments: { slug, channel, recipe: "canvas-smooth-dark" } });
      assert.equal(readFilmApproval(slug)?.recipe, "canvas-smooth-dark");
      assert.equal(readFilmApproval(slug)?.approval, undefined, "a proposal through MCP is never approved");

      await client.callTool({ name: "aideos_produce_film", arguments: { script: SCRIPT, slug, ttsBackend: "vcd", broll: false } });
      assert.ok(production, "the produce tool started the pipeline");
      await assert.rejects(production, /missing the owner's approval/);
    } finally {
      await client.close();
      await server.close();
    }
  }));
});

test("owner rule 2026-12-24: the approve command refuses to record consent without the owner's interactive terminal", async () => {
  await withChannel(async (channel, channelsDir) => withFilm(async (slug) => {
    proposeFilmApproval(slug, channel, "obsidian-blueprint", "engine-score");
    const result = spawnSync("node", ["--import", "tsx", path.join(REPO_ROOT, "backend/cli.ts"), "approval", "approve", slug], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      input: `approve ${slug}\n`,
      env: { ...process.env, AIDEOS_CHANNELS_DIR: channelsDir, AIDEOS_VIDEOS_DIR: environment.AIDEOS_VIDEOS_DIR, NO_COLOR: "1" },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Owner approval requires an interactive terminal/);
    assert.equal(readFilmApproval(slug)?.approval, undefined);
  }));
});

test("owner rule 2026-12-24: once approved, authoring starts and the recipe owns direction and music", async () => {
  await withChannel(async (channel) => withFilm(async (slug) => {
    const proposed = proposeFilmApproval(slug, channel, "canvas-smooth-dark", "off");
    const approved = stampOwnerApproval(slug, proposed.revision, "owner");
    assert.equal(approved.approval?.by, "owner");

    const result = await runProduction({ script: SCRIPT, slug, ttsBackend: "vcd", skipAgent: true, broll: false, stopAfter: "intake" });
    assert.equal(result.stoppedAfter, "intake");
    const state = JSON.parse(fs.readFileSync(path.join(packageDir(slug), "run-state.json"), "utf8"));
    assert.equal(state.production.direction, "canvas");
    assert.equal(state.production.music, "off");

    // A request that contradicts the approved choices is refused, not silently applied.
    await assert.rejects(
      runProduction({ script: SCRIPT, slug, direction: "cinema", ttsBackend: "vcd", skipAgent: true, broll: false, stopAfter: "intake" }),
      /uses "canvas" direction/,
    );
    // Changing the choices replaces the approval, so the owner must confirm again.
    proposeFilmApproval(slug, channel, "swiss-poster", "engine-score");
    assert.throws(() => requireFilmApproval(slug, {}), /missing the owner's approval/);
  }));
});

test("owner rule 2026-12-24: a Cinema manifest that leaves the approved style's look is refused", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "test_fixtures/cinema/cartridge-swap/manifest.json"), "utf8"));
  const swiss = CINEMA_LOOK_PRESETS.find((preset) => preset.id === "swiss-industrial")!;
  const obsidian = CINEMA_LOOK_PRESETS.find((preset) => preset.id === "obsidian-blueprint")!;
  assert.deepEqual(cinemaPresetIssues(manifest, swiss), []);
  assert.ok(cinemaPresetIssues(manifest, obsidian).length > 0);
});

test("audit F8: a channel's default lens is never the always-throwing miniature-set stub", async () => {
  assert.notEqual(createProfileFromTemplate("lab", "multi-style-lab").visual.defaultLens, "miniature-set");
  assert.throws(() => createProfileFromTemplate("lab", "multi-style-lab", { defaultLens: "miniature-set" }), /stub that always throws/);

  // A profile saved before the fix (like mani-jos) resolves to the live stage and canvas, with a notice.
  await withChannel((_channel, channelsDir) => {
    const profile = createProfileFromTemplate("legacy-lab", "multi-style-lab");
    const saved = { ...profile, visual: { ...profile.visual, defaultLens: "miniature-set" } };
    delete (saved.visual as { defaultRecipe?: string }).defaultRecipe;
    fs.mkdirSync(path.join(channelsDir, "legacy-lab"), { recursive: true });
    fs.writeFileSync(path.join(channelsDir, "legacy-lab", "channel.json"), JSON.stringify(saved, null, 2));
    const defaults = resolveChannelDefaults("legacy-lab");
    assert.equal(defaults.lens, "live-stage");
    assert.equal(defaults.direction, undefined, "no Cinema direction from a stub lens");
    assert.match(defaults.notices.join("\n"), /stub that always throws/);
  });
});
