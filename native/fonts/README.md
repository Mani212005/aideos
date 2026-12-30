<!--
File Description: Provenance of the three variable fonts the native renderer sets every film's type in, and how to refresh them.
-->

# Native renderer fonts

Geist, JetBrains Mono and Source Serif 4 Italic are the Google Fonts files the Remotion render once loaded through
`@remotion/google-fonts`. Google serves each as one variable `woff2` file per Unicode subset, the same file for
every weight. The native renderer must never fetch fonts, so it reads these vendored copies of exactly
those files. The emitter (`backend/renderIr/emit.ts`) declares one font asset per weight it uses,
all pointing at the same file, and the renderer sets the variable font's `wght` axis to that weight, as a
browser does for `font-weight`. The Studio editor chrome also loads `Geist-latin.ttf` for its headings
(`editor/src/index.css`), so a Geist refresh changes the editor too.

| File | Upstream file | Axis |
| --- | --- | --- |
| `Geist-latin.ttf` | `https://fonts.gstatic.com/s/geist/v5/gyByhwUxId8gMEwcGFU.woff2` (sha256 `19f9c925...d54e1`) | `wght` 100 to 900 |
| `SourceSerif4-Italic-latin.ttf` | `https://fonts.gstatic.com/s/sourceserif4/v14/vEFH2_tTDB4M7-auWDN0ahZJW1ge6NmXpVAHV83Bfb_US0r6aX0.woff2` (sha256 `663e7ef3...c9da5`) | `wght` 200 to 900 |
| `JetBrainsMono-latin.ttf` | `https://fonts.gstatic.com/s/jetbrainsmono/v24/tDbV2o-flEEny0FZhsfKu5WU4xD7OwE.woff2` (sha256 `18be4527...f6a7e`) | `wght` 100 to 800 |
| `NotoSansDevanagari-devanagari.ttf` | `https://fonts.gstatic.com/s/notosansdevanagari/v33/TuG7UUFzXI5FBtUq5a8bjKYTZjtRU6Sgv3NaV_SNmI0b8QQCQmHN5TV_5Kl4-GIB.woff2` (sha256 `129e051f...140`) | `wght` 100 to 900 |

Each `.ttf` is the upstream `woff2` unpacked losslessly to plain sfnt with fontTools
(`TTFont(src); font.flavor = None; font.save(dst)`), because Skia's FreeType cannot read `woff2`. The
outlines, metrics and kerning are the upstream ones. The three Latin faces hold the `latin` subset;
`NotoSansDevanagari-devanagari.ttf` (342,572 bytes) is the shipped fallback for Devanagari script and
the Indian Rupee sign (`U+20B9`), shaped with HarfBuzz while keeping host system font fallback off.

To refresh a font, download the new subset file from Google Fonts (the `wght` variable file of the family, the `italic`
one for Source Serif 4) and unpack it the same way.

All four fonts are licensed under the SIL Open Font License 1.1: `Geist-OFL.txt`, `JetBrainsMono-OFL.txt`,
`SourceSerif4-OFL.txt`, and `NotoSansDevanagari-OFL.txt`.
Source Serif 4 is Copyright 2014 - 2023 Adobe, with Reserved Font Name 'Source'; the licence text is the upstream one
(`https://github.com/adobe-fonts/source-serif`, `LICENSE.md`). The OFL allows the font to be bundled, embedded and redistributed with
software (this repository and the shipped app) provided it is not sold by itself and the copyright and licence travel with it, which
the file next to the font does. The sfnt unpack changes the container only (no glyph, metric or name edit), so the Reserved Font Name
rule for modified versions does not come into play.

The serif is the italic face itself: the native renderer never synthesizes a slant. Only the weight 400 asset is declared (every serif
block inherits the document weight).
