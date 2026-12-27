/**
 * File Description: The themes a new project can choose and the rule that the chosen theme is binding.
 * A request to `/api/projects/new` can name these themes; the project stores the choice on `film.theme` (its
 * background preset and accent) and marks it with `theme.accentChosen: true`. Only a marked film is
 * bound: an accent written any other way (an old project's default, a look plan's own pick) is not a
 * choice. Every later stage reads that choice back from here: the agent task prompt, the agent briefs
 * and the design check, so no stage falls back to a colour of its own.
 * A film whose accent is changed notes the colours its drawings were made with (`theme.drawnWith`), and they are drawn in the new one. A colour that was only tried is not noted.
 * Inputs and outputs: theme ids, accents and films -> theme options, accent choices, resolved theme, a new project's film theme, bound theme.
 * Used by: backend/server/routes/projects.ts,
 * backend/agentBridge/contextBuilder.ts, backend/designSpec/brief.ts, backend/lookPlan/brief.ts,
 * backend/designCheck/designCheck.ts, backend/pipeline/design.ts, backend/designSpec/build.ts,
 * editor/src/components/LookChoices.tsx, editor/src/App.tsx and
 * editor/src/components/ReelPanel.tsx (filmAccent, the one accent every preview draws with), and (for
 * DEFAULT_PROJECT_ACCENT, the fallback when a film names no accent) backend/designSpec/shotTools.ts,
 * backend/editPlanner/{validator,interpreter}.ts, backend/nativeRenderer.ts, backend/sceneKit/svg.ts, src/dl/convertFilm.ts,
 * editor/src/state/placeholderFilm.ts.
 */

import type { BackgroundPreset, ThemeConfig } from "./dl/schema";

/** One theme a new project can name. */
export interface ProjectThemeOption {
  id: string;
  name: string;
  accent: string;
}

/** The accent of the default theme, and the one every stage falls back to when a film names no accent; never purple, which appears only when the user chose it. */
export const DEFAULT_PROJECT_ACCENT = "#FF6B00";

/** The design system's own accent. A drawing may use it unless the owner chose another colour for the film. */
export const DEFAULT_SYSTEM_ACCENT = "#635BFF";

/** The themes a request to `/api/projects/new` can name; `id` is a `film.theme.background` preset (the schema rejects any other value). */
export const PROJECT_THEMES: readonly ProjectThemeOption[] = [
  { id: "smooth-dark", name: "Smooth Dark", accent: DEFAULT_PROJECT_ACCENT },
  { id: "paper-white", name: "Paper White", accent: "#635BFF" },
  { id: "blueprint", name: "Blueprint", accent: "#00E5FF" },
  { id: "dot-grid", name: "Terminal Dots", accent: "#10B981" },
];

/** The accents the Look lens offers, one click each. A film's own accent that is not in this list is shown beside them. */
export const ACCENT_CHOICES: ReadonlyArray<{ name: string; hex: string }> = [
  { name: "Orange", hex: "#FF6B00" },
  { name: "Indigo", hex: "#635BFF" },
  { name: "Green", hex: "#10B981" },
  { name: "Cyan", hex: "#00D2D3" },
  { name: "Rose", hex: "#F43F5E" },
  { name: "Amber", hex: "#F59E0B" },
  { name: "Violet", hex: "#8B5CF6" },
];

/** The theme a project gets when its creator chose none. */
export const DEFAULT_PROJECT_THEME_ID = "smooth-dark";

/** The theme and accent a project is bound to. */
export interface BoundTheme {
  background: string;
  accent: string;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Looks up a dialog theme by id, falling back to the default theme. */
export function projectThemeById(id: string | undefined): ProjectThemeOption {
  return PROJECT_THEMES.find((t) => t.id === id) ?? PROJECT_THEMES.find((t) => t.id === DEFAULT_PROJECT_THEME_ID)!;
}

/** The name a bound theme is shown by: the dialog theme's name, or the background preset id when it is not a dialog theme. */
export function boundThemeName(background: string): string {
  return PROJECT_THEMES.find((t) => t.id === background)?.name ?? background;
}

/** Resolves the theme and accent a new project is created with: the creator's choice, else the chosen theme's own accent. */
export function resolveProjectTheme(themeId: string | undefined, accent: string | undefined): BoundTheme {
  const theme = projectThemeById(themeId);
  return { background: theme.id, accent: accent && HEX.test(accent) ? accent : theme.accent };
}

/** Builds a new project's `film.theme` from the create request, marking the accent chosen exactly when the request carried a theme or accent. */
export function newProjectFilmTheme(themeId: string | undefined, accent: string | undefined): ThemeConfig {
  const resolved = resolveProjectTheme(themeId, accent);
  return {
    background: resolved.background as BackgroundPreset,
    fontFamily: "geist",
    storyStyle: "script-metaphor",
    cameraAngle: "isometric",
    accent: resolved.accent,
    ...(themeId || accent ? { accentChosen: true } : {}),
  };
}

/** The theme a film is bound to (its chosen background and accent), or null when the user chose none for it. */
export function boundTheme(film: { theme?: { background?: string; accent?: string; accentChosen?: boolean } } | null | undefined): BoundTheme | null {
  const accent = film?.theme?.accent;
  if (film?.theme?.accentChosen !== true || !accent || !HEX.test(accent)) return null;
  return { background: film?.theme?.background ?? DEFAULT_PROJECT_THEME_ID, accent };
}

/** True when somebody chose the film's theme. Every film is given the default one, so that one counts only when it is bound. */
export function themeWasChosen(film: { theme?: { background?: string; accent?: string; accentChosen?: boolean } }): boolean {
  return boundTheme(film) !== null || (film.theme?.background ?? DEFAULT_PROJECT_THEME_ID) !== DEFAULT_PROJECT_THEME_ID;
}

/** Compares two #rrggbb colours ignoring case. */
export function sameColour(a: string, b: string): boolean {
  return a.toUpperCase() === b.toUpperCase();
}

/** The accent a film draws with: its chosen one, else its manifest accent, else the default theme's accent. */
export function filmAccent(film: { accent?: string; theme?: { background?: string; accent?: string; accentChosen?: boolean } } | null | undefined): string {
  return boundTheme(film)?.accent ?? (film?.accent && HEX.test(film.accent) ? film.accent : DEFAULT_PROJECT_ACCENT);
}

/** The accent a Studio preview draws with, matching the render conversion: the chosen one, else the manifest accent, else the film's own theme accent, else the default theme's accent; always a real #rrggbb colour. */
export function previewAccent(film: { accent?: string; theme?: { background?: string; accent?: string; accentChosen?: boolean } } | null | undefined): string {
  const chosen = boundTheme(film)?.accent;
  if (chosen) return chosen;
  return [film?.accent, film?.theme?.accent].find((c): c is string => typeof c === "string" && HEX.test(c)) ?? DEFAULT_PROJECT_ACCENT;
}

/** The parts of a film, or of its timeline copy, that carry its accent. */
type Coloured = { accent?: string; theme?: ThemeConfig };

// True for white, black and grey: a drawing uses them for paper, text and shadow, so none of them can be known as its accent.
function isNeutral(colour: string): boolean {
  const channels = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
  return Math.max(...channels) - Math.min(...channels) <= 4;
}

/** Gives a film another accent. The first time it notes the accent the film was made with, so its drawings follow. A colour picked after that is only tried: a build notes it when a drawing was made with it (`withDrawingsNoted`). */
export function withAccent<T extends Coloured>(film: T, accent: string): T {
  // A film whose accent was changed before it kept this note may have the drawings' colour in its theme only.
  const { drawnWith = [film.theme?.accent, film.accent ?? filmAccent(film)].filter((colour) => colour !== undefined), ...theme } = film.theme ?? {};
  const kept = drawnWith.filter((colour, i) => drawnWith.findIndex((one) => sameColour(one, colour)) === i);
  return { ...film, accent, theme: { ...theme, accent, ...(kept.some((one) => !sameColour(one, accent)) ? { drawnWith: kept } : {}) } };
}

/** Notes the accent of a recoloured film as one its design was made with, when the design or a drawing names it. The default purple counts only in a film whose colour somebody chose: in every other it is allowed beside the accent. */
export function withDrawingsNoted(theme: ThemeConfig, accent: string, made: readonly string[]): ThemeConfig {
  const { drawnWith } = theme;
  if (!drawnWith || drawnWith.some((one) => sameColour(one, accent)) || (sameColour(accent, DEFAULT_SYSTEM_ACCENT) && !theme.accentChosen)) return theme;
  return made.some((text) => text.toUpperCase().includes(accent.toUpperCase())) ? { ...theme, drawnWith: [...drawnWith, accent] } : theme;
}

/** Whether the film's design was made with this accent before the owner picked another. */
export function wasAccent(colour: string, film: Coloured): boolean {
  return film.theme?.drawnWith?.some((one) => sameColour(one, colour)) === true;
}

/** Returns a drawing's text in the film's accent: the file keeps the colour it was made with, and white, black and grey stay as they are. */
export function inFilmAccent(svg: string, film: Coloured): string {
  return svg.replace(/#[0-9a-f]{6}(?=(?:[0-9a-f]{2})?(?![0-9a-f]))/gi, (colour) => (!isNeutral(colour) && wasAccent(colour, film) ? filmAccent(film) : colour));
}
