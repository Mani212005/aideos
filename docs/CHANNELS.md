# Multi-Channel Brand Profiles (`aideos channel`)

AIDeos supports multiple channels on one machine without mixing visual worlds, voices, review rules, or publishing accounts.

## Private Storage (Outside Git)

Channel profiles live in one private local folder:

```text
~/.aideos/channels/<slug>/
  channel.json
  visual-bible/
    README.md
```

- Set `AIDEOS_CHANNELS_DIR` to override the root folder in tests or CI.
- Never commit personal YouTube handles, channel IDs, account labels, or private reference plates into Git.
- Omitting `--channel` keeps 100% backwards-compatible default AIDeos behavior.

## Built-In Templates

AIDeos ships three repo-safe starter templates under `backend/channels/templates/`:

| Template | Identity mode | Default lens | Default style recipe | Cadence | Pacing mode | Silence pauses | Default aspect |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `multi-style-lab` | `multi-style-lab` | `live-stage` | `swiss-poster` | `cinema-30` | `kinetic-narration` | `false` | `9:16` |
| `watercolor-horror` | `signature-world` | `painters-desk` | legacy channel default | `on-2s` | `atmospheric-silence` | `true` (up to `4.5s`) | `9:16` |
| `tech-explainer` | `series` | `live-stage` | `canvas-smooth-dark` | `cinema-30` | `kinetic-narration` | `false` | `16:9` |

`miniature-set` is a stub lens that always throws, so it can never be a channel's default lens: `aideos channel init`
refuses it, and a profile saved before this rule (an older `multi-style-lab` channel) resolves to `live-stage` with a
warning in `aideos channel show` and in the run. It can stay in `allowedLenses`.

A channel allows the tested style recipes whose lens is in its `allowedLenses` (all three need `live-stage`), and
`visual.defaultRecipe` names the one a film is proposed with when none is given. Without a saved default, a film is
proposed the first allowed recipe in the direction of the channel's lens (`live-stage` is canvas, so an older
`multi-style-lab` profile gets `canvas-smooth-dark`). See
[Film approval](MAKING_FILMS.md#approval).

A channel that allows none of the tested recipes (for example `watercolor-horror`, whose lenses are `painters-desk` and
`darkroom`) stays usable: `aideos approval propose <film> --channel <slug>` proposes the **legacy channel default**, a
record with no recipe that keeps the channel's own lens and defaults (shot-directed `cinema` direction for a
non-`live-stage` lens, with `engine-score` music). The owner approves it with the same interactive
`aideos approval approve <film>`; an agent can propose it but never approve it. It is proposed only for such a channel:
a channel that allows a tested recipe must pick one, and a legacy record stops fitting once the channel allows one.

Every template defaults `artSourcing.mode` to `agent-handover` so agents supply artwork and clips with zero mandatory paid API keys. Channels can optionally switch to `agent-plus-api` with an explicit `optionalApiProvider`.

## Managing Channels

List all local channel profiles:

```bash
aideos channel list
aideos channel list --json
```

Inspect one channel profile:

```bash
aideos channel show <slug>
aideos channel show <slug> --json
```

Initialize a new private channel profile and `visual-bible/` folder:

```bash
aideos channel init my-channel --template multi-style-lab --name "My Channel"
aideos channel init nocturnal-tales --template watercolor-horror --allow-silence-pauses
```

Optional overrides on `aideos channel init`:

- `--name <displayName>`, `--description <text>`
- `--lens <live-stage|expressive-2d|miniature-set|painters-desk|darkroom>` (`miniature-set` is refused as the default)
- `--recipe <swiss-poster|obsidian-blueprint|editorial-ivory|canvas-smooth-dark>` (the default tested style recipe; it needs its lens in `allowedLenses`)
- `--cadence <smooth-60|cinema-30|on-2s|on-3s>`
- `--darkroom <clean|35mm-warm|watercolor-paper|noir-grain|chalk-board>`
- `--voice-provider <vcd|kokoro|say|tone>`, `--voice <voiceId>`
- `--pacing <kinetic-narration|multi-voice-dialogue|atmospheric-silence|music-driven>`
- `--allow-silence-pauses`
- `--aspect <9:16|16:9>`
- `--handle <youtubeHandle>`, `--channel-id <youtubeChannelId>`, `--account <label>` (stored privately in `~/.aideos/channels/<slug>/channel.json`)
- `--force` (overwrite an existing `channel.json`)

## Rules every film follows

A channel fixes only what its rules say. Everything else in the profile is a suggestion. A rule belongs to one creative
area of the toolbox, is one plain sentence, and can name the tools allowed there and the film settings it stands for.

```bash
aideos channel rule <slug>                                   # show the rules
aideos channel rule <slug> --explainer                       # 1.2x speech, a change every few seconds, a closing request with the end card
aideos channel rule <slug> music "Only calm piano." --allow music/library
aideos channel rule <slug> ending "Every film asks for one thing." --set cta=on
aideos channel rule <slug> ground "Our films stand on plain paper." --set background=plain   # the owner's word, so no film needs a reason
aideos channel rule <slug> ending --remove
```

Changing the sentence of a rule keeps its settings and tools. Two rules cannot fix the same setting differently.

Settings a rule can fix: `cta` (on, off), `tempo` (quick, free), `narrationRate` (0.7 to 1.5), `music` and `sfx` (on, off),
and for Cinema films `cadence` (`smooth-60` at 60 fps, `cinema-30` at 30 fps, `on-2s` and `on-3s` at 30 fps holding each
drawn picture 2 or 3 frames, never across a cut; the manifest must then set that fps):
`aideos channel rule <slug> motion "Our films move on twos, like drawn animation." --set cadence=on-2s`.
Also for Cinema films, `pauses`: `as-spoken` keeps the narration's own silences; `tight` (0.1 s between clauses, 0.22 s after
a sentence) and `long` (0.55 s and 1.35 s) re-place the silence after every sentence and every pause of 0.28 s or more, snapped to the manifest's beat grid,
without stretching speech: `aideos channel rule <slug> silence "Let each line land." --set pauses=long`.
A rule wins over what a run asks for (`--speed`, `--production`), and the run says so. A film on a channel without a rule, or on no channel, has no
closing request, no end card, speech at the speed it was spoken and a pace of its own. Films started before this keep theirs, also when
their owner answers the [vision questions](MAKING_FILMS.md#what-the-film-should-be) later.

## The handle on the end card

The end card shows the handle of the film's channel: the `--handle` of the channel the film was approved on. A film that
names no channel shows the handle of the only channel on this machine that has one. Without a handle, or with several and
no way to tell, the card leaves the line out. `AIDEOS_CHANNELS_DIR` or a different computer can therefore change the card
of a film, so keep the profile with the films. `endCard.handle` in `aideos.config.json` stays empty in this public
repository; a private copy may set it for films no channel answers for.

## Using `--channel <slug>` in Production, Render, and Review

A film's channel is part of its owner approval record (`aideos approval propose <film> --channel <slug>`); a run
refuses to author a film until the owner approved it, and `--channel` on a run must match the approved channel.
Pass `--channel <slug>` to flow channel defaults into a run:

```bash
aideos direct "A lantern flickers in a flooded hallway" --channel nocturnal-tales
aideos film --script-file story.md --channel nocturnal-tales --final-export
aideos produce --script "Opening line." --channel nocturnal-tales
aideos render --channel nocturnal-tales
aideos review my-film --channel nocturnal-tales
```

What `--channel` sets when the caller does not override it explicitly:

- **Voice**: `audio.voiceProvider` and `audio.voiceId`
- **Format**: `format.defaultAspect` (`9:16` -> `reel`, `16:9` -> `long`)
- **Direction**: the approved style recipe fixes the direction; for a run exempt from approval (repo fixtures), a saved
  `defaultRecipe` names it, else non-`live-stage` lenses default to shot-directed `cinema` direction
- **Director brief**: `aideos direct` appends the channel's lens, cadence, darkroom, pacing, and art-sourcing brief to the LLM director system instruction
- **Atmospheric silence tolerance**: when `audio.allowSilencePauses` is `true`, review gates (`narration-flow` and `pacing` dead-air checks) and delivered-output silence warnings widen their allowed silence window up to `qualityRubric.minSilenceToleranceSec` instead of rejecting deliberate horror or dramatic pauses. Longer stalls beyond `minSilenceToleranceSec` still fail the gate.
