/**
 * File Description: The goldfish of the Studio in his bubble. He swims, blinks and blows bubbles; on the start page his eyes follow the pointer. Drawn in layers, our own art.
 * Inputs and outputs: how large he is, whether he works or looks around, and the job in the team whose colour he has -> the picture; it says nothing to a screen reader, what he means stands beside him in words.
 * Used by: editor/src/components/chat/FilmChat.tsx, editor/src/components/shell/{FilmsHome,StudioPath}.tsx, editor/src/components/team/{FishTankGrid,FishEditor,MakersGrid,TeamButton,TeamCard,WordsPage}.tsx, editor/src/components/timeline/CalmTimeline.tsx, editor/src/screens/EditStage.tsx.
 */

import { useEffect, useRef } from "react";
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

/** The goldfish, alive. */
export function Goldfish({ working = false, looksAround = false, job, className }: { working?: boolean; looksAround?: boolean; job?: Job; className?: string }) {
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!looksAround) return;
    let turn = 0;
    const look = (event: PointerEvent) => {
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
    window.addEventListener("pointermove", look, { passive: true });
    return () => {
      cancelAnimationFrame(turn);
      window.removeEventListener("pointermove", look);
    };
  }, [looksAround]);
  return (
    <span ref={root} aria-hidden data-working={working || undefined} data-job={job} className={cn("goldfish", className)}>
      <span className="goldfish-ball">
        <span className="goldfish-swim">
          <img className="goldfish-tail" src={tail} alt="" />
          <img src={body} alt="" />
          <i className="goldfish-eye goldfish-eye-left"><u /><s /></i>
          <i className="goldfish-eye goldfish-eye-right"><u /><s /></i>
        </span>
        <img src={glass} alt="" />
      </span>
      <i className="goldfish-bubble" /><i className="goldfish-bubble" /><i className="goldfish-bubble" />
    </span>
  );
}

/** The goldfish as a small still picture. */
export function GoldfishMini({ job, className }: { job?: Job; className?: string }) {
  return <img src={mini} alt="" data-job={job} className={cn("rounded-full", className)} />;
}
