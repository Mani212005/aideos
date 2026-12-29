/**
 * File Description: Behavioural tests of the node-graph canvas emitter (native renderer Phase 2, P2.2b) through the public emitter: a flat node-graph film is drawn natively (P2.2c), and since P2.3 one seen through a 3D camera angle too; the flat fixture film emits a valid `aideos.render/5` document whose camera puts every card where `camera.ts`'s `projectBox` puts it on every story frame; a card is ghosted before its node arrives, lit (accent border, lit background, 2% lift) once its shot has held on it, and resting again after; overlapping cards are drawn under every camera angle (P2.8e and P2.8f), except a later card lit alone over its resting earlier card, which is refused with both cards and the shot named (cards that only come close are drawn), a card over more than one earlier card, and a chain of three under a perspective angle; and a label too wide for its card wraps onto a second line with its tag chip on whole units.
 * Inputs and outputs: backend/testSupport/fixtures/packages/node-graph-flat and the fake measurer -> asserted IR values and canvas SVG.
 * Used by: npm test (Node test runner).
 */

import "../testSupport/fixtureVideosDir";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildTimeline, camAt, projectBox, nodeBox } from "../../src/dl/camera";
import { deliveryTimeline } from "../../src/dl/delivery";
import { contrastRatio } from "../../src/dl/endCardLayout";
import { frames } from "../../src/dl/motion";
import type { BackgroundPreset, Film } from "../../src/dl/schema";
import { BACKGROUND_THEMES } from "../../src/dl/tokens";
import { emitRenderIr, nativeSupport, type EmitResult, type NativeFormat } from "./emit";
import { canvasBehindGraph } from "./emitThemeTexture";
import { sampleTrack } from "./emitTracks";
import type { ColorKeyframe, Keyframe, Node } from "./schema";
import { validateRenderIr } from "./validate";
import { fakeMeasurer } from "../testSupport/nativeSceneFilm";

const FIXTURE = path.resolve(__dirname, "../testSupport/fixtures/packages/node-graph-flat/film.json");

/** The synthetic flat node-graph film. */
function film(): Film {
  return JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as Film;
}

/** Emits one format of a node-graph film. */
function emit(f: Film, format: NativeFormat = "long"): EmitResult {
  return emitRenderIr({ film: f, format, svgSources: {}, measure: fakeMeasurer(), resolvePath: (p) => `/repo/${p}` });
}

/** The canvas svg node of a document. */
function canvas(result: EmitResult): Extract<Node, { kind: "svg" }> {
  const node = result.ir.stage.find((n) => n.id === "canvas");
  assert.ok(node && node.kind === "svg", "the stage holds the canvas svg node");
  return node;
}

/** An element track's value at a frame (or the fallback when the element has none). */
function elementAt(node: Extract<Node, { kind: "svg" }>, target: string, property: string, frame: number, fallback: number): number {
  const t = node.elementTracks.find((k) => k.target === target && k.property === property);
  return t ? sampleTrack(t.keyframes as Keyframe[], frame) : fallback;
}

/** A colour track's colour at a frame (hold keyframes, as the emitter writes them). */
function colorAt(node: Extract<Node, { kind: "svg" }>, target: string, property: "fill" | "stroke", frame: number): string {
  const t = node.colorTracks?.find((k) => k.target === target && k.property === property);
  assert.ok(t, `no ${property} track on ${target}`);
  let c: ColorKeyframe = t.keyframes[0];
  for (const k of t.keyframes) if (k.frame <= frame) c = k;
  return c.color;
}

test("the canvas emits a valid /5 document whose camera places every card where camera.ts does", () => {
  // No drift, so the frame scale is 1 through the story and the projection is camera.ts's alone.
  const f = { ...film(), shots: film().shots.map((s) => ({ ...s, drift: false })) } as Film;
  for (const format of ["long", "reel"] as const) {
    const result = emit(f, format);
    assert.equal(result.ir.schema, "aideos.render/5");
    assert.ok(validateRenderIr(result.ir).ok);
    assert.ok(result.files.some((file) => file.path === "visuals/canvas.svg" && "text" in file));
    const size = format === "long" ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 };
    assert.deepEqual(result.ir.scene, size, "the scene is the format, so the cover fit is 1");
    const timeline = buildTimeline(f);
    const story = deliveryTimeline(f, format, { timeline }).storyFrames;
    const cam = result.ir.camera!;
    for (let frame = 0; frame < story; frame++) {
      const c = { x: sampleTrack(cam.centerX, frame), y: sampleTrack(cam.centerY, frame), zoom: sampleTrack(cam.zoom, frame) };
      const want = camAt(f, timeline, frame, size);
      for (const node of f.canvas.nodes) {
        const box = projectBox(nodeBox(node), want, size);
        const x = size.width / 2 + (node.x - c.x) * c.zoom;
        const y = size.height / 2 + (node.y - c.y) * c.zoom;
        assert.ok(Math.abs(x - box.x) < 1e-6 && Math.abs(y - box.y) < 1e-6 && Math.abs(node.w * c.zoom - box.w) < 1e-6, `${format} frame ${frame}: ${node.id} at (${x}, ${y}), camera.ts (${box.x}, ${box.y})`);
      }
    }
  }
});

test("a card is ghosted before its node arrives, lit once its shot holds on it, and resting again after", () => {
  const f = film();
  const node = canvas(emit(f));
  const index = f.canvas.nodes.findIndex((n) => n.id === "unet-bottleneck");
  const k = `node-${index}`;
  const timeline = buildTimeline(f);
  const lit = timeline.find((t) => t.shot.id === "bottleneck")!;
  const after = timeline.find((t) => t.shot.id === "attention")!;
  // Before its first shot the card is ghosted at 0.35 with the dim white border.
  assert.equal(elementAt(node, k, "opacity", 0, 1), 0.35);
  assert.equal(colorAt(node, `${k}-border`, "stroke", 0), "#FFFFFF14");
  // Held on alone past the 700 ms light-up: the accent border, the lit background and the 2% lift.
  const held = lit.from + Math.ceil(frames(700, f.fps));
  assert.equal(colorAt(node, `${k}-border`, "stroke", held), "#635BFF");
  assert.equal(elementAt(node, `${k}-bg-live`, "opacity", held, 0), 1);
  assert.equal(elementAt(node, `${k}-bg`, "opacity", held, 1), 0);
  assert.equal(elementAt(node, k, "scale", held, 1), 1.02);
  assert.equal(elementAt(node, k, "opacity", held, 1), 1, "it has arrived");
  // Two shots later it rests: no lift, the resting background, a white border.
  const rest = after.from + Math.ceil(frames(700, f.fps));
  assert.equal(elementAt(node, k, "scale", rest, 0), 1);
  assert.equal(elementAt(node, `${k}-bg`, "opacity", rest, 0), 1);
  assert.equal(colorAt(node, `${k}-border`, "stroke", rest), "#FFFFFF29");
});

test("a label too wide for its card wraps onto a second line, and the tag chip sits on whole units", () => {
  const f = film();
  const svg = emit(f).files.find((file) => file.path === "visuals/canvas.svg");
  assert.ok(svg && "text" in svg);
  const index = f.canvas.nodes.findIndex((n) => n.id === "unet-bottleneck");
  const label = new RegExp(`<g id="node-${index}-label"[^>]*>(.*?)</g>`).exec(svg.text);
  assert.ok(label, "the label group");
  const lines = [...label[1].matchAll(/<text x="[^"]+" y="([^"]+)">([^<]+)<\/text>/g)];
  assert.deepEqual(lines.map((m) => m[2]), ["Multiscale", "Bottleneck"]);
  assert.ok(lines.every((m) => Number.isInteger(Number(m[1]))), "baselines on whole units");
  const chip = new RegExp(`<rect id="node-${index}-chip" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"`).exec(svg.text);
  assert.ok(chip && chip.slice(1).every((v) => Number.isInteger(Number(v))), "the chip box is snapped to whole units");
});

// Slices 5c and 5d (P2.8): overlapping cards are drawn natively (a later card's backdrop blur blurs the earlier card under it,
// measured at 0.995 and up in both formats by node_graph_blur.journey.ts on a flat camera, under the four perspective angles, and as
// a chain of three on a flat camera). The cases below the bar or not measured stay refused with a precise reason: the later card
// lit alone over its resting earlier card (0.9945 to 0.9949 against Remotion), a card over more than one earlier card, and a
// chain of three under a perspective angle.
test("overlapping node-graph cards are drawn, except a later card lit alone over its resting earlier card and unmeasured clusters", () => {
  const cases = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../testSupport/fixtures/packages/node-graph-cases/film.json"), "utf8")) as Film;
  assert.deepEqual(nativeSupport(cases, "long"), []);
  const overlapped = { ...cases, canvas: { ...cases.canvas, nodes: cases.canvas.nodes.map((nd) => (nd.id === "front" ? { ...nd, y: 80 } : nd)) } } as Film;
  for (const format of ["long", "reel"] as const) {
    const reasons = nativeSupport(overlapped, format);
    assert.deepEqual(reasons, ['the node-graph card "front" is lit alone over the overlapped card "back" in shot "front-lit", which is not supported']);
  }
  // Without a shot that lights the later card alone, the overlapping cards are drawn.
  const drawn = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../testSupport/fixtures/packages/node-graph-overlap/film.json"), "utf8")) as Film;
  for (const format of ["long", "reel"] as const) assert.deepEqual(nativeSupport(drawn, format), []);
  // Overlapping cards under every other camera angle are drawn too (slice 5d measures them), set on the theme or on a shot.
  for (const angle of ["isometric", "orbit", "cinematic-tilt", "low-angle"]) {
    const themed = { ...drawn, theme: { ...drawn.theme, cameraAngle: angle } } as Film;
    const perShot = { ...drawn, shots: drawn.shots.map((s) => (s.id === "overlap" ? { ...s, cameraAngle: angle } : s)) } as Film;
    for (const film of [themed, perShot]) for (const format of ["long", "reel"] as const) assert.deepEqual(nativeSupport(film, format), []);
  }
  // A card over more than one earlier card is not drawn: no such cluster is measured against Remotion.
  const nested = { ...drawn, canvas: { ...drawn.canvas, nodes: [...drawn.canvas.nodes, { id: "top", label: "Head", sub: "Final", x: 120, y: 120, w: 220, h: 100 }] } } as Film;
  for (const format of ["long", "reel"] as const) {
    const reasons = nativeSupport(nested, format);
    assert.deepEqual(reasons, ['the node-graph card "top" lies over more than one earlier card ("back", "front"), which is not supported']);
  }
  // A chain of three is drawn on a flat camera and refused under a perspective angle (measured on a flat camera only).
  const chain = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../testSupport/fixtures/packages/node-graph-overlap-chain/film.json"), "utf8")) as Film;
  const chainOrbit = { ...chain, shots: chain.shots.map((s) => (s.id === "chain" ? { ...s, cameraAngle: "orbit" } : s)) } as Film;
  for (const format of ["long", "reel"] as const) {
    assert.deepEqual(nativeSupport(chain, format), []);
    assert.deepEqual(nativeSupport(chainOrbit, format), ['the node-graph card "third" ends a chain of three overlapping cards seen through the "orbit" camera: a chain of three is only supported on a flat or top-down camera']);
  }
});

/** Parses `#RRGGBB` or `#RRGGBBAA` into RGBA channels (0..255, alpha 0..1). */
function hexToRgba(hex: string): [number, number, number, number] {
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return [n(1), n(3), n(5), hex.length === 9 ? n(7) / 255 : 1];
}

/** Composites `#RRGGBB[AA]` over opaque `#RRGGBB` into `#RRGGBB`. */
function over(fg: string, bg: string): string {
  const [fr, fgC, fb, fa] = hexToRgba(fg);
  const [br, bgC, bb] = hexToRgba(bg);
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0").toUpperCase();
  return `#${h(fr * fa + br * (1 - fa))}${h(fgC * fa + bgC * (1 - fa))}${h(fb * fa + bb * (1 - fa))}`;
}

/** Reads the stop colours of an SVG linearGradient as `#RRGGBBAA`. */
function gradientStops(svg: string, id: string): string[] {
  const m = new RegExp(`<linearGradient id="${id}"[^>]*>(.*?)</linearGradient>`).exec(svg);
  assert.ok(m, `missing linearGradient #${id}`);
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0").toUpperCase();
  return [...m[1].matchAll(/stop-color="rgb\((\d+),\s*(\d+),\s*(\d+)\)"\s+stop-opacity="([^"]+)"/g)].map(
    ([, r, g, b, a]) => `#${h(Number(r))}${h(Number(g))}${h(Number(b))}${h(Number(a) * 255)}`,
  );
}

test("light-theme node graphs derive theme colours with WCAG >= 4.5:1 contrast in dimmed, idle and lit states and non-white link dashes", () => {
  // Short 3-shot cut of the fixture so all 3 light presets x 5 accents x 3 states run well under 1s.
  const full = film();
  const base = {
    ...full,
    production: { ...full.production, cta: "off" as const },
    canvas: {
      nodes: full.canvas.nodes.slice(0, 3),
      edges: full.canvas.edges.slice(0, 2),
    },
    shots: [
      { ...full.shots[0], id: "s0", dur: 2, look: full.canvas.nodes[0].id, stage: "none" as const },
      { ...full.shots[0], id: "s1", dur: 2, look: full.canvas.nodes[1].id, stage: "none" as const },
      { ...full.shots[0], id: "s2", dur: 2, look: full.canvas.nodes[2].id, stage: "none" as const },
    ],
  } as Film;
  const timeline = buildTimeline(base);
  const index = 1;
  const k = `node-${index}`;
  const lit = timeline[1];
  const after = timeline[2];
  const framesByState = {
    dimmed: 0,
    lit: lit.from + Math.ceil(frames(700, base.fps)),
    idle: after.from + Math.ceil(frames(700, base.fps)),
  } as const;

  const lightPresets: BackgroundPreset[] = ["paper-white", "parchment", "dot-grid"];
  const accents = ["#635BFF", "#FF6B00", "#10B981", "#00D2D3", "#F59E0B"];
  for (const preset of lightPresets) {
    const theme = BACKGROUND_THEMES[preset];
    for (const accent of accents) {
      const f = { ...base, accent, theme: { ...base.theme, background: preset, accent } } as Film;
      const res = emit(f, "long");
      assert.ok(validateRenderIr(res.ir).ok);
      const node = canvas(res);
      const svgFile = res.files.find((file) => file.path === "visuals/canvas.svg");
      assert.ok(svgFile && "text" in svgFile);
      const svg = svgFile.text;

      // Edges and live packet dashes must not be white on light themes.
      assert.ok(!/id="edge-0-(?:base|off)"[^>]*stroke="rgb\(255,\s*255,\s*255\)"/.test(svg), `${preset}: edge base/off must not be white`);
      const pkLive = /id="edge-0-pk-live"[^>]*stroke="([^"]+)"/.exec(svg);
      assert.ok(pkLive, `${preset}: missing edge-0-pk-live`);
      assert.notEqual(pkLive[1].toUpperCase(), "#FFFFFF", `${preset}: active link dashes must not be white`);
      assert.ok(contrastRatio(pkLive[1], theme.canvas) >= 4.5, `${preset}/${accent}: active link dash ${pkLive[1]} lacks 4.5:1 contrast on ${theme.canvas}`);

      const bgStopsByState = {
        dimmed: gradientStops(svg, `${k}-bg-dim-g`),
        idle: gradientStops(svg, `${k}-bg-g`),
        lit: gradientStops(svg, `${k}-bg-live-g`),
      };
      const canvasBgs = [theme.canvas, canvasBehindGraph(theme, theme.canvas)];

      for (const state of ["dimmed", "idle", "lit"] as const) {
        const frame = framesByState[state];
        const cardOpacity = elementAt(node, k, "opacity", frame, 1);
        assert.equal(cardOpacity, 1, `${preset}/${accent} ${state}: light card stays opaque so dimmed text keeps contrast`);
        const cardBgs = canvasBgs.flatMap((cBg) => bgStopsByState[state].map((stop) => over(stop, cBg)));
        const labelColor = colorAt(node, `${k}-label`, "fill", frame);
        const subColor = colorAt(node, `${k}-sub`, "fill", frame);
        const chipFill = colorAt(node, `${k}-chip`, "fill", frame);
        const chipText = colorAt(node, `${k}-chip-text`, "fill", frame);
        for (const bg of cardBgs) {
          const labelRatio = contrastRatio(over(labelColor, bg), bg);
          const subRatio = contrastRatio(over(subColor, bg), bg);
          const chipBg = over(chipFill, bg);
          const chipRatio = contrastRatio(over(chipText, chipBg), chipBg);
          assert.ok(labelRatio >= 4.5, `${preset}/${accent} ${state}: label ${labelColor} on ${bg} contrast ${labelRatio.toFixed(2)} < 4.5`);
          assert.ok(subRatio >= 4.5, `${preset}/${accent} ${state}: sub ${subColor} on ${bg} contrast ${subRatio.toFixed(2)} < 4.5`);
          assert.ok(chipRatio >= 4.5, `${preset}/${accent} ${state}: chip ${chipText} on ${chipBg} contrast ${chipRatio.toFixed(2)} < 4.5`);
        }
      }
    }
  }
});

test("light-theme node-graph card text fits inside every card box in both long and reel formats", () => {
  const paper = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../testSupport/fixtures/packages/node-graph-paper/film.json"), "utf8")) as Film;
  const dots = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../testSupport/fixtures/packages/node-graph-dots/film.json"), "utf8")) as Film;
  const parchmentLongText = {
    ...paper,
    theme: { ...paper.theme, background: "parchment" },
    canvas: {
      ...paper.canvas,
      nodes: paper.canvas.nodes.map((nd, i) => (i === 2 ? { ...nd, label: "Multiscale Attention Bottleneck Layer", sub: "Downsample -> Cross-Attend -> Upsample" } : nd)),
    },
  } as Film;

  for (const f of [paper, dots, parchmentLongText]) {
    for (const format of ["long", "reel"] as const) {
      const res = emit(f, format);
      const svgFile = res.files.find((file) => file.path === "visuals/canvas.svg");
      assert.ok(svgFile && "text" in svgFile);
      const svg = svgFile.text;
      f.canvas.nodes.forEach((nd, i) => {
        const innerTop = nd.y + 1;
        const innerBottom = nd.y + nd.h - 1;
        const innerLeft = nd.x + 1;
        const innerRight = nd.x + nd.w - 1;

        const chip = new RegExp(`<rect id="node-${i}-chip" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"`).exec(svg);
        assert.ok(chip, `${f.id} ${format}: missing chip for ${nd.id}`);
        const [cx, cy, cw, ch] = chip.slice(1).map(Number);
        assert.ok(cx >= innerLeft && cx + cw <= innerRight, `${f.id} ${format} ${nd.id}: chip horizontal overflow`);
        assert.ok(cy >= innerTop && cy + ch <= innerBottom, `${f.id} ${format} ${nd.id}: chip vertical overflow`);

        for (const part of ["label", "sub"] as const) {
          if (part === "sub" && !nd.sub) continue;
          const group = new RegExp(`<g id="node-${i}-${part}"[^>]*font-size="([^"]+)"[^>]*>(.*?)</g>`).exec(svg);
          assert.ok(group, `${f.id} ${format}: missing ${part} for ${nd.id}`);
          const fontSize = Number(group[1]);
          const lines = [...group[2].matchAll(/<text x="([^"]+)" y="([^"]+)">([^<]+)<\/text>/g)];
          assert.ok(lines.length > 0, `${f.id} ${format}: empty ${part} for ${nd.id}`);
          for (const line of lines) {
            const x = Number(line[1]);
            const baseline = Number(line[2]);
            // Fake measurer descent is 0.2 * size; ensure every line baseline + descent stays strictly inside the card.
            const bottom = baseline + Math.ceil(fontSize * 0.2);
            assert.ok(x >= innerLeft && x < innerRight, `${f.id} ${format} ${nd.id} ${part}: x=${x} outside [${innerLeft}, ${innerRight}]`);
            assert.ok(baseline >= innerTop && bottom <= innerBottom, `${f.id} ${format} ${nd.id} ${part}: bottom=${bottom} exceeds card bottom=${innerBottom} (label="${nd.label}", sub="${nd.sub}")`);
          }
        }
      });
    }
  }
});

test("dark-theme node graphs keep the exact existing dark styling and unscaled card metrics", () => {
  for (const slug of ["node-graph-flat", "node-graph-blueprint", "node-graph-charcoal"]) {
    const f = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../testSupport/fixtures/packages/${slug}/film.json`), "utf8")) as Film;
    const res = emit(f, "long");
    const node = canvas(res);
    const svgFile = res.files.find((file) => file.path === "visuals/canvas.svg");
    assert.ok(svgFile && "text" in svgFile);
    const svg = svgFile.text;
    assert.ok(svg.includes('stop-color="rgb(22, 26, 36)" stop-opacity="0.878"'), `${slug}: keeps resting dark gradient`);
    assert.ok(!svg.includes("bg-dim-g"), `${slug}: does not emit light-theme dimmed background gradient`);
    assert.ok(/id="edge-0-pk-live"[^>]*stroke="#FFFFFF"/.test(svg), `${slug}: keeps white live packet dashes`);
    assert.ok(/id="node-0-label"[^>]*font-size="18"/.test(svg), `${slug}: keeps unscaled 18px label font`);
    assert.ok(/id="node-0-sub"[^>]*font-size="10\.5"/.test(svg), `${slug}: keeps unscaled 10.5px subtitle font`);
    assert.equal(elementAt(node, "node-2", "opacity", 0, 1), 0.35, `${slug}: keeps 0.35 unarrived group opacity`);
  }
});
