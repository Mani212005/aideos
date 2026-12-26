/**
 * File Description: A small still of a film, or of one of its scenes, drawn by the renderer from the film as it is saved.
 * Inputs and outputs: film id, a version that changes when the film does, optional scene -> the picture; `fallback` where no picture can be made (a read-only Studio, no renderer).
 * Used by: editor/src/components/{shell/FilmsHome,DesignView}.tsx.
 */

import { useState, type ReactNode } from "react";
import { useStudioReadOnly } from "../state/studioAccess";
import { cn } from "./ui";

export interface FilmPictureProps {
  filmId: string;
  /** Asks for the picture again when it changes; nothing is asked for while it is missing. */
  version?: string;
  /** The stored id of a scene; the film's own still without it. */
  scene?: string;
  alt: string;
  className?: string;
  fallback: ReactNode;
}

/** The still, or the fallback when there is none. */
export function FilmPicture({ filmId, version, scene, alt, className, fallback }: FilmPictureProps) {
  const readOnly = useStudioReadOnly();
  const [missing, setMissing] = useState<string | null>(null);
  if (readOnly || !version) return fallback;
  const src = `/api/preview/picture?${new URLSearchParams({ film: filmId, ...(scene ? { scene } : {}), v: version })}`;
  if (missing === src) return fallback;
  return <img src={src} alt={alt} loading="lazy" onError={() => setMissing(src)} className={cn("bg-sunken object-cover", className)} />;
}
