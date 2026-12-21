/**
 * File Description: Carve a vocal pocket in a music bus and duck it during speech.
 * Inputs and outputs: FFmpeg inputs 0 (bed) and 1 (voice) -> labelled music-only bus.
 * Used by: Cinema and Voice Booth mix callers.
 */

// Pad the detector so a short narration cannot cut off the music tail.
export function cinemaDuck(): string {
  return [
    "[0:a:0]aresample=48000,equalizer=f=2450:t=q:w=1:g=-2.5[bed]",
    "[1:a:0]aresample=48000,apad[key]",
    "[bed][key]sidechaincompress=threshold=0.025:ratio=4:attack=18:release=420:knee=4:detection=rms[ducked]",
  ].join(";");
}
