<!-- File Description: Documentation for the audio library manifest, caching, and aideos audio CLI commands. -->

# Audio Library and Management Commands

Aideos uses a committed, hash-locked audio library manifest (`audio/library.json`) for background music and sound effects. Audio files are never committed to git; assets are fetched on demand from source URLs into a local shared cache, and the manifest records each item's license and attribution details. The current catalog includes Mixkit music and sound effects, plus sound effects from Freesound and Kenney. Music must not require credit; sound effects mark visual events and must stay audible beside the voice (see the [export gate](EXPORT_GATE.md)).

## 1. Commands

### `aideos audio fetch`
Fetches audio assets listed in `audio/library.json` into `.audio-library/` inside the active videos directory (by default `videos/.audio-library/`):

```bash
# Fetch all items in the library manifest
aideos audio fetch

# Fetch a single item by id
aideos audio fetch --item mk-556

# Force re-download even if already present
aideos audio fetch --force

# Fetch with JSON output
aideos audio fetch --json
```

- Downloads items sequentially (never crawls or scrapes).
- Verifies SHA256 checksums immediately upon download; mismatches are rejected and deleted.
- Skips items already present in the cache with matching SHA256 hashes.
- Sends a same-site `Referer` (some hosts, such as kenney.nl, answer a bare request with an HTML page) and rejects an HTML response as an audio file.
- Continues past an item that fails, then prints a summary naming each failed item. It exits with code 1 only when a required item failed (an item is required unless the manifest sets `"required": false`) or manual items still need importing.

### `aideos audio verify`
Verifies all cached audio assets against their declared SHA256 hashes:

```bash
# Verify entire library
aideos audio verify

# Verify a single item
aideos audio verify --item whoosh-soft

# Machine-readable JSON report
aideos audio verify --json
```

- Reports each item as `valid`, `missing`, `mismatch` (corrupt), or `unavailable` (manual item not yet imported).
- Exits with code 0 on PASS, or code 1 if any items fail verification.

### `aideos audio profile`
Measures how much each cached music bed competes with narration and, with `--write`, stores the result on the manifest:

```bash
aideos audio profile            # print the measurements
aideos audio profile --write    # store them in audio/library.json
aideos audio profile --item mk-184
```

- Needs the items fetched and verified first (`aideos audio fetch`); an uncached item is skipped and the command exits 1.

### `aideos audio import`
Imports manual audio files (such as tracks downloaded manually from the YouTube Audio Library) into the shared cache:

```bash
aideos audio import <id> /path/to/track.mp3
```

- Verifies that the file exists and hashes it.
- Refuses the import unless the file matches the SHA256 already recorded in the manifest.
- Copies the file into `.audio-library/` inside the active videos directory.

To add a manually downloaded YouTube Audio Library track, first add its complete metadata to `audio/library.json` with `url: null`, including the expected SHA256, byte count, license details, duration, loudness, roles, moods, energy, and content ID risk. Choose a music license that does not require credit. Then import the file using its manifest ID. `aideos audio verify` checks it against the same hash lock.

## 2. Soundtrack Mixing

`Film.soundtrack` is the recorded mix manifest. [`src/dl/schema.ts`](../src/dl/schema.ts) defines its library hash, optional default-score format, music sections, measured speech intervals, narration peak, mix levels, sound effects, and credits. The shared [`src/dl/Soundtrack.tsx`](../src/dl/Soundtrack.tsx) component mixes the film in both Studio preview and rendered output. Library-backed sections use the browser-safe [`sectionMixer.ts`](../src/dl/audio/sectionMixer.ts); legacy file paths keep the legacy playback path.

### Library identity and legacy films

Each library-backed section and effect records an item ID; a SHA256 can also be recorded to lock the asset identity. When present, the mixer checks that hash against `audio/library.json` and rejects a changed hash; unknown items are rejected. `aideos audio fetch` downloads listed assets into the active audio cache and checks their hashes. `aideos audio verify` checks the full cache against the manifest. `aideos audio import <id> <file>` copies a manual asset only when it matches the hash already recorded for that item.

`normalizeFilmSoundtrack` maps legacy `film.music` or `film.audio` into a single file-backed section. The section spans the shot duration, carries the legacy volume and ducking setting, and uses `film.audio.trimBefore` as its source offset. It maps legacy `film.sfx` entries into file-backed effects, preserving `durationSec` when present. Direct-file effects are bounded to `durationSec` (falling back to 1 second when omitted). A soundtrack with authored sections takes precedence over those legacy fields. A path-only soundtrack stays on the legacy playback path, while any section or effect with a library identity uses the section mixer.

### How the default score picks a bed

For each act (hook, explain, payoff, or the reel's single section) the scorer first keeps the tracks that pass the eligibility rules in "Design soundtrack authoring and checks" below (role, no credit, LRA, fits the source span). `backend/musicSelector.ts` then ranks them by one cost, lowest wins, and the cost parts are kept so a choice can be explained:

- **Speech-band share** (`profile.midrangeDb`): how much of the bed's energy sits in 300 to 3400 Hz, where the voice carries its words. A bed above -8 dB pays 1 per dB, because after loudness normalization a midrange-heavy bed competes with the narrator at the same level as a roomy one.
- **Swells** (`profile.swells`): rises of 6 dB or more inside 8 s. Only swells that overlap the part of the track the section plays count (the last section is back-timed to where the track's music ends, so its window is the tail). A swell costs 0.6 per dB above 4 dB.
- **Energy** (`energy`, 1 to 5): 1.5 per step away from the energy the story position wants (hook 3, explain 2, payoff 3, reel 3), moved one step up for an act with a mean shot under 8 s and one step down over 16 s.
- **Mood**: a reward of 0.75 per tag the position prefers, up to three.
- **Vocals**: a bed with `instrumental: false` or a vocal mood tag costs 50, so it plays only when nothing else is eligible. An item without `instrumental` is not labelled, which counts as instrumental.
- **Reuse**: a bed already chosen in this film costs 4, because a second section starting the same track restarts it audibly.

Beds within 0.25 of the best cost are a tie, and the film's seed (film ID, format, role, section) picks among them in id order. A bed without a `profile` is neutral, so an unmeasured library behaves as it did before the profile existed.

`aideos audio profile` measures every cached music item with ffmpeg (two passes, 0.5 s windows) and every recorded effect (`foley: true`) for where it becomes audible, and `--write` stores `profile` or `onsetSec` on the manifest item; run it after adding an item to the manifest. The profile is part of the committed manifest, so the choice stays deterministic and needs no audio at selection time.

### Labelling `foley`

`foley: true` marks an effect that sounds like a real object or air moving: paper, a latch, a click, a soft whoosh.
The automatic effect choices take only these: Cinema's layered effects and the canvas default effects. Synthesized, UI, tech and sci-fi sounds are never chosen automatically (the owner's 2026-12-24 call).
Set it only from the source's own title naming a physical object (for example Mixkit's "Paper slide", "Safe lock", "On or off light switch tap"), or from an owner listen.
The owner named the soft whoosh (`whoosh-soft`, "Air woosh") as natural. Mixkit does not state how a sound was recorded, so an owner listen settles any doubt.

### Labelling `instrumental`

Set `instrumental` on a music item only from proof, never from a guess. Accepted proof is the source's own statement, such as the "Instrumental" tag on the track's Mixkit page, or an owner listen. A spectral or speech-band measurement is not proof: on 2026-11-22 the voiced-band share, the pitched-frame fraction and the 2 to 8 Hz envelope modulation of the speech band were measured on all 12 library beds and on Mixkit's one "Vocals" tagged track (`mk-527`), and the vocal track fell inside the range of the library beds on every feature, so none of them can tell a voice from a synth lead. Mixkit tags almost no track either way (its "Instrumental" tag has 9 tracks and its "Vocals" tag has 1), so a missing "Vocals" tag proves nothing.

Only `false` changes the choice (it costs 50), and an unlabelled bed already counts as instrumental, so a `true` changes nothing that plays: it records a proven fact. Leave the field out when a bed is not proven, and set `false` as soon as the owner hears a voice in it.

Labelled `true` from the source tag: `mk-615` (Tapis). Not yet labelled, waiting for the owner to listen: `mk-556`, `mk-554`, `mk-184`, `mk-570`, `mk-107`, `mk-634`, `mk-1023`, `mk-543`, `mk-1167`, `mk-175`, `mk-148`, `mk-126`, `mk-777`, `mk-1012`. Remove an id from this list when it gets a label.

### Mixing and speech pauses

The section mixer uses each manifest item's integrated loudness to set the gain toward `targetLufs`, which defaults to -16 LUFS. It then applies the section volume and a mono-to-stereo correction where needed. It does not analyze the music file during playback.

At chapter cuts, sections overlap with equal-power fades centered on the cut. Long uses a 3-second crossfade and Reel uses 1.5 seconds. The last section extends through the end card and is back-timed so its last audible sound (`profile.endSec`, measured by `aideos audio profile`) lands on the end of the film, with a 1 s closing fade: many files carry seconds of silence after the music, and a film must not end in it. The bed never runs closer than 0.75 s to the end of its file (`LAST_SECTION_TAIL_HEADROOM_SEC`), so an MP3 that decodes slightly shorter than its manifest duration still covers the whole delivery. A track whose audible music is shorter than its section plays its whole file. Sources are never looped. The design check rejects sections whose full frame-rounded source span does not fit the track.

Narration assembly inserts a default 750 ms gap (the house pace chapter breath, `HOUSE_PACE.chapterGapMs`) before a segment that starts a new chapter. This chapter breath gives a soundtrack crossfade room to land between spoken lines. `src/dl/audio/voiceActivity.ts` owns the shared speech / pause / gap state machine used by both music ducking and the music review measurement. It treats each 10 ms narration RMS frame above -40 dB as active speech and joins speech runs separated by less than 0.6 seconds into a phrase. Shorter silences are pauses where music stays ducked; silence reaching 0.6 seconds is a gap where music may rise. The checker includes a 400 ms measurement window when any positive portion overlaps speech according to this same timeline, regardless of the window's average level. Narration measurements map through clip timing and speed, and their saved fingerprint covers narration bytes and clip edits so a change triggers new measurements. The timeline is based on audio levels, not text timing or inferred breaths.

The default music levels are -18 dB during measured speech, -10 dB in pauses, and -8 dB in music-only time. Ducking starts up to 0.25 seconds before speech; pauses shorter than 0.6 seconds keep music down, and longer gaps let music rise. The transition between story and end-card music-only levels is also ramped. Library effects use manifest loudness, effect gain, and volume; their peaks are capped at least 8 dB below the measured narration peak, or 14 dB for UI effects. A negative `gainDb` (or a volume under 1) counts from that capped level, so -6 always plays 6 dB quieter; a positive one can never lift an effect over the cap. Transition effects are ducked under speech: an effect whose library roles include `transition` (`ducksUnderSpeech`) takes the music's speech duck (`duckDb`, -18 dB) with the same 0.25 second pre-duck and 0.6 second release (`effectDuckGain`), so a chapter-cut transition that runs into the next spoken line never masks it; in a gap it keeps its capped level. UI and structural cues (counter ticks, highlights, impacts, reveals, typing, the end-card arrival) keep their cap and are not ducked, so a cue aimed at a spoken word stays audible. The music review measurement (criterion 12) still renders music and narration stems without effects. To judge whether narration stays clear over a mix, use the per-second band audibility measure in [SPEECH_CLARITY.md](SPEECH_CLARITY.md), not only the average voice-to-music gap.

### Design soundtrack authoring and checks

Music, sound effects and the end card are compulsory on every video unless its [production controls](PRODUCTION_PIPELINE.md#opt-in-production-controls) switch one off: delivery is refused (`backend/deliveryGate.ts`) when a Long or Reel lacks music, sound effects or the end card. The `soundtrack` block in `design/design.json` authors music `sections` and sound-effect `sfx`; whichever of the two it leaves out is filled by the default scorer below. A section names its role, library item, cue-based `start` and `end`, and optional offset and volume. An effect names its item, cue-based `at`, optional gain and volume, and optional visual event. Design build resolves cues against measured narration, records the audio-library manifest hash, and derives credits. A soundtrack configured in the design is resolved separately against Long and Reel timing. Required credits from the delivered cuts are written to `renders/description-credits.txt`.

When a film has no explicit music (legacy music or audio, a music clip, or authored soundtrack sections), design delivery assigns a deterministic default score from the hash-locked library, chosen by `backend/musicSelector.ts` (see "How the default score picks a bed" below). When it has no explicit sound effects (legacy SFX, an effects clip, or authored soundtrack effects), it likewise places default effects, flagged `generated` and recomputed on every build: every visual moment of the film gets one (the [export gate](EXPORT_GATE.md) asks for that), at least 0.5 seconds apart: only recorded foley items (`foley: true`, see "Labelling `foley`") are chosen, never synthesized, UI or tech sounds: the end card gets a latch, the first moment inside the opening 3 seconds an impact, a chapter cut a paper or whoosh transition when nobody speaks over it (a transition is ducked under speech, so under a spoken line it gets a card sound), camera moves a paper or whoosh effect, and objects, cards and counter ends their own sounds, within 4 effect families. The two are completed independently, so owner music keeps its default-free path while still receiving effects, and the reverse. For a long film with chapter cuts, the score uses the opening chapter as hook, middle chapters as explain, and the final chapter plus the end card as payoff; it may split the explanation at a chapter cut when track length requires it. Without chapter cuts, the scorer uses the story as hook and the end card as payoff, with that single-chapter transition allowed by design check. A reel uses one reel-role track when an eligible track spans the delivery; otherwise, if no eligible full-span track exists, it uses two reel-role sections joined at a chapter cut. Eligible tracks must require no credit, support the selected role, meet the LRA limit for that role, and cover their full frame-rounded source span (a lossy final-section track also needs the tail headroom above). The final section is back-timed through the end card. If no eligible arrangement fits without looping, scoring fails when all library assets are verified. If suitable tracks or effects are missing or invalid in the cache, the default is omitted with a console warning that names `aideos audio fetch`, and the delivery gate then refuses the film. Explicit owner audio remains authoritative for the part it covers. Rebuilding a derived reel recomputes a default score for reel timing; it does not reuse the long score.

`aideos design check` enforces the D6 soundtrack rules: library item existence and no-credit licensing; supported and story-position-correct music roles; sections covering the full delivery without gaps or overlaps and fitting their frame-rounded source spans; section transitions landing only at chapter cuts, except the single-chapter story-to-end-card closing transition; crossfades matching the format; effects matching a visual event within +/- 2 frames; no upper limit on how many effects a film uses (the [export gate](EXPORT_GATE.md) sets a floor instead), but no more than two effects piled on one moment, no non-tick pair closer than 0.5 seconds and at most four effect families; reel soundtracks using at most two tracks, with a two-section reel-role exception only for contiguous, chapter-aligned coverage when no eligible full-span reel track exists; and tracks with LRA above 10 restricted to payoff or outro roles. Regression coverage is in `backend/designCheck/designCheck.test.ts` under D6 cases and `backend/designCheck/soundtrackReel.test.ts` for the reel fallback.

With a custom `AIDEOS_VIDEOS_DIR`, render staging includes the active `.audio-library` cache alongside video packages. The master stage measures delivered loudness and true peak, then applies gain toward -16 LUFS. When limiting is needed, it encodes an AAC candidate, remeasures the encoded output, adjusts gain from the measured loudness, and tightens the limiter if the encoded true peak remains above -1 dBTP. It retries up to five times and replaces the render only when the candidate meets both targets; otherwise it retains the original. Silent or unmeasurable renders warn and keep the original.

### Studio soundtrack controls

In Studio's Edit stage, the Music lane shows each section's role and track title. The Sound effects lane shows event markers. Double-click a music section to open the Mix panel. You can audition a cached track, swap it for another library item with the same role, set music and effects levels, and read soundtrack credits. A swap fetches and verifies the selected item before the edit is committed. Each accepted edit creates one undo step.

Studio edits target the Long film. The server rebuilds and checks the soundtrack before committing a swap or level change. Owner saves also check soundtrack validity. Moving a section off a chapter cut or an effect away from its event is rejected. Soundtrack sections and effect clips cannot be split in the timeline. When `design.json` has an authored soundtrack, a reel build resolves those cues against Reel timing. Without an authored design soundtrack, an existing `film.soundtrack` carries forward; a generated default score is recomputed for Reel timing.

### Cutting on the beat

An option that is off by default. With it off, a film is exactly what it was. With it on, scene cuts and picture changes move to the nearest beat of the film's library music. The voice never moves.

**Switch it** in any of these places. It works for the Long film and its Short.

- **Studio**: "Cut on the beat" above the tracks in the Mix panel. The line under it says how many cuts are on a beat and why the others are not.
- **Command line**: `aideos beat <film> on|off` for a finished film; without `on` or `off` it lists every cut with its distance from the beat. `--cut-on-beat` on `aideos film` and `aideos direct`.
- **Script file**: a line of its own, `Cut on the beat: on`. It is a setting and is never narrated.
- **Production controls**: `"cutOnBeat": "on"`.

**What moves.** First each track except the last starts up to one beat earlier or later (`beatShiftFrames`), so that as many pauses as possible hold a beat; a track that would bring no further cut onto a beat stays where it is. The last track never moves, so the film still closes on its last note. Then each cut that is not on a beat moves to one, at most 0.25 s (7 frames at 30 fps), and only inside the pause it already sits in. Scene animation, camera poses and effects in that pause move with it; a short animation keeps its own speed. A cut stays put when the beat falls in a spoken word, when no beat is near enough, when the music plays no beat there, or when the move would break the design check. A cut within 45 ms of a beat counts as on it.

**Captions.** A film without caption times of its own spreads each scene's words evenly over the scene, so its captions would follow a moved cut. With the option on, they get the measured time of every spoken word instead.

**Undo.** `film.beatTiming` records every changed value. Switching off, a design rebuild, a track swap and a level change all start again from the film's own timing.

**The beat of a track** is found on this machine by `backend/audioLibrary/beats.ts`, once per track, and kept beside it as `<id>.beat.json` in the cache: tempo, first beat, and the parts of the track where the beat can be heard. `mk-615` and `mk-148` have no steady beat. The last track of a film plays its own ending, and some endings fade out without a beat (`mk-634`), so the last scenes of such a film stay where they are.

**Limits.** Pauses between scenes of one chapter are short, about 0.2 s, so not every cut can reach a beat. A Short with its own narration cut is not narrated again when the option is switched. Cinema films are left as they are; they have `score.quantizePauses`.

## 3. Storage and Cache Layout

- **Manifest**: `audio/library.json` (schema `aideos.audio-library/1`) holds IDs, metadata, source URLs, licenses (an item may quote the licence wording in `licence.text`), SHA256 hashes, duration, and measured loudness (integrated LUFS, true peak dB, and LRA). Music items also carry the measured `profile` (speech-band share and swells) and may carry `instrumental`. Recorded effects carry the measured `onsetSec`: many files open with 0.1 to 0.4 s of near silence, so the mixer plays a library recording from its onset and it is heard on the change it belongs to. An item may set `"required": false` so that a failed fetch of it does not fail `aideos audio fetch`.
- **Cache**: Assets are saved to `.audio-library/` inside the active videos directory. By default this is `videos/.audio-library/`; setting `AIDEOS_VIDEOS_DIR` moves the cache with personal video packages.
- **Serving**: The editor's `/videos/*` middleware serves files from the active videos directory, including the audio cache. A native render stages the audio it plays inside its own render package, read from the active videos directory, `.audio-library` included. `listVideoPackages()` skips the hidden cache directory.
- **Test override**: `AIDEOS_AUDIO_LIBRARY` names a manifest to use instead of `audio/library.json` in Node and in the Studio dev server. Only `backend/testSupport/fixtureVideosDir.ts` sets it: each test process gets the real library plus a few tiny hash-locked synthetic tracks and effects cached in its throwaway videos directory, so the compulsory music and effects can be assigned with no network and no real tracks.
- **Git Ignore**: Git ignores `*.mp3`, `*.wav`, `*.ogg`, and the `videos/.audio-library/` directory.

## Voice Booth teleprompter: where the voice goes

The recording step has three ways to move the script, and the page says what each one does with the voice:

- **Follow on this computer** (the default when `whisper-server` and a cached whisper model are installed): the Studio's own machine hears the last 4 seconds of speech. Nothing is saved or sent to the internet for this. The recognizer uses about 740 MB with the small model while the recording step is open, and stops when the take ends or after 60 seconds without use.
- **Follow with browser service**: the browser sends the microphone audio to its speech service. In Chrome that is Google (`www.google.com/speech-api`). It is never the default: only the reader turns it on.
- **Scroll at a set speed** (the default when following on this computer is not available): does not listen.

If following on this computer fails during a take, the script scrolls at a set speed and the recording continues. It never switches to the browser service by itself.

## Voice Booth cleanup

Every Voice Booth take, and "Clean current narration" on a film, runs one chain (`cleanBoothTake` in
`backend/audio/voiceBooth/autoTrim.ts`). The upload and `raw.wav` are never changed.

1. Find the pauses between phrases (`speechPauses.ts`). A pause never contains part of a word.
2. Turn pauses down to a quiet room: breaths, rustles, clicks and the recording beep.
3. Shorten long pauses by the punctuation before them, with crossfaded cuts inside the pause. Film narration skips this step, so its timing stays exact.
4. Remove room noise and echo with the local neural denoiser (`neural_enhance.py`). A little of the room stays in, so the voice never sits in dead silence.
5. Match the voice to a warm, clear narration tone, soften harsh "s" sounds and even out loud words (`voiceTone.ts`).
6. Master to -15 LUFS with a true-peak limit.

Install the denoiser once with `aideos voice-setup`. It needs `uv` and 3 GB of free disk, and puts pinned packages and
checksummed weights in `~/.aideos/voice-enhancer`. Without it the Booth uses FFmpeg for step 4 and says so in the take report.

### Word timings for "Use for <film>"

When a recording's clean-up ends, the Studio starts hearing the cleaned `master.wav` in a background process
(`backend/audio/voiceBooth/takeWords.ts`), one take at a time. The words are kept beside it in `words.json`, with the SHA-256 of
that master. "Use for <film>" uses them when they belong to that master. If they are not ready it waits for the running
recognition, or starts one. The film is changed only when the words are ready. A new recording sets background recognition
aside, and the recognition stops when the Studio stops. When recognition fails, the captions are reported as out of date with
the reason, and the next "Use for <film>" tries again.

When the take speaks the film's script, "Use for <film>" also times the film to it: `narration.json`, word times, captions,
scene lengths, and the design built again so artwork and effects land on the spoken words. A line that is missing, cut off or
said twice is heard once more on its own. If it is still wrong, or a line is not in the take, the film keeps its earlier voice,
the good lines are kept, and the Booth names the lines and offers "Record this line". See "The owner's own recording" in
[Production pipeline](PRODUCTION_PIPELINE.md). Lines that are not English cannot be compared: they are placed between their
neighbours by length and shown as not checked.

Narration made by a speech engine keeps its own cleanup setting; see [Natural narration](NATURAL_NARRATION.md).
