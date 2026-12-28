/**
 * File Description: Vite configuration and custom development API plugins for Aideos Studio editor server.
 * Inputs and outputs: Vite plugins and API route handlers -> Vite development and API server configuration.
 * Used by: npm run editor, Vite build, and Render container.
 */

import { environment, resolveStudioPort } from "../backend/env.ts";

import { releaseChannel } from '../backend/releaseChannel.ts';
import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { studioAddress } from './vite.front.config.ts'
import fs from 'node:fs'
import path from 'node:path'
import { stopExportsOnExit } from '../backend/server/routes/export.ts'
import { setupApiMiddlewares } from '../backend/server/studioServer.ts'
import {
  resolveAllowedHosts,
  resolveStudioHost,
} from '../backend/studioApiGuard.ts'
import dotenv from 'dotenv'
dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true })


stopExportsOnExit();



// Vite plugin to provide simple read/write API for films and video rendering
function filmApiPlugin(): Plugin {
  return {
    name: 'film-api',
    configureServer(server) {
      setupApiMiddlewares(server);
    },
    configurePreviewServer(server) {
      setupApiMiddlewares(server);
    },
  };
}

// Tests cache a synthetic audio library (AIDEOS_AUDIO_LIBRARY): serve that manifest in place of the committed audio/library.json the mixer imports. A no-op when unset.
const audioLibraryOverride = environment.AIDEOS_AUDIO_LIBRARY?.trim()
function audioLibraryOverridePlugin(): Plugin {
  return {
    name: 'aideos-audio-library-override',
    enforce: 'pre',
    resolveId(source) {
      return audioLibraryOverride && /audio\/library\.json$/.test(source) ? path.resolve(audioLibraryOverride) : null
    },
  }
}

// The public entries a build leaves out: `videos` is the tracked symlink to the video packages (personal films, gitignored),
// which Vite's own public copy follows, so every build used to copy every package into dist. Nothing reads them there: the
// dev and preview servers serve /videos/* from disk through setupApiMiddlewares, and the hosted frontend rewrites /videos/*
// to the backend (cloudflare/worker.ts).
const PUBLIC_BUILD_EXCLUDES = new Set(['videos'])

// Copies public/ into the build output as Vite's own copy does (following symlinks), minus PUBLIC_BUILD_EXCLUDES.
function publicDirWithoutVideosPlugin(): Plugin {
  let publicDir = ''
  let outDir = ''
  return {
    name: 'aideos-public-without-videos',
    apply: 'build',
    configResolved(config) {
      publicDir = config.publicDir
      outDir = path.resolve(config.root, config.build.outDir)
    },
    writeBundle() {
      if (!publicDir || !fs.existsSync(publicDir)) return
      for (const entry of fs.readdirSync(publicDir)) {
        if (PUBLIC_BUILD_EXCLUDES.has(entry)) continue
        fs.cpSync(path.join(publicDir, entry), path.join(outDir, entry), { recursive: true, dereference: true })
      }
    },
  }
}

export default defineConfig({
  // The front page is served at /front/ from editor/front; its links lead back to this server.
  plugins: [react(), studioAddress('/#films'), filmApiPlugin(), audioLibraryOverridePlugin(), publicDirWithoutVideosPlugin()],
  publicDir: path.resolve(__dirname, '../public'),
  build: {
    // publicDirWithoutVideosPlugin copies public/ instead, without the video packages.
    copyPublicDir: false,
  },
  server: {
    port: resolveStudioPort(releaseChannel(path.resolve(__dirname, '..')).port),
    // Bind loopback (127.0.0.1) by default so LAN peers cannot reach the local Studio API.
    // Opt in to binding other interfaces explicitly with HOST=0.0.0.0 (or `vite --host 0.0.0.0`, as Dockerfile does).
    host: resolveStudioHost(),
    strictPort: true,
    // CORS is enforced exclusively by setupApiMiddlewares (studioApiGuard) with an allowlist, never '*'.
    cors: false,
    // The hosted backend is this dev server (the API lives in its middleware), reached as
    // aideos-backend.onrender.com directly and through the hosted Studio (cloudflare/worker.ts). Vite rejects any
    // Host it does not know with a 403, so name the hosting domains; AIDEOS_ALLOWED_HOSTS adds more.
    allowedHosts: resolveAllowedHosts(),
    fs: {
      allow: ['..', ...(audioLibraryOverride ? [path.dirname(path.resolve(audioLibraryOverride))] : [])]
    },
    watch: {
      // Saving a film rewrites its generated module and package manifest. Those are data, not
      // editor source, so watching them would hot-reload the page on every autosave and throw the
      // user back to the first stage mid-edit.
      ignored: [
        path.resolve(__dirname, '../src/dl/films/**'),
        path.resolve(__dirname, '../src/dl/activeFilm.ts'),
        path.resolve(__dirname, '../videos/**'),
        path.resolve(__dirname, '../out/**'),
      ]
    }
  },
  preview: {
    port: resolveStudioPort(releaseChannel(path.resolve(__dirname, '..')).port),
    host: resolveStudioHost(),
    cors: false,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      'react': path.resolve(__dirname, '../node_modules/react'),
      'react-dom': path.resolve(__dirname, '../node_modules/react-dom'),
    }
  }
})
