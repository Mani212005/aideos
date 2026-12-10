# Vendored Geist (weight 700)

The review measures caption words with `aideos-render measure` on the vendored native Geist; these files serve only the
Chrome fallback for a machine without the built binary. That measuring page embeds them instead of fetching them from
`fonts.gstatic.com`. See [review documentation](../../../docs/REVIEW.md)
for the browser startup and timeout behavior.

Each file is the upstream Google Fonts file for Geist weight 700 (the one `@remotion/google-fonts/Geist` listed while
Remotion rendered), named `<subset>-<upstream file name>`. `GEIST_700_SUBSETS` in `../captionMeasurements.ts` lists
every file with the unicode range it serves; measuring throws naming a file that is missing here.

Geist is licensed under the SIL Open Font License 1.1, see `OFL.txt`.
