# Render jobs

`backend/renderJob.ts` owns the renderer-independent lifecycle:

`queued -> preparing -> rendering -> mastering -> probed -> done`

Every nonterminal state can fail or be cancelled. Terminal states cannot be re-entered or changed.
Calling `run()` again returns the same execution. `cancel()` aborts the backend, waits for teardown,
and removes the partial video, render sidecar and mastering report. Cleanup runs once.

The job copies its input film, checks delivery requirements and pending B-roll, prepares retimed
audio, asks the backend to check its disk budget, renders, masters audio, probes the finished file,
then writes `<output>.render.json`. That sidecar records the prepared film's canonical SHA-256 hash,
requested profile policy, the renderer that drew the file (`renderer`: `native`), a per-setting `profileSettingsApplied` map, and probed video stream facts
(codec, pixel format and color range). This is input provenance, not an acceptance verdict or a hash
of external footage, fonts or audio assets. For a film with production controls the sidecar also
records the `production` controls, the SHA-256 of the MP4 (`outputHash`) and any partial `frames`
range. `matchesProductionRender` accepts a file only when its native, full-length sidecar matches the
film hash, format and current file bytes. A delivered master gets its own sidecar with the delivered
hash ([Final delivery](WORKFLOW.md#final-delivery)).

`RENDER_PROFILES` is the shared policy table for `draft`, `review` and `final`. All currently request
lossless intermediates, H.264 CRF 16, limited-range yuv420p and AAC at 320 kbps. The native
renderer consumes this data directly ([NATIVE_ENCODE.md](NATIVE_ENCODE.md)), so its sidecar reports `profileSettingsApplied` true for each setting, alongside the
actual probed stream facts.

The `Renderer` interface accepts film data, a format, output path, profile and optional frame range.
Its context contains an `AbortSignal` and an output callback. It prepares backend resources, checks
its own measured disk budget, encodes, and releases resources. A Rust, Skia or ffmpeg implementation
can replace this interface without changing lifecycle states or importing capture-framework types.
The existing audio and probe functions are default services; tests use short synthetic services and
encoders through the same public interface.

Every caller hands the job the native renderer (`createNativeRenderer`, `backend/nativeRenderer.ts`). A film it
cannot draw fails the job while it prepares, with every reason, and a native failure fails the job. See
[The renderer](NATIVE_RENDERER.md#the-renderer).

`backend/pipeline/render.ts` keeps the verification helpers the job and the pipeline share (the ffprobe facts, the
audio report and the contact sheet). The Remotion adapter, its command assembly, public-directory staging and frame
sampling were removed with Remotion; the lifecycle, profile policy, provenance, delivery checks and process
cancellation are the job's own.

Behavior changes:

- All four delivery paths now perform the shared measured disk preflight and in-flight reserve
  check, pending B-roll check, retimed-audio preparation, mastering and final probe.
- Failures and cancellation remove partial outputs consistently across callers.
- Successful renders write a film-content sidecar. Review and manual commands now use an
  asynchronous subprocess through the same cancellation boundary as studio exports.
- The studio keeps its existing preparing/rendering/finishing/done/failed/cancelled API and real
  frame-count progress. Its registry maps these from the shared machine.
- Studio export, review and manual renders now encode with the pipeline's final flags, so they
  produce limited-range yuv420p rather than the full-range yuvj420p the old studio command made.

This change does not change the renderer, or add an active-film pointer
lock. The known cross-process pointer race remains part of the legacy backend.

The render farm ([FARM.md](FARM.md)) runs this same job in a worker from a persisted queue: it leases a task, renders a stored
package into an attempt directory with `createRenderJob`, promotes the output into a content-addressed store and removes
the directory. `createNativeRenderer({ emit })` lets a worker hand the native renderer a stored IR and package instead of
emitting from a film; without `emit` nothing changes.
