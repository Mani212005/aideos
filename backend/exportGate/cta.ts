/**
 * File Description: Finds the spoken call to action in a narration: a closing sentence that asks the viewer to act and is about this video (owner rule of 2026-12-22). English only; other scripts are reported as not readable, never as a pass.
 * Inputs and outputs: narration sentences and the film's title -> the closing ask, whether it is tied to the film, or why it cannot be judged.
 * Used by: backend/exportGate/gate.ts, backend/pipeline/run.ts.
 */

import { GATE_RULES } from "./rules";

/** One spoken sentence; times are absent for a script that has not been narrated yet. */
export interface SpokenSentence {
  text: string;
  startSec?: number;
  endSec?: number;
}

export type ClosingAsk =
  /** A sentence asks the viewer to act and names something this film is about. */
  | { state: "tied"; sentence: SpokenSentence; about: string[] }
  /** A sentence asks, but it would fit the end of any video. */
  | { state: "generic"; sentence: SpokenSentence }
  /** No closing sentence asks for anything. */
  | { state: "none"; last: SpokenSentence }
  /** The narration cannot be judged. */
  | { state: "unreadable"; why: string };

/** Phrases that ask the viewer to act wherever they stand in a sentence. */
const ASK_ANYWHERE = [
  /\bsubscribe\b/,
  /(?<!\b(?:that|which|they|who) )\bfollow (?:me|us|along|this|the channel|for|to|so|if|because|now|and)\b/,
  /\b(?:leave|drop|write|post) (?:me |us )?(?:a |your )?(?:comment|answer|reply)\b/,
  /\bin the comments\b/,
  /\bcomment (?:below|with|your|if|what|which|how)\b/,
  /\b(?:let me know|tell me|tell us)\b/,
  /\bcheck out\b/,
  /\bhit (?:the )?(?:like|follow|bell)\b/,
  /\b(?:save|share|bookmark) (?:this|it|the video)\b/,
  /\bwatch (?:the )?(?:next|full|long|part|it again|this again|that one)\b/,
  /\blink (?:is )?(?:below|in the)\b/,
];

/** Verbs that ask the viewer to act only when the sentence (or the clause after its "if ..." opening) begins with them. */
const ASK_VERBS = new Set("follow share save send try comment tell join download ask vote test grab visit star bookmark".split(" "));

/** Small words that may stand before an opening verb. */
const OPENERS = new Set("so now then and but please just also ok okay".split(" "));

/** Words that say nothing about which video this is. */
const GENERIC = new Set((
  "a about above after again all also am an and any are as at back be because been before being below but by came can come comes could day did do does down each even every few first for from get gets give go goes going gone good got had has have he her here him his how i if in into is it its just keep know last less let like made make makes many me mean means mine more most much must my need never new next no not now of off ok okay on once one only or other our out over own part please put really right said same say see she should show simple since so some something soon still such sure take than that the their them then there these they thing things think this those three through time to today together tomorrow too two under until up us use used very want was watch way we well went were what when where which while who why will with without work works would you your " +
  "ai bell channel clip comment comments content enjoyed episode follow followed follows friend friends full help helped helpful learn learned liked link likes notification part post posts reel save series share short stories story subscribe subscribed subscriber subscribers support thank thanks tip tips video videos weekly week"
).split(" "));

// Lowercases a token, strips its punctuation and folds simple English endings, so "clocks" and "clock" compare equal.
function stem(token: string): string {
  const word = token.toLowerCase().replace(/[‘’]/g, "'").replace(/'s$/, "").replace(/[^a-z0-9-]/g, "");
  return word.length > 4 ? word.replace(/(?:ing|ies|es|ed|s)$/, "") : word;
}

// Lists the words of a text that carry a subject: no filler words, no channel words, at least three characters.
function subjectWords(text: string): string[] {
  return text.split(/\s+/).flatMap((token) => {
    const plain = token.toLowerCase().replace(/[‘’]/g, "'").replace(/'s$/, "").replace(/[^a-z0-9-]/g, "");
    return plain.length >= 3 && !GENERIC.has(plain) && !/^\d+$/.test(plain) ? [stem(plain)] : [];
  });
}

// Whether one sentence asks the viewer to do something.
export function asksViewer(sentence: string): boolean {
  const text = sentence.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
  if (ASK_ANYWHERE.some((pattern) => pattern.test(text))) return true;
  // "If you train models, try this": the clause after a conditional opening can hold the verb too.
  const clauses = [text, ...(/^(?:if|when|before|next time|want|to)\b/.test(text) ? [text.slice(text.indexOf(",") + 1 || text.length)] : [])];
  return clauses.some((clause) => {
    const words = clause.split(/\s+/).map((word) => word.replace(/[^a-z']/g, "")).filter(Boolean);
    const first = words.find((word) => !OPENERS.has(word));
    return first !== undefined && ASK_VERBS.has(first);
  });
}

// Finds the closing call to action of a narration and says whether it belongs to this film.
export function findClosingAsk(sentences: SpokenSentence[], title = ""): ClosingAsk {
  const spoken = sentences.filter((sentence) => sentence.text.trim());
  if (spoken.length === 0) return { state: "unreadable", why: "the narration has no sentences" };
  const letters = spoken.map((sentence) => sentence.text).join(" ").match(/\p{L}/gu) ?? [];
  if (letters.filter((letter) => /[a-z]/i.test(letter)).length < letters.length * 0.8) {
    return { state: "unreadable", why: "the narration is not in English, and this check only reads English" };
  }
  const closing = spoken.slice(-GATE_RULES.cta.closingSentences);
  const asks = closing.filter((sentence) => asksViewer(sentence.text));
  if (asks.length === 0) return { state: "none", last: spoken[spoken.length - 1] };
  for (const ask of asks) {
    // The film's subject is its title plus what the rest of the narration says more than once.
    const counts = new Map<string, number>();
    for (const sentence of spoken) if (sentence !== ask) for (const word of subjectWords(sentence.text)) counts.set(word, (counts.get(word) ?? 0) + 1);
    const subject = new Set([...subjectWords(title), ...[...counts].filter(([, count]) => count > 1).map(([word]) => word)]);
    const about = [...new Set(subjectWords(ask.text))].filter((word) => subject.has(word));
    if (about.length > 0) return { state: "tied", sentence: ask, about };
  }
  return { state: "generic", sentence: asks[asks.length - 1] };
}
