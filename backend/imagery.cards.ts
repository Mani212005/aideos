/**
 * File Description: Tool cards of what a film can show that was not drawn for it in SVG: generated and real pictures,
 * callouts, clips and footage, and the two planning aids (blocking and the prompt pack).
 * Inputs and outputs: none (data) -> tool cards.
 * Used by: backend/toolbox/catalog.ts.
 */

import type { ToolCard } from "../src/toolbox/card";

export const IMAGERY_CARDS: readonly ToolCard[] = [
  {
    id: "look/painted-stage", name: "Painted or pictured world",
    does: "A full picture as the stage, with cut-out objects that move on it.",
    goodFor: "dark stone, slate, cloth or wood, and plain objects with one accent colour", notFor: "bright or many-coloured pictures, people, open skies: the design check refuses them today",
    use: "pictures and assets in design.json; make each PNG with your own image tool, then aideos_add_picture or aideos pictures add",
    reach: "film", direction: "canvas",
    limits: "Aideos makes no pictures itself. About one ground and 8 objects. The design check keeps pictures close to the near-black canvas, with the accent as the only strong colour, and refuses prompts with people, brands or text.",
  },
  {
    id: "ground/picture", name: "Picture ground",
    does: "One generated picture behind the whole film.",
    goodFor: "dark stone, slate, cloth or wood with real texture", notFor: "bright, colourful or crowded pictures",
    use: 'background { "picture": "<id>", "fit": "cover" } in design.json', reach: "film", direction: "canvas",
    limits: "One empty surface with fine texture. The design check keeps pictures close to the near-black canvas, with the accent as the only strong colour, and refuses prompts with people, brands or text.",
  },
  {
    id: "imagery/svg-art", name: "Drawings made for this film",
    does: "Your own artwork, where every part can move.",
    goodFor: "metaphors, mechanisms, maps, simple figures", notFor: "photographic detail",
    use: "visuals/*.svg, placed by assets in design.json", reach: "film", direction: "canvas",
    limits: "Any colour by default; a channel rule, bound theme or production.palette \"single-accent\" limits SVGs to greys and one accent.",
  },
  {
    id: "imagery/exhibit", name: "Real document",
    does: "A real page, post or screenshot, with a push into one part and boxes on it.",
    goodFor: "proof: papers, charts, headlines, screens", notFor: "invented or edited evidence",
    use: "aideos pictures exhibit, then exhibits { focus, highlights } in design.json", reach: "film", direction: "canvas",
    limits: "Needs its web address, publisher and date for the credit line. Not on the 3D character stage.",
  },
  {
    id: "imagery/callout", name: "Callout on a picture",
    does: "A leader line and label that land on one part of a picture, on its word.",
    goodFor: "naming parts of a painted or photographed thing", notFor: "a caption for the whole picture",
    use: "an SVG with data-callout and data-anchor over the picture in design.json", reach: "film", direction: "canvas",
  },
  {
    id: "imagery/own-clip", name: "Video clip you make",
    does: "A moving shot from your own video tool or camera.",
    goodFor: "living faces, water, crowds, weather", notFor: "exact diagrams",
    use: `aideos_add_clip, then in design.json give the shot "stage": "frame" and one block { "c": "AnalogyInset", "caption": "...", "src": "<the take's file>", "fullScreenHero": true }`, reach: "by-hand", direction: "canvas",
    limits: "Aideos makes no video itself. Do not rely on aideos_pin_take: the next design build drops the pin. No film has gone through this route end to end yet.",
  },
  {
    id: "imagery/gpu-clip", name: "GPU clip",
    does: "A short photographic clip made on the owner's GPU computer.",
    goodFor: "a few cinematic seconds without another tool", notFor: "any film today",
    use: "broll: true on aideos_produce_film, which only a template film (design: templates) reads", reach: "none", direction: "canvas",
    limits: "A film with a look plan never asks for one, and its prompt always asks for near-black and violet light.",
  },
  {
    id: "imagery/owner-footage", name: "The owner's own footage",
    does: "Cuts and layers video the owner filmed or recorded on screen.",
    goodFor: "talking to camera, demos, travel", notFor: "a shot nobody filmed",
    use: "the owner uploads it in the Studio; then aideos_edit_film", reach: "by-hand", direction: "canvas",
  },
  {
    id: "camera/blocking", name: "Grey-box plan of a shot",
    does: "A plain 3D mock-up to find the angle before anything is painted.",
    goodFor: "faces, crowds, difficult angles, steady places across pictures", notFor: "flat graphic films",
    use: "aideos_blocking_check, then aideos_blocking_render with your scene; in a shell, aideos blocking render <scene.json>", reach: "film",
    limits: "A guide for your image tool; it is never seen in the film.",
  },
  {
    id: "imagery/prompt-pack", name: "Prompt pack",
    does: "Ready prompts for every shot's pictures, clips and sounds.",
    goodFor: "a film made of generated pictures or clips that must match", notFor: "films drawn in SVG",
    use: "aideos_prompt_pack", reach: "film",
  },
];
