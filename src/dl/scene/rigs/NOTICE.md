# Stage resources

`registry.ts` freezes the cel treatment constants (`CEL_TREATMENT`) and the source hashes
of the dots-v1 treatment engine files (`src/dl/scene/materials/dotSamples.ts`,
`src/dl/scene/materials/dots.ts` and `src/dl/scene/materials/treatment.ts`).

Editing one of those files requires an explicit re-freeze:
`bunx tsx scripts/freeze_stage_resources.ts`.

Three.js is installed from npm at 0.180.0 (MIT); its licence is included by the package.
