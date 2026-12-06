# File Description: Container for the hosted studio API and renderer, with Chromium, ffmpeg and the native renderer (`aideos-render`), which draws the Studio preview and the native exports.
# Inputs and outputs: repository source -> image that serves the editor and its API on port 8080.
# Used by: render.yaml (Render web service).

# 0. Build the native renderer. The Studio preview is drawn by it (backend/preview/), so the hosted studio needs it.
FROM rust:1-bookworm AS native
RUN apt-get update && apt-get install -y --no-install-recommends libfontconfig1-dev clang \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY native ./native
RUN cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render

FROM node:22-bookworm-slim

# 1. Install system dependencies: Chromium, FFmpeg, and Asian/Emoji/Western fonts
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    ffmpeg \
    libfontconfig1 \
    fonts-freefont-ttf \
    fonts-noto-color-emoji \
    fonts-ipafont-gothic \
    fonts-wqy-zenhei \
    libnss3 \
    libatk1.0-0 \
    libatk-bridge2.0-0 \
    libcups2 \
    libdrm2 \
    libxcomposite1 \
    libxdamage1 \
    libxrandr2 \
    libgbm1 \
    libasound2 \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    REMOTION_CHROME_BIN=/usr/bin/chromium \
    NODE_ENV=production \
    PORT=8080 \
    AIDEOS_PREVIEW_THREADS=2

WORKDIR /app

# 2. Copy project source code and install root and editor dependencies (the root postinstall
#    installs editor/ too, so this needs the source present first)
COPY . .
RUN npm ci --include=dev
# The release binary at the path backend/nativeRenderer.ts looks for (no Rust toolchain in this image).
COPY --from=native /src/native/target/release/aideos-render /app/native/target/release/aideos-render

# 3. Expose the service port
EXPOSE 8080

# 4. Start the studio server. The API lives in the editor dev server's middleware, so that is what
#    runs here; exec vite directly rather than through npm, which adds two npm processes (~60 MB)
#    on a 512 MB instance.
WORKDIR /app/editor
CMD ["./node_modules/.bin/vite", "--host", "0.0.0.0"]
