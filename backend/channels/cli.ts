/**
 * File Description: Commander CLI subcommands for managing private local multi-channel brand profiles (`aideos channel list|show|rule|init`), including the default lens and default style recipe.
 * Inputs and outputs: CLI arguments and flags -> formatted channel summaries, JSON output, or newly initialized ~/.aideos/channels/<slug>/ folders.
 * Used by: backend/cli.ts.
 */

import type { Command } from "commander";
import { STYLE_RECIPE_IDS, type StyleRecipeId } from "../../src/styleRecipes";
import {
  CHANNEL_ASPECTS,
  CHANNEL_CADENCES,
  CHANNEL_DARKROOM_PRESETS,
  CHANNEL_LENSES,
  CHANNEL_PACING_MODES,
  CHANNEL_TEMPLATE_IDS,
  CHANNEL_VOICE_PROVIDERS,
  type ChannelAspect,
  type ChannelCadence,
  type ChannelDarkroomPreset,
  type ChannelLens,
  type ChannelPacingMode,
  type ChannelVoiceProvider,
} from "./schema";
import { CREATIVE_AREAS, type CreativeArea } from "../../src/toolbox/card";
import { EXPLAINER_RULES, channelRules, rulesText, type ChannelRule } from "./rules";

// Validates an optional enum-like CLI flag against an allowed list.
function parseOptionalChoice<T extends string>(raw: string | undefined, allowed: readonly T[], flag: string): T | undefined {
  if (raw === undefined) return undefined;
  if ((allowed as readonly string[]).includes(raw)) return raw as T;
  throw new Error(`Invalid ${flag} "${raw}". Expected one of: ${allowed.join(", ")}.`);
}

interface RuleOptions {
  allow?: string;
  set?: string;
  remove?: boolean;
  explainer?: boolean;
}

// Reads a rule from the command line; the tools it names must exist. What it leaves out stays as it was.
async function readRule(area: CreativeArea, sentence: string | undefined, opts: RuleOptions): Promise<ChannelRule> {
  if (!sentence?.trim()) throw new Error(`Say the rule in one sentence: aideos channel rule <slug> ${area} "<sentence>".`);
  const parts = (list: string) => list.split(",").map((part) => part.trim()).filter(Boolean);
  const allowed = opts.allow === undefined ? undefined : parts(opts.allow);
  if (allowed) {
    const { toolCards } = await import("../toolbox/catalog");
    const known = new Set(toolCards().map((card) => card.id as string));
    const wrong = allowed.filter((id) => !known.has(id) || !id.startsWith(`${area}/`));
    if (wrong.length) throw new Error(`Not a tool of "${area}": ${wrong.join(", ")}. See: aideos toolbox ${area}.`);
  }
  const sets = opts.set === undefined ? undefined : Object.fromEntries(parts(opts.set).map((pair) => {
    const [key, value = ""] = pair.split("=").map((part) => part.trim());
    return [key, value !== "" && Number.isFinite(Number(value)) ? Number(value) : value];
  }));
  return { rule: sentence, ...(allowed ? { allowed } : {}), ...(sets ? { sets } : {}) };
}

// Registers the `channel` subcommand group on the root Aideos CLI program.
export function registerChannelCommands(program: Command): void {
  const channel = program
    .command("channel")
    .description("Manage local private multi-channel brand profiles (~/.aideos/channels/)");

  channel
    .command("list")
    .description("List all local channel profiles in ~/.aideos/channels/ (or AIDEOS_CHANNELS_DIR)")
    .option("--json", "print channel profiles as JSON")
    .action(async (opts: { json?: boolean }) => {
      const { formatChannelList, getChannelsDir, listChannelProfiles } = await import("./store");
      const profiles = listChannelProfiles();
      if (opts.json) {
        console.log(JSON.stringify({ channelsDir: getChannelsDir(), channels: profiles }, null, 2));
        return;
      }
      console.log(formatChannelList(profiles, getChannelsDir()));
    });

  channel
    .command("show")
    .description("Inspect one local channel profile by slug")
    .argument("<slug>", "channel slug under ~/.aideos/channels/")
    .option("--json", "print channel profile as JSON")
    .action(async (slug: string, opts: { json?: boolean }) => {
      const { formatChannelDetail, loadChannelProfile, resolveChannelProfilePath } = await import("./store");
      const profile = loadChannelProfile(slug);
      const profilePath = resolveChannelProfilePath(profile.slug);
      if (opts.json) {
        console.log(JSON.stringify({ path: profilePath, profile }, null, 2));
        return;
      }
      console.log(formatChannelDetail(profile, profilePath));
    });

  channel
    .command("rule")
    .description("Fix something for every film on a channel, or show what is fixed")
    .argument("<slug>", "channel slug under ~/.aideos/channels/")
    .argument("[area]", `creative area (${Object.keys(CREATIVE_AREAS).join("|")})`)
    .argument("[sentence]", "the rule in one plain sentence")
    .option("--allow <ids>", "comma-separated toolbox ids; films pick only from these")
    .option("--set <settings>", "comma-separated film settings, such as cta=on,tempo=quick,narrationRate=1.2")
    .option("--remove", "remove the rule of this area")
    .option("--explainer", "take the three rules of quick explainers: 1.2x speech, a change every few seconds, a closing request with the end card")
    .action(async (slug: string, area: CreativeArea | undefined, sentence: string | undefined, opts: RuleOptions) => {
      if (opts.remove && !area) throw new Error(`Name the area whose rule goes away: aideos channel rule ${slug} <area> --remove.`);
      const { loadChannelProfile, updateChannelRules } = await import("./store");
      if (opts.explainer) updateChannelRules(slug, (rules) => ({ ...rules, ...EXPLAINER_RULES }));
      else if (area) {
        if (!Object.keys(CREATIVE_AREAS).includes(area)) throw new Error(`"${area}" is not a creative area. Choose one of: ${Object.keys(CREATIVE_AREAS).join(", ")}.`);
        const rule = opts.remove ? undefined : await readRule(area, sentence, opts);
        updateChannelRules(slug, (rules) => {
          if (rule) rules[area] = { ...rules[area], ...rule };
          else delete rules[area];
          return rules;
        });
      }
      console.log(rulesText(channelRules(loadChannelProfile(slug))) || `Channel "${slug}" fixes nothing: every film chooses for itself.`);
    });

  channel
    .command("init")
    .description("Initialize a new private channel profile and visual-bible folder from a built-in template")
    .argument("<slug>", "channel slug (lowercase letters, digits, dashes)")
    .requiredOption("--template <template>", `built-in template (${CHANNEL_TEMPLATE_IDS.join("|")})`)
    .option("--name <displayName>", "human-readable channel display name")
    .option("--description <text>", "short description of the channel")
    .option("--lens <lens>", `override default visual lens (${CHANNEL_LENSES.join("|")}); miniature-set is a stub and cannot be the default`)
    .option("--recipe <id>", `default tested style recipe a film is proposed with (${STYLE_RECIPE_IDS.join("|")})`)
    .option("--cadence <cadence>", `override frame cadence (${CHANNEL_CADENCES.join("|")})`)
    .option("--darkroom <preset>", `override darkroom preset (${CHANNEL_DARKROOM_PRESETS.join("|")})`)
    .option("--voice-provider <provider>", `override speech provider (${CHANNEL_VOICE_PROVIDERS.join("|")})`)
    .option("--voice <voiceId>", "override voice id")
    .option("--pacing <mode>", `override audio pacing mode (${CHANNEL_PACING_MODES.join("|")})`)
    .option("--allow-silence-pauses", "allow atmospheric silence pauses in review gates")
    .option("--aspect <aspect>", `override default aspect ratio (${CHANNEL_ASPECTS.join("|")})`)
    .option("--handle <youtubeHandle>", "local YouTube handle (stored privately outside Git)")
    .option("--channel-id <youtubeChannelId>", "local YouTube channel ID (stored privately outside Git)")
    .option("--account <label>", "local publishing account label (isolated per channel)")
    .option("--force", "overwrite an existing channel.json")
    .option("--json", "print created profile as JSON")
    .action(
      async (
        slug: string,
        opts: {
          template: string;
          name?: string;
          description?: string;
          lens?: string;
          recipe?: string;
          cadence?: string;
          darkroom?: string;
          voiceProvider?: string;
          voice?: string;
          pacing?: string;
          allowSilencePauses?: boolean;
          aspect?: string;
          handle?: string;
          channelId?: string;
          account?: string;
          force?: boolean;
          json?: boolean;
        },
      ) => {
        const [{ initChannelProfile }, { assertValidTemplateId }] = await Promise.all([
          import("./store"),
          import("./templates/index"),
        ]);
        const templateId = assertValidTemplateId(opts.template);
        const created = initChannelProfile(slug, templateId, {
          displayName: opts.name,
          description: opts.description,
          defaultLens: parseOptionalChoice<ChannelLens>(opts.lens, CHANNEL_LENSES, "--lens"),
          defaultRecipe: parseOptionalChoice<StyleRecipeId>(opts.recipe, STYLE_RECIPE_IDS, "--recipe"),
          cadence: parseOptionalChoice<ChannelCadence>(opts.cadence, CHANNEL_CADENCES, "--cadence"),
          darkroomPreset: parseOptionalChoice<ChannelDarkroomPreset>(opts.darkroom, CHANNEL_DARKROOM_PRESETS, "--darkroom"),
          voiceProvider: parseOptionalChoice<ChannelVoiceProvider>(opts.voiceProvider, CHANNEL_VOICE_PROVIDERS, "--voice-provider"),
          voiceId: opts.voice,
          pacingMode: parseOptionalChoice<ChannelPacingMode>(opts.pacing, CHANNEL_PACING_MODES, "--pacing"),
          ...(opts.allowSilencePauses ? { allowSilencePauses: true } : {}),
          defaultAspect: parseOptionalChoice<ChannelAspect>(opts.aspect, CHANNEL_ASPECTS, "--aspect"),
          youtubeHandle: opts.handle,
          youtubeChannelId: opts.channelId,
          accountLabel: opts.account,
          force: Boolean(opts.force),
        });

        if (opts.json) {
          console.log(JSON.stringify(created, null, 2));
          return;
        }
        console.log(`Initialized channel "${created.profile.slug}" from template "${templateId}"`);
        console.log(`  profile: ${created.profilePath}`);
        console.log(`  visual bible: ${created.visualBibleDir}`);
      },
    );
}
