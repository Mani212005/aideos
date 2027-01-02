/**
 * File Description: Exercise the PR opener's evidence decision, Stand-in scenario checks, PR honesty lines, and real-model requirements with real base and head commits.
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
  const oldVideoWithLines = `Shown for real: button\nStand-in: none\nNot shown: nothing\n\n${oldVideo}`;
  assert.match(check(oldVideoWithLines, 1), /inspect .*SHA256.*record again.*attach/);
  assert.match(check(invisible, 1), /Video required/);

  // Model-execution changes always require an attested real-model video (invisible claim is refused).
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

  // A scenario missing `# Stand-in:` is refused by the PR check.
  file("scripts/proof/no-header.sh", "#!/usr/bin/env bash\necho hi\n");
  assert.match(check("", 1), /missing "# Stand-in:" header/);

  // A scenario declaring `# Stand-in: none` while writing work.json is refused.
  file("scripts/proof/dishonest.sh", "#!/usr/bin/env bash\n# Stand-in: none\nwriteFileSync('work.json', '{}')\n");
  assert.match(check("", 1), /declares "# Stand-in: none" but uses stand-in/);
});

test("scenario honesty checker enforces Stand-in headers, catches hidden stand-ins, and enforces real-model proof", () => {
  assert.throws(() => checkScenarioSource("#!/usr/bin/env bash\necho hi\n", { file: "a.sh" }), /missing "# Stand-in:"/);
  assert.throws(() => checkScenarioSource("#!/usr/bin/env bash\n# Stand-in:\necho hi\n", { file: "a.sh" }), /cannot be empty/);

  // Dishonest `# Stand-in: none` caught for fakeClaude, work.json, take.json, and generated sine audio.
  assert.throws(
    () => checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: none\ninstallFakeOpencode(bin)\n", { file: "a.sh" }),
    /fakeClaude helper/,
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
    () => checkScenarioSource("#!/usr/bin/env bash\n# Stand-in: none\nffmpeg -i sine=frequency=440 out.wav\n", { file: "a.sh" }),
    /generated sine or silent audio/,
  );

  // Honest Stand-in declaration passes for non-model PRs, but is refused for model-changing PRs.
  const declaredFake = "#!/usr/bin/env bash\n# Stand-in: model (fake opencode)\ninstallFakeOpencode(bin)\n";
  assert.equal(checkScenarioSource(declaredFake, { file: "a.sh", requireRealModel: false }).standIn, "model (fake opencode)");
  assert.throws(
    () => checkScenarioSource(declaredFake, { file: "a.sh", requireRealModel: true }),
    /require a real model/,
  );

  // Clean real-model script passes both checks.
  const realModel = "#!/usr/bin/env bash\n# Stand-in: none\ncurl -X PUT http://127.0.0.1:4181/api/connections/opencode\n";
  assert.equal(checkScenarioSource(realModel, { file: "real.sh", requireRealModel: true }).isNone, true);

  // PR honesty lines check.
  assert.throws(() => checkPrHonestyLines("## Summary\nNo lines here"), /Shown for real:.*Stand-in:.*Not shown:/);
  assert.deepEqual(
    checkPrHonestyLines("- **Shown for real:** real OpenCode edit\n- **Stand-in:** none\n- **Not shown:** export"),
    { shown: "real OpenCode edit", standIn: "none", notShown: "export" },
  );

  // touchesModelCode and parseRecordingMeta helpers.
  assert.equal(touchesModelCode(["backend/team/run.ts"]), true);
  assert.equal(touchesModelCode(["backend/team/run.test.ts"]), false);
  assert.equal(touchesModelCode(["editor/src/App.tsx"]), false);
  assert.deepEqual(parseRecordingMeta("demo=scripts/proof/demo.sh;stand-in=none"), {
    demo: "scripts/proof/demo.sh",
    standIn: "none",
  });
  assert.equal(parseRecordingMeta("just a comment"), null);
});
