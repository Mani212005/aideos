/**
 * File Description: Look tab of the Cinema Shot Inspector: shot ground colour swatches, cut-flash toggle, and film-wide Darkroom finish picker.
 * Inputs and outputs: Selected manifest shot, palette entries, effective Darkroom finish, readOnly flag, and mutation callbacks -> Look tab controls.
 * Used by: editor/src/components/cinema/CinemaShotInspector.tsx.
 */

import { Zap } from "lucide-react";
import type { CinemaShotManifest, ColorSpec } from "../../../../backend/cinema/schema";
import {
  DARKROOM_PRESETS,
  type DarkroomManifestChoice,
  type ResolvedDarkroomFinish,
} from "../../../../backend/cinema/darkroom/presets";
import { cn } from "../ui";
import { CINEMA_FOCUS_RING, colorSpecToCss } from "./cinemaInspectorShared";
import { formatGroundName } from "./cinemaPanelLogic";

interface DarkroomSwatchItem {
  id: DarkroomManifestChoice;
  shortName: string;
  fullName: string;
  background: string;
}

const DARKROOM_SWATCHES: ReadonlyArray<DarkroomSwatchItem> = [
  {
    id: "none",
    shortName: "None",
    fullName: "None",
    background: "linear-gradient(135deg, #f3f5f8 0%, #c7cfd9 100%)",
  },
  {
    id: "clean",
    shortName: "Clean",
    fullName: DARKROOM_PRESETS.clean.name,
    background: "linear-gradient(135deg, #ffffff 0%, #dbe8f8 52%, #4a7ec7 100%)",
  },
  {
    id: "35mm-warm",
    shortName: "35mm Warm",
    fullName: DARKROOM_PRESETS["35mm-warm"].name,
    background:
      "radial-gradient(ellipse at 50% 45%, transparent 44%, rgba(28, 16, 6, 0.56) 100%), linear-gradient(135deg, #f9da9e 0%, #d58a4b 54%, #6a3a1d 100%)",
  },
  {
    id: "watercolor-paper",
    shortName: "Watercolor",
    fullName: DARKROOM_PRESETS["watercolor-paper"].name,
    background:
      "radial-gradient(ellipse at 50% 50%, transparent 52%, rgba(92, 74, 52, 0.30) 100%), linear-gradient(135deg, #fbf4e4 0%, #e1ccb1 52%, #a69984 100%)",
  },
  {
    id: "noir-grain",
    shortName: "Noir Grain",
    fullName: DARKROOM_PRESETS["noir-grain"].name,
    background:
      "radial-gradient(ellipse at 50% 45%, transparent 32%, rgba(0, 0, 0, 0.80) 100%), linear-gradient(135deg, #dfdfdf 0%, #666666 50%, #141418 100%)",
  },
  {
    id: "chalk-board",
    shortName: "Chalk Board",
    fullName: DARKROOM_PRESETS["chalk-board"].name,
    background:
      "radial-gradient(ellipse at 50% 50%, transparent 46%, rgba(8, 14, 12, 0.60) 100%), linear-gradient(135deg, #3f584f 0%, #243631 54%, #111b18 100%)",
  },
];

interface CinemaLookTabProps {
  selectedManifestShot: CinemaShotManifest;
  paletteEntries: Array<[string, ColorSpec]>;
  effectiveDarkroom: ResolvedDarkroomFinish | null;
  readOnly: boolean;
  onUpdateShotGround: (ground: string) => void;
  onToggleCutFlash: () => void;
  onUpdateDarkroomFinish: (choice: DarkroomManifestChoice) => void;
}

// Look tab controls: ground palette swatches, cut flash switch, and film-wide Darkroom finishes.
export function CinemaLookTab({
  selectedManifestShot,
  paletteEntries,
  effectiveDarkroom,
  readOnly,
  onUpdateShotGround,
  onToggleCutFlash,
  onUpdateDarkroomFinish,
}: CinemaLookTabProps) {
  return (
    <>
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-medium text-ink-soft">Ground</span>
          <span data-testid="cinema-ground-name" className="font-mono text-[11px] text-ink">
            {formatGroundName(selectedManifestShot.ground)}
          </span>
        </div>
        <div
          role="group"
          aria-label="Ground colour"
          className="flex flex-wrap items-center gap-1.5"
        >
          {paletteEntries.map(([key, spec]) => {
            const isSelected = selectedManifestShot.ground === key;
            const colourName = formatGroundName(key);
            return (
              <button
                key={key}
                type="button"
                data-ground={key}
                disabled={readOnly}
                aria-pressed={isSelected}
                aria-label={`Ground colour: ${colourName}`}
                title={colourName}
                onClick={() => onUpdateShotGround(key)}
                className={cn(
                  "h-6 w-6 shrink-0 rounded-full border-[1.5px] p-0 transition-transform motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50",
                  isSelected
                    ? "scale-[1.12] border-select shadow-[inset_0_0_0_2px_var(--nb-paper)]"
                    : "border-sunken-3 hover:scale-110",
                  CINEMA_FOCUS_RING,
                )}
                style={{ backgroundColor: colorSpecToCss(spec) }}
              />
            );
          })}
        </div>
      </div>

      <div className="mt-1 flex items-center justify-between gap-2 border-t border-line pt-3">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink-soft">
          <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden />
          Flash on cut
        </span>
        <button
          type="button"
          data-testid="cinema-flash-toggle"
          disabled={readOnly}
          aria-pressed={selectedManifestShot.flashOnCut}
          onClick={onToggleCutFlash}
          className={cn(
            "inline-flex h-6 items-center justify-center rounded-[5px] border px-2 text-[11px] font-semibold transition-colors motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50",
            selectedManifestShot.flashOnCut
              ? "border-select bg-select-tint text-select-text"
              : "border-line bg-paper-2 text-ink hover:bg-sunken",
            CINEMA_FOCUS_RING,
          )}
        >
          {selectedManifestShot.flashOnCut ? "On" : "Off"}
        </button>
      </div>
      {/* Film-wide Darkroom finish swatches */}
      <div className="mt-1 flex flex-col gap-2 border-t border-line pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-medium text-ink-soft">Finish</span>
          <span
            data-testid="darkroom-active-label"
            className="truncate font-mono text-[11px] text-ink"
          >
            {effectiveDarkroom?.preset
              ? `${DARKROOM_PRESETS[effectiveDarkroom.preset].name}${effectiveDarkroom.source === "channel" ? " (from channel)" : ""}`
              : "None"}
          </span>
        </div>
        <div
          role="group"
          aria-label="Darkroom finish"
          className="grid grid-cols-3 gap-1.5"
        >
          {DARKROOM_SWATCHES.map((swatch) => {
            const active =
              swatch.id === "none"
                ? !effectiveDarkroom?.preset
                : effectiveDarkroom?.preset === swatch.id;
            const isChannelDefault =
              swatch.id !== "none" &&
              effectiveDarkroom?.source === "channel" &&
              effectiveDarkroom.preset === swatch.id;
            const titleText = isChannelDefault ? `${swatch.fullName} (from channel)` : swatch.fullName;
            return (
              <button
                key={swatch.id}
                type="button"
                disabled={readOnly}
                data-darkroom-pick={swatch.id}
                aria-pressed={active}
                aria-label={titleText}
                title={titleText}
                onClick={() => onUpdateDarkroomFinish(swatch.id)}
                className={cn(
                  "flex flex-col overflow-hidden rounded-[6px] border p-0 text-left transition-colors motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50",
                  active
                    ? "border-select bg-select-tint text-select-text"
                    : "border-line bg-paper-2 text-ink-soft hover:border-sunken-3 hover:text-ink",
                  CINEMA_FOCUS_RING,
                )}
              >
                <span
                  aria-hidden
                  className="relative block h-6 w-full shrink-0 overflow-hidden border-b border-line/60"
                  style={{ background: swatch.background }}
                >
                  {swatch.id === "none" ? (
                    <span
                      className="absolute inset-0"
                      style={{
                        backgroundImage:
                          "linear-gradient(158deg, transparent calc(50% - 0.75px), rgba(110,115,125,0.55) 50%, transparent calc(50% + 0.75px))",
                      }}
                    />
                  ) : null}
                </span>
                <span className="block w-full truncate px-1.5 py-1 text-center text-[10.5px] font-medium leading-none">
                  {swatch.shortName}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
