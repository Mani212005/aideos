/**
 * File Description: Verifies when Cinema may switch to software lettering.
 * Inputs and outputs: A fake python3 (or empty PATH) and a tiny atlas -> thrown rasterizer errors or a warned software fallback.
 * Used by: the unit test suite.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../paths";
import { spawnSyncBounded } from "../proc";

function runAtlasWithPath(outDir: string, pathValue: string) {
  const args = process.versions.bun
    ? ["-e", `import { buildCinemaAtlas } from "./backend/cinema/craft/atlas.ts"; console.log(buildCinemaAtlas({ atlasWidth: 32, atlasHeight: 32, texts: [], cards: [] }, process.argv[1]).backend);`, outDir]
    : ["--import", "tsx", "-e", `const { buildCinemaAtlas } = require("./backend/cinema/craft/atlas.ts"); console.log(buildCinemaAtlas({ atlasWidth: 32, atlasHeight: 32, texts: [], cards: [] }, process.argv[1]).backend);`, outDir];
  return spawnSyncBounded(process.execPath, args, {
    cwd: REPO_ROOT,
    env: { ...process.env, PATH: pathValue },
    encoding: "utf8",
  });
}

test("Cinema throws rasterizer errors and warns before falling back when Python or Pillow is absent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cinema-atlas-"));
  try {
    const fakePython = (message: string) => {
      fs.writeFileSync(path.join(dir, "python3"), `#!/bin/sh\necho "${message}" >&2\nexit 7\n`, { mode: 0o755 });
    };
    const fakePath = dir + path.delimiter + (process.env.PATH ?? "");

    fakePython("ValueError: Atlas overflow");
    const broken = runAtlasWithPath(dir, fakePath);
    assert.notEqual(broken.status, 0);
    assert.match(broken.stderr, /ValueError: Atlas overflow/);

    fakePython("ModuleNotFoundError: No module named 'PIL'");
    const missing = runAtlasWithPath(dir, fakePath);
    assert.equal(missing.status, 0, missing.stderr);
    assert.equal(missing.stdout.trim(), "software");
    assert.match(missing.stderr, /PIL.*software/s);

    const noPython = runAtlasWithPath(dir, path.join(dir, "missing-bin"));
    assert.equal(noPython.status, 0, noPython.stderr);
    assert.equal(noPython.stdout.trim(), "software");
    assert.match(noPython.stderr, /python3.*software/s);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
