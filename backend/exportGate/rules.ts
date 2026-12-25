/**
 * File Description: Every number the export gate holds a film to, in one place. The rules are the owner's of 2026-12-22 (docs/EXPORT_GATE.md); the levels were set against the published RoPE films.
 * Inputs and outputs: none -> the frozen gate limits.
 * Used by: backend/exportGate/gate.ts, backend/exportGate/events.ts, backend/exportGate/sound.ts, backend/defaultSoundtrack.ts.
 */

export const GATE_RULES = Object.freeze({
  opening: {
    /** The first seconds of the film that must grab the viewer. */
    windowSec: 3,
    /** Fewest visual events after the opening frame inside the window: the owner's number, and what a change every 1.5 s gives. */
    minEvents: 2,
    /** An event this close to 0 s is the opening frame itself, not something that happens to it. */
    openingFrameSec: 0.1,
  },
  pace: {
    /** Longest stretch without a scene, camera or major visual event, per format. */
    maxGapSec: { reel: 3, long: 5 },
    /** "About" 3 s and 5 s: a gap may run over by this much. */
    slackSec: 0.25,
    /** In a short, something on screen changes at least this often on average (median), captions and card swaps included: the four reference reels change every 1.3 to 1.5 s (reel study of 2026-12-24). They say nothing about long videos. */
    maxMedianSec: { reel: 1.5, long: null },
    /** Changes closer than this are one change when the median is taken. */
    sameChangeSec: 0.1,
  },
  /** Visual events closer than this are one moment, which one effect covers (the design check allows no two effects closer). */
  momentSec: 0.5,
  sound: {
    /** Length of one level window. */
    windowSec: 0.05,
    /** Levels are measured above this, because a phone speaker plays nothing under it. */
    highpassHz: 150,
    /** How far before and after a visual event its effect may sound. */
    leadSec: 0.3,
    lagSec: 0.5,
    /** Largest share of a film's visual moments that may be quiet on purpose (owner decision of 2026-12-25): a calm film still sounds at least one change in three. */
    maxQuietShare: 2 / 3,
    /** An effect is heard when it is at most this far under the voice and music playing at that instant. */
    maxUnderMixDb: 12,
    /** It must also be at most this far under the narration's usual level, so a tick in a silent gap does not count. */
    maxUnderVoiceDb: 20,
    /** An impact is nearly as loud as the narration. */
    impactMaxUnderVoiceDb: 10,
    /** An impact jumps by at least this much within `impactRiseSec`. */
    impactRiseDb: 10,
    impactRiseSec: 0.15,
    /** Below this a stem is silent. */
    silenceDb: -60,
  },
  cta: {
    /** How many closing sentences of the narration may hold the call to action (the end card's own line is one of them). */
    closingSentences: 4,
    /** Smallest share of the sentence's time in which the voice really sounds. */
    minVoicedShare: 0.6,
  },
});
