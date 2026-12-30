/**
 * File Description: Tests for the auto-prompt director (backend/pipeline/director.ts). Pins the
 * guarantees docs/DIRECTOR_GUIDE.md and the captain's brief describe in prose: a screenplay is
 * drafted by whatever generator is wired in (never a canned template), a rejected draft is retried
 * with the specific reason fed back to the model, an exhausted retry budget fails loudly rather than
 * falling back to a stub, and a passing draft is produced through the real pipeline end to end.
 * Inputs and outputs: director prompts and draft iterations -> test assertions.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { buildDirectorSystemInstruction, draftScreenplay, type GenerateScreenplayFn } from "./director";
import { runFixtureDirector as runDirector } from "../testSupport/fixtureProduction";
import { readFilm, ROOT, slugify, VIDEOS_DIR } from "./filmStore";
import { cinemaBrief } from "./cinema";
import { saveRunState } from "./runState";
import { renderDesignBrief } from "../designSpec/brief";
import { filmGuide } from "../filmGuide";
import { renderLookBrief } from "../lookPlan/brief";
import { parseFilm } from "../../src/dl/schema";
import { screenplayCaller } from "../aideosConfig";
import { installVoiceOfChoiceForTests } from "../testSupport/fakeVcd";
import { removeFilmPackage } from "../testSupport/writeFixtureFilm";

// Narrate in the voice of choice (the owner voice) through the deterministic fake voice service, even when this file runs alone.
installVoiceOfChoiceForTests();

/** A screenplay that always parses: one section, one narration beat, naming the topic in the title. */
function screenplayFor(topic: string): string {
  return `# ${topic}

## Why It Matters

[VISUAL] a bold title card naming the idea
[ON SCREEN] ${topic}
[NARRATION] Today we explain ${topic} from first principles, and why it matters to anyone who builds, runs or simply relies on these systems every single day.

## The Mechanism

[VISUAL] a diagram of the mechanism
[NARRATION] Here is exactly how it works, laid out step by step for the viewer, so each part can be seen on its own before the whole picture comes together at the end.
`;
}

/** Builds a fake generator that always returns a valid, topic-derived screenplay. */
function fakeGenerator(): GenerateScreenplayFn {
  return async (prompt) => screenplayFor(prompt);
}

test("draftScreenplay: a valid first draft is accepted without retrying", async () => {
  let calls = 0;
  const generate: GenerateScreenplayFn = async (prompt) => {
    calls += 1;
    return screenplayFor(prompt);
  };

  const drafted = await draftScreenplay("Speculative Decoding", { generateScreenplay: generate });
  assert.equal(calls, 1);
  assert.equal(drafted.attempts, 1);
  assert.equal(drafted.title, "Speculative Decoding");
  assert.ok(drafted.screenplay.includes("[NARRATION]"));
});

test("draftScreenplay: retries a rejected draft, feeding back the specific reason", async () => {
  const reasonsSeen: Array<string | undefined> = [];
  const generate: GenerateScreenplayFn = async (prompt, reason) => {
    reasonsSeen.push(reason);
    if (reasonsSeen.length === 1) return "not a screenplay at all, just prose with no beats";
    return screenplayFor(prompt);
  };

  const drafted = await draftScreenplay("Retry Case", { generateScreenplay: generate });
  assert.equal(drafted.attempts, 2);
  assert.equal(reasonsSeen[0], undefined, "the first attempt gets no rejection reason yet");
  assert.ok(reasonsSeen[1] && reasonsSeen[1].length > 0, "the retry must be told why the prior draft failed");
});

test("draftScreenplay: a draft with sections but no [NARRATION] beat is rejected", async () => {
  const generate: GenerateScreenplayFn = async () => `# Silent Film

## Only Visuals

[VISUAL] something happens on screen
[ON SCREEN] but nobody ever speaks
`;

  await assert.rejects(
    () => draftScreenplay("Silent Film", { generateScreenplay: generate, maxAttempts: 1 }),
    /NARRATION/,
  );
});

test("draftScreenplay: exhausting every attempt fails loudly instead of falling back to a stub", async () => {
  let calls = 0;
  const generate: GenerateScreenplayFn = async () => {
    calls += 1;
    return "";
  };

  await assert.rejects(
    () => draftScreenplay("Always Empty", { generateScreenplay: generate, maxAttempts: 3 }),
    /could not produce a usable screenplay/,
  );
  assert.equal(calls, 3, "every attempt must be spent before giving up");
});

test("draftScreenplay: an empty prompt is rejected before the generator is ever called", async () => {
  let called = false;
  const generate: GenerateScreenplayFn = async () => {
    called = true;
    return screenplayFor("x");
  };

  await assert.rejects(() => draftScreenplay("   ", { generateScreenplay: generate }), /cannot be empty/);
  assert.equal(called, false);
});

test("draftScreenplay: with no generator injected and no writer that can run, fails clearly rather than silently stubbing a film", async () => {
  const original = process.env.AIDEOS_AGENT;
  process.env.AIDEOS_AGENT = "codex";
  try {
    await assert.rejects(() => draftScreenplay("Unconfigured Case"), /with Claude Code, and this is codex[^]*aideos film --script-file/);
  } finally {
    if (original === undefined) delete process.env.AIDEOS_AGENT; else process.env.AIDEOS_AGENT = original;
  }
});

test("the screenplay is written by Claude Code, on the session's model or its own default, with no key", async () => {
  const calls: string[][] = [];
  const runner = async (command: string, args: string[]) => { calls.push([command, ...args]); return screenplayFor("Coding agent"); };
  for (const session of [{ agent: "claude", model: "claude-opus-5-5" }, null]) {
    const drafted = await draftScreenplay("Coding agent", { writer: screenplayCaller(session, runner) });
    assert.equal(drafted.attempts, 1);
  }
  assert.ok(calls.every(([command]) => command === "claude"));
  assert.equal(calls[0][calls[0].indexOf("--model") + 1], "claude-opus-5-5");
  assert.ok(!calls[1].includes("--model"), "a plain terminal leaves the model to Claude Code");
});

// End-to-end: a prompt drafted by an injected director produces a real, verified package through
// the same pipeline a hand-written screenplay goes through - the guarantee docs/DIRECTOR_GUIDE.md
// and the agent director invariants test assert, exercised here for the auto-prompt entry point
// specifically rather than only for compileFilmFromScreenplayAsync in isolation.
test("runDirector: a prompt is drafted and produced through the real pipeline end to end", async () => {
  const prompt = "Why Attention Scales Quadratically";
  const slug = slugify(`director-${prompt}-${Date.now().toString(36)}`);

  try {
    const result = await runDirector(
      {
        prompt,
        slug,
        generateScreenplay: fakeGenerator(),
        ttsBackend: "vcd",
        stopAfter: "design",
        resume: false,
      },
      () => undefined,
    );

    assert.equal(result.prompt, prompt);
    assert.equal(result.draftAttempts, 1);
    assert.equal(result.screenplay, screenplayFor(prompt).trim());
    assert.equal(result.title, prompt, "the title drafted into the screenplay's '# ' line must be used");

    const pkgDir = path.dirname(result.scriptPath);
    for (const name of ["script.md", "voiceover.wav", "film.json"]) {
      assert.ok(fs.existsSync(path.join(pkgDir, name)), `${name} must be written by the real pipeline`);
    }
    assert.equal(fs.readFileSync(result.scriptPath, "utf8"), result.screenplay);

    const film = readFilm(slug);
    assert.ok(film, "the design stage must have produced a schema-valid film (parseFilm already gates writeFilm)");
    assert.ok(film.chapters.length >= 1 && film.chapters.length <= 12);
    assert.equal(film.shots[0].move, "cut");
  } finally {
    removeFilmPackage(slug);
  }
});

test("runDirector: an explicit title overrides the one the screenplay drafts for itself", async () => {
  const prompt = "Override Title Case";
  const slug = slugify(`director-${prompt}-${Date.now().toString(36)}`);

  try {
    const result = await runDirector(
      {
        prompt,
        slug,
        title: "The Overridden Title",
        generateScreenplay: fakeGenerator(),
        ttsBackend: "vcd",
        stopAfter: "design",
        resume: false,
      },
      () => undefined,
    );

    assert.equal(result.title, "The Overridden Title");
  } finally {
    removeFilmPackage(slug);
  }
});

test("every brief a film is written, planned, designed or shot from holds the film guide exactly once", () => {
  const film = parseFilm(JSON.parse(fs.readFileSync(path.join(ROOT, "examples/hello-scene/film.json"), "utf8")));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-guide-"));
  const pkg = path.join(dir, "guide-film");
  try {
    const briefs: Record<string, string> = {
      script: buildDirectorSystemInstruction(),
      "script without a spoken ask": buildDirectorSystemInstruction({ cta: "off" }),
      "script for fixed shot times": buildDirectorSystemInstruction({}, 4),
      "canvas look": renderLookBrief(film),
      "cinema look": renderLookBrief({ ...film, direction: "cinema" }),
      design: renderDesignBrief(film),
      cinema: fs.readFileSync(cinemaBrief(pkg, ["long"]), "utf8"),
    };
    for (const [name, brief] of Object.entries(briefs)) assert.equal(brief.split(filmGuide()).length - 1, 1, name);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the guide is never silently left out: a missing or empty file stops the run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-guide-"));
  try {
    const file = path.join(dir, "guide.md");
    assert.throws(() => filmGuide(file), /film guide/);
    fs.writeFileSync(file, "<!-- File Description: only a header -->\n");
    assert.throws(() => filmGuide(file), /film guide/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a resumed film whose ask is switched off is not told to ask for anything", async () => {
  const slug = `director-resume-${Date.now().toString(36)}`;
  const state = { slug, title: "Resumed", updatedAt: new Date().toISOString(), stages: [], outputs: [], production: { cta: "off" as const } };
  // The writer's instructions, as they leave for the model.
  const instructionsFor = async (request: { resume?: boolean; production?: { cta: "on" } }): Promise<string> => {
    let sent = "";
    const writer = async (_prompt: string, system: string): Promise<string> => { sent = system; throw new Error("stop here"); };
    await assert.rejects(() => runDirector({ prompt: "Resumed", slug, writer, ...request }, () => undefined), /stop here/);
    return sent;
  };
  try {
    saveRunState(state);
    const ask = /asks the viewer to do/;
    assert.doesNotMatch(await instructionsFor({}), ask);
    assert.match(await instructionsFor({ resume: false }), ask);
    assert.match(await instructionsFor({ production: { cta: "on" } }), ask);
  } finally {
    fs.rmSync(path.join(VIDEOS_DIR, slug), { recursive: true, force: true });
  }
});

test("runDirector refuses to overwrite a pre-existing owner-saved script.md", async () => {
  const slug = `director-keep-owner-script-${Date.now()}`;
  const pkg = path.join(VIDEOS_DIR, slug);
  const ownerScript = "## 0:00-0:10 - Opening\n\n[NARRATION]\nThese are the owner's own words.\n";
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "script.md"), ownerScript);
  try {
    await assert.rejects(
      runDirector({
        prompt: "Write a totally different story",
        slug,
        exemptFromOwnerApproval: true,
        generateScreenplay: async () => {
          throw new Error("generator must not be called when script.md already holds saved words");
        },
      }),
      /already holds a saved script/,
    );
    assert.equal(fs.readFileSync(path.join(pkg, "script.md"), "utf8"), ownerScript);
  } finally {
    fs.rmSync(pkg, { recursive: true, force: true });
  }
});
