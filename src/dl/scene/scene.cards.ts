/**
 * File Description: Tool cards of the vector scene and the 3D character stage: the two looks, the stage's shading and
 * light, SVG motion, the scene camera, characters and their acting.
 * Inputs and outputs: none (data) -> tool cards.
 * Used by: backend/toolbox/catalog.ts.
 */

import type { ToolCard } from "../../toolbox/card";
import { SVG_EASINGS } from "./animationProperties";
import type { StageTreatment } from "./materials/treatment";

/** One card per shading of the 3D character stage. */
export const TREATMENT_CARDS = {
  "cel-v1": {
    id: "light/cel", name: "Cel shading",
    does: "Flat cartoon light with ink outlines on 3D characters.",
    goodFor: "friendly characters, comics, children's stories", notFor: "realism or dread",
    use: 'treatment "cel-v1" in look.json and design.json (aideos.design/2)', reach: "film", direction: "canvas",
    limits: "3D character stage only.",
  },
  "dots-v1": {
    id: "light/dots", name: "Print dots",
    does: "Draws the 3D stage in halftone dots, like an old comic or newspaper.",
    goodFor: "memories, flashbacks, newsprint, a change of world for one shot", notFor: "small details or full colour",
    use: 'treatment "dots-v1" in both look.json and design.json, or the same stageTreatment on one shot in both', reach: "film", direction: "canvas",
    limits: "3D character stage only.",
  },
} satisfies Record<StageTreatment, ToolCard>;

export const SCENE_CARDS: readonly ToolCard[] = [
  {
    id: "look/vector-scene", name: "Drawn vector scene",
    does: "One continuous drawn world in SVG, where objects change instead of cutting away.",
    goodFor: "how things work, journeys, maps, clean illustrated stories", notFor: "texture-rich, painted or photographic worlds",
    use: 'direction "canvas": look.json, then design.json and visuals/*.svg, then aideos design build', reach: "film", direction: "canvas",
    limits: "You draw every part, in greys and the one accent colour. One stage for the whole film.",
  },
  {
    id: "look/character-stage", name: "3D character stage",
    does: "A 3D stage where a character acts and an object really changes hands.",
    goodFor: "stories about someone, messages, handing over, being chosen or missed", notFor: "data, or films with nobody in them",
    use: 'look.json schema "aideos.look/2" with renderer "three", then design.json schema "aideos.design/2"', reach: "film", direction: "canvas",
    limits: "One action exists today: catching a paper glider.",
  },
  {
    id: "light/lit-stage", name: "Lit 3D stage",
    does: "Real soft shadows and film-like light on the 3D character stage.",
    goodFor: "weight, drama, evening light, tenderness", notFor: "flat graphic films",
    use: "scene.lit { backdropDepth, softness, shadowStrength, exposure } in film.json after the design build", reach: "by-hand", direction: "canvas",
    limits: "Needs the Vulkan renderer, and cel shading. The design file has no field for it yet, so the next design build refuses the edit.",
  },
  {
    id: "light/flat", name: "Drawn light",
    does: "No light model: any glow, shade or shadow is drawn into the artwork.",
    goodFor: "graphic, clean or paper-like films; full control over every glow", notFor: "objects that should feel solid",
    use: "gradients and shapes in visuals/*.svg", reach: "film", direction: "canvas",
  },
  {
    id: "ground/drawn", name: "Drawn ground",
    does: "Your own backdrop in SVG: stone, sky, floorboards, a map.",
    goodFor: "giving the film its own place", notFor: "photographic detail",
    use: 'background { "file": "visuals/<name>.svg" } in design.json', reach: "film", direction: "canvas",
    limits: "Greys and the accent only today. Without texture it wants one line in `why`, unless the owner asked for a plain ground. The strip under the picture keeps the colour of film.theme.background, so pick a light theme for a light ground.",
  },
  {
    id: "ground/plain", name: "Plain ground on purpose",
    does: "The bare near-black canvas, chosen and explained.",
    goodFor: "strict typography, product films, emptiness that means something", notFor: "a film that simply has no ground yet",
    use: 'background { "plain": "<why>" } in design.json', reach: "film", direction: "canvas",
    limits: "For any other flat colour, use your own backdrop with one rectangle in it.",
  },
  {
    id: "motion/svg-clips", name: "Animated drawings",
    does: "Moves, scales, turns, fades or draws on any part of a drawing, on a spoken word.",
    goodFor: "building a diagram, a journey, cause and effect", notFor: "soft organic movement such as cloth or water",
    use: "clips in design.json: targets, property, from, to, start and end cues", options: SVG_EASINGS, reach: "film", direction: "canvas",
    limits: "A clip starts from the value the one before it left.",
  },
  {
    id: "motion/still", name: "Stillness",
    does: "Holds the picture while only the voice moves.",
    goodFor: "a hard fact, grief, fear, a joke that needs a beat", notFor: "more than a few seconds at a time",
    use: "leave a gap between clips; the export gate names holds that run too long", reach: "film",
    limits: "The checks refuse a picture that holds unchanged for more than about 2.5 seconds.",
  },
  {
    id: "camera/scene-camera", name: "Travelling camera",
    does: "One camera that glides through the scene and lands on what is spoken about.",
    goodFor: "guiding the eye, big pull-outs at a payoff", notFor: "hard cuts or shock",
    use: "camera poses in look.json, then camera [{ at, center, zoom, focus }] in design.json", reach: "film", direction: "canvas",
    limits: "Leave easing off, or the camera stops at every pose.",
  },
  {
    id: "camera/slow-push", name: "Slow push while holding",
    does: "Creeps closer during every hold, so a still picture stays alive.",
    goodFor: "tension, intimacy, long sentences", notFor: "films that already move a lot",
    use: "holdPush 0.01 to 0.03 in design.json", reach: "film", direction: "canvas",
    limits: "Needs camera poses.",
  },
  {
    id: "camera/fixed", name: "Fixed camera",
    does: "The frame never moves; everything happens inside it.",
    goodFor: "theatre, comedy, one object changing, unease", notFor: "large worlds",
    use: "two camera poses in design.json with the same center and almost the same zoom (1 to 1.01); on the 3D character stage, leave camera out", reach: "film", direction: "canvas",
    limits: "The checks refuse a camera that is missing on a drawn scene, or that never moves at all.",
  },
  {
    id: "transitions/carry-over", name: "Carry an object over",
    does: "The same object stays and becomes the next idea.",
    goodFor: "explanations and stories with one thread", notFor: "a jump in time or place",
    use: "cast and carries in look.json; its clips continue in the next shot", reach: "film", direction: "canvas",
  },
  {
    id: "characters/library", name: "Characters",
    does: "People drawn from data, who look the same in every shot and film.",
    goodFor: "a host, a hero, someone to care about", notFor: "abstract topics where a face distracts",
    use: "name one in look.json performances; aideos character sheet <id> shows them", reach: "film", direction: "canvas",
    limits: "They live on the 3D character stage.",
  },
  {
    id: "characters/new", name: "A new character",
    does: "Your own character: body, face, clothes and colours as a data file.",
    goodFor: "a film whose hero does not exist yet", notFor: "a face seen for two seconds",
    use: "characters/<id>.character.json in the film's folder, then aideos character check --stamp and aideos character sheet", reach: "film", direction: "canvas",
    limits: "Guide: characters/README.md. Needs a shell.",
  },
  {
    id: "characters/objects", name: "An object as the hero",
    does: "One thing we follow all the way: a coin, a letter, a drop of water.",
    goodFor: "processes, money, machines, fables", notFor: "stories that need a face",
    use: "the first cast item in look.json", reach: "film",
  },
];
