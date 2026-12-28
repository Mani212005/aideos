/**
 * File Description: Tests of the words a person reads when the Studio page asks the Studio server for something and it goes wrong: no connection, an answer that cannot be read, a refusal with and without a text, for every place that asks.
 * Inputs and outputs: a stand-in for fetch that throws, answers a page or answers JSON -> the sentence each place throws or returns.
 * Used by: npm test (node --test glob over backend/**).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { ask } from "../editor/src/state/ask";
import { buildScenes, speakScript, storeScript, takeRecording } from "../editor/src/state/narration";
import {
  cancelAgent, changeSoundtrack, cinemaLookTests, cinemaProject, cinemaShotRender, designOverview, postDesignAction, listAssets, previewTrack, reelOf, saveAssetConsent, setAssetPreviews, startFootage, tagAsset, uploadAsset, uploadMedia, youtubeStep,
} from "../editor/src/state/panelRequests";
import { getReadyToFollow } from "../editor/src/utils/followVoice";
import { startFilm } from "../editor/src/state/startFilm";
import { fetchFilm, persistFilm } from "../editor/src/state/filmRequests";
import type { Film } from "../src/dl/schema";
import type { VisionAnswers } from "../src/vision";

const NOT_RUNNING = "The Studio is not running.";
const noAnswer = (status: number) => `The Studio did not answer (${status}).`;

type Answer = { kind: "gone" } | { kind: "page"; status: number } | { kind: "json"; status: number; body: unknown };

/** Runs `body` with a fetch that gives the same answer to every request. */
async function withAnswer<T>(answer: Answer, body: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => {
    if (answer.kind === "gone") throw new TypeError("Failed to fetch");
    if (answer.kind === "page") return new Response("<html>Bad gateway</html>", { status: answer.status });
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    return await body();
  } finally {
    globalThis.fetch = real;
  }
}

/** The sentence a call throws under one answer. */
async function sentence(answer: Answer, call: () => Promise<unknown>): Promise<string> {
  return withAnswer(answer, async () => {
    try {
      await call();
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return "(it did not throw)";
  });
}

interface Place {
  name: string;
  call: () => Promise<unknown>;
  /** What the place says when the server refuses and says nothing. */
  own?: (status: number) => string;
  /** True when a good answer is all the place needs, so one that cannot be read is no problem. */
  needsNoBody?: boolean;
}

const film = { id: "demo", title: "Demo" } as unknown as Film;
const places: Place[] = [
  { name: "ask", call: () => ask("/api/x") },
  { name: "ask with its own sentence", call: () => ask("/api/x", "POST", {}, "Mine."), own: () => "Mine." },
  { name: "narration.storeScript", call: () => storeScript("demo", "Words."), own: () => "The script was not saved" },
  { name: "narration.buildScenes", call: () => buildScenes(film, "Words."), own: () => "Failed to parse scenes" },
  { name: "narration.takeRecording", call: () => takeRecording("demo", "t1"), own: () => "The recording could not be used." },
  { name: "startFilm", call: () => startFilm("A story.", {} as VisionAnswers, []), own: (s) => `Start failed (${s}).` },
  { name: "panel.listAssets", call: () => listAssets("demo"), own: () => "Your clips could not be listed." },
  { name: "panel.setAssetPreviews", call: () => setAssetPreviews(true), own: () => "The switch could not be saved." },
  { name: "panel.uploadAsset", call: () => uploadAsset("demo", new File(["x"], "a.mp4")), own: () => "a.mp4 could not be added." },
  { name: "panel.tagAsset", call: () => tagAsset("demo", "c1", false), own: () => "Tagging could not start." },
  { name: "panel.saveAssetConsent", call: () => saveAssetConsent("demo", "c1", "ok"), own: () => "The note could not be saved." },
  { name: "panel.reelOf (read)", call: () => reelOf("demo", false), own: (s) => `Reel request failed (${s}).` },
  { name: "panel.reelOf (build)", call: () => reelOf("demo", true), own: (s) => `Reel request failed (${s}).` },
  { name: "panel.changeSoundtrack", call: () => changeSoundtrack("demo", {}) },
  { name: "panel.previewTrack", call: () => previewTrack("song") },
  { name: "panel.startFootage", call: () => startFootage({}), },
  { name: "panel.uploadMedia", call: () => uploadMedia("a.png", "AAAA"), own: () => "Upload failed" },
  { name: "panel.cancelAgent", call: () => cancelAgent() },
  { name: "panel.designOverview", call: () => designOverview("demo", new AbortController().signal) },
  { name: "panel.postDesignAction", call: () => postDesignAction("demo", {}) },
  { name: "panel.cinemaProject", call: () => cinemaProject({}) },
  { name: "panel.cinemaShotRender", call: () => cinemaShotRender({}) },
  { name: "panel.cinemaLookTests", call: () => cinemaLookTests({}) },
  { name: "followVoice.getReadyToFollow", call: () => getReadyToFollow(), needsNoBody: true },
  { name: "panel.youtubeStep", call: () => youtubeStep("/api/youtube/demo"), own: (s) => `the Studio answered ${s}` },
];

for (const place of places) {
  const own = place.own ?? noAnswer;
  test(`${place.name}: no connection says the Studio is not running`, async () => {
    assert.equal(await sentence({ kind: "gone" }, place.call), NOT_RUNNING);
  });
  test(`${place.name}: a good answer that cannot be read says the Studio did not answer`, async () => {
    assert.equal(await sentence({ kind: "page", status: 200 }, place.call), place.needsNoBody ? "(it did not throw)" : noAnswer(200));
  });
  test(`${place.name}: a refusal that cannot be read says the place's own sentence`, async () => {
    assert.equal(await sentence({ kind: "page", status: 502 }, place.call), own(502));
  });
  test(`${place.name}: a refusal with a text says the text`, async () => {
    assert.equal(await sentence({ kind: "json", status: 400, body: { error: "Bad thing." } }, place.call), "Bad thing.");
  });
  test(`${place.name}: a refusal with an empty text counts as no text`, async () => {
    assert.equal(await sentence({ kind: "json", status: 500, body: { error: "" } }, place.call), own(500));
  });
}

test("reelOf cuts the stage the server puts before its text", async () => {
  assert.equal(await sentence({ kind: "json", status: 400, body: { error: "[design] Nothing to build." } }, () => reelOf("demo", true)), "Nothing to build.");
});

test("startFilm tries another name when the first is taken", async () => {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return calls === 1 ? new Response("{}", { status: 409 }) : new Response(JSON.stringify({ film }), { status: 200 });
  }) as typeof fetch;
  try {
    assert.deepEqual(await startFilm("A story.", {} as VisionAnswers, []), film);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = real;
  }
});

test("startFilm names a good answer without a film by its status", async () => {
  assert.equal(await sentence({ kind: "json", status: 200, body: {} }, () => startFilm("A story.", {} as VisionAnswers, [])), "Start failed (200).");
});

test("postDesignAction says its reason before its error text", async () => {
  assert.equal(await sentence({ kind: "json", status: 400, body: { reason: "Not ready.", error: "Bad." } }, () => postDesignAction("demo", {})), "Not ready.");
});

test("startFootage counts ok: false in a good answer as a refusal", async () => {
  assert.equal(await sentence({ kind: "json", status: 200, body: { ok: false } }, () => startFootage({})), noAnswer(200));
  assert.equal(await sentence({ kind: "json", status: 200, body: { ok: false, error: "No GPU." } }, () => startFootage({})), "No GPU.");
});

test("speakScript hands a refusal that cannot be read back as an answer, and says the other cases", async () => {
  assert.equal(await sentence({ kind: "gone" }, () => speakScript("demo", "Words.", "v")), NOT_RUNNING);
  assert.equal(await sentence({ kind: "page", status: 200 }, () => speakScript("demo", "Words.", "v")), noAnswer(200));
  const refused = await withAnswer({ kind: "page", status: 502 }, () => speakScript("demo", "Words.", "v"));
  assert.deepEqual({ ok: refused.ok, status: refused.status, data: refused.data }, { ok: false, status: 502, data: {} });
});

test("persistFilm says its sentence for each way a save can go wrong", async () => {
  const failed = async (answer: Answer) => {
    const result = await withAnswer(answer, () => persistFilm(film, null, false));
    return result.kind === "failed" ? result.error : `(${result.kind})`;
  };
  assert.equal(await failed({ kind: "gone" }), NOT_RUNNING);
  assert.equal(await failed({ kind: "page", status: 200 }), noAnswer(200));
  assert.equal(await failed({ kind: "page", status: 502 }), "Save failed (502)");
  assert.equal(await failed({ kind: "json", status: 500, body: { error: "" } }), "Save failed (500)");
  assert.equal(await failed({ kind: "json", status: 400, body: { error: "Bad.", issues: ["one", "two"] } }), "one\ntwo");
  assert.equal(await failed({ kind: "json", status: 400, body: { error: "Bad." } }), "Bad.");
});

test("fetchFilm keeps its 500 rule and says the other cases in the Studio's words", async () => {
  const read = (answer: Answer) => sentence(answer, () => fetchFilm("demo"));
  assert.equal(await read({ kind: "gone" }), NOT_RUNNING);
  assert.equal(await read({ kind: "page", status: 200 }), noAnswer(200));
  assert.equal(await read({ kind: "page", status: 502 }), "the server answered 502");
  assert.equal(await read({ kind: "json", status: 500, body: { error: "film.json is corrupt." } }), "film.json is corrupt.");
  assert.equal(await withAnswer({ kind: "page", status: 404 }, () => fetchFilm("demo")), null);
});
