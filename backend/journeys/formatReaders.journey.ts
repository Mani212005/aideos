/**
 * File Description: Require evidence for channel decisions, Cinema cues, claims, finishes and recorded beat edits.
 * Inputs and outputs: Isolated fixture packages and historical documents -> named missing or stale proofs.
 * Used by: The sharded journeys job.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { environment } from "../env";
import { REPO_ROOT } from "../paths";
import { packageDir } from "../pipeline/filmStore";
import { checkBeatReport } from "../proof/beatReport";
import { checkRules } from "../proof/channel";
import { checkCinema } from "../proof/cinema";
import { checkClaims } from "../proof/claims";
import { checkCues } from "../proof/cues";
import { inventory } from "../proof/inventory";
import { checkLegacy } from "../proof/legacy";
import { checkOldRefusals } from "../proof/refusals";
import { checkUndo } from "../proof/undo";
import { journey } from "./harness";

function readerSetting(key: string) {
  return /^channel\.(audio|format|identityMode|displayName|description|qualityRubric|rules|schema|slug)/.test(key)
    || /^channel\.visual($|\.(allowedLenses|cadence|defaultDirection|defaultLens|visualBibleDir))/.test(key)
    || /^(channel\.visual\.darkroomPreset|cinema\.(darkroom|claims))/.test(key)
    || /^(film|cinema)\.beatTiming/.test(key)
    || /^cinema\.(.*\.(cue|startCue|endCue))/.test(key);
}

journey("Format readers require evidence for each decision and timing choice", async ({ workDir }) => {
  const dirs = {
    AIDEOS_VIDEOS_DIR: workDir,
    AIDEOS_DELIVERY_DIR: workDir,
    AIDEOS_CHANNELS_DIR: path.join(workDir, "channels"),
  };
  const previous = Object.keys(dirs).map(key => [key, environment[key]] as const);
  Object.assign(environment, dirs);
  try {
    const target = packageDir("code-cards");
    assert.equal(path.dirname(target), workDir);
    fs.cpSync(path.join(REPO_ROOT, "backend/testSupport/fixtures/packages/code-cards"), target, { recursive: true });
    const { inputs, engine, retired } = inventory();
    const pending = new Set(inputs.filter(readerSetting));
    const observed = [
      ...await checkClaims(), ...await checkCinema(workDir), ...checkRules(),
      ...checkUndo(workDir), ...await checkBeatReport(), ...checkCues(workDir),
    ];
    for (const key of observed) assert(pending.delete(key), "Duplicate or stale proof: " + key);
    assert.deepEqual([...pending], [], "Missing reader proofs: " + [...pending].join(", "));
    console.log("Reader proofs", observed.length);
    const refused = checkOldRefusals(workDir, engine);
    assert.equal(new Set(refused).size, 5);
    for (const key of refused) assert(retired.delete(key), key);
    console.log("Refused by design, old format", refused.length, refused.join(", "));
    const versions = checkLegacy(workDir);
    for (const key of versions) assert(retired.delete(key), key);
    assert.deepEqual([...retired].filter(key => key.startsWith("ir.schema=")), []);
    console.log("Retired headers with matching pixels", versions.size);
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete environment[key];
      else environment[key] = value;
    }
  }
});
