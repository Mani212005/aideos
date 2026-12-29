/**
 * File Description: Tool cards of the choices src/dl/schema.ts defines: the six grounds, the blocks a shot can carry, the
 * node-graph board, on-screen type and burned-in captions. The tables are typed by the schema's own ids.
 * Inputs and outputs: none (data) -> tool cards.
 * Used by: backend/toolbox/catalog.ts.
 */

import type { ToolCard } from "../toolbox/card";
import { cameraAngleSchema, INSET_BLOCKS, type BackgroundPreset, type Block } from "./schema";
import { ACCENT_CHOICES } from "../projectTheme";
import { STYLE_RECIPES } from "../styleRecipes";

// Says how a theme gets into a film: by the approval step when a tested style uses it, else by hand.
function themeUse(theme: BackgroundPreset): Pick<ToolCard, "use" | "reach" | "direction" | "partOf"> {
  const style = STYLE_RECIPES.find((recipe) => recipe.canvasTheme === theme);
  return {
    use: style ? `approve the style "${style.id}", or film.theme.background` : "film.theme.background. No style of the approval step has it, so set it in film.json or in the Studio Look lens",
    reach: style ? "film" : "by-hand", direction: "canvas", partOf: "ground/themes",
  };
}

const PAPER_LIMIT = "Its paper texture draws as a flat tone today.";

/** One card per film.theme.background preset. */
export const GROUND_CARDS = {
  "smooth-dark": {
    id: "ground/smooth-dark", name: "Smooth dark",
    does: "A near-black matte studio with nothing on it.",
    goodFor: "glowing diagrams, code, night scenes, one bright object in the dark",
    notFor: "warm, daylight, historical or children's stories; most earlier films already look like this",
    ...themeUse("smooth-dark"),
    limits: "It draws no texture. A film with drawings in visuals/ still names its own `background` in design.json.",
  },
  "paper-white": {
    id: "ground/paper-white", name: "Paper white",
    does: "Bright warm-white paper with dark ink.",
    goodFor: "daylight explainers, maths, essays, charts, anything that should feel open and calm",
    notFor: "glowing or night scenes", ...themeUse("paper-white"), limits: PAPER_LIMIT,
  },
  parchment: {
    id: "ground/parchment", name: "Parchment",
    does: "Aged cream paper with brown-black ink.",
    goodFor: "history, letters, books, philosophy, old maps, folk tales",
    notFor: "modern product or developer stories", ...themeUse("parchment"), limits: PAPER_LIMIT,
  },
  blueprint: {
    id: "ground/blueprint", name: "Blueprint",
    does: "Deep navy drafting paper with a fine white grid.",
    goodFor: "machines, buildings, infrastructure, how something is built",
    notFor: "human or emotional stories", ...themeUse("blueprint"),
    limits: "The grid is drawn on node-graph films; a scene film draws its own ground.",
  },
  charcoal: {
    id: "ground/charcoal", name: "Charcoal",
    does: "Soft dark slate paper with silver ink.",
    goodFor: "serious or quiet stories that need dark without pure black",
    notFor: "bright, playful or children's films", ...themeUse("charcoal"), limits: PAPER_LIMIT,
  },
  "dot-grid": {
    id: "ground/dot-grid", name: "Dot grid",
    does: "Off-white notebook page with fine dots that show the camera moving.",
    goodFor: "maps of ideas, systems, planning, notebook-style lessons",
    notFor: "painted or realistic worlds", ...themeUse("dot-grid"),
    limits: "The dots are drawn on node-graph films; a scene film draws its own ground.",
  },
} satisfies Record<BackgroundPreset, ToolCard>;

/** Where every block goes. */
const BLOCK_USE = (name: Block["c"]) => `{"c": "${name}", ...} in design.json shots.<id>.blocks`;

/** The blocks that stand beside the scene in the inset region; the schema refuses any other block there. */
const isInset = (name: Block["c"]) => (INSET_BLOCKS as readonly string[]).includes(name);

// Builds the card of one block. Its id is its plain title, under type for words and imagery for pictures of data.
function blockCard(area: "type" | "imagery", name: Block["c"], title: string, does: string, goodFor: string, notFor: string, more: Partial<ToolCard> = {}): ToolCard {
  const use = isInset(name) ? `${BLOCK_USE(name)} with "stage": "inset", which keeps the scene in view` : `${BLOCK_USE(name)}; plan the shot as "scene+card" in look.json`;
  return { id: `${area}/${title.toLowerCase().replace(/ /g, "-")}`, name: title, does, goodFor, notFor, use, reach: "film", direction: "canvas", ...more };
}

/** Marks a block as one of the ready-made figures. */
const FIGURE = { partOf: "imagery/figures" } as const;

/** One card per block a shot can carry. */
export const BLOCK_CARDS = {
  Kicker: blockCard("type", "Kicker", "Kicker", "A small label above a headline.", "naming a chapter, place or date", "the main message", { limits: "Up to 48 characters." }),
  TextReveal: blockCard("type", "TextReveal", "Headline", "Big words that arrive one by one, one of them underlined in the accent.", "a claim, a title, a punchline", "text the narrator already says and the captions already show", { limits: "Up to 180 characters." }),
  Body: blockCard("type", "Body", "Body text", "A short paragraph.", "a quote or a definition worth reading slowly", "anything the picture could show instead", { limits: "Up to 340 characters, in plain English letters and signs." }),
  Math: blockCard("type", "Math", "Formula", "A formula in italic serif, with one part in the accent.", "maths the narrator walks through", "decoration", { limits: "Up to 90 characters." }),
  Divider: blockCard("type", "Divider", "Divider", "A horizontal rule that draws itself from left to right between lines of text.", "separating a headline from a detail or code block", "empty decoration on a bare frame"),
  IconLabel: blockCard("type", "IconLabel", "Icon label", "A short line with a small marker.", "naming one thing in view", "lists", { limits: "Up to 60 characters." }),
  StatCounter: blockCard("imagery", "StatCounter", "Counter", "One number that counts up and lands on its spoken word.", "a figure the story turns on", "numbers the narrator never says", { ...FIGURE, limits: "Needs a number that is spoken." }),
  ProgressBar: blockCard("imagery", "ProgressBar", "Progress bar", "A bar that fills to one percentage.", "how much is done or left", "comparing several things", { ...FIGURE, limits: "Needs a percentage that is spoken." }),
  Plot: blockCard("imagery", "Plot", "Line plot", "One curve that draws itself, with a dot at its end.", "growth, decay, a price or a learning curve", "exact values or several lines", { ...FIGURE, limits: "One line of 2 to 24 points." }),
  MatrixGrid: blockCard("imagery", "MatrixGrid", "Matrix", "A grid of cells that lights up row by row.", "tables of strength, attention, heat", "words", { ...FIGURE, limits: "Up to 8 by 10 cells." }),
  Distribution: blockCard("imagery", "Distribution", "Ranked chances", "A few labelled bars that show how likely each answer is.", "guesses, odds, what a model would say next", "change over time", { ...FIGURE, limits: "2 to 6 bars." }),
  TokenStrip: blockCard("imagery", "TokenStrip", "Token strip", "A row of small tiles that light up in turn.", "text being read or written piece by piece", "long sentences", { ...FIGURE, limits: "3 to 16 tiles." }),
  AttentionArcs: blockCard("imagery", "AttentionArcs", "Word links", "Arcs from one word back to the words it depends on.", "how meaning connects inside a sentence", "anything that is not text", { ...FIGURE, limits: "3 to 9 words, up to 4 arcs." }),
  VectorSpace: blockCard("imagery", "VectorSpace", "Point cloud", "Points in a plane, with one labelled arrow.", "likeness, clusters, moving from one idea to another", "exact data", { ...FIGURE, limits: "3 to 14 points." }),
  LayerStack: blockCard("imagery", "LayerStack", "Layer stack", "Stacked slabs a signal passes through.", "networks, geology, software layers", "a flat list", FIGURE),
  ScaleBar: blockCard("imagery", "ScaleBar", "Scale bar", "A ruler of huge steps, with a marker on it.", "making a size felt: millions against trillions", "small differences", { ...FIGURE, limits: "2 to 6 ticks." }),
  AnalogyInset: blockCard("imagery", "AnalogyInset", "Picture inset", "A picture or clip in a frame, with a caption.", "a real example beside the drawn idea", "any film today", { reach: "none", limits: "The export refuses it unless it is a full-frame clip (imagery/own-clip). For a still picture use imagery/exhibit." }),
  Card: blockCard("imagery", "Card", "Card", "A titled box that can switch on.", "naming a part of a system", "filling space where a drawing belongs", { limits: "Title up to 30 characters. Give it a tag, or the export refuses it." }),
  CodeBlock: blockCard("imagery", "CodeBlock", "Code", "Code that types itself, line by line.", "showing the real lines being discussed", "invented code", { limits: "Up to 300 characters; the narrator must quote code." }),
} satisfies Record<Block["c"], ToolCard>;

/** The remaining choices of the film schema that are one tool with options. */
export const SCHEMA_CARDS: readonly ToolCard[] = [
  {
    id: "ground/themes", name: "Ready grounds",
    does: "One plain surface with matching ink for the whole film.",
    goodFor: "a calm stage that leaves the drawing alone", notFor: "a film that needs a place of its own: draw one (ground/drawn)",
    use: "film.theme.background", reach: "film", direction: "canvas",
  },
  {
    id: "imagery/figures", name: "Ready figures",
    does: "Small animated figures of numbers, curves, words and structures, timed to the speech.",
    goodFor: "one spoken number or relation the viewer should see", notFor: "decoration, or facts the narrator never says",
    use: "one block in design.json shots.<id>.blocks; each figure says how", reach: "film", direction: "canvas",
  },
  {
    id: "ground/accent", name: "Accent colour",
    does: "The one strong colour that marks what matters.",
    goodFor: "every film that needs one thing to stand out; take it from the subject", notFor: "decoration or a second competing colour",
    use: "palette.accent in look.json and accent in design.json (any #rrggbb)",
    options: ACCENT_CHOICES.map(({ name, hex }) => `${name} ${hex}`), reach: "film", direction: "canvas",
    limits: "One accent per film. The approved Canvas style fixes orange today, so another colour needs the project's theme changed first.",
  },
  {
    id: "look/node-graph", name: "Board of boxes",
    does: "A board of labelled boxes and arrows the camera travels over.",
    goodFor: "a quick first cut of a system or a process", notFor: "a finished film: it looks like a diagram tool",
    use: "film.canvas in film.json; the first cut of every script makes one, and the design step replaces it", reach: "by-hand", direction: "canvas",
    limits: "Only a template film or an edit of film.json keeps it.",
  },
  {
    id: "camera/board-angle", name: "Board angle",
    does: "Tilts the board of boxes in 3D.",
    goodFor: "giving a system map depth", notFor: "scene films, which ignore it",
    use: "film.theme.cameraAngle in film.json", options: cameraAngleSchema.options, reach: "by-hand", direction: "canvas",
    limits: "Board films only.",
  },
  {
    id: "type/geist", name: "Geist and JetBrains Mono",
    does: "A clean modern sans for words and a code face for numbers.",
    goodFor: "technology, products, news, anything plain and current", notFor: "handmade, historical or spooky stories that want a voice in the letters",
    use: "automatic in every block, caption and SVG", reach: "film",
    limits: "Other lettering: the italic serif, or words drawn as shapes.",
  },
  {
    id: "type/serif", name: "Italic serif",
    does: "Source Serif 4 in italic: a printed, literary voice.",
    goodFor: "letters, history, literature, spooky or personal stories, one quoted line", notFor: "long passages, code, tables",
    use: 'font-family="Source Serif 4" on the text of a drawing in visuals/*.svg; formula cards use it by themselves', reach: "film", direction: "canvas",
    limits: "Italic only, in one weight, and only Latin letters. Leave font-style out: the renderer refuses it.",
  },
  {
    id: "type/none", name: "No words on screen",
    does: "Leaves the picture alone; only captions, if any.",
    goodFor: "stories, moods, anything the picture tells by itself", notFor: "names, numbers and terms the viewer must read",
    use: `treatment "scene" for the shot in look.json, or "blocks": [] for it in design.json`, reach: "film",
  },
  {
    id: "captions/karaoke", name: "Karaoke captions",
    does: "Burned-in captions on a dark pill, with the spoken word lit.",
    goodFor: "short videos, viewers without sound, teaching", notFor: "films carried by picture and music",
    use: 'film.captions.position "bottom" in look.json', reach: "film", direction: "canvas",
    limits: "The dark pill is the only style today, also on light grounds.",
  },
  {
    id: "captions/placed", name: "Moved captions",
    does: "Puts the captions elsewhere, for the whole film or one shot.",
    goodFor: "keeping a face or a diagram clear", notFor: "moving them for variety",
    use: "aideos_edit_film (set_caption_placement), or drag them in the Studio", reach: "film", direction: "canvas",
    limits: "Kept inside the safe area of phone apps.",
  },
  {
    id: "captions/off", name: "No captions",
    does: "Leaves the speech unwritten.",
    goodFor: "visual, musical or title-led films", notFor: "short videos watched without sound",
    use: `captions "off" in the production controls and film.captions.position "off" in look.json, both; in Cinema leave captions out of cinema/manifest.json`, reach: "film",
  },
];
