/**
 * File Description: Unit tests for the EditOp transactional interpreter (Phase 2).
 * Tests all EditOp primitives (text overlay, filler removal, dead air removal, trim, split, move,
 * volume, lane flags, accent, theme), verifying A/V synchronization and dependent overlay shifting.
 * Inputs and outputs: sample EditProgram and LayeredFilm -> execution assertions.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { applyEditProgram } from "./interpreter";
import { validateEditProgram } from "./validator";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm, CONVERTED_LAYER_IDS, filmLaneState } from "../../src/dl/convertFilm";
import { captionWordsForFilm } from "../../src/dl/captionsParser";
import { MIN_SCENE_DURATION_SEC, shotSchema } from "../../src/dl/schema";
import type { LayeredFilm, Clip } from "../../src/dl/layeredSchema";
import { createLinkedFixture } from "../testSupport/linkedFilmFixture";
import { buildEditContext } from "../editContext/buildEditContext";
import { spokenWords } from "../editContext/spokenWords";
import type { EditOp } from "./schema";

test("interpreter: add_text_overlay adds text clip and creates lane if missing", () => {
  const film = createLinkedFixture();
  const ops: EditOp[] = [
    {
      op: "add_text_overlay",
      text: "Welcome to Aideos",
      startSec: 1,
      endSec: 4,
      size: "headline",
      position: "bottom",
    },
  ];

  const result = applyEditProgram(film, ops);
  assert.equal(result.rejected.length, 0);
  assert.equal(result.applied.length, 1);

  const textClip = result.film.clips.find((c) => c.kind === "text");
  assert.ok(textClip, "Text clip should exist");
  assert.equal(textClip?.position, 1);
  assert.equal(textClip?.end, 3);
  assert.equal((textClip?.payload as any).text, "Welcome to Aideos");
  assert.ok(result.film.layers.some((l) => l.id === textClip?.layerId));
});

test("interpreter: remove_fillers cuts filler span and shifts video+audio in sync", () => {
  const film = createLinkedFixture();
  const context = buildEditContext(
    film,
    [
      { word: "Hello", start: 0, end: 1 },
      { word: "um", start: 2, end: 3, confidence: 0.95 },
      { word: "world", start: 4, end: 6 },
    ],
    [{ startIndex: 1, endIndex: 1, start: 2, end: 3, text: "um" }],
    [],
    { fps: 30, durationSec: 12 },
  );

  const ops: EditOp[] = [
    {
      op: "remove_fillers",
      scope: "all",
    },
  ];

  const result = applyEditProgram(film, ops, context);
  assert.equal(result.rejected.length, 0);
  assert.equal(result.applied.length, 1);

  // Total duration of clips should be reduced by 1.0s (2.0s to 3.0s cut)
  const videoClips = result.film.clips.filter((c) => c.kind === "video");
  const audioClips = result.film.clips.filter((c) => c.kind === "audio");

  assert.equal(videoClips.length, 2, "Video should be split into 2 parts");
  assert.equal(audioClips.length, 2, "Audio should be split into 2 parts");

  // Verify first halves end at 2.0s
  assert.equal(videoClips[0].position, 0);
  assert.equal(videoClips[0].end - videoClips[0].start, 2);
  assert.equal(audioClips[0].position, 0);
  assert.equal(audioClips[0].end - audioClips[0].start, 2);

  // Verify second halves start at 2.0s (shifted left by 1.0s from 3.0s)
  assert.equal(videoClips[1].position, 2);
  assert.equal(audioClips[1].position, 2);

  // Total remaining content length should be 11.0s (12 - 1)
  const maxEnd = Math.max(...result.film.clips.map((c) => c.position + (c.end - c.start)));
  assert.equal(maxEnd, 11);
});

test("interpreter: remove_dead_air trims qualifying silences and leaves target gap", () => {
  const film = createLinkedFixture();
  const context = buildEditContext(
    film,
    [
      { word: "Start", start: 0, end: 1 },
      { word: "End", start: 4, end: 6 },
    ],
    [],
    [{ start: 1, end: 4 }], // 3.0s silence
    { fps: 30, durationSec: 12 },
  );

  const ops: EditOp[] = [
    {
      op: "remove_dead_air",
      minSilenceSec: 0.6,
      targetGapSec: 0.2,
    },
  ];

  const result = applyEditProgram(film, ops, context);
  assert.equal(result.rejected.length, 0);

  // 3s silence trimmed to 0.2s gap -> cut duration = 2.8s
  const maxEnd = Math.max(...result.film.clips.map((c) => c.position + (c.end - c.start)));
  assert.equal(Number(maxEnd.toFixed(2)), 9.2); // 12 - 2.8 = 9.2s
});

test("interpreter: trim_range cuts specified section and closes gap", () => {
  const film = createLinkedFixture();
  const ops: EditOp[] = [
    {
      op: "trim_range",
      fromSec: 4,
      toSec: 7, // cut 3.0s
    },
  ];

  const result = applyEditProgram(film, ops);
  assert.equal(result.rejected.length, 0);

  const maxEnd = Math.max(...result.film.clips.map((c) => c.position + (c.end - c.start)));
  assert.equal(maxEnd, 9); // 12 - 3 = 9s
});

test("interpreter: mute_lane and hide_lane set layer properties", () => {
  const film = createLinkedFixture();
  const ops: EditOp[] = [
    { op: "mute_lane", laneId: "layer-audio-footage", muted: true },
    { op: "hide_lane", laneId: "layer-video", hidden: true },
  ];

  const result = applyEditProgram(film, ops);
  assert.equal(result.rejected.length, 0);

  const audioLayer = result.film.layers.find((l) => l.id === "layer-audio-footage");
  const videoLayer = result.film.layers.find((l) => l.id === "layer-video");

  assert.equal(audioLayer?.muted, true);
  assert.equal(videoLayer?.hidden, true);
});

test("interpreter: set_accent and set_theme update film design tokens", () => {
  const film = createLinkedFixture();
  const ops: EditOp[] = [
    { op: "set_accent", hex: "#FF6B00" },
    { op: "set_theme", partialTheme: { mode: "dark" } },
  ];

  const result = applyEditProgram(film, ops);
  assert.equal(result.rejected.length, 0);
  assert.equal(result.film.accent, "#FF6B00");
  assert.deepEqual(result.film.theme, { mode: "dark", accent: "#FF6B00", drawnWith: ["#635BFF"] } as any);
});

/** Two linked video and audio pairs back to back: the first 4 s long, the second `secondLength` s long. */
function twoLinkedPairs(secondLength: number): LayeredFilm {
  return {
    id: "test-linked-pairs-film",
    title: "Linked Pairs Test Film",
    fps: 30,
    accent: "#635BFF",
    canvas: { nodes: [{ id: "n1", label: "Scene", x: 0, y: 0, w: 190, h: 62 }], edges: [] },
    chapters: [],
    layers: [
      { id: "layer-video", number: 15, label: "Video Footage", locked: false, hidden: false, muted: false, height: 72 },
      { id: "layer-audio-footage", number: 5, label: "Footage Audio", locked: false, hidden: false, muted: false, height: 48 },
    ],
    clips: [
      { id: "v1", layerId: "layer-video", position: 0, start: 0, end: 4, kind: "video", payload: { src: "media/clip1.mp4" }, linkedClipId: "a1", opacity: 1, volume: 1 },
      { id: "a1", layerId: "layer-audio-footage", position: 0, start: 0, end: 4, kind: "audio", payload: { src: "media/clip1.mp4", channel: "external" }, linkedClipId: "v1", opacity: 1, volume: 1 },
      { id: "v2", layerId: "layer-video", position: 4, start: 0, end: secondLength, kind: "video", payload: { src: "media/clip2.mp4" }, linkedClipId: "a2", opacity: 1, volume: 1 },
      { id: "a2", layerId: "layer-audio-footage", position: 4, start: 0, end: secondLength, kind: "audio", payload: { src: "media/clip2.mp4", channel: "external" }, linkedClipId: "v2", opacity: 1, volume: 1 },
    ],
  };
}

test("interpreter: reorder_segments repositions linked audio and video in sync", () => {
  const film = twoLinkedPairs(6);

  const ops: EditOp[] = [
    {
      op: "reorder_segments",
      order: ["v2", "v1"],
    },
  ];

  const result = applyEditProgram(film, ops);
  assert.equal(result.rejected.length, 0);

  const v2 = result.film.clips.find((c) => c.id === "v2");
  const a2 = result.film.clips.find((c) => c.id === "a2");
  const v1 = result.film.clips.find((c) => c.id === "v1");
  const a1 = result.film.clips.find((c) => c.id === "a1");

  assert.equal(v2?.position, 0);
  assert.equal(a2?.position, 0, "Linked audio a2 must move with v2 to 0s");
  assert.equal(v1?.position, 6);
  assert.equal(a1?.position, 6, "Linked audio a1 must move with v1 to 6s");
});

test("interpreter: set_clip_speed retimes linked partner and cascades collisions", () => {
  const film = twoLinkedPairs(8);

  // Slow down v1 by 0.5x (duration 4 -> 8s)
  const ops: EditOp[] = [
    {
      op: "set_clip_speed",
      clipId: "v1",
      factor: 0.5,
    },
  ];

  const result = applyEditProgram(film, ops);
  assert.equal(result.rejected.length, 0);

  const v1 = result.film.clips.find((c) => c.id === "v1");
  const a1 = result.film.clips.find((c) => c.id === "a1");
  const v2 = result.film.clips.find((c) => c.id === "v2");
  const a2 = result.film.clips.find((c) => c.id === "a2");

  assert.equal(v1?.end, 8);
  assert.equal(a1?.end, 8, "Linked partner a1 must also be retimed to 8s");
  assert.equal(v2?.position, 8, "Downstream clip v2 must be pushed to 8s to prevent overlap");
  assert.equal(a2?.position, 8, "Downstream clip a2 must be pushed to 8s to prevent overlap");
});

test("interpreter: add_caption_track clamps adjacent subtitle cue durations to prevent overlap", () => {
  const film = createLinkedFixture();
  const context = buildEditContext(
    film,
    [
      { word: "quick", start: 0.1, end: 0.13 },
      { word: "words", start: 0.14, end: 0.3 },
    ],
    [],
    [],
    { fps: 30, durationSec: 12 },
  );

  const ops: EditOp[] = [
    {
      op: "add_caption_track",
    },
  ];

  const result = applyEditProgram(film, ops, context);
  assert.equal(result.rejected.length, 0);

  const subtitles = result.film.clips.filter((c) => c.kind === "subtitle");
  assert.equal(subtitles.length, 2);
  assert.ok(subtitles[0].position + (subtitles[0].end - subtitles[0].start) <= subtitles[1].position, "First subtitle must not overlap second subtitle");

  // Retired unread style field on add_caption_track is rejected.
  assert.equal(validateEditProgram([{ op: "add_caption_track", style: "standard" }], context).valid, false);
});

// Two scenes with one voice, whose cut falls into the last word of the first, as in the trial film "Forty years of light".
const RECORDING = [["in", 5, 6.7], ["a", 6.75, 6.9], ["mistake", 6.96, 7.63], ["One", 7.8, 8], ["foggy", 8, 8.4], ["night", 8.4, 9.9]].map(([word, start, end]) => ({ word: String(word), start: Number(start), end: Number(end) }));
function spokenFilm(): LayeredFilm {
  const clip = (id: string, layerId: string, position: number, end: number, rest: Pick<Clip, "kind" | "payload">, start = 0) => ({ id, layerId, position, start, end, opacity: 1, volume: 1, ...rest }) as Clip;
  const scene = (id: string) => ({ kind: "animation", payload: { shotId: id, look: ["n1"], stage: "none", move: "cut", drift: false, zoom: 1, blocks: [] } }) as unknown as Pick<Clip, "kind" | "payload">;
  const sound = (channel: "voiceover" | "music" | "sfx") => ({ kind: "audio", payload: { src: `${channel}.wav`, channel } }) as Pick<Clip, "kind" | "payload">;
  const lane = (id: string, number: number) => ({ id, number, label: id, locked: false, hidden: false, muted: false, height: 48 });
  return {
    ...createLinkedFixture(),
    layers: [lane("layer-animation-main", 10), lane("layer-audio-spine", 1), lane("layer-audio-music", 2), lane("layer-audio-sfx", 3)],
    clips: [
      clip("scene-1", "layer-animation-main", 0, 7.43, scene("one")), clip("scene-2", "layer-animation-main", 7.43, 9, scene("two")),
      clip("voice", "layer-audio-spine", 0, 16.43, sound("voiceover")), clip("music", "layer-audio-music", 0, 16.43, sound("music")),
      clip("click", "layer-audio-sfx", 7.5, 0.5, sound("sfx")), clip("early", "layer-audio-sfx", 2, 0.5, sound("sfx")),
    ],
  };
}
const spokenContext = (film: LayeredFilm) => buildEditContext(film, spokenWords(film, RECORDING), [], [], { fps: 30, durationSec: 16.43 }, RECORDING);
const heard = (film: LayeredFilm) => spokenWords(film, RECORDING).map(({ word, start, end }) => [word, start, Number((end - start).toFixed(3))]);

test("a picture stands one second longer: the voice goes on from its pause, no word is touched, and what belongs to the next scene comes with it", () => {
  const film = spokenFilm();
  const { film: held, rejected } = applyEditProgram(film, [{ op: "hold_picture", atSec: 7, seconds: 1 }], spokenContext(film));
  assert.deepEqual(rejected, []);
  const at = (id: string) => held.clips.filter((clip) => clip.id.startsWith(id)).map(({ position, start, end }) => [position, Number((end - start).toFixed(3))]);
  assert.deepEqual([at("scene-1"), at("scene-2")], [[[0, 8.43]], [[8.43, 9]]]);
  assert.deepEqual(at("voice"), [[0, 7.68], [8.68, 8.75]]);
  assert.deepEqual([at("music"), at("click"), at("early")], [[[0, 17.43]], [[8.5, 0.5]], [[2, 0.5]]]);
  assert.deepEqual(heard(held), heard(film).map(([word, start, length], i) => [word, i < 3 ? start : Number(start) + 1, length]));
});

test("a cut that would fall into a word goes into the pause beside it, also after an earlier step moved the voice, and is refused where the voice does not pause", () => {
  const film = spokenFilm();
  const split = applyEditProgram(film, [{ op: "hold_picture", atSec: 7, seconds: 1 }, { op: "split_at", atSec: 8.9 }], spokenContext(film));
  assert.match(split.warnings.join(), /"One"[^]*pause at 8\.75 s/);
  assert.equal(heard(split.film).length, RECORDING.length);
  const { rejected } = applyEditProgram(film, [{ op: "split_at", atSec: 9.2 }], spokenContext(film));
  assert.match(rejected[0].reason, /no pause near 9\.20 s[^]*7\.75 s and 9\.95 s/);
});

test("a cut across a locked lane is refused and the film stays as it was; a cut too close to a clip edge is still skipped", () => {
  const film = createLinkedFixture();
  const locked: LayeredFilm = { ...film, layers: film.layers.map((l) => (l.id === "layer-video" ? { ...l, locked: true } : l)) };

  // split_at without a clip splits every clip that crosses 6 s, and the locked lane cannot be cut.
  const refused = applyEditProgram(locked, [{ op: "split_at", atSec: 6 }]);
  assert.equal(refused.applied.length, 0);
  assert.equal(refused.rejected.length, 1);
  assert.match(refused.rejected[0].reason, /layer "Video Footage" is locked/);
  assert.deepEqual(refused.film, locked);

  // 0.03 s after the clip start leaves a piece under the 50 ms minimum: that cut is skipped, as before.
  const skipped = applyEditProgram(film, [{ op: "split_at", atSec: 0.03 }]);
  assert.equal(skipped.rejected.length, 0);
  assert.equal(skipped.applied.length, 1);
  assert.deepEqual(skipped.film.clips.map((c) => c.id), film.clips.map((c) => c.id));
});

test("trim_range across every 0.1 s start and length keeps scenes valid, contiguous, and synced with the voice", () => {
  const durations = [0.6, 0.7, 2.0, 0.6, 1.1]; // total = 5.0 s, mixing short and medium scenes
  const totalSec = 5.0;
  let cursor = 0;
  const origScenes = durations.map((dur, i) => {
    const start = Number(cursor.toFixed(3));
    cursor += dur;
    return { id: `scene-${i + 1}`, shotId: `shot-${i + 1}`, start, dur, end: Number(cursor.toFixed(3)) };
  });

  const makeFilm = (): LayeredFilm => ({
    ...createLinkedFixture(),
    layers: [
      { id: "layer-audio-spine", number: 0, label: "Voiceover", locked: false, hidden: false, muted: false, height: 48 },
      { id: "layer-animation-main", number: 10, label: "Scenes", locked: false, hidden: false, muted: false, height: 72 },
    ],
    clips: [
      {
        id: "clip-voiceover-spine",
        layerId: "layer-audio-spine",
        position: 0,
        start: 0,
        end: totalSec,
        kind: "audio",
        payload: { src: "voiceover.wav", channel: "voiceover" },
        volume: 1,
        opacity: 1,
      },
      ...origScenes.map((s) => ({
        id: s.id,
        layerId: "layer-animation-main",
        position: s.start,
        start: 0,
        end: s.dur,
        kind: "animation" as const,
        payload: { shotId: s.shotId, stage: "none" as const, look: "n1", move: "cut" as const, drift: false, zoom: 1, blocks: [] },
        volume: 1,
        opacity: 1,
      })),
    ],
  });

  const base = makeFilm();
  let checkedAccepted = 0;
  let checkedRefused = 0;

  for (let startTenths = 0; startTenths < 50; startTenths++) {
    const cutStart = Number((startTenths / 10).toFixed(1));
    for (let lenTenths = 1; startTenths + lenTenths <= 50; lenTenths++) {
      const cutLen = Number((lenTenths / 10).toFixed(1));
      const cutEnd = Number((cutStart + cutLen).toFixed(1));
      const expectedTotal = Number((totalSec - cutLen).toFixed(3));
      const where = `cut [${cutStart}, ${cutEnd}] (len ${cutLen})`;

      const res = applyEditProgram(base, [{ op: "trim_range", fromSec: cutStart, toSec: cutEnd }]);
      if (expectedTotal < MIN_SCENE_DURATION_SEC - 1e-4) {
        assert.equal(res.rejected.length, 1, `${where} leaves < ${MIN_SCENE_DURATION_SEC}s and must be refused`);
        assert.deepEqual(res.film, base, `${where} refusal must leave the film unchanged`);
        checkedRefused++;
        continue;
      }

      assert.equal(res.rejected.length, 0, `${where} unexpectedly rejected: ${res.rejected.map((r) => r.reason).join("; ")}`);
      checkedAccepted++;

      const folded = convertLayeredFilmToFilm(res.film);
      for (const shot of folded.shots) {
        assert.equal(shotSchema.safeParse(shot).success, true, `${where}: shot ${shot.id} (${shot.dur}s) must pass shotSchema`);
      }

      const scenes = res.film.clips.filter((c) => c.kind === "animation").sort((a, b) => a.position - b.position);
      assert.ok(scenes.length >= 1, `${where}: must have at least one scene`);
      assert.ok(Math.abs(scenes[0].position) <= 0.002, `${where}: first scene must start at 0, got ${scenes[0].position}`);
      let sum = 0;
      for (let i = 0; i < scenes.length; i++) {
        const dur = Number((scenes[i].end - scenes[i].start).toFixed(3));
        assert.ok(Math.abs(scenes[i].position - sum) <= 0.002, `${where}: scene ${i} at ${scenes[i].position} must meet previous end ${sum}`);
        sum = Number((sum + dur).toFixed(3));
      }
      assert.ok(Math.abs(sum - expectedTotal) <= 0.002, `${where}: scene sum ${sum} must equal ${expectedTotal}`);

      const voiceTotal = Number(
        res.film.clips
          .filter((c) => c.kind === "audio")
          .reduce((acc, c) => acc + (c.end - c.start), 0)
          .toFixed(3),
      );
      assert.ok(Math.abs(voiceTotal - expectedTotal) <= 0.002, `${where}: voice sum ${voiceTotal} must equal ${expectedTotal}`);

      // Every scene that lay fully after the cut ends exactly cutLen earlier, and starts exactly cutLen earlier
      // (unless it became the first scene at 0 to absorb a < 0.5 s sliver left at the very start of the film).
      for (const orig of origScenes) {
        if (orig.start < cutEnd - 1e-4) continue;
        const after = scenes.find((c) => c.id === orig.id);
        assert.ok(after, `${where}: scene ${orig.id} (lay fully after cut) must still exist`);
        const afterEnd = Number((after.position + (after.end - after.start)).toFixed(3));
        const expectedStart = Number((orig.start - cutLen).toFixed(3));
        const expectedEnd = Number((orig.end - cutLen).toFixed(3));
        assert.ok(Math.abs(afterEnd - expectedEnd) <= 0.002, `${where}: ${orig.id} end ${afterEnd} must equal ${expectedEnd}`);
        if (after.position > 0.002) {
          assert.ok(Math.abs(after.position - expectedStart) <= 0.002, `${where}: ${orig.id} start ${after.position} must equal ${expectedStart}`);
        } else {
          assert.ok(expectedStart < MIN_SCENE_DURATION_SEC, `${where}: ${orig.id} pulled to 0 only when < 0.5 s preceded it (expectedStart=${expectedStart})`);
        }
      }
    }
  }

  assert.equal(checkedAccepted + checkedRefused, (50 * 51) / 2);
  assert.ok(checkedRefused > 0 && checkedAccepted > 1000);
});

test("B1/B2: hide_lane(false) and mute_lane(false) restore default lanes, add_caption_track updates film.captions without overlayClips, and remove_clip deletes added clips", () => {
  const baseFilm = { ...convertLayeredFilmToFilm(createLinkedFixture()), layers: undefined };
  const filmWithStray = {
    ...baseFilm,
    captions: "bottom",
    overlayClips: [
      { id: "clip-sub-ai-0-stray", kind: "subtitle" as const, position: 0.1, start: 0, end: 0.4, opacity: 1, payload: { text: "Quick" } },
    ],
  };

  // 1. add_caption_track syncs film.captions to exact transcript word times and clears stray subtitle overlays.
  const words = [
    { word: "quick", punctuated_word: "Quick", start: 0.1, end: 2.5 },
    { word: "words", punctuated_word: "words.", start: 2.6, end: 3.1 },
  ];
  const layered0 = convertFilmToLayeredFilm(filmWithStray);
  const ctx0 = buildEditContext(layered0, words, [], [], { fps: 30, durationSec: 12 }, words);
  const synced = applyEditProgram(layered0, [{ op: "add_caption_track" }], ctx0);
  assert.deepEqual(synced.rejected, []);
  const afterSync = convertLayeredFilmToFilm(synced.film, filmWithStray);
  assert.equal(afterSync.overlayClips, undefined, "add_caption_track must not dump standalone subtitle overlays into film.overlayClips");
  assert.deepEqual(
    captionWordsForFilm(afterSync),
    [
      { text: "Quick", startFrame: 3, endFrame: 75 },
      { text: "words.", startFrame: 78, endFrame: 93 },
    ],
  );

  // 2. hide_lane(true) then hide_lane(false) brings the subtitle lane back in Film.
  const hidden = applyEditProgram(convertFilmToLayeredFilm(afterSync), [{ op: "hide_lane", laneId: CONVERTED_LAYER_IDS.subtitles, hidden: true }], ctx0);
  const afterHide = convertLayeredFilmToFilm(hidden.film, afterSync);
  assert.equal(filmLaneState(afterHide).isHidden(CONVERTED_LAYER_IDS.subtitles), true);

  const shown = applyEditProgram(convertFilmToLayeredFilm(afterHide), [{ op: "hide_lane", laneId: CONVERTED_LAYER_IDS.subtitles, hidden: false }], ctx0);
  const afterShow = convertLayeredFilmToFilm(shown.film, afterHide);
  assert.equal(filmLaneState(afterShow).isHidden(CONVERTED_LAYER_IDS.subtitles), false, "hide_lane(false) must show a hidden default lane again");

  // 3. mute_lane(true) then mute_lane(false) unmutes the lane again in Film.
  const muted = applyEditProgram(convertFilmToLayeredFilm(afterShow), [{ op: "mute_lane", laneId: CONVERTED_LAYER_IDS.voiceover, muted: true }], ctx0);
  const afterMute = convertLayeredFilmToFilm(muted.film, afterShow);
  assert.equal(filmLaneState(afterMute).isMuted(CONVERTED_LAYER_IDS.voiceover), true);

  const unmuted = applyEditProgram(convertFilmToLayeredFilm(afterMute), [{ op: "mute_lane", laneId: CONVERTED_LAYER_IDS.voiceover, muted: false }], ctx0);
  const afterUnmute = convertLayeredFilmToFilm(unmuted.film, afterMute);
  assert.equal(filmLaneState(afterUnmute).isMuted(CONVERTED_LAYER_IDS.voiceover), false, "mute_lane(false) must unmute a default lane again");

  // 4. add_text_overlay then remove_clip deletes the added text clip cleanly.
  const added = applyEditProgram(convertFilmToLayeredFilm(afterUnmute), [{ op: "add_text_overlay", text: "Extra label", startSec: 1, endSec: 3 }], ctx0);
  const afterText = convertLayeredFilmToFilm(added.film, afterUnmute);
  const addedId = afterText.overlayClips?.find((c) => c.kind === "text")?.id;
  assert.ok(addedId, "added text overlay must exist");
  const layeredWithText = convertFilmToLayeredFilm(afterText);
  const ctxWithText = buildEditContext(layeredWithText, words, [], [], { fps: 30, durationSec: 12 }, words);
  const removed = applyEditProgram(layeredWithText, [{ op: "remove_clip", clipId: addedId! }], ctxWithText);
  assert.deepEqual(removed.rejected, []);
  const afterRemove = convertLayeredFilmToFilm(removed.film, afterText);
  assert.equal(afterRemove.overlayClips, undefined, "remove_clip must delete the added text overlay");

  // 5. remove_clip refuses derived subtitle clips and legacy summary audio clips.
  const bad = validateEditProgram([{ op: "remove_clip", clipId: "clip-sub-0-quick" }], ctxWithText);
  assert.equal(bad.valid, false);
  const badSummary = applyEditProgram(layeredWithText, [{ op: "remove_clip", clipId: "clip-voiceover-spine" }], ctxWithText);
  assert.equal(badSummary.rejected.length, 1);

  // 6. Partial-range add_caption_track on a non-VTT film with repeated words keeps unique IDs, no overlaps, and preserves outside words.
  const manyWords = [
    { word: "the", punctuated_word: "The", start: 0.1, end: 0.4 },
    { word: "the", punctuated_word: "the", start: 1.0, end: 1.5 },
    { word: "lamp", punctuated_word: "lamp", start: 1.6, end: 2.1 },
    { word: "the", punctuated_word: "the", start: 3.0, end: 3.4 },
    { word: "bay", punctuated_word: "bay.", start: 3.5, end: 4.0 },
  ];
  const nonVtt = { ...baseFilm, captions: "bottom" };
  const layeredNonVtt = convertFilmToLayeredFilm(nonVtt);
  const ctxMany = buildEditContext(layeredNonVtt, manyWords, [], [], { fps: 30, durationSec: 12 }, manyWords);
  const partial = applyEditProgram(layeredNonVtt, [{ op: "add_caption_track", fromSec: 0.9, toSec: 2.2 }], ctxMany);
  assert.deepEqual(partial.rejected, []);
  const afterPartial = convertLayeredFilmToFilm(partial.film, nonVtt);
  assert.equal(afterPartial.overlayClips, undefined);
  assert.deepEqual(
    captionWordsForFilm(afterPartial).map((w) => w.text),
    ["The", "the", "lamp", "the", "bay."],
    "partial add_caption_track preserves words outside the edited range",
  );
});
