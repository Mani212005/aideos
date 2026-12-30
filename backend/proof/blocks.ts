/**
 * File Description: Exercise one printed field at a time on the opening card of a stored film or design.
 * Inputs and outputs: Card recipes -> paired labels checked in the opening overlay and its decoded frame.
 * Used by: backend/proof/pictures.ts.
 */
import type { Block, Film } from "../../src/dl/schema";
import type { RenderIr } from "../renderIr/schema";

const labels: [string, (word: string) => Block][] = [
  ["text", text => ({ c: "Kicker", text })],
  ["text", text => ({ c: "IconLabel", text })],
  ["text", text => ({ c: "Body", text })],
  ["text", text => ({ c: "Math", text })],
  ["text", text => ({ c: "TextReveal", text, size: "headline" })],
  ["label", label => ({ c: "ProgressBar", value: 0.5, label })],
  ["code", code => ({ c: "CodeBlock", code })],
  ["caption", caption => ({ c: "CodeBlock", code: "x = 3", caption })],
  ["language", language => ({ c: "CodeBlock", code: "x = 3", language })],
  ["title", title => ({ c: "Card", title, state: "active" })],
  ["body", body => ({ c: "Card", title: "Cloud", body, state: "active" })],
  ["tag", tag => ({ c: "Card", title: "Cloud", tag, state: "active" })],
];

function hasLabel(nodes: RenderIr["overlay"], word: string): boolean {
  return nodes.some(node => node.kind === "text" ? node.id.startsWith("card-0-b0-") && node.text === word :
    node.kind === "group" && hasLabel(node.children, word));
}

export const printed = [false, true].flatMap(design => labels.map(([field, make]) => {
  const root = design ? "design.shots{}" : "film.shots[]";
  const key = root + '.blocks[][c="' + make("SUN").c + '"].' + field;
  return {
    key, slug: "code-cards", design, frame: () => 55,
    change(film: Film, on: boolean) {
      const shot = film.shots[0];
      shot.stage = "frame";
      shot.blocks = [make(on ? "SUN" : "MOON")];
    },
    present(ir: RenderIr) {
      const sun = hasLabel(ir.overlay, "SUN");
      if (sun === hasLabel(ir.overlay, "MOON")) throw new Error(key + ": expected exactly one label");
      return sun;
    },
  };
}));
