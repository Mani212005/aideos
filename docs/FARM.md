# Render farm

Phase 2 of the code-driven film stack plan (section 5, SCALE): a persisted queue, stateless workers, a content-addressed
store and a janitor, so 50 to 100 films render concurrently and as a queue on one machine or a few workers. It reuses
`RenderJob` ([RENDER_JOB.md](RENDER_JOB.md)) for every render. All code is in `backend/farm/` (Node only; the editor
bundle never reaches it). The command is `bun run farm -- <command>`.

Phase 6 adds the object store interface and configurable host-local scratch paths. The studio still uses its in-memory
registry (`backend/exportJobs.ts`) for progress callbacks, `prepare` and `cleanup` hooks, and cancellation.

Not in this slice (remaining Phase 6, each follows in a later change):

- Budget guard that pauses batch work, and token buckets for model, voice and review calls.
- Shot-level segments and the stitch task (splice, audio mastering, probe, sidecar). The unit is still one film in one
  format.
- GPU pool routing for films with a 3D stage, and autoscaling of CPU and GPU pools behind a provider interface.
- The 1,000 and 10,000 film load tiers. The load test covers 50 and 100 films.

## The task and its id

A task is one film in one format. Its spec is `{irHash, assetDigests, format, profile, frameRange, rendererVersion}`
(`taskSpec.ts`) and its id is the SHA-256 of the canonical spec (sorted keys). Same spec, same id, same bytes on the CPU
path, so a repeat submission is a cache hit and a duplicate run is harmless.

- `irHash` is the digest of the canonical Render IR JSON; the IR is stored under that digest.
- `assetDigests` maps each package file (fonts, artwork, audio) to its digest.
- `rendererVersion` for the native renderer is `native:<first 16 hex of the binary's SHA-256>` (`rendererVersion.ts`), so a
  rebuilt renderer never serves an old cache entry.
- The payload (not part of the id) names the film snapshot in the store, which the RenderJob needs for its sidecar.

`submitFilmTask` (`submit.ts`) stores the IR, every package file and the film snapshot, then enqueues. The farm renders
native films only: `farm submit` refuses a film the native renderer cannot draw and runs the delivery checks and audio
retiming once, at submission, because workers render stored packages.

## The queue

`sqliteQueue.ts` is one SQLite file (WAL, `BEGIN IMMEDIATE` for each write); the interface is in `queue.ts`.

| Rule | Behaviour |
| --- | --- |
| Lease | A worker claims one task with a time-limited lease and extends it by heartbeat. A lease that expires returns the task (the next claim reclaims it). |
| Priority | `studio_export`, then `draft`, then `review`, then `batch_final`. |
| Fair share | Within a class the owner with the fewest running tasks goes first, then the oldest task. `setOwnerCap` limits one owner's concurrent tasks. |
| Delivery | At least once. Output is idempotent, so a stale worker that finishes late is accepted once; the second finisher is told `already_done`. |
| Attempts | Counted when leased, so a crash costs one. Three attempts, a retry waits 2 s, 8 s, ... (`backoffBaseMs`, times four each time, capped at 5 minutes), then the task is `dead` and a dead-letter row keeps the reason and the whole log. A dead task is not retried by a repeat submission; `requeueDead` is an explicit action. |
| Back-pressure | `batch_final` work submitted while the oldest ready task is older than `maxBacklogAgeMs` is `parked`, not accepted and starved. Parked work is released oldest first when fewer than `resumeBelowDepth` tasks are ready. Urgent classes are never parked. |
| Disk is a signal | `release` returns a task without spending an attempt, so a full disk pauses leasing instead of failing films. |
| Cache | A finished task answers a repeat with `cache_hit` only while its output is still in the store. SQLite checks the object outside its write transaction and checks again if the result changed during the lookup. A missing output makes the task run again. A repeat while in flight is `coalesced`, and a better priority class raises the class of the task in flight. |

A database written by a newer schema is refused (`PRAGMA user_version`), the same rule as the version gate of the IR.

## The worker

`worker.ts`: one render at a time. Lease, fetch the task's inputs into the bounded local cache and link them into the
attempt directory (`<work root>/<worker id>/attempt-<task>-a<n>/`), run the executor, promote the mp4 and the sidecar
into the store, acknowledge, and always remove the attempt directory. The executor (`renderExecutor.ts`) is the
existing `createRenderJob` with the native renderer fed the stored package (`createNativeRenderer({ emit })`).

- **Gates.** Before leasing: free disk must exceed the existing 3 GiB reserve (`RENDER_RESERVE_BYTES`) plus the task disk
  budget, and free memory must exceed the task memory budget. Below either, the worker stops leasing and says why. A render
  that reports `RENDER_DISK_LOW` gives the task back for free and pauses leasing.
- **Budgets per task.** 2 GiB memory (resident set of the worker and its children) and 1 GiB disk (the attempt directory),
  sampled every 500 ms. Passing one aborts the task (a failed attempt) and records the peak.
- **Cost.** Worker seconds times the machine price (0.714 USD per hour by default, the plan's 16 vCPU on-demand price) goes
  into the task result, and a `farm` block (worker id, attempt, stage seconds, peaks) is added to the stored
  `<output>.render.json` sidecar. The sidecar differs between workers; the mp4 does not.
- **Log.** One structured log per task, kept in the queue with the task: submitted, leased, attempt started, inputs
  fetched, each stage, output promoted, completed or failed, attempt cleaned (with the bytes removed and the peaks).

## Content-addressed store, cache, garbage collection

`contentStore.ts` defines `ObjectStore`, the shared storage interface used by submission and workers. It accepts
asynchronous existence checks and streaming downloads. Implementations publish complete objects under their SHA-256
digest. An existence check returns false for a missing object and raises an error for a store failure. A download
of a missing object raises `MissingBlobError`.

The CLI uses the filesystem store. It stages read-only files through `tmp/` and atomically links them into
`objects/ab/<digest>` without replacing an existing object. Store objects and staging files use the same volume.
`LocalCache` downloads and verifies each digest, then evicts least recently used objects above its bound (5 GiB
by default). A task keeps its own links or copies in its attempt directory through cache eviction.

The farm tests use an in-memory S3-compatible double to exercise shared uploads, downloads and cache misses across
independent worker roots. A real bucket client and its retention policy require a deployment integration. Store
collection from a worker runs only for stores that provide local maintenance.

`gc.ts` is mark and sweep: it keeps every input of an unfinished task and the newest output of each film, format, profile
and frame range (live films keep it; other films keep it for `resultTtlMs`). A superseded output (a newer finished task
of the same film and format) and the inputs of dead tasks are not kept. Unmarked objects older than a grace period
(1 hour) are removed. The default age limit is `DEFAULT_OBJECT_MAX_AGE_MS` (7 days); `--ttl-days` overrides it for the store
and for the worker cache, which evicts objects unused for longer. It re-checks the object's time right before removing, and
`submitFilmTask` re-stages once if an input vanished after staging, so a submitter and a collection can overlap. `farm gc`
and the worker treat every package under the videos directory as a live film.

## The janitor

`janitor.ts`. After every task, success or failure, the worker removes its attempt directory. A killed worker cannot, so
the janitor and the store sweep run at every worker start, after every task and on an idle timer (`--sweep-ms`); a failed pass or sweep is reported and the worker carries on. An attempt directory stays only while the queue shows a
live lease for that worker, task and attempt; the directory of a worker that stopped answering goes entirely; stray
entries and unfinished store or cache puts older than 10 minutes go. The pass bar is zero bytes left under the work root.
`farm sweep` runs one sweep by hand.

## Commands

```bash
bun run farm -- worker [--root DIR] [--host-root DIR] [--executor native|stub] [--lease-ms N] [--poll-ms N] [--sweep-ms N] [--ttl-days N]
bun run farm -- submit <slug> [--format long|reel|both] [--profile final] [--class batch_final] [--owner NAME]
bun run farm -- status [--host-root DIR] [--json]
bun run farm -- sweep [--host-root DIR]
bun run farm -- gc [--ttl-days N]     # mark and sweep the store
bun run farm -- load-test --films 100 --workers 4
```

`SIGTERM` finishes the current task and stops; a second signal gives the running task back. The farm root is `--root`,
`AIDEOS_FARM_DIR` or `~/.aideos/farm` (`queue.sqlite`, `store/`, `logs/`). Host-local `cache/` and `work/` default
to the same root. Use `--host-root` or `AIDEOS_FARM_HOST_ROOT` to move both to another disk or directory. Workers on
the same host can share that local root. Run `status` and `sweep` with the worker's host root to inspect or clean it.
The load harness keeps its worker roots in the run's scratch directory.

## The load test

`backend/farm/loadTest.ts` (run by `loadTest.test.ts` at 50 and 100 films, and by `farm load-test`): 4 real worker
processes, the stand-in renderer behind the real RenderJob, both formats of every film, every film submitted twice (the second
pass arrives while the first runs), and workers SIGKILLed in the middle of a render in three waves, each replaced. Pass bar:
every task ends done or dead-lettered with a reason; zero bytes left in temp (after the kills left some and the janitor
removed them); no task rendered more than its attempts; every output equals the deterministic expectation; p95 completion
(since the first submission) within 1.5 times the ideal makespan (tasks times mean worker seconds over workers). The
stand-in sleeps 200 ms per task, so the table measures the farm, not the renderer. Real renders are covered by
`farmNative.test.ts` (one second of a fixture film, rendered on two farms, identical bytes), which skips when the native
binary is not built.

Not measured here: scaling efficiency past one machine (needs the multi-host tier), and the voice, model and review stages
(the plan lists them as the first thing to measure at 10,000 films).

## Known limits

- The claim query sorts the ready tasks of one SQLite file; it is far inside its limits at 100 films and is the first thing to replace (per-owner running counters, or Postgres `FOR UPDATE SKIP LOCKED`) for the 10,000 tier.
- A multi-host deployment still needs a network-capable queue and a real object store client. SQLite WAL requires all processes using the database to run on the same host.
- A worker that renders a package that no longer fits the IR version fails the attempt; the IR version gate (`schema`) already refuses an unknown document.
