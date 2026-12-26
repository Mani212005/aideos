/**
 * File Description: What a channel fixes for all its films. A rule belongs to one creative area and says one sentence; it
 * can also name the only tools allowed there and the film settings it stands for. Everything else in a channel profile
 * is a suggestion.
 * Inputs and outputs: a channel profile -> its rules, their settings, and their text for people and agents.
 * Used by: backend/channels/{schema,store,cli}.ts, backend/filmSettings.ts and backend/filmContext.ts.
 */

import { z } from "zod";
import { CREATIVE_AREAS, type CreativeArea } from "../../src/toolbox/card";
import { ruleSettingsShape } from "../../src/dl/productionControls";

const ruleSettingsSchema = z.strictObject(ruleSettingsShape);
export type RuleSettings = z.infer<typeof ruleSettingsSchema>;
export const RULE_SETTINGS = Object.keys(ruleSettingsShape) as Array<keyof RuleSettings>;

const channelRuleSchema = z.strictObject({
  /** The rule in one sentence, as the owner would say it. */
  rule: z.string().trim().min(1).max(200),
  /** Toolbox ids. When present, a film on this channel picks only from these. */
  allowed: z.array(z.string().trim().min(1)).min(1).optional(),
  sets: ruleSettingsSchema.optional(),
});
export type ChannelRule = z.infer<typeof channelRuleSchema>;

export const channelRulesSchema = z.partialRecord(z.enum(Object.keys(CREATIVE_AREAS) as [CreativeArea, ...CreativeArea[]]), channelRuleSchema)
  .superRefine((rules, ctx) => {
    const { settings, from } = ruleSettings(rules);
    for (const [area, { sets }] of Object.entries(rules) as Array<[CreativeArea, ChannelRule]>) {
      for (const [key, value] of Object.entries(sets ?? {}) as Array<[keyof RuleSettings, unknown]>) {
        if (settings[key] !== value) ctx.addIssue({ code: "custom", path: [area], message: `${key} is ${value} here and ${settings[key]} in the ${from[key]} rule: keep one of them` });
      }
    }
  });
export type ChannelRules = z.infer<typeof channelRulesSchema>;

// Reads the rules of a channel; a channel without any fixes nothing.
export function channelRules(profile: { rules?: ChannelRules }): ChannelRules {
  return profile.rules ?? {};
}

// Collects the film settings of all rules, with the area each one comes from.
export function ruleSettings(rules: ChannelRules): { settings: RuleSettings; from: Partial<Record<keyof RuleSettings, CreativeArea>> } {
  const settings: RuleSettings = {};
  const from: Partial<Record<keyof RuleSettings, CreativeArea>> = {};
  for (const [area, { sets }] of Object.entries(rules) as Array<[CreativeArea, ChannelRule]>) {
    Object.assign(settings, sets);
    for (const key of Object.keys(sets ?? {}) as Array<keyof RuleSettings>) from[key] = area;
  }
  return { settings, from };
}

// Writes the rules as a plain list, one line each.
export function rulesText(rules: ChannelRules): string {
  return (Object.entries(rules) as Array<[CreativeArea, ChannelRule]>).map(([area, { rule, allowed, sets }]) => [
    `- ${area}: ${rule}`,
    allowed ? ` Only: ${allowed.join(", ")}.` : "",
    sets && Object.keys(sets).length ? ` (${Object.entries(sets).map(([key, value]) => `${key} ${value}`).join(", ")})` : "",
  ].join("")).join("\n");
}

/** The owner's rules for his explainers and Shorts (2026-11-21, 2026-12-22), kept as one set a channel can take. */
export const EXPLAINER_RULES: ChannelRules = {
  voice: { rule: "The narration plays 1.2 times as fast as it was spoken.", sets: { narrationRate: 1.2 } },
  motion: { rule: "Something changes every 3 seconds in a short and every 5 in a long film, with a sound, and the first 3 seconds hit hard.", sets: { tempo: "quick" } },
  ending: { rule: "The last sentence asks the viewer for one thing about this subject, and the end card follows.", sets: { cta: "on" } },
};
