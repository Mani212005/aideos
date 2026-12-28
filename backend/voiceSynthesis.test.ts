/**
 * File Description: Regression tests for the voiceover provider chain. It pins the hosted failure:
 * on a 512 MB container the Kokoro model must never be loaded (it OOM-killed the server), the
 * chain must fall through to a configured cloud provider, and a total failure must say why.
 * Inputs and outputs: voiceover provider options and mock synthesis -> provider fallback test assertions.
 * Used by: npm test.
 */

import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  kokoroFits,
  kokoroWorkerSynthesizer,
  pcm16ToWav,
  requestedVoiceKey,
  STUDIO_KOKORO_SPEED,
  synthesizeVoiceover,
  VoiceSynthesisError,
  wavDataChunk,
} from "./voiceSynthesis";
import { KOKORO_MAX_CHARS, type KokoroWorker } from "./tts";
import { splitSentencesForTTS } from "./narrationFlow";
import type { SynthesisDeps, SynthesisRequest } from "./voiceSynthesis";

const MB = 1024 ** 2;

/** Builds a request with trivial chunking. */
function request(overrides: Partial<SynthesisRequest> = {}): SynthesisRequest {
  return { text: "Hello there.", voice: "kokoro-am_adam", chunk: (t) => [t], trimSilence: (s) => s, ...overrides };
}

/** Builds deps where every provider fails loudly unless a test replaces it. */
function deps(overrides: Partial<SynthesisDeps> = {}): SynthesisDeps {
  return {
    fetch: (async () => {
      throw new Error("network must not be used");
    }) as unknown as typeof fetch,
    kokoro: async () => {
      throw new Error("kokoro must not be used");
    },
    say: async () => null,
    memoryLimitBytes: () => 512 * MB,
    platform: "linux",
    ...overrides,
  };
}

test("kokoro is never loaded on a 512 MB container and Deepgram serves the request", async () => {
  let kokoroCalls = 0;
  const pcm = Buffer.alloc(200);
  const out = await synthesizeVoiceover(
    request({ deepgramKey: "k" }),
    deps({
      kokoro: async () => {
        kokoroCalls++;
        throw new Error("boom");
      },
      fetch: (async () => new Response(pcm)) as unknown as typeof fetch,
    }),
    {},
  );
  assert.equal(kokoroCalls, 0);
  assert.equal(out.provider, "deepgram");
  assert.equal(wavDataChunk(out.wav).length, 200);
});

test("kokoro runs when the host has the memory", async () => {
  const out = await synthesizeVoiceover(
    request(),
    deps({ memoryLimitBytes: () => 4096 * MB, kokoro: async () => ({ samples: new Float32Array(2400).fill(0.1), sampleRate: 24000 }) }),
    {},
  );
  assert.equal(out.provider, "kokoro");
});

test("no provider available reports every reason", async () => {
  await assert.rejects(
    () => synthesizeVoiceover(request(), deps(), {}),
    (err: unknown) => {
      assert.ok(err instanceof VoiceSynthesisError);
      assert.deepEqual(err.attempts.map((a) => a.provider), ["kokoro", "deepgram", "say"]);
      assert.match(err.message, /DEEPGRAM_API_KEY is not set/);
      assert.match(err.message, /host limit is 512 MB/);
      return true;
    },
  );
});

test("long text goes to Deepgram in chunks, and a rejecting Deepgram falls through to the Mac voice", async () => {
  const calls: string[] = [];
  let answer = () => new Response(Buffer.alloc(100));
  const run = () => synthesizeVoiceover(
    request({ deepgramKey: "d", chunk: () => ["a", "b"] }),
    deps({
      platform: "darwin",
      say: async () => pcm16ToWav(Buffer.alloc(200), 24000),
      fetch: (async (url: string) => { calls.push(url); return answer(); }) as unknown as typeof fetch,
    }),
    {},
  );
  const chunked = await run();
  assert.equal(chunked.provider, "deepgram");
  assert.equal(calls.length, 2);
  assert.equal(wavDataChunk(chunked.wav).length, 200);
  answer = () => new Response("bad key", { status: 401 });
  const out = await run();
  assert.equal(out.provider, "say");
  assert.equal(calls.length, 3);
  assert.equal(wavDataChunk(out.wav).length, 200);
});

test("kokoroFits honours the override and the memory limit", () => {
  assert.equal(kokoroFits(512 * MB, {}), false);
  assert.equal(kokoroFits(8192 * MB, {}), true);
  assert.equal(kokoroFits(512 * MB, { AIDEOS_KOKORO: "1" }), true);
  assert.equal(kokoroFits(8192 * MB, { AIDEOS_KOKORO: "0" }), false);
});

// A fetch that never answers until its signal aborts. A real hung socket keeps the event loop alive; this mock has none, so the loop is held open until the abort fires.
function stalledFetch(t: TestContext): typeof fetch {
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  return ((_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted")));
    })) as typeof fetch;
}

test("a stalled Deepgram request is cut off by the time budget and the chain falls through to the Mac voice", async (t) => {
  const fetchImpl = stalledFetch(t);

  const out = await synthesizeVoiceover(
    request({ voice: "aura-helios-en", deepgramKey: "dg", timeoutMs: 50 }),
    deps({ fetch: fetchImpl, platform: "darwin", say: async () => pcm16ToWav(Buffer.alloc(200), 24000) }),
    {},
  );

  assert.equal(out.provider, "say");
  assert.equal(wavDataChunk(out.wav).length, 200);
});

test("when the network provider stalls the error says it timed out", async (t) => {
  const hanging = stalledFetch(t);

  await assert.rejects(
    () => synthesizeVoiceover(request({ voice: "aura-helios-en", deepgramKey: "dg", timeoutMs: 50 }), deps({ fetch: hanging }), {}),
    (err: unknown) => {
      assert.ok(err instanceof VoiceSynthesisError);
      const reasons = Object.fromEntries(err.attempts.map((a) => [a.provider, a.reason]));
      assert.match(reasons.deepgram, /timed out/);
      return true;
    },
  );
});

test("studio Kokoro is asked for requests within its limit at the explicit studio speed, and the result names those settings", async () => {
  const limits: number[] = [];
  const speeds: number[] = [];
  const out = await synthesizeVoiceover(
    request({ chunk: (t, max) => (limits.push(max), [t]) }),
    deps({
      memoryLimitBytes: () => 4096 * MB,
      kokoro: async (_text, _voice, speed) => {
        speeds.push(speed);
        return { samples: new Float32Array(2400).fill(0.1), sampleRate: 24000 };
      },
    }),
    {},
  );
  assert.deepEqual(limits, [KOKORO_MAX_CHARS]);
  assert.deepEqual(speeds, [STUDIO_KOKORO_SPEED]);
  assert.equal(STUDIO_KOKORO_SPEED, 1);
  assert.equal(out.voiceKey, requestedVoiceKey("kokoro-am_adam"));
  assert.equal(out.voiceKey, "kokoro-am_adam|speed=1|chars=300");
});

test("a Kokoro line that Deepgram spoke names Deepgram's voice, not the requested one", async () => {
  const out = await synthesizeVoiceover(
    request({ deepgramKey: "k" }),
    deps({ fetch: (async () => new Response(Buffer.alloc(200))) as unknown as typeof fetch }),
    {},
  );
  assert.equal(out.provider, "deepgram");
  assert.equal(out.voiceKey, "aura-helios-en");
  assert.notEqual(out.voiceKey, requestedVoiceKey("kokoro-am_adam"));
});

test("the studio Kokoro worker is shared, started again after it dies, and refuses a voice it does not have", async () => {
  let starts = 0;
  let dead = false;
  const start = async (): Promise<KokoroWorker> => {
    starts++;
    return {
      voices: ["am_adam"],
      get dead() {
        return dead;
      },
      synthesize: async () => new Float32Array(10),
      close: async () => undefined,
    };
  };
  const kokoro = kokoroWorkerSynthesizer(start);
  await kokoro("One.", "am_adam", 1);
  await kokoro("Two.", "am_adam", 1);
  assert.equal(starts, 1, "one worker serves every request");
  dead = true;
  await kokoro("Three.", "am_adam", 1);
  assert.equal(starts, 2, "a dead worker is replaced");
  dead = false;
  await assert.rejects(() => kokoro("Four.", "af_nobody", 1), /Kokoro has no voice "af_nobody"/);
});

test("a Studio sentence far above Kokoro's 300 characters is neither refused nor cut: Kokoro is given pieces within its limit and every word reaches it", async () => {
  const clauses = Array.from({ length: 12 }, (_, i) => `clause number ${i + 1} of one very long sentence that the owner wrote`);
  const withCommas = `${clauses.join(", ")}.`;
  const noPunctuation = `${clauses.join(" ")}.`;
  for (const text of [withCommas, noPunctuation]) {
    assert.ok(text.length > 600, "the sentence is far above the limit");
    const seen: string[] = [];
    // The Studio's own first split is at 1800 characters, so the whole sentence arrives at the Kokoro provider in one piece.
    const out = await synthesizeVoiceover(
      request({ text, chunk: splitSentencesForTTS }),
      deps({ memoryLimitBytes: () => 4096 * MB, kokoro: async (piece) => { seen.push(piece); return { samples: new Float32Array(2400).fill(0.1), sampleRate: 24000 }; } }),
      {},
    );
    assert.equal(out.provider, "kokoro");
    assert.ok(seen.length >= 3, `the sentence went to Kokoro in ${seen.length} pieces`);
    assert.ok(seen.every((piece) => piece.length <= KOKORO_MAX_CHARS), `no piece above ${KOKORO_MAX_CHARS} characters: ${seen.map((piece) => piece.length).join(", ")}`);
    assert.equal(seen.join(" ").replace(/\s+/g, " "), text.replace(/\s+/g, " "), "every word is spoken: nothing is cut");
  }
});
