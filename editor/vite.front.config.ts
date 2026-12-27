/**
 * File Description: Vite configuration of the front page (editor/front), and the step that puts it and the built Studio into one folder for hosting.
 * Inputs and outputs: editor/front, and editor/dist from the Studio build -> editor/front/dist with the front page at / and the Studio at /studio/.
 * Used by: editor/vite.config.ts (studioAddress), npm run front and npm run build:front in editor/, scripts/ci.ts and .github/workflows/hosting.yml.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

const EDITOR = path.dirname(fileURLToPath(import.meta.url))
const STUDIO_BUILD = path.join(EDITOR, 'dist')

/** Writes the address of the Studio into the page: the local Studio while working on the page, /studio/ when hosted. #films opens the list of films instead of leading back here. */
export function studioAddress(address: string): Plugin {
  return { name: 'front-studio-address', transformIndexHtml: (html) => html.replaceAll('%STUDIO%', address) }
}

/** Copies the built Studio next to the front page. Its assets keep their absolute addresses; only its page moves to /studio/. */
function addStudio(): Plugin {
  let outDir = ''
  return {
    name: 'front-add-studio',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    buildStart() {
      if (!fs.existsSync(path.join(STUDIO_BUILD, 'index.html'))) {
        this.error('Build the Studio first: npm --prefix editor run build')
      }
    },
    closeBundle() {
      fs.cpSync(STUDIO_BUILD, outDir, { recursive: true, filter: (file) => file !== path.join(STUDIO_BUILD, 'index.html') })
      fs.mkdirSync(path.join(outDir, 'studio'), { recursive: true })
      fs.copyFileSync(path.join(STUDIO_BUILD, 'index.html'), path.join(outDir, 'studio', 'index.html'))
    },
  }
}

export default defineConfig(({ command }) => ({
  root: path.join(EDITOR, 'front'),
  // The Studio build already holds the shared icons, so the front page copies no public folder of its own.
  publicDir: command === 'serve' ? path.resolve(EDITOR, '../public') : false,
  plugins: [studioAddress(command === 'serve' ? 'http://localhost:3001/#films' : '/studio/#films'), addStudio()],
  server: { port: 3004 },
  build: { outDir: 'dist', emptyOutDir: true, assetsDir: 'assets/front', target: 'es2022' },
}))
