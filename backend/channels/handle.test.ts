/**
 * File Description: Covers whose handle a film's end card shows, and that a card without one leaves the line out.
 * Inputs and outputs: throwaway channel profiles and film packages -> the handle found, and the end card of the Render IR.
 * Used by: npm test.
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { afterEach } from "node:test";
import { emitRenderIr } from "../renderIr/emit";
import { fakeMeasurer, nativeSceneFilm, NATIVE_SVG_SOURCES } from "../testSupport/nativeSceneFilm";
import { getVideosDir } from "../videoPackageLoader";
import { END_CARD_HANDLE_ENV, endCardHandle } from "./handle";
import { getChannelsDir, initChannelProfile } from "./store";

afterEach(() => fs.rmSync(getChannelsDir(), { recursive: true, force: true }));

// Writes a film package that names the channel it was approved on, or none.
function packageOn(slug: string, channel?: string): string {
  const dir = path.join(getVideosDir(), slug);
  fs.mkdirSync(dir, { recursive: true });
  if (channel) fs.writeFileSync(path.join(dir, "approval.json"), JSON.stringify({ film: slug, channel }));
  return slug;
}

test("a film shows the handle of its own channel, and none when that channel has none", () => {
  initChannelProfile("lab", "tech-explainer", { youtubeHandle: "@lab" });
  initChannelProfile("tales", "tech-explainer", { youtubeHandle: "@tales" });
  initChannelProfile("quiet", "tech-explainer");
  assert.equal(endCardHandle(packageOn("handle-lab", "lab")), "@lab");
  assert.equal(endCardHandle(packageOn("handle-tales", "tales")), "@tales");
  assert.equal(endCardHandle(packageOn("handle-quiet", "quiet")), "");
});

test("a film without a channel shows the only handle on this machine, and never guesses between two", () => {
  const film = packageOn("handle-old");
  assert.equal(endCardHandle(film), "", "a fresh clone names nobody");
  initChannelProfile("lab", "tech-explainer", { youtubeHandle: "@lab" });
  initChannelProfile("quiet", "tech-explainer");
  assert.equal(endCardHandle(film), "@lab");
  initChannelProfile("tales", "tech-explainer", { youtubeHandle: "@tales" });
  assert.equal(endCardHandle(film), "");
});

test("an end card without a handle leaves the line out and is shorter", () => {
  const card = (handle: string) => {
    const { ir } = emitRenderIr({ film: nativeSceneFilm(), format: "long", svgSources: NATIVE_SVG_SOURCES, measure: fakeMeasurer(), resolvePath: (p) => `/repo/${p}`, endCardHandle: handle });
    const node = ir.overlay.find((item) => item.kind === "endCard");
    assert.ok(node?.kind === "endCard");
    return { handle: node.copy.handle.trim(), height: node.layout.long!.card.h };
  };
  const named = card("@lab"), unnamed = card("");
  assert.equal(named.handle, "@lab");
  assert.equal(unnamed.handle, "");
  assert.ok(unnamed.height < named.height);
});

test("AIDEOS_END_CARD_HANDLE carries an explicit handle into an isolated run with no channels", () => {
  const film = packageOn("handle-isolated", "missing-channel");
  assert.equal(endCardHandle(film), "");
  const previous = process.env[END_CARD_HANDLE_ENV];
  try {
    process.env[END_CARD_HANDLE_ENV] = " @real_channel ";
    assert.equal(endCardHandle(film), "@real_channel");
    process.env[END_CARD_HANDLE_ENV] = "";
    assert.equal(endCardHandle(film), "");
  } finally {
    if (previous === undefined) delete process.env[END_CARD_HANDLE_ENV];
    else process.env[END_CARD_HANDLE_ENV] = previous;
  }
});
