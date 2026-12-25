/**
 * File Description: Unit tests for scripts/check_knip.ts verifying finding normalization, baseline diffing (new findings fail, resolved baseline findings still pass), and baseline schema validation.
 * Inputs and outputs: synthetic knip JSON reports and temporary baseline files -> assertions on diff and report formatting.
 * Used by: bun run test, npm test, CI unit job.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BASELINE_PATH,
  buildBaseline,
  collectKnipFindings,
  countByCategory,
  diffKnipFindings,
  formatKnipReport,
  readBaseline,
} from "./check_knip";

test("collectKnipFindings normalizes files, deps, exports, types, members and duplicates deterministically", () => {
  const findings = collectKnipFindings({
    files: ["./backend/orphan.ts", "editor/src/unused.tsx"],
    issues: [
      {
        file: "package.json",
        dependencies: [{ name: "left-pad" }],
        devDependencies: [{ name: "unused-dev" }],
      },
      {
        file: "backend/foo.ts",
        exports: [{ name: "unusedFn" }],
        types: [{ name: "UnusedType" }],
        enumMembers: { Status: [{ name: "Obsolete" }] },
        classMembers: [{ name: "deadMethod", parentSymbol: "Worker" }],
        duplicates: [[{ name: "default" }, { name: "Foo" }]],
      },
    ],
  });

  assert.deepEqual(findings, [
    "classMember:backend/foo.ts:Worker.deadMethod",
    "dependency:package.json:left-pad",
    "devDependency:package.json:unused-dev",
    "duplicate:backend/foo.ts:Foo+default",
    "enumMember:backend/foo.ts:Status.Obsolete",
    "export:backend/foo.ts:unusedFn",
    "file:backend/orphan.ts",
    "file:editor/src/unused.tsx",
    "type:backend/foo.ts:UnusedType",
  ]);
  assert.deepEqual(countByCategory(findings), {
    classMember: 1,
    dependency: 1,
    devDependency: 1,
    duplicate: 1,
    enumMember: 1,
    export: 1,
    file: 2,
    type: 1,
  });
});

test("diffKnipFindings fails only on NEW findings and lets resolved baseline entries pass", () => {
  const baseline = [
    "export:backend/a.ts:oldUnused",
    "file:backend/dead.ts",
  ];

  // Removing a baseline finding (as cleanup PRs do) reports 0 added and 1 resolved.
  const shrunk = diffKnipFindings(["export:backend/a.ts:oldUnused"], baseline);
  assert.deepEqual(shrunk.added, []);
  assert.deepEqual(shrunk.resolved, ["file:backend/dead.ts"]);
  assert.match(formatKnipReport(["export:backend/a.ts:oldUnused"], shrunk), /PASS \(1 baseline item\(s\) resolved/);

  // Adding a brand-new unused export is caught as added.
  const regressed = diffKnipFindings([...baseline, "export:backend/new.ts:plantedUnused"], baseline);
  assert.deepEqual(regressed.added, ["export:backend/new.ts:plantedUnused"]);
  assert.match(formatKnipReport([...baseline, "export:backend/new.ts:plantedUnused"], regressed), /FAIL: 1 new unused finding/);
});

test("committed scripts/knip-baseline.json parses cleanly and matches its own category counts", () => {
  const baseline = readBaseline(BASELINE_PATH);
  assert.equal(baseline.schema, "aideos.knip-baseline/1");
  assert.deepEqual(baseline.counts, countByCategory(baseline.findings));

  // Verify buildBaseline round-trips cleanly to disk.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-knip-test-"));
  try {
    const file = path.join(dir, "baseline.json");
    const built = buildBaseline(["file:b.ts", "file:a.ts", "file:a.ts"]);
    fs.writeFileSync(file, JSON.stringify(built, null, 2));
    const loaded = readBaseline(file);
    assert.deepEqual(loaded.findings, ["file:a.ts", "file:b.ts"]);
    assert.deepEqual(loaded.counts, { file: 2 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
