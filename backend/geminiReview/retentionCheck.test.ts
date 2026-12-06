/**
 * File Description: Tests of the supplemental, report-only retention check (criterion 17), ordered by the captain for
 * this change. They pin three rules: (1) the pass rule computed by the tool (at least 4 of 5 points AND c_payoff AND
 * d_worth_it, checked over all 32 yes/no combinations), (2) a point with no timestamp counts as false, and a missing
 * check is skipped and never a pass, and (3) criteria[], the criteria mean, the draws and the verdict are exactly the
 * same whether the reviewer's reply carries a retentionCheck or not. The reviewer is injected through the runner, so no
 * model is called.
 * Inputs and outputs: scripted reviewer replies and generated retention answers -> scored RetentionCheck records and review reports.
 * Used by: npm test (found by glob), the CI unit job.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { formatReviewSummary, reviewVideo } from "./geminiReview";
import { RETENTION_CHECK_PROMPT, RETENTION_POINT_KEYS, RUBRIC_CRITERIA, SINGLE_REVIEW_JSON_SCHEMA, buildSingleVideoReviewPrompt } from "./rubric";
import { scoreRetentionCheck } from "./retentionCheck";
import type { AgyRunner } from "./types";
import { forAll, pick, randInt, seeded, type Rand } from "../testSupport/propertyTest";

type Key = (typeof RETENTION_POINT_KEYS)[number];

/** The reviewer's raw answer for one point. */
interface RawPoint {
  answer: unknown;
  timestamp?: unknown;
}

// Builds the raw retentionCheck a reviewer would return: every point answered as the set says, each with a valid timestamp.
function rawCheck(yes: ReadonlySet<Key>, withTimestamp: (key: Key) => boolean = () => true): Record<Key, RawPoint> {
  return Object.fromEntries(
    RETENTION_POINT_KEYS.map((key, i) => [key, { answer: yes.has(key), ...(withTimestamp(key) ? { timestamp: `0:${String(10 + i * 7).padStart(2, "0")}` } : {}) }]),
  ) as Record<Key, RawPoint>;
}

// Every subset of the five points, in a fixed order.
function allSubsets(): Set<Key>[] {
  return Array.from({ length: 32 }, (_, mask) => new Set(RETENTION_POINT_KEYS.filter((_key, i) => (mask >> i) & 1)));
}

// Draws a random subset of the five points.
function randomSubset(rand: Rand): Set<Key> {
  return new Set(RETENTION_POINT_KEYS.filter(() => rand() < 0.5));
}

test("retention pass rule: exactly the four combinations with c_payoff, d_worth_it and two of a, b, e pass (all 32 combinations)", () => {
  const passing = allSubsets()
    .filter((yes) => scoreRetentionCheck(rawCheck(yes)).passed)
    .map((yes) => RETENTION_POINT_KEYS.filter((key) => yes.has(key)).join("+"))
    .sort();
  assert.deepEqual(passing, [
    "a_open_loop+b_build+c_payoff+d_worth_it",
    "a_open_loop+b_build+c_payoff+d_worth_it+e_closed",
    "a_open_loop+c_payoff+d_worth_it+e_closed",
    "b_build+c_payoff+d_worth_it+e_closed",
  ]);
});

test("retention pass rule: four yes answers with the payoff or the worth-it point missing never pass", () => {
  for (const missing of ["c_payoff", "d_worth_it"] as const) {
    const yes = new Set(RETENTION_POINT_KEYS.filter((key) => key !== missing));
    const result = scoreRetentionCheck(rawCheck(yes));
    assert.equal(result.score, 4);
    assert.equal(result.passed, false, `${missing} no must fail the check even at 4 of 5`);
  }
  const all = scoreRetentionCheck(rawCheck(new Set(RETENTION_POINT_KEYS)));
  assert.equal(all.score, 5);
  assert.equal(all.passed, true);
});

test("retention pass rule: the model's own passed or score claims never decide, the tool does", () => {
  forAll("model claims are ignored", (rand) => ({ yes: randomSubset(rand), claimedPassed: rand() < 0.5, claimedScore: randInt(rand, 0, 9) }), ({ yes, claimedPassed, claimedScore }) => {
    const honest = scoreRetentionCheck(rawCheck(yes));
    const claimed = scoreRetentionCheck({ ...rawCheck(yes), passed: claimedPassed, score: claimedScore, verdict: "ACCEPT" });
    assert.deepEqual(claimed, honest);
    assert.equal(honest.passed, honest.score >= 4 && yes.has("c_payoff") && yes.has("d_worth_it"));
  });
});

test("retention: a point with no timestamp counts as false, whatever the answer", () => {
  forAll("no timestamp is false", (rand) => ({ yes: randomSubset(rand), bare: randomSubset(rand), junk: pick(rand, [undefined, "", "early", "the start", 12, null, ["0:05"]] as unknown[]) }), ({ yes, bare, junk }) => {
    const raw = Object.fromEntries(
      RETENTION_POINT_KEYS.map((key) => [key, bare.has(key) ? { answer: yes.has(key), timestamp: junk } : { answer: yes.has(key), timestamp: "0:14-0:20" }]),
    );
    const result = scoreRetentionCheck(raw);
    for (const key of RETENTION_POINT_KEYS) {
      if (bare.has(key)) {
        assert.equal(result.points[key].holds, false, `${key} has no valid timestamp, so it must not hold`);
        assert.equal(result.points[key].timestamp, null);
      } else {
        assert.equal(result.points[key].holds, yes.has(key));
      }
    }
    const holding = RETENTION_POINT_KEYS.filter((key) => !bare.has(key) && yes.has(key));
    assert.equal(result.score, holding.length);
    if (bare.has("c_payoff") || bare.has("d_worth_it")) assert.equal(result.passed, false);
  });
});

test("retention: five yes answers with no timestamp at all score 0 of 5 and do not pass", () => {
  const result = scoreRetentionCheck(rawCheck(new Set(RETENTION_POINT_KEYS), () => false));
  assert.equal(result.status, "scored");
  assert.equal(result.score, 0);
  assert.equal(result.passed, false);
  assert.match(result.note, /yes with no timestamp counts as false/);
  const bareBooleans = scoreRetentionCheck(Object.fromEntries(RETENTION_POINT_KEYS.map((key) => [key, true])));
  assert.equal(bareBooleans.score, 0, "a bare true carries no timestamp");
  assert.equal(bareBooleans.passed, false);
});

test("retention: only an explicit boolean true is a yes", () => {
  for (const answer of ["yes", "true", 1, "TRUE", {}, []]) {
    const raw = Object.fromEntries(RETENTION_POINT_KEYS.map((key) => [key, { answer, timestamp: "0:05" }]));
    const result = scoreRetentionCheck(raw);
    assert.equal(result.score, 0, `answer ${JSON.stringify(answer)} must not count as yes`);
    assert.equal(result.passed, false);
  }
});

test("retention: a missing or malformed check is skipped and never a pass", () => {
  for (const raw of [undefined, null, "passed", 7, true, [], {}, { passed: true, score: 5 }, { unrelated: { answer: true, timestamp: "0:01" } }]) {
    const result = scoreRetentionCheck(raw);
    assert.equal(result.status, "skipped", JSON.stringify(raw));
    assert.equal(result.passed, false);
    assert.equal(result.score, 0);
    assert.equal(result.reportOnly, true);
    assert.ok(RETENTION_POINT_KEYS.every((key) => result.points[key].holds === false));
  }
});

test("retention prompt: the exact block is in the review prompt and the 12-criterion text is intact", () => {
  const prompt = buildSingleVideoReviewPrompt("/tmp/render.mp4");
  assert.ok(prompt.includes(RETENTION_CHECK_PROMPT));
  assert.ok(prompt.startsWith("You are an expert video director and technical judge"));
  assert.ok(prompt.includes("Evaluate it decisively against the following 12 quality criteria:"));
  assert.ok(prompt.includes("does NOT change the 12 criteria scores or verdict"));
  assert.ok(prompt.includes("Pass rule (computed by tool, not model): score >= 4 of 5 AND c_payoff === true AND d_worth_it === true."));
  assert.ok(!RUBRIC_CRITERIA.some((c) => /retention/i.test(c.name)), "criterion 17 is not one of the scored criteria");
  assert.ok(!prompt.includes("\u2014") && !prompt.includes("\u2013"), "no long dashes in the prompt");
  assert.ok(!SINGLE_REVIEW_JSON_SCHEMA.required.includes("retentionCheck"), "the check is optional in the reply schema");
});

/** One scripted reviewer reply: every criterion scored `mean`, with an optional retentionCheck. */
interface Reply {
  mean: number;
  gateFails?: boolean;
  noTimestamps?: boolean;
  retention?: unknown;
}

// Builds the JSON a reviewer would return for a scripted reply (criteria as the verdict policy tests build them).
function replyJson(reply: Reply): string {
  let gateFailed = false;
  const criteria = RUBRIC_CRITERIA.map((def) => {
    const fails = Boolean(reply.gateFails) && def.isGate && !gateFailed;
    if (fails) gateFailed = true;
    return {
      name: def.name, title: def.title, isGate: def.isGate,
      score: reply.mean, passed: !fails,
      evidenceTimestamps: reply.noTimestamps ? [] : ["0:12"],
      reason: reply.noTimestamps ? "Looks fine." : `Seen at 0:12: ${def.title}`,
    };
  });
  const body: Record<string, unknown> = { overallScore: reply.mean, verdict: reply.mean >= 9 ? "ACCEPT" : "REVISE", summary: "s", criteria, feedback: [] };
  if (reply.retention !== undefined) body.retentionCheck = reply.retention;
  return JSON.stringify(body);
}

// Reviews a tiny stand-in video with a reviewer that answers the scripted reply every time and counts its calls.
async function review(reply: Reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-retention-check-"));
  const video = path.join(dir, "video.mp4");
  fs.writeFileSync(video, Buffer.alloc(256, 7));
  let calls = 0;
  const runner: AgyRunner = async () => {
    calls++;
    return replyJson(reply);
  };
  try {
    const report = await reviewVideo(video, { runner, skipFacts: true, maxValidationAttempts: 1 });
    return { report, calls };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// The verdict-relevant part of a report, with every retention field and every run-specific stamp removed.
function decisionOf(report: Awaited<ReturnType<typeof review>>["report"]) {
  return {
    verdict: report.verdict,
    overallScore: report.overallScore,
    criteriaMeanScore: report.criteriaMeanScore,
    drawNote: report.drawNote,
    summary: report.summary,
    criteria: report.criteria,
    feedback: report.feedback,
    draws: report.draws?.map(({ draw, overallScore, score, gatesPassed, timestampsValid, verdict, criteria }) => ({ draw, overallScore, score, gatesPassed, timestampsValid, verdict, criteria })),
  };
}

test("retention: criteria[], the criteria mean, the draws and the verdict are the same with the check present, failing or absent", async () => {
  const cases: Reply[] = [
    { mean: 9.6 },
    { mean: 8.0 },
    { mean: 9.2 },
    { mean: 9.7, gateFails: true },
    { mean: 9.7, noTimestamps: true },
  ];
  const allYes = rawCheck(new Set(RETENTION_POINT_KEYS));
  const allNo = rawCheck(new Set());
  for (const base of cases) {
    const absent = await review(base);
    const passing = await review({ ...base, retention: allYes });
    const failing = await review({ ...base, retention: allNo });
    const garbage = await review({ ...base, retention: "yes" });
    assert.deepEqual(decisionOf(passing.report), decisionOf(absent.report), `a passing check moved the review of ${JSON.stringify(base)}`);
    assert.deepEqual(decisionOf(failing.report), decisionOf(absent.report), `a failing check moved the review of ${JSON.stringify(base)}`);
    assert.deepEqual(decisionOf(garbage.report), decisionOf(absent.report));
    assert.equal(passing.calls, absent.calls, "the check never changes how many reviewer draws run");
    assert.equal(failing.calls, absent.calls);
    assert.equal(absent.report.criteria.length, 12);
    assert.ok(!absent.report.criteria.some((c) => /retention/i.test(c.name)));
    assert.equal(absent.report.retentionCheck?.status, "skipped", "an absent check is skipped, never a pass");
    assert.equal(absent.report.retentionCheck?.passed, false);
    assert.equal(passing.report.retentionCheck?.passed, true);
    assert.equal(failing.report.retentionCheck?.passed, false);
  }
});

test("retention: random means and random retention answers never move the verdict or the criteria", async () => {
  const rand = seeded(2026);
  for (let i = 0; i < 24; i++) {
    const mean = [5.5, 8.4, 8.5, 8.9, 9.0, 9.2, 9.5, 9.6, 10][randInt(rand, 0, 8)];
    const retention = rand() < 0.2 ? undefined : rawCheck(randomSubset(rand), () => rand() < 0.7);
    const withCheck = await review({ mean, retention });
    const without = await review({ mean });
    assert.deepEqual(decisionOf(withCheck.report), decisionOf(without.report), `mean ${mean} with ${JSON.stringify(retention)}`);
    assert.equal(withCheck.calls, without.calls);
  }
});

test("retention: the printed summary matches the old one until the check is shown, and the criteria section never lists it", async () => {
  const { report } = await review({ mean: 9.6, retention: rawCheck(new Set(RETENTION_POINT_KEYS)) });
  const { retentionCheck: _dropped, ...withoutCheck } = report;
  const plain = formatReviewSummary(withoutCheck);
  const shown = formatReviewSummary(report);
  assert.ok(!plain.includes("Retention Check"));
  assert.ok(shown.includes("Retention Check (criterion 17, report-only; changes no score or verdict): PASS (5/5 points hold)"));
  assert.ok(shown.startsWith(plain.split("\nActionable Feedback")[0]), "everything before the check section is unchanged");
  assert.equal(shown.split("Criteria Breakdown:")[1].split("Retention Check")[0].includes("retention"), false);
});

test("retention: a report written before the check existed still prints and keeps its verdict", () => {
  const legacy = {
    overallScore: 9.1, verdict: "ACCEPT" as const, summary: "ok", criteria: [], feedback: [], model: "m", evaluatedAt: "2026-01-01T00:00:00.000Z",
  };
  const text = formatReviewSummary(legacy);
  assert.ok(text.includes("Verdict: ACCEPT"));
  assert.ok(!text.includes("Retention Check"));
});
