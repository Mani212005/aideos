<!-- File Description: The audio library and its commands, how music and sound effects are chosen and mixed, cutting on the beat, and the Voice Booth. -->

# Music and sound

Music and sound effects come from `src/dl/audio/library.json`, a list with the source, licence and hash of each item. The sound files are not in git: `aideos audio fetch` downloads them into `.audio-library/` inside your videos folder and checks every hash. No music in the list needs a credit.

## Commands

```bash
aideos audio fetch                      # download everything; --item <id> for one, --force to do it again
aideos audio verify                     # check the downloaded files; exit code 1 when one is missing or changed
aideos audio profile --write            # measure new music and effects and store the result in the list
aideos audio import <id> /path/file.mp3 # add a file you downloaded by hand
```

To add your own track to the list, write its entry in `src/dl/audio/library.json` first (`url: null`, hash, size, licence, length, loudness, roles, moods, energy), then import the file. The import is refused when the hash differs.

## What a film gets

A film that names no music gets a score from the library; one that names no effects gets an effect on every visible event. The two are independent, and what you choose yourself is kept. The same film always gets the same choice. Without the downloaded library the film gets neither, and export refuses it and names `aideos audio fetch`.

To choose yourself, write a `soundtrack` block in `design/design.json`: music `sections` (library item, start, end) and `sfx` (library item, time). `aideos design check` says what does not fit. In the Studio, double-click a music section in the Cut lens to audition and swap tracks and set levels.

`backend/musicSelector.ts` ranks the tracks. It prefers one that leaves room for the voice, has no sudden swells where it plays, fits the energy of its part of the story and has not played yet in this film. Tracks are never looped.

The mixer lowers music while someone speaks and lets it rise in gaps of 0.6 s or more. Changes of track fade across a chapter cut, and the last track ends with the film. The delivered file is mastered to -16 LUFS with a true peak of at most -1 dB.

An effect you make 6 dB quieter is heard 6 dB quieter, and it plays from where its recording becomes audible. Films scored before 25 December 2026 counted this in another way. They keep the sound they were finished with: the way is recorded in `soundtrack.mix` of the film file (`effectCutsFrom` and `effectStart`), and for a film scored before that, the version of `src/dl/audio/library.json` it names tells it.

Two labels need proof, not a guess. `foley: true` is for recordings of real objects and air; only these are placed automatically. `instrumental` is set from the source's own statement or by listening: measurements cannot tell a voice from a synthesizer.

## Cutting on the beat

An option, off by default. With it on, scene cuts and picture changes move to the nearest beat of the film's library music. The voice never moves.

**Switch it** in any of these places. It works for the Long film and its Short.

- **Studio**: "Cut on the beat" above the tracks in the Mix panel. The line under it says how many cuts are on a beat and why the others are not.
- **Command line**: `aideos beat <film> on|off` for a finished film; without `on` or `off` it lists every cut with its distance from the beat. `--cut-on-beat` on `aideos film` and `aideos direct`.
- **Script file**: a line of its own, `Cut on the beat: on`. It is a setting and is never narrated.
- **Production controls**: `"cutOnBeat": "on"`.

**What moves.** First each track except the last starts up to one beat earlier or later (`beatShiftFrames`), so that as many pauses as possible hold a beat; a track that would bring no further cut onto a beat stays where it is. The last track never moves, so the film still closes on its last note. Then each cut that is not on a beat moves to one, at most 0.25 s (7 frames at 30 fps), and only inside the pause it already sits in. Scene animation, camera poses and effects in that pause move with it; a short animation keeps its own speed. A cut stays put when the beat falls in a spoken word, when no beat is near enough, when the music plays no beat there, or when the move would break the design check. A cut within 45 ms of a beat counts as on it.

**Captions.** A film without caption times of its own spreads each scene's words evenly over the scene, so its captions would follow a moved cut. With the option on, they get the measured time of every spoken word instead.

**Undo.** `film.beatTiming` records every changed value. Switching off, a design rebuild, a track swap and a level change all start again from the film's own timing.

**Limits.** Pauses inside a chapter are short, about 0.2 s, so not every cut can reach a beat, and some tracks have no steady beat. On Cinema films, cuts move through each shot's `startCue` offset and the library track's `music.offsetSec` inside speech silences, and can be reversed at any time.

## The Voice Booth: where your voice goes

Open the Booth for a specific film at `?film=<slug>#voice-booth`. Opening it from the Studio puts that link in the address bar. The script shows the film title and format. A Short made on its own uses the full script without a second reading deck.

When word timings are available, Studio Polish keeps the last complete reading of a repeated sentence. Repetitions written in the script stay. The preview lists removed restarts with their original times and words. Choose **Restore** beside a cut to make another take from the raw WAV and saved word timings. The original and the earlier polished take stay unchanged.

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

When you choose "Use for <film>", the film is timed to your recording at once: captions, scene lengths, and the artwork that follows spoken words. The film changes only when the words of the recording are ready.

Your recording then stays the film's voice. No other voice replaces it, whatever setting a later run has, until you choose that yourself: the Studio's voice button asks first and keeps a copy.

- **You change a line:** the run stops and names it. Record only that line with "Record this line" in the Voice Booth; it is joined into your old recording at the pauses. Leaving out whole sentences needs no new recording.
- **A line is missing, cut off or said twice:** the film keeps its earlier voice, and the Booth names the lines that still need yours.
- **You make a Short:** it is cut from the same recording.
- **A line is not in English:** it cannot be compared with the script, so it is placed by its length and shown as not checked.
