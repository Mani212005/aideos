/**
 * File Description: The one quality gate every export passes, long and short, canvas and cinema (owner rules of 2026-12-22, docs/EXPORT_GATE.md). Each check passes, fails with one plain sentence, or says it was not checked. A film is finished only when nothing failed and nothing was left unchecked.
 * Inputs and outputs: what is known about one export -> a GateReport and its plain text.
 * Used by: backend/exportGate/index.ts.
 */

import type { FilmDirection } from "../../src/dl/productionControls";
import type { DeliveryFormat } from "../../src/dl/delivery";
import { findClosingAsk, type SpokenSentence } from "./cta";
import { medianGap, visualMoments, type VisualEvent, type VisualMoment } from "./events";
import { GATE_RULES } from "./rules";
import { effectHeardAt, findImpact, stemSounds, voicedShare, type StemLevels } from "./sound";

/** A fact the gate needs, or the reason nobody could read it. */
export type Known<T> = { value: T } | { missing: string };

/** Everything the gate knows about one export. */
export interface GateFacts {
  subject: string;
  /** The film's title, which says what the video is about; empty when unknown. */
  title: string;
  format: DeliveryFormat;
  direction: FilmDirection;
  /** Where the story ends: the end card, or the end of a video that has none. */
  storySec: number;
  /** The spoken sentences in order, end card line included. */
  sentences: Known<SpokenSentence[]>;
  events: Known<VisualEvent[]>;
  /** When each caption phrase appears; empty when the video has no captions. */
  captionSec: Known<number[]>;
  sound: Known<StemLevels>;
  /** Number of sound effects the film names, when its data says; 0 means it has none. */
  declaredEffects: number | null;
  /** Moments the film declares quiet on purpose, each with its reason (`soundtrack.quiet`). */
  quiet?: ReadonlyArray<{ timeSec: number; why: string }>;
  /** What the delivery rules (music, end card, ground, signed evidence) say is missing. */
  delivery: Known<string[]>;
  /** Rules this film's settings switch off, each with the reason shown in the report. `tempo` covers the opening, the pace and a sound on every change. */
  switchedOff: { cta?: string; sfx?: string; tempo?: string };
}

export type GateCheckKey = "spoken-cta" | "opening" | "pace" | "sound-effects" | "delivery";

/** `not_checked` is never a pass. `switched_off` is a rule this film's settings do not ask for, shown but not held against the film. */
export type GateStatus = "pass" | "fail" | "not_checked" | "switched_off";

export interface GateCheck {
  key: GateCheckKey;
  name: string;
  status: GateStatus;
  /** One plain sentence each: what is wrong, where in the video, and what to change. */
  failures: string[];
  /** What could not be checked and why. */
  notChecked: string[];
  /** What was measured, for a check that passed. */
  detail: string;
}

export interface GateReport {
  schema: "aideos.export-gate/1";
  subject: string;
  format: DeliveryFormat;
  direction: FilmDirection;
  /** The only way a film is called finished. */
  finished: boolean;
  checks: GateCheck[];
  /** Present when the film data was checked but the video file could not be verified against its render record. */
  videoNotChecked?: string;
}

/** Thrown when an export is stopped because its film is not finished, in one format or more. */
export class ExportGateError extends Error {
  readonly reports: GateReport[];

  constructor(reports: GateReport[]) {
    super(reports.map(formatGateReport).join("\n\n"));
    this.name = "ExportGateError";
    this.reports = reports;
  }
}

// Writes a time the way a player shows it, with tenths.
export function clock(sec: number): string {
  const tenths = Math.round(sec * 10);
  return `${Math.floor(tenths / 600)}:${String(Math.floor((tenths % 600) / 10)).padStart(2, "0")}.${tenths % 10}`;
}

// Lists a few times and says how many more there are.
function clocks(times: number[], most = 6): string {
  const shown = times.slice(0, most).map(clock).join(", ");
  return times.length > most ? `${shown} and ${times.length - most} more` : shown;
}

// Settles a check: a failure wins, then anything unchecked, else it passes.
function settle(key: GateCheckKey, name: string, detail: string, failures: string[], notChecked: string[]): GateCheck {
  return { key, name, status: failures.length ? "fail" : notChecked.length ? "not_checked" : "pass", failures, notChecked, detail };
}

// Rule 1: the narration closes on a spoken ask that belongs to this video and is really in the audio.
function spokenCta(facts: GateFacts): GateCheck {
  const [key, name] = ["spoken-cta", "Spoken call to action"] as const;
  if (facts.switchedOff.cta) return { key, name, status: "switched_off", failures: [], notChecked: [], detail: facts.switchedOff.cta };
  if ("missing" in facts.sentences) return settle(key, name, "", [], [facts.sentences.missing]);
  const ask = findClosingAsk(facts.sentences.value, facts.title);
  // Names where a sentence is spoken, when its times are known.
  const at = (sentence: SpokenSentence) => sentence.startSec === undefined ? "at the end" : `at ${clock(sentence.startSec)}`;
  if (ask.state === "unreadable") return settle(key, name, "", [], [ask.why]);
  if (ask.state === "none") {
    return settle(key, name, "", [`The last spoken line, ${at(ask.last)} ("${ask.last.text}"), does not ask the viewer to do anything: record one closing sentence that asks for an action and names what this video is about.`], []);
  }
  if (ask.state === "generic") {
    return settle(key, name, "", [`The closing line ${at(ask.sentence)} ("${ask.sentence.text}") would fit the end of any video: rewrite it to name what this video is about, and record it.`], []);
  }
  const { text, startSec, endSec } = ask.sentence;
  const said = `"${text}" ${at(ask.sentence)}`;
  if (startSec === undefined || endSec === undefined) return settle(key, name, said, [], [`${said} is in the script, but there are no word times to find it in the audio`]);
  if ("missing" in facts.sound) return settle(key, name, said, [], [`${said} is in the narration's words, but the audio was not measured: ${facts.sound.missing}`]);
  const share = voicedShare(facts.sound.value, startSec, endSec);
  if (share < GATE_RULES.cta.minVoicedShare) {
    return settle(key, name, "", [`The closing line ${said} is in the word list, but the voice is silent there: record it and put it in the audio.`], []);
  }
  return settle(key, name, `${said}, voice heard for ${Math.round(share * 100)}% of the line`, [], []);
}

// Rule 2: the first 3 seconds hold at least two visual events and one impact that can be heard.
function opening(facts: GateFacts, moments: VisualMoment[] | null): GateCheck {
  const { windowSec, minEvents } = GATE_RULES.opening;
  const failures: string[] = [];
  const notChecked: string[] = [];
  const parts: string[] = [];
  if (!moments) notChecked.push(`visual events: ${missing(facts.events)}`);
  else {
    const inside = moments.filter((moment) => moment.timeSec <= windowSec);
    if (inside.length < minEvents) {
      const next = moments.find((moment) => moment.timeSec > windowSec);
      const have = inside.length === 0 ? "No cut, camera move or clear object change happens" : `Only one cut, camera move or clear object change happens (at ${clock(inside[0].timeSec)})`;
      failures.push(`${have} between 0:00.0 and ${clock(windowSec)}${next ? `, and the next one is at ${clock(next.timeSec)}` : ""}: add ${minEvents - inside.length === 1 ? "one more" : "two"} there.`);
    } else parts.push(`${inside.length} visual events (${clocks(inside.map((moment) => moment.timeSec))})`);
  }
  const noImpact = `No impact sound can be heard between 0:00.0 and ${clock(windowSec)}`;
  if (facts.switchedOff.sfx) parts.push(facts.switchedOff.sfx);
  else if (facts.declaredEffects === 0) failures.push(`${noImpact}, because the film has no sound effects: put a hit on the first visual event.`);
  else if ("missing" in facts.sound) notChecked.push(`impact sound: ${facts.sound.missing}`);
  else {
    const impact = findImpact(facts.sound.value, 0, windowSec);
    if (impact === null) failures.push(`${noImpact}: put a hit on the first visual event, about as loud as the voice.`);
    else parts.push(`impact at ${clock(impact)}`);
  }
  return settle("opening", "First 3 seconds", parts.join(", "), failures, notChecked);
}

// The usual time between changes in a short, held to the reference reels: captions and card swaps count, as they do there.
function usualPace(facts: GateFacts): { failures: string[]; notChecked: string[]; detail: string } {
  const limit = GATE_RULES.pace.maxMedianSec[facts.format];
  if (limit === null || "missing" in facts.events) return { failures: [], notChecked: [], detail: "" };
  const captions = "value" in facts.captionSec ? facts.captionSec.value : [];
  const median = medianGap([...facts.events.value.map((event) => event.timeSec), ...captions], facts.storySec);
  const detail = `, usually a change every ${median.toFixed(1)} s`;
  if (median <= limit) return { failures: [], notChecked: [], detail };
  if ("missing" in facts.captionSec) return { failures: [], notChecked: [`how often anything on screen changes: ${facts.captionSec.missing}`], detail: "" };
  return { failures: [`Something on screen usually changes only every ${median.toFixed(1)} s across the whole short, and the reference reels change every ${limit} s or faster: add overlays, card swaps or captions between the cuts.`], notChecked: [], detail };
}

// Rule 3: no stretch of the story runs longer than about 3 s (short) or 5 s (long) without a scene, camera or major visual event.
function pace(facts: GateFacts, moments: VisualMoment[] | null): GateCheck {
  const [key, name] = ["pace", "Pace"] as const;
  if (!moments) return settle(key, name, "", [], [missing(facts.events)]);
  const limit = GATE_RULES.pace.maxGapSec[facts.format];
  const times = [0, ...moments.map((moment) => moment.timeSec).filter((time) => time < facts.storySec), facts.storySec];
  const gaps = times.slice(1).map((to, index) => ({ from: times[index], to, sec: to - times[index] })).sort((a, b) => b.sec - a.sec);
  const long = gaps.filter((gap) => gap.sec > limit + GATE_RULES.pace.slackSec);
  const usual = usualPace(facts);
  if (long.length === 0) return settle(key, name, `longest gap ${gaps[0].sec.toFixed(1)} s at ${clock(gaps[0].from)} (limit about ${limit} s)${usual.detail}`, usual.failures, usual.notChecked);
  const others = long.slice(1).map((gap) => gap.from).sort((a, b) => a - b);
  const rest = others.length ? ` (${others.length} more stretch${others.length === 1 ? " is" : "es are"} too long, from ${clocks(others)})` : "";
  return settle(key, name, "", [`The picture goes ${long[0].sec.toFixed(1)} s without a cut, camera move or clear object change, from ${clock(long[0].from)} to ${clock(long[0].to)}, and the limit is about ${limit} s${rest}: add one inside ${others.length ? "each stretch" : "that stretch"}.`, ...usual.failures], usual.notChecked);
}

// Whether a film may leave this moment without a sound: the opening hook, a scene cut and the closing card always need one.
function mayBeQuiet(moment: VisualMoment): boolean {
  return moment.timeSec > GATE_RULES.opening.windowSec && !moment.kinds.includes("scene") && !moment.kinds.includes("end-card");
}

// Rule 4: every visual moment has a sound effect that can be heard next to the voice and music, or is quiet on purpose.
function soundEffects(facts: GateFacts, moments: VisualMoment[] | null): GateCheck {
  const [key, name] = ["sound-effects", "Sound effects"] as const;
  if (facts.switchedOff.sfx) return { key, name, status: "switched_off", failures: [], notChecked: [], detail: facts.switchedOff.sfx };
  if (facts.declaredEffects === 0) {
    const events = moments ? `, though ${moments.length} visual events need one (from ${clock(moments[0]?.timeSec ?? 0)})` : "";
    return settle(key, name, "", [`The film has no sound effects anywhere${events}: add one on every scene change, camera move and reveal.`], []);
  }
  if (!moments) return settle(key, name, "", [], [missing(facts.events)]);
  if ("missing" in facts.sound) return settle(key, name, "", [], [facts.sound.missing]);
  const sound = facts.sound.value;
  const unheard = moments.filter((moment) => !effectHeardAt(sound, moment.timeSec));
  const chosen = unheard.filter((moment) => mayBeQuiet(moment) && facts.quiet?.some((quiet) => Math.abs(quiet.timeSec - moment.timeSec) < GATE_RULES.momentSec / 2));
  const silent = unheard.filter((moment) => !chosen.includes(moment)).map((moment) => moment.timeSec);
  if (chosen.length > moments.length * GATE_RULES.sound.maxQuietShare) {
    return settle(key, name, "", [`${chosen.length} of ${moments.length} visual events are declared quiet, more than two in three: give the changes that matter a sound.`], []);
  }
  if (silent.length === 0) {
    return settle(key, name, chosen.length === 0 ? `all ${moments.length} visual events have an effect that can be heard`
      : `${moments.length - chosen.length} of ${moments.length} visual events have an effect that can be heard, and ${chosen.length} are quiet on purpose`, [], []);
  }
  return settle(key, name, "", [`${silent.length} of ${moments.length} visual events have no sound effect a viewer can hear, at ${clocks(silent)}: add an effect there or check its level. For a transition under speech, set soundtrack.mix.transitionDuckDb to 0 to remove extra ducking. Raising gain beyond the voice ceiling has no effect. A small change may be quiet on purpose: list it with its reason in the soundtrack's quiet list.`], []);
}

// The delivery rules every export already had: music, end card and ground on canvas, music and signed evidence on cinema.
function delivery(facts: GateFacts): GateCheck {
  const [key, name] = ["delivery", "Delivery rules"] as const;
  if ("missing" in facts.delivery) return settle(key, name, "", [], [facts.delivery.missing]);
  return settle(key, name, "nothing missing", facts.delivery.value, []);
}

// Reads the reason a fact is missing.
function missing(fact: Known<unknown>): string {
  return "missing" in fact ? fact.missing : "";
}

// Lists what a Cinema mix lacks, from its stems: Cinema has no film data to read its music from.
export function silentMusicGap(sound: StemLevels): string[] {
  return stemSounds(sound.musicDb) ? [] : ["No music can be heard anywhere in the video: add a score."];
}

/** The rules of a quick film: they hold only where the channel or the film asks for that tempo. */
const QUICK_CHECKS = [
  { key: "opening", name: "First 3 seconds", check: opening },
  { key: "pace", name: "Pace", check: pace },
  { key: "sound-effects", name: "Sound effects", check: soundEffects },
] as const;

// Holds one export to every rule its film asks for.
export function evaluateExportGate(facts: GateFacts): GateReport {
  const moments = "value" in facts.events ? visualMoments(facts.events.value) : null;
  const tempo = facts.switchedOff.tempo;
  const quick = tempo ? QUICK_CHECKS.map(({ key, name }): GateCheck => ({ key, name, status: "switched_off", failures: [], notChecked: [], detail: tempo }))
    : QUICK_CHECKS.map(({ check }) => check(facts, moments));
  const checks = [spokenCta(facts), ...quick, delivery(facts)];
  return {
    schema: "aideos.export-gate/1", subject: facts.subject, format: facts.format, direction: facts.direction,
    finished: checks.every((check) => check.status === "pass" || check.status === "switched_off"), checks,
  };
}

// Lists everything that keeps a film from being finished, one sentence each.
export function gateProblems(report: GateReport): string[] {
  const problems = report.checks.flatMap((check) => [
    ...check.failures.map((failure) => `${check.name}: ${failure}`), ...check.notChecked.map((why) => `${check.name}: not checked, because ${why}.`)]);
  return report.videoNotChecked ? [...problems, `Video file: ${report.videoNotChecked}`] : problems;
}

const STATUS_TEXT: Record<GateStatus, string> = { pass: "pass", fail: "FAIL", not_checked: "NOT CHECKED", switched_off: "switched off" };

// Writes a report as plain text, one sentence per problem.
export function formatGateReport(report: GateReport): string {
  const lines = [`${report.finished ? "FINISHED" : "NOT FINISHED"}: "${report.subject}" (${report.format}, ${report.direction})`];
  for (const check of report.checks) {
    lines.push(`  ${STATUS_TEXT[check.status]}: ${check.name}${check.detail && check.status !== "fail" ? ` - ${check.detail}` : ""}`);
    for (const failure of check.failures) lines.push(`    ${failure}`);
    for (const why of check.notChecked) lines.push(`    Not checked: ${why}.`);
  }
  if (report.videoNotChecked) {
    lines.push(`  ${STATUS_TEXT.not_checked}: Video file`);
    lines.push(`    Not checked: ${report.videoNotChecked}`);
  }
  return lines.join("\n");
}
