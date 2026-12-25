<!-- File Description: Decision record: the closing request, the end card, 1.2x speech and the quick pace belong only to channels that ask for them, and each film is held to the voice its owner chose. -->

# The closing request, the speed and the quick pace belong to channels that ask for them

- **Date**: 2026-12-25
- **Status**: In force for films started since this change; earlier films keep the rules of their time
- **Decided by**: owner (the spoken request and the end card only on channels that want them; 1.2x speech and a change every 3 to 5 seconds only for his explainers and Shorts)
- **Pull requests**: https://github.com/Mani212005/aideos/pull/503

## Context

Three decisions made for one channel had become rules for every film: the compulsory end card, 1.2x narration and the cloned voice. A horror short or a children's story was refused for being slow, silent or without a request.

## Decision

A channel fixes what it wants with rules (`aideos channel rule`). A new film takes its settings from the owner's answers and those rules. Without a rule it has no closing request and no end card, is spoken as fast as the voice spoke it, and sets its own pace. It is narrated by the voice its owner chose.

This amends [the compulsory end card](2026-11-02-end-card-compulsory.md), [the cloned voice as default narrator](2026-11-20-cloned-voice-default-narrator.md) and [narration about 1.2x](2026-11-21-faster-narration-and-edits.md).

## Why

The owner's channels are different from each other, and one taste for all of them made every film alike.

## Alternatives rejected

- **Change earlier films too.** Their timing, sound and end card would move in films the owner already accepted.
- **Keep the rules in the prompt only.** The export gate would still refuse the film.

## Where it lives now

- `backend/channels/rules.ts`, `backend/filmSettings.ts`, `film.production` (`src/dl/productionControls.ts`), and [Channels](../CHANNELS.md#rules-every-film-follows).
