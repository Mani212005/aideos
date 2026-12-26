/**
 * File Description: The prompt rules of generated pictures. Every prompt is the film's style paragraph, then the picture's own prompt, then a few fixed rules: only the words the picture lists (none by default), no logos, no named brands or artists, and never a fake realistic picture of a real person doing something they did not do. `promptProblems` flags words that ask for what the rules forbid, before any request is made. These are word checks: the owner still looks at every new picture once.
 * Pure (no Node imports), so the design spec schema can read the aspect list.
 * Inputs and outputs: a style paragraph, an object prompt and the picture's role (plate or object) -> the composed prompt text, or the list of rule breaks found.
 * Used by: backend/pictures/cache.ts, backend/pictures/cli.ts, backend/designSpec/spec.ts, backend/designCheck/pictures.ts, backend/designSpec/brief.ts, backend/promptPack/promptPack.ts.
 */

/** The aspect ratios a picture may be asked for. */
export const PICTURE_ASPECTS = ["1:1", "16:9", "9:16", "3:2", "2:3", "4:3", "3:4"] as const;
export type PictureAspect = (typeof PICTURE_ASPECTS)[number];

/** What a picture is to the film: the plate is its one ground (the scene background), an object stands on that ground. */
export type PictureRole = "plate" | "object";

/** The no-text and no-logo rules, shared by every picture. */
export const NO_TEXT_RULE = "Absolutely no text, letters, numbers, labels, signs, captions or watermarks anywhere in the image.";
export const NO_LOGO_RULE = "No logos, no brand marks, no real products or trademarks, no recognisable designs of real companies or artists.";

/** The owner's one limit on people in made pictures (2026-12-25). It is an instruction to the picture maker; no check reads prompts for it. */
export const REAL_PERSON_RULE = "Never a fake realistic picture of a real person doing something they did not do.";

/** The fixed rules appended to an object's prompt. */
const OBJECT_RULES = [NO_LOGO_RULE, REAL_PERSON_RULE, "Keep the background plain so the subject can stand on its own, or transparent when asked."];

/** The fixed rules appended to the plate's prompt: it fills the frame behind everything else. */
const PLATE_RULES = [NO_LOGO_RULE, REAL_PERSON_RULE, "This picture fills the whole frame behind everything else, to every edge."];

/** The prompt a generator is given: the style paragraph, the picture's own prompt, then the fixed rules. `words` are the only ones it may show. */
export function composePicturePrompt(style: string, objectPrompt: string, role: PictureRole, words: readonly string[] = []): string {
  const text = words.length ? `Show exactly these words, spelled exactly like this, and no others: ${words.map((word) => `"${word}"`).join(", ")}.` : NO_TEXT_RULE;
  return `${style.trim()}\n\n${objectPrompt.trim()}\n\n${[text, ...(role === "plate" ? PLATE_RULES : OBJECT_RULES)].join(" ")}`;
}

/** The word rules a prompt can be checked against: each names one family of `FORBIDDEN`. */
export type PromptRuleKey = "logos" | "named" | "text";

/** Word patterns a picture prompt may not use, each with the rule it breaks. */
const FORBIDDEN: Array<{ key: PromptRuleKey; pattern: RegExp; rule: string }> = [
  { key: "logos", pattern: /\b(logo|logos|logotype|brand|brands|branded|trademark|trademarks|wordmark|emblem of)\b/i, rule: "no logos or brand marks" },
  { key: "named", pattern: /\b(in the style of|style of|styled after|inspired by|as painted by|by the artist|artstation|greg rutkowski|pixar|disney|ghibli|marvel|google|microsoft|samsung|iphone|signal app|whatsapp|openai|tesla|nike|coca[- ]?cola)\b/i, rule: "no named brands, products, studios or artists" },
  { key: "text", pattern: /\b(text|caption|captions|label|labels|lettering|letters|words?|typography|headline|title|sign|signs|signage|numbers?|digits?|written|writing|says|spelled|font)\b/i, rule: "no text unless the picture lists it in `words`" },
];

/** The words a prompt may use to forbid things ("no text", "without logos") are not rule breaks themselves. */
const NEGATION = /\b(no|without|never|free of|not|avoid|avoiding|zero)\s+(?:\w+\s+){0,3}$/i;

/** Lists each rule a style paragraph or a prompt breaks, quoting the words that break it. A picture that lists its own `words` may talk about text. */
export function promptProblems(text: string, words: readonly string[] = []): string[] {
  const problems: string[] = [];
  for (const { key, pattern, rule } of FORBIDDEN) {
    if (key === "text" && words.length) continue;
    const global = new RegExp(pattern.source, "gi");
    for (const match of text.matchAll(global)) {
      const before = text.slice(Math.max(0, (match.index ?? 0) - 40), match.index ?? 0);
      if (NEGATION.test(before)) continue;
      problems.push(`asks for "${match[0]}" (${rule})`);
      break;
    }
  }
  return problems;
}
