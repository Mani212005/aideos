/**
 * File Description: Optional brand facts copied into a film at creation.
 * Inputs and outputs: JSON values to validated facts.
 * Used by: channel profiles and film production controls.
 */
import { readableInkOn } from "./endCardLayout";
import { z } from "zod";

const word = z.string().trim().min(1).max(80);
const colour = z.string().regex(/^#[\da-f]{6}$/i);
const line = z.string().trim().min(1).max(40);
const platform = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);

export const brandFacts = z.object({
  colours: z.object({ primary: colour.optional(), accent: colour, ink: colour.optional(), paper: colour.optional() }).optional(),
  fonts: z.array(word).max(12).optional(),
  endCard: z.object({
    label: line.optional(), headline: line.optional(), handle: z.string().trim().max(80).optional(),
    like: line.max(16).optional(), subscribe: line.max(16).optional(), spokenLine: z.string().trim().max(120).optional(),
  }).optional(),
  voice: z.object({ provider: z.enum(["vcd", "kokoro", "say", "tone"]), id: word }).optional(),
  words: z.object({ use: z.array(word).max(100), avoid: z.array(word).max(100) }).optional(),
  handles: z.record(platform, word).optional(),
  links: z.array(z.url({ protocol: /^https?$/ }).max(2048)).max(30).optional(),
  logo: z.string().regex(/^[a-f0-9]{64}\.png$/).optional(),
});

export type BrandFacts = z.infer<typeof brandFacts>;

/** The four starting swatches of a new brand. */
export const BRAND_COLOURS = { primary: "#203a43", accent: "#c95b3c", paper: "#f7f2e8", ink: "#1c1917" };

export function brandPillInk(accent: string, paper: string, ink: string) {
  return readableInkOn(accent, [paper, ink, "#ffffff", "#000000"]);
}

export const filmBrand = brandFacts.extend({ displayName: word, slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) });
