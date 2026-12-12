/**
 * File Description: PostCSS configuration declaring Tailwind CSS and Autoprefixer plugins.
 * The Tailwind config path (and its `content.relative` globs) resolve from this file, not the
 * launch directory, so the Studio keeps its styling when started outside `editor/` (J3 journey).
 * Inputs and outputs: PostCSS plugin definitions -> processed CSS stylesheets.
 * Used by: Vite dev server and editor CSS production build.
 */

import { fileURLToPath } from "node:url"

export default {
  plugins: {
    tailwindcss: { config: fileURLToPath(new URL("./tailwind.config.js", import.meta.url)) },
    autoprefixer: {},
  },
}
