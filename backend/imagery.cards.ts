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
    goodFor: "painted worlds, illustrated scenes, textured surfaces, and cut-out objects of any colour", notFor: "logos, named brands or artists, unrequested text in the image, or fake realistic pictures of real people",
    use: "pictures and assets in design.json; make each PNG with your own image tool, then aideos_add_picture or aideos pictures add",
    reach: "film", direction: "canvas",
    limits: "Aideos makes no pictures itself. Any colour is allowed; SVG labels over a picture must meet WCAG contrast. The design check verifies provenance, refuses prompts with logos, brands, named artists or unrequested text (unless listed in words), and checks the pixels with OCR for unrequested text.",
  },
  {
    id: "ground/picture", name: "Picture ground",
    does: "One generated picture behind the whole film.",
    goodFor: "any textured surface or painted backdrop behind the whole film", notFor: "busy pictures behind low-contrast labels, logos, named brands or unrequested text",
    use: 'background { "picture": "<id>", "fit": "cover" } in design.json', reach: "film", direction: "canvas",
    limits: "Any colour is allowed; SVG labels over the ground must meet WCAG contrast. The design check verifies provenance, refuses prompts with logos, brands, named artists or unrequested text (unless listed in words), and checks the pixels with OCR for unrequested text. Films requiring a textured ground also check fine surface texture.",
  },
  {
    id: "imagery/svg-art", name: "Drawings made for this film",
    does: "Your own artwork, where every part can move.",
    goodFor: "metaphors, mechanisms, maps, simple figures", notFor: "photographic detail",
    use: "visuals/*.svg, placed by assets in design.json", reach: "film", direction: "canvas",
    limits: "Greys and the one accent colour only.",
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
    use: "aideos_add_clip (or aideos clips add) and aideos_pin_take (or aideos clips pin); aideos design build keeps active pins unless design.json overrides that shot's blocks", reach: "film", direction: "canvas",
    limits: "Aideos makes no video itself. Adjacent shots cannot both play a full-screen clip.",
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
