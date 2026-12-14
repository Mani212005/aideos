/**
 * File Description: The prompt rules of the illustrated stage's pictures. Every prompt is the film's one style paragraph, then the object's own prompt, then the fixed rules for its role: an object gets no text of any kind, abstract objects only, no people, no logos, no named brands or artists and a plain or transparent background; the plate (the film's ground) gets the same no-text, no-people and no-logo rules plus a ground rule that asks for fine physical material texture at low contrast with no marks that read as text, so a plate is never asked to be plain. `promptProblems` flags an object prompt or style paragraph that asks for what the rules forbid (people, faces, logos, brands, named artists or styles, text, a picture per scene), so the design check can refuse it before any request is made. These are word checks: the owner still looks at every new object once.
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

/** The fixed rules appended to an object's prompt. */
export const PICTURE_RULES = [
  NO_TEXT_RULE,
  "One abstract object only: no people, no faces, no hands, no animals, no characters.",
  NO_LOGO_RULE,
  "Keep the background plain so the object can stand on its own, or transparent when asked.",
].join(" ");

/** The fixed rules appended to the plate's prompt: the film's ground is a textured surface, never a plain slate. */
export const PLATE_RULES = [
  NO_TEXT_RULE,
  "One empty surface only: no objects, no people, no faces, no hands, no animals, no characters.",
  NO_LOGO_RULE,
  "This is the film's ground: show fine physical material texture (grain, fibre, weave or stone) across the whole surface at low contrast, with no marks, cracks or lines that could read as letters or numbers.",
].join(" ");

/** The prompt a generator is given: the style paragraph, the picture's own prompt, then the fixed rules of its role. */
export function composePicturePrompt(style: string, objectPrompt: string, role: PictureRole): string {
  return `${style.trim()}\n\n${objectPrompt.trim()}\n\n${role === "plate" ? PLATE_RULES : PICTURE_RULES}`;
}

/** The word rules a prompt can be checked against: each names one family of `FORBIDDEN`. */
export type PromptRuleKey = "people" | "logos" | "named" | "text" | "scene";

/** Word patterns a picture prompt may not use, each with the rule it breaks. */
const FORBIDDEN: Array<{ key: PromptRuleKey; pattern: RegExp; rule: string }> = [
  { key: "people", pattern: /\b(people|person|persons|man|men|woman|women|boy|girl|child|children|kid|kids|human|humans|crowd|portrait|selfie|face|faces|hands?|fingers?|body|bodies|character|characters|mascot|celebrit(y|ies))\b/i, rule: "no people, faces, hands or characters" },
  { key: "logos", pattern: /\b(logo|logos|logotype|brand|brands|branded|trademark|trademarks|wordmark|emblem of)\b/i, rule: "no logos or brand marks" },
  { key: "named", pattern: /\b(in the style of|style of|styled after|inspired by|as painted by|by the artist|artstation|greg rutkowski|pixar|disney|ghibli|marvel|google|microsoft|samsung|iphone|signal app|whatsapp|openai|tesla|nike|coca[- ]?cola)\b/i, rule: "no named brands, products, studios or artists" },
  { key: "text", pattern: /\b(text|caption|captions|label|labels|lettering|letters|words?|typography|headline|title|sign|signs|signage|numbers?|digits?|written|writing|says|spelled|font)\b/i, rule: "no text inside a picture (SVG keeps every word and number)" },
  { key: "scene", pattern: /\b(scene \d+|beat \d+|every (scene|beat|shot)|storyboard|comic panel|slide)\b/i, rule: "no picture per scene: one plate and a few objects stay on the one stage" },
];

/** The words a prompt may use to forbid things ("no text", "without logos") are not rule breaks themselves. */
const NEGATION = /\b(no|without|never|free of|not|avoid|avoiding|zero)\s+(?:\w+\s+){0,3}$/i;

/**
 * Lists each rule a style paragraph or object prompt breaks, quoting the words that break it. `only` limits the check to some
 * rule families: a shot prompt of a shot film may name people, so it checks `logos`, `named` and `text` only.
 */
export function promptProblems(text: string, only?: readonly PromptRuleKey[]): string[] {
  const problems: string[] = [];
  for (const { key, pattern, rule } of FORBIDDEN) {
    if (only && !only.includes(key)) continue;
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
