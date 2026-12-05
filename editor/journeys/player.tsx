/**
 * File Description: Mounts the editor's native film preview (FilmPreviewCanvas) at native composition size, paused, with an ordinary seek button and a test-only stage visibility override, so journeys capture exactly what the Studio preview draws.
 * Inputs and outputs: query parameters (film, format Long or Reel, frame, autoCaptions) and the film API -> a paused native preview whose canvas carries the drawn exact frame in `data-stage-frame`.
 * Used by: player.html and the J3 preview/export and J13 caption journeys (backend/journeys/playerFrames.ts); excluded from the production editor entry point.
 */
import React from "react";
import { createRoot } from "react-dom/client";
import "./player.css";
import { parseFilm } from "../../src/dl/schema";
import { FilmPreviewCanvas } from "../src/preview/FilmPreviewCanvas";
import { usePreviewController } from "../src/preview/previewController";

const query = new URLSearchParams(location.search);
const response = await fetch(`/api/films/${encodeURIComponent(query.get("film") ?? "")}`);
if (!response.ok) throw new Error(`Preview fixture film: HTTP ${response.status}`);
const savedFilm = parseFilm((await response.json()).film);
// `autoCaptions=1` plays the film with no saved caption placement, so every card is content-sized (the default the caption-hug journey measures).
const film = query.get("autoCaptions") === "1"
  ? { ...savedFilm, captionPlacement: undefined, shots: savedFilm.shots.map((shot) => ({ ...shot, captionPlacement: undefined })) }
  : savedFilm;
const format = query.get("format") === "Reel" ? "reel" : "long";
const width = format === "reel" ? 1080 : 1920;
const height = format === "reel" ? 1920 : 1080;
const initialFrame = Number(query.get("frame") ?? "0");

// Exposes seek and isolated visibility controls outside the captured picture.
function FramePlayer() {
  const controller = usePreviewController(initialFrame);
  const [visibility, setVisibility] = React.useState<{ character?: string; prop?: string }>({});
  React.useEffect(() => {
    const update = (event: Event) => setVisibility((event as CustomEvent<{ character?: string; prop?: string }>).detail);
    window.addEventListener("aideos-test-stage-visibility", update);
    return () => window.removeEventListener("aideos-test-stage-visibility", update);
  }, []);
  return <>
    <div style={{ width, height }}>
      <FilmPreviewCanvas controller={controller} film={film} format={format} initialFrame={initialFrame} visibility={visibility} />
    </div>
    <input id="frame" aria-label="Absolute frame" type="number" defaultValue={initialFrame} />
    <button id="seek" onClick={() => controller.seekToFrame(Number((document.getElementById("frame") as HTMLInputElement).value))}>Seek to frame</button>
  </>;
}

createRoot(document.getElementById("player")!).render(<FramePlayer />);
