/**
 * File Description: The goldfish of the Studio in his bubble, articulated into torso, dorsal fin, left and right pectoral fins, and tail from our own painted art so he swims calmly with phase delay, looks toward what is checked, and performs a joyful turn when done. Stands still with reduced motion.
 * Inputs and outputs: working, celebrating, paused, lookAt/looksAround, job -> the layered articulated goldfish; decorative (aria-hidden), plain words stand beside him.
 * Used by: editor/src/components/chat/FilmChat.tsx, editor/src/components/shell/{FilmsHome,StudioPath,StudioHeader}.tsx, editor/src/components/team/{FishTankGrid,FishEditor,MakersGrid,TeamButton,TeamCard,WordsPage}.tsx, editor/src/components/testSwim/TestSwimOverlay.tsx, editor/src/components/timeline/CalmTimeline.tsx, editor/src/screens/EditStage.tsx.
 */

import { useEffect, useId, useRef } from "react";
import body from "../assets/pal-body.webp";
import glass from "../assets/glass.webp";
import mini from "../assets/pal-mini.webp";
import tail from "../assets/pal-tail.webp";
import type { Job } from "../../../backend/agentRun/connectionTypes";
import { cn } from "./ui";
import "./goldfish.css";
import "./team/team.css";

/** The nearest the pointer counts, so his eyes do not jump when it is on him (px). */
const NEAREST_PX = 60;

export interface GoldfishProps {
  working?: boolean;
  celebrating?: boolean;
  paused?: boolean;
  looksAround?: boolean;
  /** Fixed gaze direction in [-1, 1] (for example looking toward the live checked film). */
  look?: { x: number; y: number } | null;
  job?: Job;
  className?: string;
}

/** The goldfish, articulated and alive. */
export function Goldfish({
  working = false,
  celebrating = false,
  paused = false,
  looksAround = false,
  look = null,
  job,
  className,
}: GoldfishProps) {
  const root = useRef<HTMLSpanElement>(null);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  useEffect(() => {
    if (look && root.current) {
      root.current.style.setProperty("--look-x", look.x.toFixed(2));
      root.current.style.setProperty("--look-y", look.y.toFixed(2));
      return;
    }
    if (!looksAround) {
      root.current?.style.setProperty("--look-x", "0");
      root.current?.style.setProperty("--look-y", "0");
      return;
    }
    let turn = 0;
    const track = (event: PointerEvent) => {
      cancelAnimationFrame(turn);
      turn = requestAnimationFrame(() => {
        if (!root.current) return;
        const box = root.current.getBoundingClientRect();
        const [x, y] = [event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2];
        const far = Math.max(NEAREST_PX, Math.hypot(x, y));
        root.current.style.setProperty("--look-x", (x / far).toFixed(2));
        root.current.style.setProperty("--look-y", (y / far).toFixed(2));
      });
    };
    window.addEventListener("pointermove", track, { passive: true });
    return () => {
      cancelAnimationFrame(turn);
      window.removeEventListener("pointermove", track);
    };
  }, [looksAround, look]);

  return (
    <span
      ref={root}
      aria-hidden
      data-working={working || undefined}
      data-celebrate={celebrating || undefined}
      data-paused={paused || undefined}
      data-job={job}
      className={cn("goldfish", className)}
    >
      <span className="goldfish-ball">
        <svg className="goldfish-rig goldfish-swim" viewBox="0 0 100 100">
          <defs>
            <clipPath id={`${uid}-dorsal`}><polygon points="41,11 64,11 63,34 42,30" /></clipPath>
            <clipPath id={`${uid}-finl`}><polygon points="20,64 36,64 36,80 20,80" /></clipPath>
            <clipPath id={`${uid}-finr`}><polygon points="56,62 72,62 72,82 56,79" /></clipPath>
            <clipPath id={`${uid}-torso`}>
              <path d="M43,28 C54,28 65,36 67,49 C68,57 64,63 59,66 L56,71 C51,78 40,78 34,74 L32,68 C25,63 20,54 19,45 C19,38 24,35 30,35 C34,30 39,28 43,28 Z" />
            </clipPath>
            <clipPath id={`${uid}-el`}><ellipse cx="23.2" cy="44.8" rx="2.3" ry="5.8" /></clipPath>
            <clipPath id={`${uid}-er`}><circle cx="51.5" cy="46.4" r="6.5" /></clipPath>
          </defs>
          <g className="gf-drift">
            <g className="gf-dorsal" clipPath={`url(#${uid}-dorsal)`}>
              <image href={body} x="0" y="0" width="100" height="100" />
            </g>
            <g className="gf-fin-l" clipPath={`url(#${uid}-finl)`}>
              <image href={body} x="0" y="0" width="100" height="100" />
            </g>
            <g className="gf-tail">
              <image href={tail} x="0" y="0" width="100" height="100" />
            </g>
            <g className="gf-torso-flex">
              <g clipPath={`url(#${uid}-torso)`}>
                <image href={body} x="0" y="0" width="100" height="100" />
              </g>
              <g clipPath={`url(#${uid}-el)`}>
                <g className="gf-pupil">
                  <circle cx="22.8" cy="43.8" r="2.2" fill="var(--nb-fish-dark)" />
                  <circle cx="23.3" cy="42.9" r="0.65" fill="var(--nb-fish-glint)" />
                </g>
                <rect className="gf-lid" x="20" y="38.5" width="7" height="12.5" fill="var(--nb-fish-skin)" />
              </g>
              <g clipPath={`url(#${uid}-er)`}>
                <g className="gf-pupil">
                  <circle cx="51.5" cy="46.4" r="3.7" fill="var(--nb-fish-dark)" />
                  <circle cx="52.6" cy="44.9" r="1.15" fill="var(--nb-fish-glint)" />
                </g>
                <rect className="gf-lid" x="44.5" y="39.5" width="14" height="14" fill="var(--nb-fish-skin)" />
              </g>
              <g className="gf-fin-r" clipPath={`url(#${uid}-finr)`}>
                <image href={body} x="0" y="0" width="100" height="100" />
              </g>
            </g>
          </g>
        </svg>
        <img className="goldfish-glass" src={glass} alt="" />
      </span>
      <i className="goldfish-bubble" /><i className="goldfish-bubble" /><i className="goldfish-bubble" />
    </span>
  );
}

/** The goldfish as a small still picture. */
export function GoldfishMini({ job, className }: { job?: Job; className?: string }) {
  return <img src={mini} alt="" data-job={job} className={cn("rounded-full", className)} />;
}
