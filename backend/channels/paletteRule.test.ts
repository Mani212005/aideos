/**
 * File Description: Tests that the SVG single-accent palette limit is a channel or film setting rather than a hard check
 * on every Canvas film: a channel with a `palette: "single-accent"` rule (and existing legacy or bound-theme films) keeps
 * single-accent SVG enforcement, while a film on a channel without that rule (or with `palette: "free"`) builds and checks
 * colourful SVG artwork cleanly.
 * Inputs and outputs: throwaway channels, vision answers, and copies of the pictures-stage fixture with colourful SVG art ->
 * assertions on settled controls, `buildDesign`, `checkFilmDesign` and `renderDesignBrief`.
 * Used by: bun run test / npm test (backend glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { Command } from "commander";
import { environment } from "../env";
import { singleAccentPalette } from "../../src/dl/productionControls";
import { parseFilm } from "../../src/dl/schema";
import { buildDesign } from "../designSpec/build";
import { renderDesignBrief } from "../designSpec/brief";
import { checkFilmDesign } from "../designCheck/designCheck";
import { settleFilm } from "../filmSettings";
import { readFilm } from "../pipeline/filmStore";
import { answersFor as answers } from "../testSupport/visionAnswers";
import { getVideosDir } from "../videoPackageLoader";
import { registerChannelCommands } from "./cli";
import { initChannelProfile, updateChannelRules } from "./store";

const channels = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-palette-rule-"));
const previous = environment.AIDEOS_CHANNELS_DIR;
environment.AIDEOS_CHANNELS_DIR = channels;
initChannelProfile("mono-explainers", "tech-explainer");
updateChannelRules("mono-explainers", () => ({
  ground: { rule: "Greys and one accent colour only.", sets: { palette: "single-accent" } },
}));
initChannelProfile("colourful-stories", "multi-style-lab");

after(() => {
  fs.rmSync(channels, { recursive: true, force: true });
  if (previous === undefined) delete environment.AIDEOS_CHANNELS_DIR;
  else environment.AIDEOS_CHANNELS_DIR = previous;
});

const COLOURFUL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-300 -200 600 400" preserveAspectRatio="xMidYMid meet">
  <g id="label">
    <rect id="sky" x="-220" y="-120" width="440" height="120" rx="12" fill="#38BDF8"/>
    <circle id="sun" cx="120" cy="-65" r="34" fill="#FACC15"/>
    <path id="link" d="M -180 60 Q 0 -10 180 60" stroke="#22C55E" stroke-width="10" fill="none"/>
  </g>
</svg>
`;

// Copies pictures-stage under a fresh id with colourful SVG artwork and optional film overrides.
function colourfulPackage(t: test.TestContext, slug: string, mutate: (film: Record<string, unknown>) => void): { id: string; pkg: string } {
  const id = `${slug}-${process.pid}`;
  const pkg = path.join(getVideosDir(), id);
  fs.cpSync(path.resolve(__dirname, "../testSupport/fixtures/packages/pictures-stage"), pkg, { recursive: true });
  t.after(() => fs.rmSync(pkg, { recursive: true, force: true }));
  const filmPath = path.join(pkg, "film.json");
  const raw = JSON.parse(fs.readFileSync(filmPath, "utf8").split("pictures-stage").join(id)) as Record<string, unknown>;
  mutate(raw);
  fs.writeFileSync(filmPath, JSON.stringify(raw, null, 2));
  fs.writeFileSync(path.join(pkg, "visuals/label.svg"), COLOURFUL_SVG, "utf8");
  return { id, pkg };
}

test("a channel sets the single-accent palette rule via `aideos channel rule`, and the channel rule wins over a film override", async () => {
  initChannelProfile("cli-palette", "tech-explainer");
  const program = new Command();
  registerChannelCommands(program);
  await program.parseAsync(["channel", "rule", "cli-palette", "ground", "Greys and one accent colour only.", "--set", "palette=single-accent"], { from: "user" });

  assert.equal(settleFilm(answers("cli-palette"), undefined).controls?.palette, "single-accent");
  assert.equal(settleFilm(answers("colourful-stories"), undefined).controls?.palette, undefined);
  assert.equal(settleFilm(answers("colourful-stories"), { palette: "single-accent" }).controls?.palette, "single-accent");
  const overridden = settleFilm(answers("mono-explainers"), { palette: "free" });
  assert.equal(overridden.controls?.palette, "single-accent");
  assert.match(overridden.notes.join(), /palette is single-accent, not free: the ground rule of channel "mono-explainers"/);
});

test("singleAccentPalette keeps legacy and bound-theme films locked while freeing new films without a bound theme or rule", () => {
  assert.equal(singleAccentPalette({}), true, "legacy film without own settings keeps single-accent");
  assert.equal(singleAccentPalette({ production: { tempo: "free" }, theme: { accent: "#FF6B00", accentChosen: true } }), true, "bound theme keeps single-accent by default");
  assert.equal(singleAccentPalette({ production: { tempo: "free", palette: "free" }, theme: { accent: "#FF6B00", accentChosen: true } }), false, "explicit palette:free lifts bound-theme lock");
  assert.equal(singleAccentPalette({ production: { tempo: "free" } }), false, "new film with own settings and no bound theme is free");
  assert.equal(singleAccentPalette({ production: { tempo: "free", palette: "single-accent" } }), true, "channel or film rule locks palette");
});

test("real buildDesign run: a channel with the palette rule rejects colourful SVGs, while a film free of the rule builds cleanly", (t) => {
  const lockedControls = settleFilm(answers("mono-explainers"), undefined).controls;
  const freeControls = settleFilm(answers("colourful-stories"), undefined).controls;

  const locked = colourfulPackage(t, "palette-locked", (film) => {
    film.production = lockedControls;
  });
  const lockedStatus = buildDesign(locked.id, "hand-built");
  assert.equal(lockedStatus.state, "failed", "channel with palette:single-accent must reject colourful SVGs");
  assert.ok(
    lockedStatus.findings.some((f) => f.rule === "palette" && f.severity === "error" && /#38BDF8|#FACC15|#22C55E/i.test(f.message)),
    JSON.stringify(lockedStatus.findings),
  );
  assert.match(renderDesignBrief(parseFilm(readFilm(locked.id)!)), /any other grey, and one accent/);

  const free = colourfulPackage(t, "palette-free", (film) => {
    film.production = freeControls;
  });
  const freeStatus = buildDesign(free.id, "hand-built");
  assert.equal(freeStatus.state, "passed", JSON.stringify([...freeStatus.errors, ...freeStatus.findings]));
  const builtFree = readFilm(free.id)!;
  assert.deepEqual(checkFilmDesign(builtFree).findings.filter((f) => f.rule === "palette"), []);
  assert.match(renderDesignBrief(builtFree), /any colour is allowed in SVG artwork/);
});
