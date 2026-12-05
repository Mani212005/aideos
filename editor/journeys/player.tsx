/**
 * File Description: Mounts the editor's FilmView inside a real Remotion Player at native composition size.
 * Inputs and outputs: query parameters (film, format, frame, autoCaptions) and the film API -> paused Player with an ordinary seek button.
 * Used by: player.html and the J3/J8 browser journeys; excluded from the production editor entry point.
 */
import React from "react";
import { createRoot } from "react-dom/client";
import { Player, type PlayerRef } from "@remotion/player";
import { FilmView } from "../../src/dl/Film";
import { buildTimeline, totalFrames } from "../../src/dl/camera";
import { parseFilm } from "../../src/dl/schema";
import { captionWordsForFilm } from "../../src/dl/captionsParser";
import { PALETTE, waitForSansFont } from "../../src/dl/tokens";

// The caption card hugs measured text, and the Player (unlike a Remotion render) does not wait for Geist before its first render: wait here so Player and export measure the same face.
await waitForSansFont();
const query = new URLSearchParams(location.search);
const response = await fetch(`/api/films/${encodeURIComponent(query.get("film") ?? "")}`);
if (!response.ok) throw new Error(`Player fixture film: HTTP ${response.status}`);
const savedFilm = parseFilm((await response.json()).film);
// `autoCaptions=1` plays the film with no saved caption placement, so every card is content-sized (the default the caption-hug journey measures).
const film = query.get("autoCaptions") === "1"
  ? { ...savedFilm, captionPlacement: undefined, shots: savedFilm.shots.map((shot) => ({ ...shot, captionPlacement: undefined })) }
  : savedFilm;
const timeline = buildTimeline(film);
const captionWords = captionWordsForFilm(film);
const width = query.get("format") === "Reel" ? 1080 : 1920;
const height = query.get("format") === "Reel" ? 1920 : 1080;
const initialFrame = Number(query.get("frame") ?? "0");

// Exposes seek and isolated visibility controls outside the captured picture.
function FramePlayer() {
  const ref = React.useRef<PlayerRef>(null);
  const [testVisibility, setTestVisibility] = React.useState<{ character?: string; prop?: string }>({});
  React.useEffect(() => {
    const update = (event: Event) => setTestVisibility((event as CustomEvent<{ character?: string; prop?: string }>).detail);
    window.addEventListener("aideos-test-stage-visibility", update);
    return () => window.removeEventListener("aideos-test-stage-visibility", update);
  }, []);
  return <>
    <Player ref={ref} component={FilmView} inputProps={{ film, timeline, accent: film.accent ?? PALETTE.accent, showRail: true, showGrid: false, captionWords, testVisibility }}
      durationInFrames={totalFrames(timeline)} fps={film.fps} compositionWidth={width} compositionHeight={height}
      initialFrame={initialFrame} style={{ width, height }} controls={false} acknowledgeRemotionLicense />
    <input id="frame" aria-label="Absolute frame" type="number" defaultValue={initialFrame} />
    <button id="seek" onClick={() => ref.current?.seekTo(Number((document.getElementById("frame") as HTMLInputElement).value))}>Seek to frame</button>
  </>;
}

createRoot(document.getElementById("player")!).render(<FramePlayer />);
