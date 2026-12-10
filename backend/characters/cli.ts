/**
 * File Description: The `aideos character check` implementation: validates, stamps and measures aideos.character/1 specs for agents and people.
 * Inputs and outputs: spec files -> per-field findings, stamped hash and rig/receive summary reports.
 * Used by: backend/characters/commands.ts (the `aideos character` commands) and the character journey tests (checkCharacterFile).
 */

import { callerWorkingDirectory } from "../paths";
import fs from "node:fs";
import path from "node:path";
import { Box3 } from "three";
import { actionCompatibility, formatIssues, parseCharacter } from "../../src/dl/characters/validate";
import { characterHash, characterRigId } from "../../src/dl/characters/hash";
import { triangleCount } from "../../src/dl/characters/expand";
import { buildCharacter } from "../../src/dl/scene/characters/build";
import { RECEIVE_NEEDS } from "../../src/dl/scene/validateStage";
import { fitReceiveSpan } from "../performance/bindReceive";
import { formatSpecJson, withHash } from "./format";

/** Everything `aideos character check` learns about one spec. */
export interface CharacterReport {
  file: string;
  ok: boolean;
  stamped: boolean;
  errors: string[];
  warnings: string[];
  notes: string[];
  summary?: { id: string; rig: string; hash: string; joints: number; meshes: number; triangles: number; drawCalls: number; heightUnits: number; headsTall: number; expressions: string[] };
  receive?: { ok: boolean; warnings: string[]; error?: string };
}

// Validates one spec file (stamping its hash when asked), measures its geometry and tries the receive under the fail policy.
export function checkCharacterFile(file: string, options: { stamp?: boolean } = {}): CharacterReport {
  const report: CharacterReport = { file, ok: false, stamped: false, errors: [], warnings: [], notes: [] };
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); } catch (err) { report.errors.push(`(file): ${fs.existsSync(file) ? `not valid JSON: ${err instanceof Error ? err.message : String(err)}` : "missing or unreadable"}`); return report; }
  let parsed = parseCharacter(raw, { requireHash: true });
  if (options.stamp && parsed.spec && parsed.errors.every((e) => e.path === "hash")) {
    fs.writeFileSync(file, `${formatSpecJson(withHash(raw, characterHash(parsed.spec)))}\n`);
    report.stamped = true;
    parsed = parseCharacter(JSON.parse(fs.readFileSync(file, "utf8")), { requireHash: true });
  }
  report.errors.push(...formatIssues(parsed.errors));
  if (!parsed.spec || !parsed.rig || !parsed.parts || report.errors.length) return report;
  const spec = parsed.spec;
  const compatibility = actionCompatibility(spec, RECEIVE_NEEDS);
  report.errors.push(...formatIssues(compatibility.errors));
  report.notes.push(...compatibility.notes);
  if (report.errors.length) return report;
  const art = buildCharacter(spec);
  try {
    const box = new Box3().setFromObject(art.rig.root);
    const head = parsed.parts.find((p) => p.geometry.kind === "head");
    const headBox = head ? new Box3().setFromObject(art.parts.meshes[head.id]) : null;
    const height = box.max.y - Math.min(0, box.min.y), headHeight = headBox ? headBox.max.y - headBox.min.y : 1;
    report.summary = {
      id: spec.id, rig: characterRigId(spec), hash: characterHash(spec), joints: parsed.rig.joints.length, meshes: parsed.parts.length,
      triangles: parsed.parts.reduce((sum, part) => sum + triangleCount(part), 0), drawCalls: parsed.parts.length + art.parts.inks.length,
      heightUnits: Number(height.toFixed(3)), headsTall: Number((height / headHeight).toFixed(2)), expressions: Object.keys(spec.expressions),
    };
  } finally { art.dispose(); }
  try {
    const fitted = fitReceiveSpan(69, 0, 160, 30, [0, 0, 0], { rig: parsed.rig, policy: "fail" });
    report.receive = { ok: true, warnings: fitted.warnings.map((w) => `${w.field}: ${w.message}`) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    report.receive = { ok: false, warnings: [], error: message };
    report.warnings.push(`receive-v1 cannot run within this character's limits (${message}); a design may still use it with "limits": "clamp" on the performance, which pulls the grip in and reports it`);
  }
  report.ok = report.errors.length === 0;
  return report;
}

// Renders one report for a terminal or an agent to act on.
export function formatCharacterReport(report: CharacterReport): string {
  const lines = [`${report.ok ? "PASS" : "FAIL"} character ${path.relative(callerWorkingDirectory(), report.file) || report.file}${report.stamped ? " (hash stamped)" : ""}`];
  for (const e of report.errors) lines.push(`  error ${e}`);
  for (const w of report.warnings) lines.push(`  warn  ${w}`);
  for (const note of report.notes) lines.push(`  note  ${note}`);
  const s = report.summary;
  if (s) lines.push(`  ${s.rig}  hash ${s.hash.slice(0, 16)}  ${s.joints} joints  ${s.meshes} meshes  ${s.triangles} triangles  ${s.drawCalls} draw calls  ${s.heightUnits} units tall (${s.headsTall} heads)`, `  expressions: ${s.expressions.join(", ")}`);
  if (report.receive?.ok) lines.push(`  receive-v1: retargets within limits${report.receive.warnings.length ? ` (${report.receive.warnings.join("; ")})` : ""}`);
  return lines.join("\n");
}
