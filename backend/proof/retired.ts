/**
 * File Description: Verify empty-only scene arrays in a live scene and its saved pre-cut copy.
 * Inputs and outputs: Five retired keys -> exact write refusals and paired empty/absent reads.
 * Used by: backend/proof/pictures.ts.
 */
import assert from "node:assert/strict";
import type { Film } from "../../src/dl/schema";
import { followCut } from "../../src/dl/scene/followCut";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";

const characters = "characters were removed from aideos; character cast and receive-v1 performances are no longer supported";
const groups = "SVG sub-group rotation (subGroups) is retired: rotate the element with a linear \"rotate\" clip in the asset's animation, its origin at the old pivot";
const messages = {
  cast: characters,
  performances: characters,
  "background.subGroups": groups,
  "props.0.subGroups": groups,
  actors: "2D actors are retired and not rendered",
};
const slug = "code-cards";
export const retirements = Object.entries(messages).map(([field, message]) => {
  const key = "film.scene." + field.replace(".0", "[]");
  const snapshot = key.replace("film.scene", "film.artworkBeforeCut.scene");
  return {
    slug, key, snapshot, frame: () => 40,
    change(film: Film, empty: boolean) {
      const after = structuredClone(film);
      after.shots[0].dur = 2;
      const cut = followCut(film, after);
      assert(cut.artworkBeforeCut?.scene);
      for (const prefix of ["scene", "artworkBeforeCut.scene"]) {
        const location = prefix + "." + field;
        const parts = location.split(".");
        const name = parts.pop()!;
        const parent = parts.reduce((object, part) => object[part] as Record<string, unknown>, cut as Record<string, unknown>);
        delete parent[name];
        const { rev } = readStoredFilm(slug)!;
        parent[name] = [{}];
        assert.throws(() => writeFilm(slug, cut, { owner: true, baseRev: rev }),
          { message: `Invalid film:\n  ${location}: ${message}` }, location);
        assert.equal(readStoredFilm(slug)!.rev, rev, location);
        if (empty) parent[name] = [];
        else delete parent[name];
      }
      Object.assign(film, cut);
    },
  };
});
assert.equal(retirements.length, 5);
