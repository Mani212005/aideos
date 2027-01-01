/**
 * File Description: Compares what speech recognition heard with the narration script, line by line. Finds lines that are missing, cut off or said twice, and single words that were heard differently. Names, numbers and abbreviations are matched by how they sound when written in several ways; a line that is not English is named as not judged instead of passing silently. Pure: no I/O.
 * Inputs and outputs: written lines, a transcript and the pronunciation lexicon -> per line faults, differently heard words and the part of the transcript that belongs to the line.
 * Used by: backend/narrationPronunciation.ts, backend/ownVoice.ts, backend/audio/voiceBooth/falseStarts.ts.
 */
import type { PronunciationEntry } from "./narrationPronunciation";

export type LineFaultKind = "missing" | "cut off" | "partly missing" | "repeated";

/** What the transcript says about one written line. */
export interface LineHearing {
  /** Why the line is wrong, or null when all of it was heard once. */
  fault: { kind: LineFaultKind; words: string } | null;
  /** Written words that were heard as something else. They are reported and never block. */
  differences: Array<{ written: string; heard: string }>;
  /** Written words with nothing said in their place. */
  unheard: string[];
  /** Every listed name in the line with all that was heard in its place, however alike it is. */
  names: Array<{ written: string; heard: string; likeness: number }>;
  /** The part of the transcript that belongs to this line. */
  heard: string;
  /** The transcript words [from, to) from the first to the last one that was heard for a written word, counted as transcriptWords splits them; null when none was. */
  span: { from: number; to: number } | null;
  /** The transcript words [from, to) of everything said in the line's place, also what is not written; null when nothing was said. */
  reach: { from: number; to: number } | null;
}

/** A written or heard word, with every way it may be spelled when it sounds the same. */
interface Unit {
  text: string;
  forms: string[];
  line: number;
  /** The words [from, to) of the list this unit was made from. */
  from: number;
  to: number;
  /** True for a name of the pronunciation lexicon. */
  listed?: boolean;
}

/** One step of the best match between script and transcript: script units [a0, a1) were heard as transcript words [b0, b1). */
interface Step {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
  likeness: number;
}

/** Two spellings at least this alike count as the same word heard. */
export const SAME_WORD = 0.6;
/** Below this likeness a word heard in place of a written one is reported ("ship" for "chip", but not "models" for "model"). */
const DIFFERENT_WORD = 0.8;
/** The share of a line's words that must be heard, below which the whole line counts as missing. */
const MISSING_SHARE = 0.35;
/** This many written words in a row without any sound mean a part is missing inside a line. */
const MISSING_RUN = 3;
/** The most transcript words one written word may be split into ("G.P.U.s" is heard as four). */
const MAX_JOIN = 5;

const NUMBER_WORDS = new Set(("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen "
  + "twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion trillion").split(" "));
const SMALL_NUMBERS = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES: Record<string, number> = { thousand: 1e3, lakh: 1e5, million: 1e6, crore: 1e7, billion: 1e9, trillion: 1e12 };
/** Said for a sign that the script or the recogniser may write as a symbol, so neither side can be held to it. */
const SIGN_WORDS = new Set("percent dollar dollars cent cents degree degrees point plus minus equals times slash dash dot".split(" "));
const FILLERS = new Set(["um", "uh", "uhm", "erm", "hmm"]);
/** Romanized Hindi words that are not English words. Two of them make a line Hindi or mixed. */
const HINDI_WORDS = new Set(("hai hain nahi nahin kya kyun kyu aur mein hum aap yeh ye woh wo toh bhi kar karta karte karti karo karna raha rahe rahi tha thi "
  + "hota hoti hote hua hui gaya gayi kaise kaisa kaun kab kahan jab tab lekin magar agar sirf bahut accha acha theek abhi phir matlab isko usko iska uska iske uske "
  + "mera meri mere tumhara aapka apna apne namaste dekho dekhenge samajh saath liye wala wale wali ek teen chaar paanch").split(" "));

/** Lowercases, folds accents and possessives, and splits into words of letters and digits: the words a transcript is compared by. */
export function transcriptWords(text: string): string[] {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[‘’]/g, "'").replace(/'s\b/g, "").replace(/(\d)[,.](?=\d)/g, "$1").replace(/'/g, "")
    .replace(/([a-z])(?=\d)|(\d)(?=[a-z])/g, "$1$2 ").split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * Writes every number, in words or in digits, as its digits one by one, so "zero, zero" equals "0, 0" and "two thousand twelve" equals
 * "2012". Digits said one after another stay apart: "one zero" is 1 0, never a sum. Takes lowercase words without punctuation.
 */
export function asDigits(text: string): string {
  const out: string[] = [];
  const words = text.split(" ").filter(Boolean);
  let total = 0, current = 0, open = false;
  const close = () => {
    if (open) out.push(...String(total + current));
    [total, current, open] = [0, 0, false];
  };
  for (const [i, word] of words.entries()) {
    const small = SMALL_NUMBERS.indexOf(word), tens = TENS.indexOf(word);
    const value = small >= 0 ? small : tens >= 0 ? 20 + 10 * tens : null;
    if (value !== null) {
      // A unit completes "twenty" or "hundred"; a teen or a ten only completes "hundred". Anything else is a new number.
      const room = value > 9 ? current % 100 === 0 : current % 10 === 0 && current % 100 !== 10;
      if (!open || value === 0 || !room || (total + current) === 0) close();
      current += value;
      open = true;
    } else if (word === "hundred") {
      current = (current || 1) * 100;
      open = true;
    } else if (Object.hasOwn(SCALES, word)) {
      total += (current || 1) * SCALES[word];
      current = 0;
      open = true;
    } else if (word === "and" && open && (total + current) % 100 === 0 && NUMBER_WORDS.has(words[i + 1] ?? "")) {
      continue;
    } else if (word === "a" && (words[i + 1] === "hundred" || Object.hasOwn(SCALES, words[i + 1] ?? ""))) {
      continue;
    } else {
      close();
      out.push(/^\d+$/.test(word) ? [...word].join(" ") : word);
    }
  }
  close();
  return out.join(" ");
}

// Joins letters spelled out one by one ("H N S W") into the one word the recogniser writes.
function joinSpelled(list: string[]): string[] {
  const out: string[] = [];
  let spelling = false;
  for (const word of list) {
    const letter = /^[a-z]$/.test(word);
    if (letter && spelling) out[out.length - 1] += word;
    else out.push(word);
    spelling = letter;
  }
  return out;
}

/** Turns words into comparable units: any run of digits and number words is one number, and signs and fillers are left out. */
export function units(list: string[], line: number): Unit[] {
  const out: Unit[] = [];
  let inNumber = false;
  for (const [index, word] of list.entries()) {
    if (SIGN_WORDS.has(word) || FILLERS.has(word)) continue;
    const isNumber = /^\d+$/.test(word) || NUMBER_WORDS.has(word) || /^\d+(st|nd|rd|th|s)$/.test(word);
    if (inNumber && (isNumber || (word === "and" && NUMBER_WORDS.has(list[index + 1] ?? "")))) {
      out[out.length - 1].text += ` ${word}`;
      out[out.length - 1].to = index + 1;
      continue;
    }
    inNumber = isNumber;
    out.push({ text: word, forms: [isNumber ? "#" : word], line, from: index, to: index + 1 });
  }
  return out;
}

/** The units of one written line; a listed name is one unit that matches every spelling the recogniser may use for it. */
export function lineUnits(text: string, line: number, lexicon: readonly PronunciationEntry[]): Unit[] {
  const plain = transcriptWords(text);
  const names = lexicon.flatMap((entry) => [entry.written, ...(entry.aliases ?? [])].map((form) => ({ key: transcriptWords(form), entry })))
    .filter(({ key }) => key.length > 0).sort((a, b) => b.key.length - a.key.length);
  const out: Unit[] = [];
  let from = 0;
  const flush = (to: number) => out.push(...units(joinSpelled(plain.slice(from, to)), line));
  for (let i = 0; i < plain.length;) {
    const name = names.find(({ key }) => key.every((word, k) => plain[i + k] === word));
    if (!name) {
      i += 1;
      continue;
    }
    flush(i);
    const { entry, key } = name;
    const spellings = [entry.written, entry.spoken, ...entry.acceptedHeard, ...(entry.possessiveAcceptedHeard ?? [])];
    out.push({ text: entry.written, forms: [...new Set(spellings.map((form) => units(transcriptWords(form), line).map((u) => u.forms[0]).join("")))], line, from: i, to: i + key.length, listed: true });
    i += key.length;
    from = i;
  }
  flush(plain.length);
  return out;
}

/** How alike two spellings are, from 0 to 1, by the letters that must change. */
export function likeness(a: string, b: string): number {
  if (a === b) return 1;
  const longest = Math.max(a.length, b.length);
  if (Math.min(a.length, b.length) / longest < 0.4) return 0;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return 1 - row[b.length] / longest;
}

// The best match of the whole script with the whole transcript. A written word may be heard as several words, and two written words as one.
function align(script: Unit[], heard: Unit[]): Step[] {
  const n = script.length;
  const m = heard.length;
  const width = m + 1;
  const score = new Float64Array((n + 1) * width).fill(-Infinity);
  const from = new Uint8Array((n + 1) * width);
  score[0] = 0;
  const joined = heard.map((_, j) => Array.from({ length: MAX_JOIN }, (_unused, k) => heard.slice(j, j + k + 1).map((u) => u.forms[0]).join("")));
  const cache = new Map<string, number>();
  const alike = (forms: string[], word: string): number => {
    const key = `${forms.join("|")}>${word}`;
    let value = cache.get(key);
    if (value === undefined) cache.set(key, value = Math.max(...forms.map((form) => likeness(form, word))));
    return value;
  };
  const reach = (i: number, j: number, value: number, move: number) => {
    const at = i * width + j;
    if (value > score[at]) {
      score[at] = value;
      from[at] = move;
    }
  };
  for (let i = 0; i <= n; i += 1) {
    for (let j = 0; j <= m; j += 1) {
      const here = score[i * width + j];
      if (i < n) reach(i + 1, j, here - 0.5, 1);
      if (j < m) reach(i, j + 1, here - 0.5, 2);
      if (i === n || j === m) continue;
      for (let k = 1; k <= MAX_JOIN && j + k <= m; k += 1) {
        const value = alike(script[i].forms, joined[j][k - 1]);
        if (k === 1 || value >= 0.75) reach(i + 1, j + k, here + (value >= SAME_WORD ? 2 * value - 0.1 * (k - 1) : -0.7), 2 + k);
      }
      if (i + 1 < n) {
        const value = alike([script[i].forms[0] + script[i + 1].forms[0]], joined[j][0]);
        if (value >= 0.75) reach(i + 2, j + 1, here + 4 * value - 0.1, 9);
      }
    }
  }
  const steps: Step[] = [];
  for (let i = n, j = m; i > 0 || j > 0;) {
    const move = from[i * width + j];
    const a = move === 2 ? 0 : move === 9 ? 2 : 1;
    const b = move === 1 ? 0 : move === 2 || move === 9 ? 1 : move - 2;
    const value = a && b ? (a === 2 ? 1 : alike(script[i - 1].forms, joined[j - b][b - 1])) : 0;
    steps.unshift({ a0: i - a, a1: i, b0: j - b, b1: j, likeness: value });
    i -= a;
    j -= b;
  }
  return steps;
}

/** Why a line cannot be judged by English speech recognition, or null when it can. */
export function whyLineIsNotJudged(text: string, language?: string): string | null {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.some((letter) => !/\p{Script=Latin}/u.test(letter))) return "it is not written in Latin letters";
  if (language && language !== "en" && language !== "auto") return `it is narrated in "${language}"`;
  const hindi = transcriptWords(text).filter((word) => HINDI_WORDS.has(word)).length;
  return hindi >= 2 ? "it mixes in Hindi" : null;
}

/** Finds what the transcript says about every written line. */
export function hearLines(lines: readonly string[], transcript: string, lexicon: readonly PronunciationEntry[]): LineHearing[] {
  const script = lines.flatMap((text, line) => lineUnits(text, line, lexicon));
  const heard = units(transcriptWords(transcript), -1);
  const steps = align(script, heard);
  const say = (from: number, to: number) => heard.slice(from, to).map((unit) => unit.text).join(" ");
  return lines.map((_, line) => {
    const found = steps.findIndex((step) => step.a1 > step.a0 && script[step.a0].line === line);
    if (found < 0) return { fault: null, differences: [], unheard: [], names: [], heard: "", span: null, reach: null };
    // Words said before the first written one belong to the first line.
    const first = steps.slice(0, found).every((step) => step.a1 === step.a0) ? 0 : found;
    let last = found;
    for (let i = found; i < steps.length; i += 1) if (steps[i].a1 > steps[i].a0 && script[steps[i].a0].line === line) last = i;
    const own = steps.slice(first, last + 1);
    // Unwritten words right after the line belong to it: its last word may have been heard as several.
    let end = last;
    while (extra(steps[end + 1])) end += 1;
    const hearing: LineHearing = { fault: null, differences: [], unheard: [], names: [], heard: say(steps[first].b0, steps[end].b1), span: null, reach: null };
    if (steps[end].b1 > steps[first].b0) hearing.reach = { from: heard[steps[first].b0].from, to: heard[steps[end].b1 - 1].to };
    const written = own.filter((step) => step.a1 > step.a0);
    const text = (part: Step[]) => part.flatMap((step) => script.slice(step.a0, step.a1)).map((unit) => unit.text).join(" ");
    const silent = (step: Step) => step.b1 === step.b0;
    const spoken = written.filter((step) => !silent(step) && step.likeness >= SAME_WORD);
    if (spoken.length > 0) hearing.span = { from: heard[spoken[0].b0].from, to: heard[spoken[spoken.length - 1].b1 - 1].to };
    // A word may be heard as several ("OpenAI" as "open sky"), so the unwritten words beside it are part of what was heard for it.
    const inPlaceOf = (step: Step) => {
      let from = steps.indexOf(step), to = from;
      while (extra(steps[from - 1])) from -= 1;
      while (extra(steps[to + 1])) to += 1;
      return say(steps[from].b0, steps[to].b1);
    };
    for (const step of written) {
      if (silent(step)) hearing.unheard.push(text([step]));
      else if (step.likeness < DIFFERENT_WORD) hearing.differences.push({ written: text([step]), heard: inPlaceOf(step) });
      script.slice(step.a0, step.a1).filter((unit) => unit.listed)
        .forEach((unit) => hearing.names.push({ written: unit.text, heard: silent(step) ? "" : inPlaceOf(step), likeness: step.likeness }));
    }
    const share = written.filter((step) => step.likeness >= SAME_WORD).length / written.length;
    if (share < MISSING_SHARE) {
      hearing.fault = { kind: "missing", words: text(written) };
      return hearing;
    }
    let tail = written.length;
    while (tail > 0 && silent(written[tail - 1])) tail -= 1;
    if (tail < written.length) {
      hearing.fault = { kind: "cut off", words: text(written.slice(tail)) };
      return hearing;
    }
    for (let i = 0; i < written.length; i += 1) {
      let end = i;
      while (end < written.length && silent(written[end])) end += 1;
      if (end - i >= MISSING_RUN) {
        hearing.fault = { kind: "partly missing", words: text(written.slice(i, end)) };
        return hearing;
      }
      i = Math.max(i, end - 1);
    }
    hearing.fault = repeatNear(steps, first, end, heard, script.filter((unit) => unit.line === line), say);
    return hearing;
  });
}

/** The words a speaker really said for a written line: a word heard about as written keeps its writing, and what was left out, added or put another way follows the voice. One or two words heard as others are the recogniser's mistake and stay as written. */
export function saidInstead(written: string, heard: readonly string[]): string {
  const plain = (word: string) => transcriptWords(word).join("");
  const isNumber = (word: string) => /^\d+$/.test(plain(word)) || NUMBER_WORDS.has(plain(word));
  // The words of a side; a number said digit by digit ("one one four") is one.
  const tokens = (list: readonly string[]): string[] => list.reduce<string[]>((out, word, i) => {
    if (i > 0 && isNumber(word) && isNumber(list[i - 1])) out[out.length - 1] += ` ${word}`;
    else out.push(word);
    return out;
  }, []);
  const a = tokens(written.split(/\s+/).filter(Boolean)), b = tokens(heard.filter((word, i) => !FILLERS.has(plain(word)) && !(plain(word) === "not" && /n't$/i.test(heard[i - 1] ?? ""))));
  // A number said digit by digit is often heard with small words in it ("one of the four" for "one one four").
  for (const digits of a.filter((word) => word.includes(" ")).map((word) => word.split(" ").map(plain))) {
    const from = b.findIndex((word, i) => plain(word) === digits[0] && b.slice(i + 2, i + 2 + digits.length - 1).some((end) => plain(end) === digits[digits.length - 1]));
    if (from < 0) continue;
    const to = b.findIndex((word, i) => i > from + 1 && plain(word) === digits[digits.length - 1]);
    b.splice(from, to - from + 1, b.slice(from, to + 1).join(" "));
  }
  // How well two words match; nothing counts below the likeness of the same word.
  const alike = a.map((one) => b.map((other) => {
    const value = isNumber(one.split(" ")[0]) && isNumber(other.split(" ")[0]) ? 1 : likeness(plain(one), plain(other));
    return value >= SAME_WORD ? value : 0;
  }));
  const best = Array.from({ length: a.length + 1 }, () => new Float64Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], alike[i][j] ? alike[i][j] + best[i + 1][j + 1] : 0);
  // Whether the best match pairs these two words.
  const pairs = (i: number, j: number) => i < a.length && j < b.length && alike[i][j] > 0 && best[i][j] === alike[i][j] + best[i + 1][j + 1];
  const mark = /[.,;:!?]*$/;
  const out: string[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (pairs(i, j)) {
      // Beside a change the pause is the spoken one, not the written one.
      const changes = i + 1 < a.length || j + 1 < b.length ? !pairs(i + 1, j + 1) : false;
      const word = changes ? a[i].replace(mark, mark.exec(b[j])![0]) : a[i];
      // A sentence that goes on where a new one was written needs no capital.
      const goesOn = i > 0 && /[.!?]$/.test(a[i - 1]) && out.length > 0 && !/[.!?]$/.test(out[out.length - 1]);
      out.push(goesOn && b[j][0] === word[0].toLowerCase() ? b[j][0] + word.slice(1) : word);
      [i, j] = [i + 1, j + 1];
      continue;
    }
    const [fromI, fromJ] = [i, j];
    while (i < a.length && j < b.length && !pairs(i, j)) {
      if (best[i + 1][j] >= best[i][j + 1]) i += 1;
      else j += 1;
    }
    if (i === a.length || j === b.length) [i, j] = [a.length, b.length];
    const left = a.slice(fromI, i), instead = b.slice(fromJ, j);
    out.push(...(left.length > 0 && left.length < MISSING_RUN && instead.length > 0 && instead.length <= left.length + 1 ? left : instead));
  }
  const text = out.join(" ").replace(/[,;:\s]+$/, "").replace(/(?<=[.!?] )[a-z]/g, (letter) => letter.toUpperCase());
  if (!text) return "";
  const end = /[.!?]["')\]]*$/;
  return text[0].toUpperCase() + text.slice(1) + (end.test(text) ? "" : end.exec(written)?.[0] ?? "");
}

// True for a step that matches no written word: heard, but not in the script.
const extra = (step: Step | undefined) => step !== undefined && step.a1 === step.a0;

// Something said twice: three or more unwritten words that are the line's own words again, or a word or two repeated at once.
function repeatNear(steps: Step[], first: number, end: number, heard: Unit[], script: Unit[], say: (from: number, to: number) => string): LineHearing["fault"] {
  const added = steps.slice(first, end + 1).filter(extra).map((step) => step.b0);
  const own = added.filter((at) => script.some((unit) => unit.forms.some((form) => likeness(form, heard[at].forms[0]) >= DIFFERENT_WORD)));
  if (added.length >= MISSING_RUN && own.length / added.length >= 0.7) return { kind: "repeated", words: own.map((at) => heard[at].text).join(" ") };
  const same = (a: number, b: number) => b >= 0 && b < heard.length && heard[a].forms[0].length > 1 && likeness(heard[a].forms[0], heard[b].forms[0]) >= DIFFERENT_WORD;
  for (const [index, at] of added.entries()) {
    if (same(at, at - 1) || same(at, at + 1)) return { kind: "repeated", words: say(at, at + 1) };
    if (added[index + 1] === at + 1 && [-2, 2].some((gap) => same(at, at + gap) && same(at + 1, at + 1 + gap))) return { kind: "repeated", words: say(at, at + 2) };
  }
  return null;
}
