/**
 * File Description: Reconcile successful observations with the public inputs and the engine schema.
 * Inputs and outputs: Stored fixture emissions, decoded samples and demonstrated input keys -> named missing proofs.
 * Used by: backend/proof/pictures.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chaptersWithoutScenes } from "../../src/dl/whyNotShown";
import { retimeAudioSync } from "../audioRetime";
import { emitFilmIr } from "../nativeRenderer";
import { REPO_ROOT } from "../paths";
import { encodeWav } from "../pcm";
import { packageDir, readFilm, readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { nativeSupport } from "../renderIr/emitSupport";
import { RENDER_IR_SCHEMAS, type RenderIr } from "../renderIr/schema";
import { inventory, obligations } from "./inventory";
import { checkOldRefusals } from "./refusals";
import { checkLegacy } from "./legacy";

export const packages = path.join(REPO_ROOT, "backend/testSupport/fixtures/packages");

function missingFamilies(keys: Set<string>) {
  const counts = new Map<string, number>();
  for (const key of keys) {
    const family = key.split(".").slice(0, 2).join(".").replace(/(\[\])?=".*"$/, "");
    counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  return [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([name, count]) => `${name} ${count}`).join(", ");
}

export function coverage() {
  const { inputs, engine, retired } = inventory();
  const emptyOnly: string[] = [];
  const live = new Set(engine);
  let compatible = 0;
  let proved = 0;
  const pending = new Set(inputs);
  const scheduled = new Set<string>();
  assert.equal(inputs.length, pending.size, "duplicate input paths");
  function emitted(ir: RenderIr) {
    const schema = RENDER_IR_SCHEMAS.find(s => s.shape.schema.value === ir.schema);
    assert(schema, ir.schema);
    for (const key of obligations("ir", schema, ir)) engine.delete(key);
  }
  return {
    emitted,
    scheduled(key: string) {
      assert(pending.has(key) && !scheduled.has(key), `Duplicate or stale drawing: ${key}`);
      scheduled.add(key);
    },
    retiredArray(key: string, snapshot: string) {
      assert(pending.delete(key) && pending.delete(snapshot), key);
      emptyOnly.push(key);
    },
    proved(key: string) {
      assert(pending.delete(key), `Duplicate or stale proof: ${key}`);
      proved++;
    },
    checkCompatibility(root: string) {
      for (const key of checkLegacy(root)) {
        assert(retired.delete(key), "Duplicate or stale historical variant: " + key);
        compatible++;
      }
    },
    checkFixtures(root: string) {
      const refused = checkOldRefusals(root, live);
      assert.equal(new Set(refused).size, 5, "Exactly five frozen /14 refusals");
      for (const key of refused) assert(retired.delete(key), key);
      console.log("Refused by design, old format", refused.length, refused.join(", "));
      for (const entry of fs.readdirSync(packages, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const slug = entry.name;
        const dir = path.join(root, slug);
        fs.cpSync(path.join(packages, slug), dir, { recursive: true });
        let film = readFilm(slug);
        assert(film, slug);
        // The fixture films record narration timing but omit the generated WAV.
        if (film.voiceover) {
          const source = /^videos\/([a-z0-9-]+)\/voiceover\.wav$/.exec(film.voiceover.src);
          assert(source, film.voiceover.src);
          const folder = packageDir(source[1]);
          assert.equal(path.dirname(folder), root);
          fs.mkdirSync(folder, { recursive: true });
          const wav = path.join(folder, "voiceover.wav");
          if (!fs.existsSync(wav)) fs.writeFileSync(wav, encodeWav(new Float32Array(48000), 48000));
        }
        if (film.soundtrack && film.voiceover) {
          // Use explicit local test audio. Library recordings are not packaged with this fixture.
          for (const source of [...film.soundtrack.sections, ...film.soundtrack.sfx]) {
            source.src = film.voiceover.src;
            delete source.sha256;
          }
          writeFilm(slug, film, { owner: true, baseRev: readStoredFilm(slug)!.rev });
          film = readFilm(slug)!;
        }
        if (slug === "imported-footage") {
          const linked = film.audioClips?.find(clip => clip.retimedSrc);
          assert(linked?.retimedSrc && linked.speed);
          retimeAudioSync(linked.src, linked.speed, { outPath: path.join(dir, "footage", path.basename(linked.retimedSrc)) });
        }
        for (const format of ["long", "reel"] as const) {
          // A saved work in progress with a chapter awaiting its first scene must name that chapter.
          if (slug === "sample-explainer") {
            const reason = chaptersWithoutScenes(film);
            assert(reason && reason.includes("The Convolution Ceiling"), slug);
            assert.deepEqual(nativeSupport(film, format), [reason]);
            assert.throws(() => emitFilmIr(film, format), e => e instanceof Error && e.message.includes(reason));
          } else emitted(emitFilmIr(film, format).ir);
        }
      }
    },
    finish(failures: Error[]) {
      assert.equal(proved + pending.size + 2 * emptyOnly.length, inputs.length);
      console.log("Proven input paths", proved, "of", inputs.length);
      console.log("Emitted engine paths", live.size - engine.size, "of", live.size);
      console.log("Retired variants with matching pixels", compatible);
      console.log("Retired, refused on purpose", emptyOnly.length, emptyOnly.join(", "));
      const waiting = new Set([...pending].filter(key => scheduled.has(key)));
      const missingInput = new Set([...pending].filter(key => !scheduled.has(key)));
      console.log("Awaiting drawing", waiting.size, missingFamilies(waiting));
      console.log("Missing by family", missingInput.size, missingFamilies(missingInput));
      console.log("Unemitted by family", missingFamilies(engine));
      const missing = [
        ...failures.map(error => error.message),
        ...[...waiting].map(k => `Awaiting drawing: ${k}`),
        ...[...missingInput].map(k => `Missing input proof: ${k}`),
        ...[...engine].map(k => `No film emitted: ${k}`),
        ...[...retired].map(k => `Missing compatibility read: ${k}`),
      ];
      if (missing.length) throw new Error(`${pending.size} inputs, ${engine.size} engine paths and ${retired.size} old variants unproved\n${missing.join("\n")}`);
    },
  };
}
