/**
 * File Description: Tests module dependency boundaries against the active ESLint configuration.
 * Inputs and outputs: TypeScript snippets linted at real project paths -> allowed and rejected imports.
 * Used by: the static check's regression suite.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ESLint } from "eslint";
import { REPO_ROOT } from "../backend/paths";

const linter = new ESLint({ cwd: REPO_ROOT });

/** Counts the import violations reported by the real repository configuration. */
async function importViolations(filePath: string, statement: string): Promise<number> {
  const [result] = await linter.lintText(statement, { filePath });
  return result.messages.filter((message) => message.ruleId === "no-restricted-imports").length;
}

test("browser film and shared editor modules reject Node imports but permit browser-safe imports", async () => {
  assert.equal(await importViolations("src/dl/scene/compile.ts", 'export { readFile } from "node:fs";'), 1);
  assert.equal(await importViolations("backend/scriptIntake.ts", 'export { readFile } from "fs/promises";'), 1);
  assert.equal(await importViolations("backend/editContext/detectFillers.ts", 'export { resolve } from "path";'), 1);
  assert.equal(await importViolations("backend/editPlanner/interpreter.ts", 'export { readFile } from "node:fs";'), 1);
  assert.equal(await importViolations("backend/timeline/voiceover_engine.ts", 'export { spawn } from "node:child_process";'), 1);
  assert.equal(await importViolations("backend/timeline/drag_machine.ts", 'export { spawn } from "node:child_process";'), 1);
  assert.equal(await importViolations("backend/scene/loadSceneAssets.ts", 'export { readFile } from "node:fs";'), 0);
  assert.equal(await importViolations("src/dl/scene/compile.ts", 'export { createElement } from "react";'), 0);
});

test("frame geometry stays renderer independent, and Studio cannot take a generated film shadow", async () => {
  assert.equal(await importViolations("src/dl/fullScreenHeroLayout.ts", 'export { interpolate } from "remotion";'), 1);
  assert.equal(await importViolations("src/dl/Film.tsx", 'export { interpolate } from "remotion";'), 0);
  assert.equal(await importViolations("editor/src/App.tsx", 'export { film } from "../../src/dl/films/hello-scene";'), 1);
  assert.equal(await importViolations("editor/src/App.tsx", 'export { film } from "../../src/dl/activeFilm.ts";'), 1);
  assert.equal(await importViolations("editor/src/App.tsx", 'export { filmSchema } from "../../src/dl/schema";'), 0);
});
