/**
 * File Description: Tailwind theme for the Aideos editor chrome.
 * Inputs and outputs: token definitions -> Tailwind CSS utility configuration.
 * Used by: PostCSS and Tailwind build process.
 */

/** @type {import('tailwindcss').Config} */
export default {
  theme: {
    fontSize: {
      xs: ["var(--nb-text-xs)", { lineHeight: "1.4" }],
      sm: ["var(--nb-text-sm)", { lineHeight: "1.45" }],
      base: ["var(--nb-text-base)", { lineHeight: "1.5" }],
      lg: ["var(--nb-text-lg)", { lineHeight: "1.3" }],
      xl: ["var(--nb-text-xl)", { lineHeight: "1.2" }],
    },
    extend: {
      spacing: {
        ...Object.fromEntries([1, 2, 3, 4, 6, 8, 10, 12].map(step => [step, `var(--nb-space-${step})`])),
        panel: "var(--nb-panel)",
        workspace: "var(--nb-workspace)",
      },
      colors: {
        /* Chrome: app frame, panels, toolbars, modals */
        paper: "var(--nb-paper)",
        "paper-2": "var(--nb-paper-2)",
        "paper-3": "var(--nb-paper-3)",
        /* Recessed working surfaces: timeline canvas, lane gutters, script ground */
        sunken: "var(--nb-sunken)",
        "sunken-2": "var(--nb-sunken-2)",
        "sunken-3": "var(--nb-sunken-3)",
        /* Theme-independent matte directly behind the video frame */
        matte: "var(--nb-matte)",
        "matte-text": "var(--nb-matte-text)",
        /* Foregrounds */
        ink: "var(--nb-ink)",
        "ink-soft": "var(--nb-ink-soft)",
        "ink-mute": "var(--nb-ink-mute)",
        /* The one border colour */
        line: "var(--nb-line)",
        /* The one accent, and the role colours */
        primary: "var(--nb-select)",
        "primary-ink": "var(--nb-primary-ink)",
        select: "var(--nb-select)",
        "select-ink": "var(--nb-select-ink)",
        "select-tint": "var(--nb-select-tint)",
        "select-text": "var(--nb-select-text)",
        "danger-text": "var(--nb-danger-text)",
        success: "var(--nb-success)",
        danger: "var(--nb-danger)",
        warn: "var(--nb-warn)",
        info: "var(--nb-info)",
        /* The moment on screen, and a part being marked */
        now: "var(--nb-now)",
        marking: "var(--nb-marking)",
        /* A numbered comment on a picture */
        pin: "var(--nb-pin)",
        "pin-done": "var(--nb-pin-done)",
        "pin-ink": "var(--nb-pin-ink)",
        music: "var(--nb-music)",
        /* Timeline clip bodies */
        "clip-anim": "var(--nb-clip-anim)",
        "clip-video": "var(--nb-clip-video)",
        "clip-audio": "var(--nb-clip-audio)",
        "timeline-text": "var(--nb-clip-text)",
        "clip-subtitle": "var(--nb-clip-subtitle)",
        "clip-image": "var(--nb-clip-image)",
      },
      // Solid primary controls keep terracotta even when their thin edges need the lighter accent.
      backgroundColor: { primary: "var(--nb-primary)" },
      fontFamily: {
        sans: "var(--nb-font-sans)",
        title: "var(--nb-font-title)",
        brand: "var(--nb-font-brand)",
        mono: "var(--nb-font-mono)",
      },
      borderRadius: {
        none: "0",
        DEFAULT: "var(--nb-radius)",
        lg: "var(--nb-radius)",
      },
      /* One 1 px shadow under the picture, and one for what floats over the page. */
      boxShadow: {
        frame: "var(--nb-shadow-frame)",
        float: "var(--nb-shadow-float)",
        none: "none",
      },
      transitionTimingFunction: {
        nb: "var(--nb-ease)",
      },
      transitionDuration: {
        nb: "var(--nb-dur)",
        marker: "var(--nb-marker)",
      },
      keyframes: {
        "nb-marquee": {
          "0%": { backgroundPosition: "0 0" },
          "100%": { backgroundPosition: "28px 0" },
        },
      },
      animation: {
        "nb-marquee": "nb-marquee 600ms linear infinite",
      },
    },
  },
  plugins: [],
};
