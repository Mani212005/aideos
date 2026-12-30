/**
 * File Description: Tests for the per-film approval record without fixed style presets: no film is authored until
 * the owner approved its channel, approach (drawn or 3D stage with plain-word reason) and music; an agent can propose
 * that record but never approve it; no palette or preset lock is enforced on Cinema or Canvas films; existing approvals
 * that recorded a legacy style preset remain valid and approved without re-asking the owner; and legacy channel profiles
 * with removed lenses or defaultRecipe still open cleanly.
 * Inputs and outputs: temporary AIDEOS_CHANNELS_DIR profiles and fixture film packages -> assertions on the intake
 * gate, the record, legacy preset compatibility, MCP tools, the approve command and channel defaults.
 * Used by: bun run test / npm test (backend glob).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import "../testSupport/fixtureVideosDir";
import { answerFixtureVision } from "../testSupport/fixtureProduction";
import { environment } from "../env";
import { initChannelProfile, resolveChannelDefaults } from "../channels/store";
import { createProfileFromTemplate } from "../channels/templates/index";
import { createMcpServer } from "../mcp/server";
import { packageDir, readFilm } from "../pipeline/filmStore";
import { groundGaps } from "../deliveryGround";
import { sceneScript, writeSceneDesign } from "../journeys/sceneFilm";
import { runProduction } from "../pipeline/run";
import { planCinema } from "../pipeline/cinema";
import { ProductionError } from "../pipeline/types";
import { CINEMA_LOOK_PRESETS } from "../../src/dl/cinemaPresets";
import { CINEMA_PRESET_CARDS } from "../cinema/cinema.cards";
import { encodeWav } from "../pcm";
import { loadTimedWords } from "../cinema/runner";
import { synthesizeCadenceNarration } from "../testSupport/cadenceVoice";
import {
  approvalPath, proposeFilmApproval, readFilmApproval, requireFilmApproval, stampOwnerApproval,
} from "./record";

const REPO_ROOT = path.resolve(__dirname, "../..");
const SCRIPT = "# Approval Test\n\n## Opening\n[NARRATION] A cache keeps useful data close to the processor. Try it on your own laptop today.";

// Runs a callback with an isolated AIDEOS_CHANNELS_DIR holding one lab channel, restoring the prior value afterwards.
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

// Returns a fresh fixture film slug whose owner was asked for the vision, and removes its package afterwards.
async function withFilm<T>(fn: (slug: string) => Promise<T> | T): Promise<T> {
  const slug = `approval-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  try {
    answerFixtureVision(slug);
    return await fn(slug);
  } finally {
    fs.rmSync(packageDir(slug), { recursive: true, force: true });
  }
}

test("owner rule 2026-12-24: authoring refuses to start with no approval record and names what is missing", async () => {
  await withChannel(async (channel) => withFilm(async (slug) => {
    await assert.rejects(
      runProduction({ script: SCRIPT, slug, channel, ttsBackend: "vcd", skipAgent: true }),
      (error: unknown) => {
        assert.ok(error instanceof ProductionError);
        assert.equal(error.stage, "intake");
        assert.match(error.message, /no approved channel, approach or music/);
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
    const proposed = proposeFilmApproval(slug, channel, "engine-score", {
      direction: "cinema",
      reason: "3D cutaway fits the physical mechanism.",
      about: "How memory caches work.",
    });
    assert.equal(proposed.approval, undefined);
    assert.equal(proposed.recipe, undefined, "new proposals carry no fixed style preset");
    assert.equal(fs.existsSync(approvalPath(slug)), true, "the record is saved with the film");
    await assert.rejects(
      runProduction({ script: SCRIPT, slug, ttsBackend: "vcd", skipAgent: true }),
      /missing the owner's approval of channel "approval-lab", approach "cinema" and music "engine-score"/,
    );
  }));
});

test("owner rule 2026-12-24: an agent can propose through MCP with direction, reason and about, but no tool can approve", async () => {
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

      const proposeTool = tools.find((tool) => tool.name === "aideos_propose_film_approval")!;
      assert.equal("recipe" in (proposeTool.inputSchema.properties as Record<string, unknown>), false, "no preset recipe arg on MCP approval tool");

      await client.callTool({
        name: "aideos_propose_film_approval",
        arguments: {
          slug,
          channel,
          direction: "canvas",
          reason: "Mixes drawn diagrams with a painted opening.",
          about: "Why caches speed up code.",
        },
      });
      const saved = readFilmApproval(slug);
      assert.equal(saved?.direction, "canvas");
      assert.equal(saved?.reason, "Mixes drawn diagrams with a painted opening.");
      assert.equal(saved?.about, "Why caches speed up code.");
      assert.equal(saved?.approval, undefined, "a proposal through MCP is never approved");

      await client.callTool({ name: "aideos_produce_film", arguments: { script: SCRIPT, slug, ttsBackend: "vcd" } });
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
    proposeFilmApproval(slug, channel, "engine-score", { direction: "cinema" });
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

test("owner rule 2026-12-24: once approved, authoring starts and the approved approach owns direction and music", async () => {
  await withChannel(async (channel) => withFilm(async (slug) => {
    const proposed = proposeFilmApproval(slug, channel, "off", { direction: "canvas", reason: "Drawn scenes with no music." });
    const approved = stampOwnerApproval(slug, proposed.revision, "owner");
    assert.equal(approved.approval?.by, "owner");

    const result = await runProduction({ script: SCRIPT, slug, ttsBackend: "vcd", skipAgent: true, stopAfter: "intake" });
    assert.equal(result.stoppedAfter, "intake");
    const state = JSON.parse(fs.readFileSync(path.join(packageDir(slug), "run-state.json"), "utf8"));
    assert.equal(state.production.direction, "canvas");
    assert.equal(state.production.music, "off");

    // A request that contradicts the approved choices is refused, not silently applied.
    await assert.rejects(
      runProduction({ script: SCRIPT, slug, direction: "cinema", ttsBackend: "vcd", skipAgent: true, stopAfter: "intake" }),
      /uses "canvas" direction/,
    );
    // Changing the choices replaces the approval, so the owner must confirm again.
    proposeFilmApproval(slug, channel, "engine-score", { direction: "cinema" });
    assert.throws(() => requireFilmApproval(slug, {}), /missing the owner's approval/);
  }));
});

test("owner rule 2026-12-30: existing approvals stamped with a legacy preset stay approved without re-asking the owner", async () => {
  await withChannel(async (channel) => {
    const legacyCases = [
      { recipe: "swiss-poster", expectedDirection: "cinema" as const },
      { recipe: "obsidian-blueprint", expectedDirection: "cinema" as const },
      { recipe: "editorial-ivory", expectedDirection: "cinema" as const },
      { recipe: "canvas-smooth-dark", expectedDirection: "canvas" as const },
      { recipe: null, expectedDirection: "canvas" as const },
    ];
    for (const { recipe, expectedDirection } of legacyCases) {
      await withFilm(async (slug) => {
        const legacy = {
          schema: "aideos.film-approval/1",
          film: slug,
          revision: randomUUID(),
          channel,
          recipe,
          ...(recipe ? { dials: { medium: "live-stage", color: recipe, lighting: "studio-key", texture: "stage-grain", camera: "scene-program" } } : {}),
          music: "engine-score",
          approval: { by: "owner", at: "2026-12-28T10:00:00.000Z" },
        };
        fs.mkdirSync(packageDir(slug), { recursive: true });
        fs.writeFileSync(approvalPath(slug), JSON.stringify(legacy, null, 2));

        const read = readFilmApproval(slug);
        assert.equal(read?.approval?.by, "owner", `legacy ${String(recipe)} stays approved on read`);

        const approved = requireFilmApproval(slug, {});
        assert.equal(approved.direction, expectedDirection, `legacy ${String(recipe)} keeps its direction`);
        assert.equal(approved.record.approval?.at, "2026-12-28T10:00:00.000Z", "approval receipt is preserved untouched");
      });
    }
  });
});

test("owner rule 2026-12-30: Cinema manifests may choose their own palette freely without any preset lock", async () => {
  await withChannel(async (channel) => withFilm(async (slug) => {
    const fixtureDir = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap");
    const baseManifest = JSON.parse(fs.readFileSync(path.join(fixtureDir, "manifest.json"), "utf8"));
    const words = loadTimedWords(path.join(fixtureDir, "words.json"));
    const pkg = packageDir(slug);
    fs.mkdirSync(path.join(pkg, "cinema"), { recursive: true });
    fs.writeFileSync(path.join(pkg, "voiceover.wav"), encodeWav(synthesizeCadenceNarration(words, 11.1, 48000), 48000));
    fs.writeFileSync(path.join(pkg, "voiceover_words.json"), JSON.stringify({ words }, null, 2));
    // Custom palette that matches none of the three Style Scout look presets.
    const customManifest = {
      ...baseManifest,
      id: slug,
      width: 1920,
      height: 1080,
      palette: {
        ...baseManifest.palette,
        cobalt: [0.12, 0.34, 0.28],
        orange: [0.82, 0.22, 0.44],
      },
    };
    fs.writeFileSync(path.join(pkg, "cinema/manifest.json"), JSON.stringify(customManifest, null, 2));
    const proposed = proposeFilmApproval(slug, channel, "engine-score", { direction: "cinema" });
    stampOwnerApproval(slug, proposed.revision, "owner");

    const plan = await planCinema(slug, "long", false);
    if ("kind" in plan) throw new Error(`expected CinemaPlan, got ${plan.status}`);
    const savedManifest = JSON.parse(fs.readFileSync(plan.manifestPath, "utf8")) as { palette: { cobalt: number[] } };
    assert.equal(savedManifest.palette.cobalt[1], 0.34, "custom Cinema palette is accepted without preset lock");
  }));
});

test("owner rule 2026-12-30: a new film approved without a theme and a legacy canvas-smooth-dark film both pass design and the export ground check with a drawn scene", async () => {
  const script = sceneScript();

  const runDrawnAndCheckGround = async (slug: string) => {
    const first = await runProduction({ script, slug, ttsBackend: "vcd", skipAgent: true, stopAfter: "look" });
    assert.equal(first.status, "needs_look", "first run stops cleanly at look brief");
    writeSceneDesign(slug);
    const designed = await runProduction({ script, slug, ttsBackend: "vcd", skipAgent: true, stopAfter: "design" });
    assert.equal(designed.stoppedAfter, "design", `expected design stop, got ${designed.status}`);
    const film = readFilm(slug);
    assert.ok(film?.scene, "designed film carries its own drawn scene");
    assert.deepEqual(groundGaps(film, "long"), [], "drawn scene passes the export ground check without any preset theme");
  };

  await withChannel(async (channel) => {
    // 1. New film approved with no theme / no preset.
    await withFilm(async (slug) => {
      const proposed = proposeFilmApproval(slug, channel, "engine-score", {
        direction: "canvas",
        reason: "Hand-drawn packet flow fits the explanation.",
        about: "How a packet travels and returns an acknowledgment.",
      });
      stampOwnerApproval(slug, proposed.revision, "owner");
      await runDrawnAndCheckGround(slug);
    });

    // 2. Film with a legacy canvas-smooth-dark approval stamped before presets were removed.
    await withFilm(async (slug) => {
      fs.mkdirSync(packageDir(slug), { recursive: true });
      fs.writeFileSync(
        approvalPath(slug),
        JSON.stringify({
          schema: "aideos.film-approval/1",
          film: slug,
          revision: randomUUID(),
          channel,
          recipe: "canvas-smooth-dark",
          dials: { medium: "vector-scene", color: "smooth-dark", lighting: "flat", texture: "clean", camera: "look-plan-camera" },
          music: "engine-score",
          approval: { by: "owner", at: "2026-12-28T10:00:00.000Z" },
        }, null, 2),
      );
      await runDrawnAndCheckGround(slug);
    });
  });
});

test("Cinema look palettes remain available as optional toolbox material without requiring preset approval", () => {
  for (const preset of CINEMA_LOOK_PRESETS) {
    const card = CINEMA_PRESET_CARDS.find((item) => item.id === `ground/${preset.id}`);
    assert.equal(card?.reach, "film", `toolbox card ground/${preset.id} remains available`);
    assert.doesNotMatch(card?.use ?? "", /approve its style/i);
  }
});

// Writes a pre-fix mani-jos style channel profile (miniature-set lens, no defaultDirection/defaultRecipe).
function writeLegacyLabProfile(channelsDir: string): void {
  const profile = createProfileFromTemplate("legacy-lab", "multi-style-lab");
  const saved = { ...profile, visual: { ...profile.visual, defaultLens: "miniature-set" } };
  fs.mkdirSync(path.join(channelsDir, "legacy-lab"), { recursive: true });
  fs.writeFileSync(path.join(channelsDir, "legacy-lab", "channel.json"), JSON.stringify(saved, null, 2));
}

test("removed lenses are refused on new channels and older saved profiles open as live-stage", async () => {
  assert.equal(createProfileFromTemplate("lab", "multi-style-lab").visual.defaultLens, "live-stage");
  for (const removed of ["miniature-set", "painters-desk", "expressive-2d", "darkroom"]) {
    assert.throws(
      () => createProfileFromTemplate("lab", "multi-style-lab", { defaultLens: removed as never }),
      /Unsupported lens/,
    );
  }

  // A profile saved before the removal (like mani-jos) still opens and resolves to live-stage and canvas.
  await withChannel((_channel, channelsDir) => {
    writeLegacyLabProfile(channelsDir);
    const defaults = resolveChannelDefaults("legacy-lab");
    assert.equal(defaults.lens, "live-stage");
    assert.equal(defaults.direction, undefined, "no Cinema direction from a legacy lens");
  });
});

test("owner decision 2026-12-25: an approved custom track is the only music file a run may use", async () => {
  await withChannel(async (channel) => withFilm(async (slug) => {
    assert.throws(() => proposeFilmApproval(slug, channel, "custom-track", { direction: "canvas" }), /needs a music file/);
    assert.throws(() => proposeFilmApproval(slug, channel, "engine-score", { direction: "canvas", musicFile: "bed.wav" }), /needs the custom-track music choice/);
    assert.throws(
      () => proposeFilmApproval(slug, channel, "custom-track", { direction: "cinema", musicFile: "bed.wav" }),
      /never plays a public\/ music file/,
    );

    const custom = proposeFilmApproval(slug, channel, "custom-track", { direction: "canvas", musicFile: "bed.wav" });
    stampOwnerApproval(slug, custom.revision, "owner");
    assert.equal(requireFilmApproval(slug, {}).musicFile, "bed.wav", "a run without --music uses the approved file");
    assert.equal(requireFilmApproval(slug, { music: "bed.wav" }).musicFile, "bed.wav");
    assert.throws(() => requireFilmApproval(slug, { music: "other.wav" }), /approved the custom track "bed.wav"/);

    const engine = proposeFilmApproval(slug, channel, "engine-score", { direction: "canvas" });
    stampOwnerApproval(slug, engine.revision, "owner");
    assert.throws(() => requireFilmApproval(slug, { music: "bed.wav" }), /plays no music file/);
  }));
});

test("watercolor-horror defaults to cinema direction without locking a style preset", async () => {
  await withChannel(async (channel) => withFilm(async (slug) => {
    initChannelProfile("horror-lab", "watercolor-horror");
    const proposed = proposeFilmApproval(slug, "horror-lab");
    assert.equal(proposed.direction, "cinema");
    assert.equal(proposed.recipe, undefined);
    assert.equal(proposed.approval, undefined);
    assert.throws(() => requireFilmApproval(slug, {}), /missing the owner's approval of channel "horror-lab", approach "cinema"/);

    stampOwnerApproval(slug, proposed.revision, "owner");
    const approved = requireFilmApproval(slug, {});
    assert.equal(approved.direction, "cinema");

    // multi-style-lab leaves direction open (defaults to canvas when unspecified).
    assert.equal(proposeFilmApproval(slug, channel).direction, "canvas");
  }));
});

test("owner decision 2026-12-25: a new proposal replaces a record that fails to read and names its problem", async () => {
  await withChannel(async (channel) => withFilm(async (slug) => {
    const copy = `${slug}-copy`;
    try {
      const original = proposeFilmApproval(slug, channel, "engine-score", { direction: "canvas" });
      stampOwnerApproval(slug, original.revision, "owner");
      fs.mkdirSync(packageDir(copy), { recursive: true });
      fs.copyFileSync(approvalPath(slug), approvalPath(copy));
      assert.throws(() => requireFilmApproval(copy, {}), /belongs to film/, "intake still refuses the copied record");

      const problems: string[] = [];
      const replaced = proposeFilmApproval(copy, channel, "engine-score", { direction: "canvas", onReplacedInvalid: (problem) => problems.push(problem) });
      assert.equal(replaced.film, copy);
      assert.equal(replaced.approval, undefined, "the replacement waits for the owner again");
      assert.match(problems.join("\n"), /belongs to film/);
    } finally {
      fs.rmSync(packageDir(copy), { recursive: true, force: true });
    }
  }));
});
