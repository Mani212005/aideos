/**
 * File Description: Exercise the PR opener's evidence decision, Stand-in scenario checks, "How this film shows the change" timed lines, proof-system isolation, and real-model requirements with real base and head commits.
 * Inputs and outputs: Disposable git history, proof scenarios, and PR bodies -> process status and diagnostics.
 * Used by: The unit suite.
 */
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../../backend/paths";
import {
  assertProofChangesAlone,
  checkHowItShowsLines,
  checkPrHonestyLines,
  checkScenarioSource,
  parseRecordingMeta,
  touchesModelCode,
} from "./scenario.mjs";

test("public changes require a video even with a plausible invisible claim", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "proof-pr-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd });
  git("init", "-q");
  git("commit", "-qm", "base", "--allow-empty");
  const file = (name: string, content: string) => {
    mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    writeFileSync(path.join(cwd, name), content);
    git("add", name);
    git("commit", "-qm", name);
  };
  const check = (body: string, status: number, author = "") => {
    writeFileSync(path.join(cwd, "event"), JSON.stringify({ pull_request: {
      body, base: { sha: "HEAD^" }, head: { sha: "HEAD" }, user: { login: author },
    } }));
    const result = spawnSync("node", [path.join(REPO_ROOT, "scripts/proof/pr.mjs"), "ci"], {
      cwd, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_PATH: path.join(cwd, "event") },
    });
    assert.equal(result.status, status, result.stderr || result.stdout);
    return result.stderr + result.stdout;
  };
  file("docs/example.md", "# Example");
  check("", 0);
  file(".github/workflows/check.yml", "name: check");
  check("", 0);
  file("scripts/ci.ts", "export const check = true;");
  check("", 0);
  file("package-lock.json", "{}");
  check("", 0, "dependabot[bot]");
  check("", 1);
  const invisible = "Proof: invisible - extracted helper\nEvidence: identical frame hashes";
  file("backend/helper.ts", "export const total = 2;");
  check("## Summary\n" + invisible, 0);
  check("Proof: invisible - extracted helper", 1);
  check("", 1);
  check("Proof: speed - latency 20 ms to 15 ms", 0);
  check("Proof: bug - before missing title, after title persists", 0);
  for (const [name, definition] of Object.entries({
    "src/dl/schema.ts": "const film = z.object({ roll: z.number() });",
    "backend/designSpec/spec.ts": "const preset = z.enum(['paper','chalk']);",
    "backend/cli.ts": "program.command('draw');",
    "backend/mcp/server.ts": "server.registerTool('preview', { inputSchema: { film: z.string() } }, run);",
    "editor/src/App.tsx": "const view = <button onClick={start}>Play</button>;",
    "backend/clips/commands.ts": "program.option('--clip <id>');",
  })) {
    file(name, definition);
    assert.match(check(invisible, 1), /Video required/);
    check("", 1, "dependabot[bot]");
  }
  file("src/dl/schema.ts", "const film = z.object({ roll: z.number().default(1), position: vec2 });");
  assert.match(check("Proof: bug - before wrong angle, after corrected", 1), /Video required.*film.roll.*film.position/);
  file("backend/other.ts", "export const fields = { speed: z.number() };");
  assert.match(check(invisible, 1), /Video required/);
  git("mv", "backend/cli.ts", "backend/helper2.ts");
  git("commit", "-qm", "move command");
  check(invisible, 0);
  file("backend/helper2.ts", "program.command('paint');");
  assert.match(check(invisible, 1), /Video required.*paint/);
  file("editor/src/App.tsx", "const view = <button onClick={resume}>Play</button>;");
  check("Proof: bug - before playback restarted, after it resumes", 0);
  file("editor/src/App.tsx", "const view = null;");
  assert.match(check("Proof: removal - Play", 0), /Removed: control Play/);
  check("Proof: removal - Stop", 1);
  check("Proof: removal - Display", 1);

  const oldVideo = "https://github.com/user-attachments/assets/12345678-1234-1234-1234-123456789abc";
  assert.match(check(oldVideo, 1), /Shown for real:/);
  const withoutHow = `Shown for real: button\nStand-in: none\nNot shown: nothing\n\n${oldVideo}`;
  assert.match(check(withoutHow, 1), /How this film shows the change:/);
  const withAllLines = `How this film shows the change:\n- 0:04 clicks the button\n\nShown for real: button\nStand-in: none\nNot shown: nothing\n\n${oldVideo}`;
  assert.match(check(withAllLines, 1), /inspect .*SHA256.*record again.*attach/);
  assert.match(check(invisible, 1), /Video required/);

  // Model-execution changes always require a real-model video (invisible claim is refused).
  for (const modelFile of [
    "backend/team/worker.ts",
    "backend/agentRun/driver.ts",
    "backend/agentBridge/bridge.ts",
    "backend/storyboard/flow.ts",
    "backend/studioChat/chat.ts",
  ]) {
    file(modelFile, "export const step = 1;");
    assert.match(check(invisible, 1), /changes to how models work.*real model/i);
  }

  // Test-only files under model directories do not force a model video.
  file("backend/team/worker.test.ts", "export const ok = true;");
  check(invisible, 0);

  // Mixing proof-check changes with product code in one PR is refused.
  mkdirSync(path.join(cwd, "scripts/proof"), { recursive: true });
  writeFileSync(path.join(cwd, "scripts/proof/pr.mjs"), "// edit checker\n");
  writeFileSync(path.join(cwd, "backend/helper.ts"), "export const total = 3;\n");
  git("add", "scripts/proof/pr.mjs", "backend/helper.ts");
  git("commit", "-qm", "mix proof check and product code");
  assert.match(check(invisible, 1), /must come in a pull request of their own/);

  // A scenario missing `# Stand-in:` is refused by the PR check.
  file("scripts/proof/no-header.sh", "#!/usr/bin/env bash\necho hi\n");
  assert.match(check("", 1), /missing "# Stand-in:" header/);

  // A scenario declaring `# Stand-in: none` while writing work.json is refused.
  file("scripts/proof/dishonest.sh", "#!/usr/bin/env bash\n# Stand-in: none\nwriteFileSync('work.json', '{}')\n");
  assert.match(check("", 1), /declares "# Stand-in: none" but uses stand-in/);

  // A scenario declaring `# Stand-in: none` that hides a fake maker in a helper under scripts/proof is refused.
  file("scripts/proof/helper-maker.mjs", "fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh')\n");
  file("scripts/proof/uses-maker-helper.sh", "#!/usr/bin/env bash\n# Stand-in: none\nnode scripts/proof/helper-maker.mjs\n");
  assert.match(check("", 1), /fake maker executable/);

  // A scenario declaring `# Stand-in: none` whose helper imports a second helper (one level) that writes work.json is refused.
  file("scripts/proof/helper-work-lib.ts", "export function seed() { fs.writeFileSync('work.json', '[]'); }\n");
  file("scripts/proof/helper-work-entry.ts", "import { seed } from './helper-work-lib';\nseed();\n");
  file("scripts/proof/uses-work-helper.sh", "#!/usr/bin/env bash\n# Stand-in: none\nbun scripts/proof/helper-work-entry.ts\n");
  assert.match(check("", 1), /hand-written work\.json/);
});

test("scenario honesty checker, timed lines, and proof-system isolation enforce all rules", () => {
  assert.throws(() => checkScenarioSource("#!/usr/bin/env bash\necho hi\n", { file: "a.sh" }), /missing "# Stand-in:"/);
  assert.throws(() => checkScenarioSource("#!/usr/bin/env bash\n# Stand-in:\necho hi\n", { file: "a.sh" }), /cannot be empty/);

  // Dishonest `# Stand-in: none` caught for fakeClaude, work.json, take.json, fake maker CLI, and generated sine audio.
  assert.throws(
    () => checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: none\ninstallFakeOpencode(bin)\n", { file: "a.sh" }),
    /fakeClaude helper/,
  );
  assert.throws(
    () => checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: none.\ninstallFakeOpencode(bin)\n", { file: "a.sh" }),
    /fakeClaude helper/,
  );
  assert.throws(
    () => checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: sample music\ninstallFakeOpencode(bin)\n", { file: "a.sh" }),
    /does not mention its model\/work stand-in/,
  );
  assert.throws(
    () => checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: none\nfs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh')\n", { file: "a.sh" }),
    /fake maker executable/,
  );
  assert.throws(
    () => checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: none\nfs.writeFileSync('work.json', '[]')\n", { file: "a.sh" }),
    /hand-written work\.json/,
  );
  assert.throws(
    () => checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: none\nfs.writeFileSync('take.json', '{}')\n", { file: "a.sh" }),
    /hand-written take\.json/,
  );
  assert.throws(
    () => checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: none\nffmpeg -i sine=f=440 out.wav\n", { file: "a.sh" }),
    /generated sine or silent audio/,
  );
  assert.throws(
    () =>
      checkScenarioSource(
        "#!/usr/bin/env bash\n# Stand-in: none\nconst s = Float32Array.from({length: 10}, (_, i) => Math.sin(i));\nfs.writeFileSync('master.wav', encodeWav(s, 48000));\n",
        { file: "a.sh" },
      ),
    /generated WAV tone in code/,
  );
  assert.equal(
    checkScenarioSource(
      "#!/usr/bin/env bash\n# Stand-in: generated tone voice\nconst s = Float32Array.from({length: 10}, (_, i) => Math.sin(i));\nfs.writeFileSync('master.wav', encodeWav(s, 48000));\n",
      { file: "a.sh", requireRealModel: true },
    ).standIn,
    "generated tone voice",
  );
  // Helper files referenced under scripts/proof (and one level of imports) are scanned too.
  const helperFiles: Record<string, string> = {
    "scripts/proof/one-worker-real-run.mjs": "import { makeWork } from './one-worker-lib';\nmakeWork();\n",
    "scripts/proof/one-worker-lib.ts": "export const makeWork = () => fs.writeFileSync('work.json', '[]');\n",
    "scripts/proof/storyboard-real.ts": "fs.writeFileSync(path.join(bin, 'opencode'), '#!/bin/sh');\n",
  };
  const readHelper = (rel: string) => helperFiles[rel] ?? null;
  assert.throws(
    () =>
      checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: none\nnode \"$(dirname \"$0\")/one-worker-real-run.mjs\"\n", {
        file: "scripts/proof/one-worker.sh",
        readFile: readHelper,
      }),
    /hand-written work\.json.*scripts\/proof\/one-worker-lib\.ts/,
  );
  assert.throws(
    () =>
      checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: none\nbun scripts/proof/storyboard-real.ts\n", {
        file: "scripts/proof/storyboard.sh",
        readFile: readHelper,
      }),
    /fake maker executable.*scripts\/proof\/storyboard-real\.ts/,
  );

  // Honest scripts reading work.json, touching network.json, logging to opencode.log, or declaring "silent voice, real model" are NOT false positives.
  assert.equal(
    checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: none\nfs.readFileSync('work.json')\nfs.writeFileSync('network.json', '{}')\necho hi > opencode.log\n", { file: "ok.sh", requireRealModel: true }).isNone,
    true,
  );
  assert.equal(
    checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: silent voiceover, real model\nffmpeg -i anullsrc voice.wav\n", { file: "ok2.sh", requireRealModel: true }).standIn,
    "silent voiceover, real model",
  );

  // Honest Stand-in declaration passes for non-model PRs, but is refused for model-changing PRs.
  const declaredFake = "#!/usr/bin/env bash\n# Stand-in: model (fake opencode)\ninstallFakeOpencode(bin)\n";
  assert.equal(checkScenarioSource(declaredFake, { file: "a.sh", requireRealModel: false }).standIn, "model (fake opencode)");
  assert.throws(
    () => checkScenarioSource(declaredFake, { file: "a.sh", requireRealModel: true }),
    /require a real model/,
  );
  assert.throws(
    () => checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: canned replies\necho hi\n", { file: "a.sh", requireRealModel: true }),
    /require a real model/,
  );

  // "How this film shows the change:" checks: 1-3 lines, m:ss timestamps, within film duration.
  assert.throws(() => checkHowItShowsLines("## Summary\nNothing here"), /How this film shows the change:/);
  assert.throws(() => checkHowItShowsLines("How this film shows the change:\n- clicks the button"), /must name a time in m:ss/);
  assert.throws(
    () => checkHowItShowsLines("How this film shows the change:\n- 0:01 a\n- 0:02 b\n- 0:03 c\n- 0:04 d", 20),
    /at most 3 lines/,
  );
  assert.throws(
    () => checkHowItShowsLines("How this film shows the change:\n- 0:45 after the end", 20),
    /outside the film's length/,
  );
  assert.equal(
    checkHowItShowsLines("How this film shows the change:\n- 0:04: opens Mix panel\n- 0:14 places real effect", 25).length,
    2,
  );

  // Full PR honesty block rejects missing, blank, or HTML-commented lines.
  assert.throws(() => checkPrHonestyLines("## Summary\nNo lines here"), /Shown for real:.*Stand-in:.*Not shown:/);
  assert.throws(() => checkPrHonestyLines("How this film shows the change:\n- 0:04 works\nShown for real:\nStand-in: none\nNot shown: none"), /Shown for real:/);
  assert.throws(() => checkPrHonestyLines("<!--\nHow this film shows the change:\n- 0:04 hidden\nShown for real: hidden\nStand-in: none\nNot shown: none\n-->"), /Shown for real:/);
  const full = checkPrHonestyLines(
    "How this film shows the change:\n- 0:05 opens Mix panel\n- 0:14 real effect lands\n\n- **Shown for real:** real OpenCode edit\n- **Stand-in:** none\n- **Not shown:** export",
    30,
  );
  assert.equal(full.howItShows.length, 2);
  assert.equal(full.shown, "real OpenCode edit");
  assert.equal(full.standIn, "none");
  assert.equal(full.notShown, "export");

  // Proof-system changes must come alone, without product code.
  assert.doesNotThrow(() => assertProofChangesAlone(["scripts/proof/pr.mjs", "docs/PR_PROOF.md", "scripts/proof/demo.sh"]));
  assert.throws(
    () => assertProofChangesAlone(["scripts/proof/pr.mjs", "editor/src/App.tsx"]),
    /must come in a pull request of their own/,
  );
  assert.throws(
    () => assertProofChangesAlone([".github/workflows/ci.yml", "backend/server/http.ts"], true),
    /must come in a pull request of their own/,
  );
  assert.doesNotThrow(() => assertProofChangesAlone([".github/workflows/ci.yml", "backend/server/http.ts"], false));

  // touchesModelCode and parseRecordingMeta helpers.
  assert.equal(touchesModelCode(["backend/team/run.ts"]), true);
  assert.equal(touchesModelCode(["backend/team/run.test.ts"]), false);
  assert.equal(touchesModelCode(["editor/src/App.tsx"]), false);
  assert.deepEqual(parseRecordingMeta(JSON.stringify({ source: "mac", demo: "scripts/proof/demo.sh", standIn: "none" })), {
    source: "mac",
    demo: "scripts/proof/demo.sh",
    standIn: "none",
  });
  assert.equal(parseRecordingMeta(JSON.stringify({ demo: "scripts/proof/demo.sh", standIn: "none" })), null);
  assert.equal(parseRecordingMeta(JSON.stringify({ source: "laptop", demo: "scripts/proof/demo.sh", standIn: "none" })), null);
});
