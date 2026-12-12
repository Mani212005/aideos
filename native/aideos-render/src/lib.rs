//! File Description: The native renderer of aideos (Phase 1 of the native renderer plan): evaluates a Render IR (`aideos.render/1`, `/2` with the Three stage, `/3` with pictures) as a pure function of the frame number and draws the frame with Skia. Skia's CPU rasterizer is the deterministic reference; an optional GPU path (feature `gpu`) draws the same frame through an EGL OpenGL context. `video` renders a whole film through the R3 encoder (`aideos-encode`) `measure` gives the TypeScript emitter the raster's own text metrics, and `preview` serves the Studio editor's frames from loaded films.
//! Inputs and outputs: a Render IR file and its package directory -> rendered frames (RGBA pixels, PNG) or an encoded mp4; a measure request -> text widths and line metrics.
//! Used by: the `aideos-render` CLI (src/main.rs), the crate's tests, backend/nativeRenderer.ts through the CLI and backend/preview/previewWorker.ts through `aideos-render preview`.

pub mod eval;
pub mod footage;
#[cfg(feature = "gpu")]
pub mod gpu;
pub mod measure;
pub mod preview;
pub mod raster;
pub mod renderer;
pub mod sha256;
pub mod svg;
pub mod video;

pub use eval::Format;
#[cfg(feature = "wgpu-stage")]
pub use raster::stage3d::{StageAdapter, StageGpu};
pub use renderer::{RenderError, RenderedFrame, Renderer, SharedAssets};
