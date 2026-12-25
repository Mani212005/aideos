/**
 * File Description: Carve a vocal pocket in a music bus and duck it during speech.
 * Inputs and outputs: FFmpeg inputs 0 (bed) and 1 (voice) -> labelled music-only bus.
 * Used by: Cinema and Voice Booth mix callers.
 */

// Pad the detector so a short narration cannot cut off the music tail.
// FFmpeg 4.4's sidechaincompress only starts once its bed input has a named channel layout, and the resampler and
// equalizer leave it unnamed, so the bed lists mono and stereo. FFmpeg 5 and later keep the bed's own layout here
// (the list changes no sample); FFmpeg 4.4 takes the first entry, so a stereo bed is mixed to mono there.
export function cinemaDuck(): string {
  return [
    "[0:a:0]aresample=48000,equalizer=f=2450:t=q:w=1:g=-2.5,aformat=channel_layouts=mono|stereo[bed]",
    "[1:a:0]aresample=48000,apad[key]",
    "[bed][key]sidechaincompress=threshold=0.025:ratio=4:attack=18:release=420:knee=4:detection=rms[ducked]",
  ].join(";");
}
