/**
 * File Description: Commander CLI subcommands for managing private local multi-channel brand profiles (`aideos channel list|show|init`), including the default lens and default style recipe.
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

// Validates an optional enum-like CLI flag against an allowed list.
function parseOptionalChoice<T extends string>(raw: string | undefined, allowed: readonly T[], flag: string): T | undefined {
  if (raw === undefined) return undefined;
  if ((allowed as readonly string[]).includes(raw)) return raw as T;
  throw new Error(`Invalid ${flag} "${raw}". Expected one of: ${allowed.join(", ")}.`);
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
