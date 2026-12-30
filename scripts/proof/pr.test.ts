/**
 * File Description: Exercise the PR opener's evidence decision with real base and head commits.
 * Inputs and outputs: Disposable git history and PR bodies -> process status and diagnostics.
 * Used by: The unit suite.
 */
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../../backend/paths";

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
    return result.stderr;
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
  for (const name of ["src/dl/schema.ts", "backend/designSpec/spec.ts", "backend/cli.ts", "backend/mcp/server.ts", "editor/src/App.tsx", "backend/clips/commands.ts"]) {
    file(name, "export const option = true;");
    assert.match(check(invisible, 1), /Video required/);
    check("", 1, "dependabot[bot]");
  }
  file("backend/other.ts", "export const fields = { speed: z.number() };");
  assert.match(check(invisible, 1), /Video required/);
  git("mv", "backend/cli.ts", "backend/helper2.ts");
  git("commit", "-qm", "remove command");
  assert.match(check(invisible, 1), /Video required/);
});
