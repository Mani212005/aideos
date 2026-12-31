/**
 * File Description: Verify the independent reel's factual claims against its long film through production planning.
 * Inputs and outputs: Matching and changed manifests -> accepted plan or the named unverified claim.
 * Used by: backend/journeys/formatReaders.journey.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadCinemaManifest } from "../cinema/runner";
import { REPO_ROOT } from "../paths";
import { encodeWav } from "../pcm";
import { planCinema } from "../pipeline/cinema";
import { packageDir } from "../pipeline/filmStore";
import { cinemaInputs } from "../reelCut/store";

export async function checkClaims() {
  const slug = "proof-claims";
  const pkg = packageDir(slug);
  const fixture = path.join(REPO_ROOT, "backend/testSupport/fixtures/cinema/cartridge-swap");
  const manifest = loadCinemaManifest(path.join(fixture, "manifest.json"));
  const long = cinemaInputs(slug, "long");
  fs.mkdirSync(path.dirname(long.manifestPath), { recursive: true });
  fs.copyFileSync(path.join(fixture, "words.json"), long.wordsPath);
  fs.writeFileSync(long.narrationWavPath, encodeWav(new Float32Array(12 * 48000), 48000));
  fs.writeFileSync(long.manifestPath, JSON.stringify({ ...manifest, width: 640, height: 360 }));
  const reel = path.join(pkg, "reel/cinema/manifest.json");
  fs.mkdirSync(path.dirname(reel), { recursive: true });
  const claim = manifest.claims[0];
  const plan = (change: Partial<typeof claim>) => {
    fs.writeFileSync(reel, JSON.stringify({ ...manifest, claims: [{ ...claim, ...change }] }));
    return planCinema(slug, "reel", true);
  };
  const valid = await plan({});
  assert("independent" in valid && valid.independent);
  const fields = ["id", "text", "value", "unit"] as const;
  for (const key of fields) {
    await assert.rejects(plan({ [key]: "changed" }), { message: "Unverified reel claim: " + (key === "id" ? "changed" : claim.id) });
  }
  return ["cinema.claims", ...fields.map(key => "cinema.claims[]." + key)];
}
