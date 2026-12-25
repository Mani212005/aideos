/**
 * File Description: Tests for the standing brand and technical-name pronunciation lexicon, spoken-form
 * TTS conversion, line-cache invalidation on lexicon updates, and offline ASR pronunciation verification
 * (owner feedback 2026-11-28). Every test injects a deterministic transcriber or tests pure functions
 * and CLI argument guards; no real ASR model, voice audio or network is touched.
 * Inputs and outputs: scripts with brand/technical names, mock transcripts and bad CLI args -> pronunciation gate assertions.
 * Used by: bun run test / npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  transcribeWavOffline,
  checkNarrationPronunciation,
  countLexiconTermsInScript,
  DEFAULT_PRONUNCIATION_LEXICON,
  lexiconFingerprint,
  mergePronunciationLexicon,
  PRONUNCIATION_CHECK_ENV,
  PronunciationAsrUnavailableError,
  PronunciationCheckError,
  stripSpokenMarkup,
  toSpokenForm,
  verifyPronunciationTranscript,
  type PronunciationEntry,
} from "./narrationPronunciation";
import { lexiconVoiceKey, lineVoiceKey, produceAudioPipeline } from "./audio";
import { pacedVoiceKey, unpacedVoiceKey } from "./voiceLines";
import { PCM_SAMPLE_RATE, type TtsBackend } from "./tts";
import { spawnSyncBounded } from "./proc";

const TRANSCRIBE_SCRIPT = path.join(__dirname, "narrationTranscribe.py");

// Builds a steady non-silent synthetic speech buffer so produceAudioPipeline's flow check passes cleanly.
function steadyTone(seconds = 1.4): Float32Array {
  const out = new Float32Array(Math.round(seconds * PCM_SAMPLE_RATE));
  for (let i = 0; i < out.length; i++) {
    out[i] = 0.2 * Math.sin((2 * Math.PI * 210 * i) / PCM_SAMPLE_RATE);
  }
  return out;
}

// Decision 2026-11-28 (owner feedback): convert brand and technical names to spoken form for TTS without altering captions or script text.
test("toSpokenForm: rewrites brand, AI, hardware and Riemann names in a single pass while preserving possessives and inline overrides", () => {
  const line =
    "OpenAI's Codex competes with Anthropic, DeepSeek-R1, DeepSeek-V3, Llama 3.1 405B, Claude and Gemini on H100 and H800 GPUs for LLMs.";
  const spoken = toSpokenForm(line);
  assert.equal(
    spoken,
    "Open A.I.'s Codex competes with Anthropic, DeepSeek R 1, DeepSeek V 3, Llama 3.1 405 B, Claude and Gemini on H 100 and H 800 G.P.U.s for L.L.M.s.",
  );

  assert.equal(toSpokenForm("Epoch AI estimated training costs."), "Epoch A.I. estimated training costs.");
  assert.equal(toSpokenForm("Euler and Dirichlet studied the Riemann zeta function."), "Oiler and Deer-ish-lay studied the Riemann zeta function.");

  // Inline {written|spoken} overrides win for TTS while stripSpokenMarkup keeps the clean written spelling.
  const annotated = "Meet {HNSW|H N S W} from OpenAI.";
  assert.equal(stripSpokenMarkup(annotated), "Meet HNSW from OpenAI.");
  assert.equal(toSpokenForm(annotated), "Meet H N S W from Open A.I..");
});

// Decision 2026-11-28: standing transcript check fails on known mispronunciations ("OpenEye", "Entropic") and passes when heard cleanly.
test("verifyPronunciationTranscript: fails when OpenAI or Anthropic is misheard and passes when every lexicon term is heard as intended", () => {
  const script = "How do smaller AI labs compete with companies like OpenAI, Google and Anthropic?";

  // Reproduce the exact mispronunciations measured from the 2026-11-28 distill-long narration.
  const bad = verifyPronunciationTranscript(
    script,
    "How do smaller AI labs compete with companies like OpenEye? Google and Entropic?",
  );
  assert.equal(bad.status, "failed");
  assert.equal(bad.terms.find((t) => t.written === "OpenAI")?.passed, false);
  assert.deepEqual(bad.terms.find((t) => t.written === "OpenAI")?.rejectedHits, ["openeye"]);
  assert.equal(bad.terms.find((t) => t.written === "Anthropic")?.passed, false);
  assert.deepEqual(bad.terms.find((t) => t.written === "Anthropic")?.rejectedHits, ["entropic"]);
  assert.equal(bad.failures.length, 2);

  // Corrected narration: Whisper hears "OpenAI" (or "Open AI") and "Anthropic".
  const goodExact = verifyPronunciationTranscript(
    script,
    "How do smaller AI labs compete with companies like OpenAI, Google and Anthropic?",
  );
  assert.equal(goodExact.status, "passed");
  assert.deepEqual(goodExact.failures, []);

  const goodSpaced = verifyPronunciationTranscript(
    script,
    "How do smaller AI labs compete with companies like Open AI, Google and Anthropic?",
  );
  assert.equal(goodSpaced.status, "passed");

  // Multi-occurrence scripts require every occurrence of a lexicon term to be heard cleanly.
  const repeatedScript = "OpenAI builds Codex. OpenAI also reported distillation campaigns.";
  const onlyOneHeard = verifyPronunciationTranscript(
    repeatedScript,
    "OpenAI builds Codex. OpenEye also reported distillation campaigns.",
  );
  assert.equal(onlyOneHeard.status, "failed");
  assert.match(onlyOneHeard.failures[0], /OpenAI/);

  // Longest-first counting avoids double-counting DeepSeek-V3 as both DeepSeek-V3 and DeepSeek.
  const counts = countLexiconTermsInScript("DeepSeek trained DeepSeek-V3 using DeepSeek-R1.");
  assert.deepEqual(
    counts.map((c) => [c.entry.written, c.count]),
    [
      ["DeepSeek", 1],
      ["DeepSeek-V3", 1],
      ["DeepSeek-R1", 1],
    ],
  );
});

// Decision 2026-11-28: produceAudioPipeline sends spoken form to TTS, preserves written form in captions/words, invalidates cache on lexicon edits, and gates on ASR check.
test("produceAudioPipeline: speaks lexicon spoken forms, preserves written captions, and enforces the standing pronunciation gate", async () => {
  const pkg = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-pron-pipeline-"));
  const spokenSentToTts: string[] = [];
  const backend: TtsBackend = {
    name: "pron-test",
    maxChars: 1800,
    async synthesize(text) {
      spokenSentToTts.push(text);
      return steadyTone(1.5);
    },
  };
  const line = "Companies like OpenAI and Anthropic train models on H100 GPUs.";

  try {
    // Passing ASR transcript: succeeds, TTS received spoken form, captions and words kept exact written form.
    const ok = await produceAudioPipeline([line], pkg, {
      ttsBackendInstance: backend,
      narrationRate: 1,
      pronunciationTranscriber: async () => ({
        engine: "test-whisper",
        model: "small.en",
        transcript: "Companies like OpenAI and Anthropic train models on H100 GPUs.",
      }),
    });
    assert.deepEqual(spokenSentToTts, ["Companies like Open A.I. and Anthropic train models on H 100 G.P.U.s."]);
    assert.equal(ok.segments[0].text, line, "written spelling stays intact in narration segments");
    assert.match(ok.captionsVttContent, /OpenAI/, "written spelling stays intact in captions");
    assert.equal(ok.pronunciationCheck?.status, "passed");
    assert.match(ok.pronunciationCheck?.method ?? "", /no audio output on headless host/);

    // Failing ASR transcript ("OpenEye"): standing gate rejects before rendering.
    await assert.rejects(
      () =>
        produceAudioPipeline([line], pkg, {
          ttsBackendInstance: backend,
          narrationRate: 1,
          pronunciationTranscriber: async () => ({
            engine: "test-whisper",
            model: "small.en",
            transcript: "Companies like OpenEye and Anthropic train models on H100 GPUs.",
          }),
        }),
      (err: unknown) => {
        assert.ok(err instanceof PronunciationCheckError);
        assert.equal(err.report.status, "failed");
        assert.match(err.message, /OpenAI/);
        assert.match(err.message, /openeye/i);
        return true;
      },
    );

    // Changing a lexicon entry changes lineVoiceKey so stale cached recordings are never reused.
    const custom: PronunciationEntry[] = [
      { written: "OpenAI", spoken: "Open A I", acceptedHeard: ["openai", "open ai", "open a i"] },
    ];
    const merged = mergePronunciationLexicon(custom);
    assert.notEqual(lexiconFingerprint(DEFAULT_PRONUNCIATION_LEXICON), lexiconFingerprint(merged));
    assert.notEqual(lineVoiceKey(backend, 1), lineVoiceKey(backend, 1, undefined, merged));
    // The Studio keys its line recordings the same way and can still recover the plain voice from a recorded key.
    assert.notEqual(lexiconVoiceKey("vcd:v:auto", DEFAULT_PRONUNCIATION_LEXICON), lexiconVoiceKey("vcd:v:auto", merged));
    assert.equal(unpacedVoiceKey(pacedVoiceKey(lexiconVoiceKey("vcd:v:auto", merged), 1.2)), "vcd:v:auto");
    assert.equal(unpacedVoiceKey("vcd:v:auto"), "vcd:v:auto");
  } finally {
    fs.rmSync(pkg, { recursive: true, force: true });
  }
});

// Owner rule 2026-11-28: a new name must be spoken at the TTS boundary, stay written in captions, and fail when ASR hears a wrong name.
test("produceAudioPipeline: AlphaGo and Lee Sedol use spoken forms, preserve caption spelling, and reject misheard names", async () => {
  const pkg = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-added-pronunciation-"));
  const spokenSentToTts: string[] = [];
  const backend: TtsBackend = {
    name: "added-pron-test",
    maxChars: 1800,
    async synthesize(text) {
      spokenSentToTts.push(text);
      return steadyTone(1.5);
    },
  };
  const line = "DeepMind's AlphaGo faced Lee Sedol in Go, and CASP14 cited Erd\u0151s.";

  try {
    const correct = await produceAudioPipeline([line], pkg, {
      ttsBackendInstance: backend,
      narrationRate: 1,
      pronunciationTranscriber: async () => ({
        engine: "test-whisper",
        model: "small.en",
        transcript: "DeepMind's AlphaGo faced Lee Seydal in Go, and CASP 14 cited Erdős.",
      }),
    });

    assert.deepEqual(spokenSentToTts, ["DeepMind's Al-fa Go faced Lee Say-dol in Go, and Cee Ay Ess Pee 14 cited Air-dish."]);
    assert.equal(correct.segments[0].text, line);
    assert.match(correct.captionsVttContent, /AlphaGo/);
    assert.match(correct.captionsVttContent, /Lee Sedol/);
    assert.match(correct.captionsVttContent, /CASP14/);
    assert.match(correct.captionsVttContent, /Erd\u0151s/);
    assert.equal(correct.pronunciationCheck?.status, "passed");

    await assert.rejects(
      () =>
        produceAudioPipeline([line], pkg, {
          ttsBackendInstance: backend,
          narrationRate: 1,
          pronunciationTranscriber: async () => ({
            engine: "test-whisper",
            model: "small.en",
            transcript: "DeepMind's Alpha gone faced Lee Seidel in Go, and CASP 14 cited Erdős.",
          }),
        }),
      (err: unknown) => {
        assert.ok(err instanceof PronunciationCheckError);
        assert.equal(err.report.status, "failed");
        assert.match(err.message, /AlphaGo/);
        assert.match(err.message, /alpha gone/i);
        assert.match(err.message, /Lee Sedol/);
        assert.match(err.message, /lee seidel/i);
        return true;
      },
    );
  } finally {
    fs.rmSync(pkg, { recursive: true, force: true });
  }
});

// Owner rule 2026-11-28 (review decision): one Erdos entry covers the accented and plain spellings, with typed spelling kept and unlisted accents untouched.
test("Erdos entry: both spellings are spoken and checked, typed spelling is kept, and unlisted accented words are untouched", () => {
  for (const typed of ["Erdos", "Erd\u0151s"]) {
    const script = `Paul ${typed}'s café proof of CASP14 and Erd\u0151s.`;
    assert.equal(
      toSpokenForm(script),
      "Paul Air-dish's café proof of Cee Ay Ess Pee 14 and Air-dish.",
    );
    assert.equal(stripSpokenMarkup(script), script, "captions keep the typed spelling");
    const terms = countLexiconTermsInScript(script);
    assert.equal(terms.find((t) => t.entry.spoken === "Air-dish")?.count, 2);

    const heard = "Paul Erdos's cafe proof of CASP 14 and Erdős.";
    assert.equal(verifyPronunciationTranscript(script, heard).status, "passed");
    const missed = verifyPronunciationTranscript(script, "Paul Air dosh's cafe proof of CASP 14 and Erdős.");
    assert.equal(missed.status, "failed");
    assert.match(missed.failures.join("\n"), /Erdos/);
  }
  assert.equal(toSpokenForm("Go to the café."), "Go to the café.");
  assert.deepEqual(countLexiconTermsInScript("Go to the café."), []);
});

// Owner feedback on V8: both instances of "seat number" were heard as "seed number".
test("seat entries: rewrite whole words for TTS and reject seed and seeds heard in their place", () => {
  const script = "Like a seat number on a ticket. Each word carries its seat number. The seated riders saw empty seats in the seating area.";
  assert.equal(
    toSpokenForm(script),
    "Like a seet number on a ticket. Each word carries its seet number. The seated riders saw empty seets in the seating area.",
  );
  assert.equal(stripSpokenMarkup(script), script, "captions keep the typed spelling");

  const correct = verifyPronunciationTranscript(script, script);
  assert.equal(correct.status, "passed");
  assert.deepEqual(correct.terms.map((term) => [term.written, term.heardCount]), [["seat", 2], ["seats", 1]]);

  const misheard = verifyPronunciationTranscript(
    script,
    "Like a seed number on a ticket. Each word carries its seed number. The seated riders saw empty seeds in the seating area.",
  );
  assert.equal(misheard.status, "failed");
  assert.deepEqual(misheard.terms.map((term) => [term.written, term.heardCount, term.rejectedHits]), [
    ["seat", 0, ["seed"]],
    ["seats", 0, ["seeds"]],
  ]);

  const withSeeds = "A seed was on the seat. Some seeds fell under the empty seats.";
  assert.equal(verifyPronunciationTranscript(withSeeds, withSeeds).status, "passed");
});

// Owner rule 2026-11-28 (review decision): CASP editions written CASP14, CASP 14 or CASP-14 are spoken as letters and accepted when heard correctly.
test("CASP editions: unspaced, spaced and hyphenated spellings are spoken as letters and checked without ownership collisions", () => {
  const script = "CASP14, CASP 14, CASP-14, CASP13 and plain CASP.";
  assert.equal(
    toSpokenForm(script),
    "Cee Ay Ess Pee 14, Cee Ay Ess Pee 14, Cee Ay Ess Pee 14, Cee Ay Ess Pee 13 and plain Cee Ay Ess Pee.",
  );
  assert.equal(stripSpokenMarkup(script), script, "captions keep the typed spelling");
  assert.equal(
    verifyPronunciationTranscript(script, "CASP14, CASP 14, CASP-14, CASP 13 and plain CASP.").status,
    "passed",
  );
  const wrong = verifyPronunciationTranscript(script, "CASP14, CASP 14, CASP-14, CASP 13 and plain cast.");
  assert.equal(wrong.status, "failed");
  assert.match(wrong.failures.join("\n"), /"CASP"/);
  const dropped = verifyPronunciationTranscript(script, "CASP14, CASP 14, CASP 13 and plain CASP.");
  assert.equal(dropped.status, "failed");
  assert.match(dropped.failures.join("\n"), /"CASP14".*heard 2 of 3/);
});

// Owner policy 2026-11-28: a missing ASR engine fails plainly naming the engine and the off switch; it is never a silent skip.
test("checkNarrationPronunciation: a missing ASR engine fails plainly, and only the explicit off switch records a visible disabled result", async () => {
  const script = "OpenAI and Anthropic build frontier models.";
  const missing = async () => {
    throw new PronunciationAsrUnavailableError("no local speech-to-text engine installed for python3");
  };

  await assert.rejects(
    () => checkNarrationPronunciation(script, "/tmp/unused.wav", { transcriber: missing, env: {} }),
    (err: unknown) => {
      assert.ok(err instanceof PronunciationAsrUnavailableError);
      assert.match(err.message, /no local speech-to-text engine installed/);
      assert.match(err.message, /AIDEOS_STT_PYTHON/);
      assert.match(err.message, /AIDEOS_PRONUNCIATION_CHECK=off/);
      return true;
    },
  );

  // AIDEOS_PRONUNCIATION_CHECK=off records a visible disabled result and never starts speech recognition.
  const disabled = await checkNarrationPronunciation(script, "/tmp/unused.wav", {
    env: { [PRONUNCIATION_CHECK_ENV]: "off" },
    pythonBin: "/nonexistent/python-that-must-not-run",
  });
  assert.equal(disabled.status, "disabled");
  assert.match(disabled.reason ?? "", /AIDEOS_PRONUNCIATION_CHECK=off/);
  assert.equal(disabled.transcript, null);

  await assert.rejects(
    () => checkNarrationPronunciation(script, "/tmp/unused.wav", { env: { [PRONUNCIATION_CHECK_ENV]: "maybe" } }),
    /AIDEOS_PRONUNCIATION_CHECK="maybe" is not valid/,
  );

  // A synthesizer with no speech (the tone placeholder) reports an explicit not_applicable result.
  const tone = await checkNarrationPronunciation(script, "/tmp/unused.wav", { env: {}, speechless: true });
  assert.equal(tone.status, "not_applicable");
  assert.match(tone.reason ?? "", /no speech/);

  // An injected transcriber always runs, even with the switch off.
  const injected = await checkNarrationPronunciation(script, "/tmp/unused.wav", {
    env: { [PRONUNCIATION_CHECK_ENV]: "off" },
    transcriber: async () => ({ engine: "test", model: "small", transcript: "OpenAI and Anthropic build frontier models." }),
  });
  assert.equal(injected.status, "passed");

  // Scripts with no lexicon terms pass immediately without calling ASR.
  let asrCalled = false;
  const plain = await checkNarrationPronunciation("The quick brown fox jumps over the lazy dog.", "/tmp/unused.wav", {
    env: {},
    transcriber: async () => {
      asrCalled = true;
      return { engine: "test", model: "small", transcript: "" };
    },
  });
  assert.equal(plain.status, "passed");
  assert.equal(asrCalled, false);
});

// A mispronunciation form that the script itself spells is a genuine word, and a longer lexicon entry owns the words it contains.
test("verifyPronunciationTranscript: ignores rejected forms the script really contains and never double-counts a longer entry", () => {
  const cloud = verifyPronunciationTranscript("Claude runs in the cloud.", "Claude runs in the cloud.");
  assert.equal(cloud.status, "passed");
  assert.deepEqual(cloud.terms.find((t) => t.written === "Claude")?.rejectedHits, []);

  // Without "cloud" in the script, hearing it in place of Claude is still a mispronunciation.
  const misheard = verifyPronunciationTranscript("Claude runs fast.", "Cloud runs fast.");
  assert.equal(misheard.status, "failed");
  assert.deepEqual(misheard.terms.find((t) => t.written === "Claude")?.rejectedHits, ["cloud"]);

  // "deepseek r1" belongs to DeepSeek-R1 and must not mask a standalone DeepSeek that went unheard.
  const script = "DeepSeek released DeepSeek-R1.";
  const masked = verifyPronunciationTranscript(script, "Released deepseek r1.");
  assert.equal(masked.status, "failed");
  assert.equal(masked.terms.find((t) => t.written === "DeepSeek")?.heardCount, 0);
  assert.equal(masked.terms.find((t) => t.written === "DeepSeek-R1")?.heardCount, 1);

  const both = verifyPronunciationTranscript(script, "DeepSeek released DeepSeek R1.");
  assert.equal(both.status, "passed");
  assert.equal(both.terms.find((t) => t.written === "DeepSeek")?.heardCount, 1);
});

// Captain decision: only the possessive AlphaFold's may be heard as "Alpha Falls" or "Alfa Falls"; plain AlphaFold heard that way and real mispronunciations must fail.
test("verifyPronunciationTranscript: AlphaFold's possessive heard as Alpha Falls passes, plain AlphaFold heard as Alpha Falls and real mispronunciations fail", () => {
  const possessive = "In 2020 the results came in. AlphaFold's typical score was ninety two.";
  const heard = (transcript: string) => verifyPronunciationTranscript(possessive, transcript);

  for (const form of ["Alpha Falls", "Alfa Falls"]) {
    const report = heard(`In 2020 the results came in. ${form} typical score was ninety two.`);
    assert.equal(report.status, "passed", form);
    assert.equal(report.terms.find((t) => t.written === "AlphaFold")?.heardCount, 1);
  }

  for (const bad of ["Alpha food", "Alfa food", "Alpha fault"]) {
    const report = heard(`In 2020 the results came in. ${bad} typical score was ninety two.`);
    assert.equal(report.status, "failed", bad);
  }

  // Plain AlphaFold heard as "Alpha falls" is a real mispronunciation and fails with 0 of 1 occurrence heard.
  for (const form of ["Alpha falls", "Alfa falls"]) {
    const plain = verifyPronunciationTranscript("AlphaFold won.", `${form} won.`);
    assert.equal(plain.status, "failed", form);
    assert.equal(plain.terms.find((t) => t.written === "AlphaFold")?.heardCount, 0);
  }

  // One possessive and one plain occurrence: "Alpha Falls" can stand in only for the possessive one.
  const mixed = "AlphaFold won. AlphaFold's score rose.";
  assert.equal(verifyPronunciationTranscript(mixed, "Alpha Fold won. Alpha Falls score rose.").status, "passed");
  assert.equal(verifyPronunciationTranscript(mixed, "Alpha Falls won. Alpha Falls score rose.").status, "failed");

  // Plain AlphaFold: the existing heard forms still pass and the misspoken Food form still fails.
  assert.equal(verifyPronunciationTranscript("AlphaFold won.", "Alpha Fold won.").status, "passed");
  assert.equal(verifyPronunciationTranscript("AlphaFold won.", "AlphaFold won.").status, "passed");
  assert.equal(verifyPronunciationTranscript("AlphaFold won.", "Alpha food won.").status, "failed");

  // No broad acceptance: bare "alpha" does not stand in for AlphaGo or AlphaFold, and no other entry shares a heard phrase.
  assert.equal(verifyPronunciationTranscript("AlphaGo won.", "Alpha won.").status, "failed");
  assert.equal(verifyPronunciationTranscript("AlphaGo won.", "Alpha falls won.").status, "failed");
  const owners = new Map<string, string>();
  for (const entry of DEFAULT_PRONUNCIATION_LEXICON) {
    for (const variant of [...entry.acceptedHeard, ...(entry.possessiveAcceptedHeard ?? [])]) {
      const previous = owners.get(variant);
      assert.ok(!previous || previous === entry.written, `"${variant}" is accepted by both ${previous} and ${entry.written}`);
      owners.set(variant, entry.written);
    }
  }

  // A script naming both AlphaGo and AlphaFold's still counts each once.
  const both = verifyPronunciationTranscript("AlphaGo beat Lee Sedol. AlphaFold's score rose.", "Alpha Go beat Lee Sedol. Alpha Falls score rose.");
  assert.equal(both.terms.find((t) => t.written === "AlphaGo")?.heardCount, 1);
  assert.equal(both.terms.find((t) => t.written === "AlphaFold")?.heardCount, 1);
});

// Argument checks on narrationTranscribe.py stop immediately with a one-line message and no traceback (needs no whisper install).
test("narrationTranscribe.py refuses unusable arguments with a one-line message instead of a traceback", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-transcribe-args-"));
  try {
    const wav = path.join(dir, "vo.wav");
    const out = path.join(dir, "out.json");
    fs.writeFileSync(wav, "not audio");
    const cases: Array<[string[], RegExp]> = [
      [[], /usage: narrationTranscribe\.py/],
      [[path.join(dir, "missing.wav"), out], /audio file not found/],
      [[wav, path.join(dir, "nope", "out.json")], /output folder not found/],
    ];
    for (const [args, expected] of cases) {
      const r = spawnSyncBounded("python3", ["-I", TRANSCRIBE_SCRIPT, ...args], { encoding: "utf8", timeout: 20_000 });
      assert.equal(r.status, 1, `${args.join(" ")}: ${r.stderr}`);
      assert.match(r.stderr, expected);
      assert.doesNotMatch(r.stderr, /Traceback/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Captain's round-2 fault list of 2026-12-25: "narration check crash". On a Mac, Whisper's two OpenMP copies end the process with SIGSEGV unless each runs one thread.
test("on a Mac the narration check starts Whisper with one OpenMP thread, so it does not crash", { skip: process.platform !== "darwin" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-transcribe-omp-"));
  const chosen = process.env.OMP_NUM_THREADS;
  delete process.env.OMP_NUM_THREADS;
  try {
    const python = path.join(dir, "python");
    fs.writeFileSync(python, '#!/bin/sh\n[ "$OMP_NUM_THREADS" = 1 ] || kill -SEGV $$\nprintf \'{"transcript":"distribute"}\' > "$3"\n', { mode: 0o755 });
    assert.equal(transcribeWavOffline(path.join(dir, "vo.wav"), python).transcript, "distribute");
  } finally {
    if (chosen !== undefined) process.env.OMP_NUM_THREADS = chosen;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
