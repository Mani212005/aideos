/**
 * File Description: PostCSS configuration declaring Tailwind CSS and Autoprefixer plugins.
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
