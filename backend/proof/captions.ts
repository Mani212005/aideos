/**
 * File Description: Compare caption placement on each delivery format and exercise owner locks.
 * Inputs and outputs: Stored shot and film placements -> exact matching spans or a refused move.
 * Used by: backend/proof/pictures.ts.
 */
import assert from "node:assert/strict";
import { setCaptionPlacement } from "../../src/dl/captionPlacement";
import type { Film } from "../../src/dl/schema";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import type { RenderIr } from "../renderIr/schema";

const formats = ["long", "reel"] as const;
const scopes = ["film", "shot"] as const;
const base = { x: 0.44, y: 0.34, w: 0.62, locked: false };
const moves = { x: 0.53, y: 0.46, w: 0.72 };
const caption = "WEBVTT\n\n00:00:00.000 --> 00:00:02.900\nBlue sky over the bay\n";
const prefix = (scope: string) => scope === "film" ? "film.captionPlacement" : "film.shots[].captionPlacement";

export function checkLocks() {
  const slug = "code-cards";
  const keys: string[] = [];
  for (const format of formats) for (const kind of scopes) {
    const scope = { kind, shotId: readStoredFilm(slug)!.film.shots[0].id };
    for (const locked of [false, true]) {
      const { film, rev } = readStoredFilm(slug)!;
      const next = setCaptionPlacement(film, { format, scope, placement: { ...base, locked }, owner: true });
      writeFilm(slug, next, { owner: true, baseRev: rev });
      const saved = readStoredFilm(slug)!.film;
      const move = () => setCaptionPlacement(saved, { format, scope, owner: false, placement: { ...base, y: moves.y } });
      if (locked) assert.throws(move, /Caption placement is locked/);
      else {
        const moved = move();
        assert.equal((kind === "film" ? moved : moved.shots[0]).captionPlacement?.[format]?.y, moves.y);
      }
    }
    keys.push(prefix(kind) + "." + format + ".locked");
  }
  return keys;
}

const slug = "code-cards";
const frame = () => 25;
export const placements = formats.flatMap(format => scopes.flatMap(scope =>
  (Object.keys(moves) as (keyof typeof moves)[]).map(field => {
    const parent = prefix(scope) + "." + format;
    return {
      slug, frame, format, key: parent + "." + field,
      also: field === "x" ? [parent, ...(format === "long" ? [prefix(scope)] : [])] : [],
      change(film: Film, on: boolean) {
        film.captions = caption;
        film.subtitles = true;
        const placement = on ? { ...base, [field]: moves[field] } : base;
        (scope === "film" ? film : film.shots[0]).captionPlacement = { [format]: placement };
      },
      present(ir: RenderIr) {
        const node = ir.overlay.find(n => n.kind === "captions");
        assert(node?.kind === "captions", parent);
        const span = node.placement[format]?.spans[0];
        assert(span && (span[field] === base[field] || span[field] === moves[field]), parent + "." + field);
        return span[field] === moves[field];
      },
    };
  })));

export const sizes = (["small", "large"] as const).map(size => ({
  slug, frame, key: 'film.captionSize="' + size + '"',
  also: size === "small" ? ["film.captionSize", 'film.captionSize="usual"'] : [],
  change(film: Film, on: boolean) {
    film.captions = caption;
    film.subtitles = true;
    film.captionSize = on ? size : "usual";
  },
  present: (ir: RenderIr) => ir.overlay.some(n => n.kind === "captions" && n.fitWords),
}));
