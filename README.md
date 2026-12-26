# `blur.codin.gg` — Instant Clipboard Screenshot PII Redactor

100% client-side, air-gapped clipboard screenshot PII redactor optimized for a three-second `⌘V` -> Drag -> `⌘C` workflow and gated on ingest and export by `@codin-gg/exif`.

## Security & Air-Gap Guarantees

- **Strict Air-Gapped CSP (`connect-src 'none'`):**
  Enforces `default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; manifest-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`.
  - Zero `fetch()` calls (even against `blob:` URLs); image bytes are read exclusively via `blob.arrayBuffer()` / `file.arrayBuffer()` and decoded via `createImageBitmap(blob, { imageOrientation: 'from-image' })`.
  - Zero inline `<style>`, `style="..."` attributes, or `element.style.*` CSSOM writes.
- **Zero-Bleed Irreversible Flattening Order (`src/redactor.js`):**
  1. Source bitmap rendered at 1:1 native pixel resolution onto a fresh canvas.
  2. **`1 // BLACKOUT`** (`#0A0A0A`) burned first so high-entropy characters are zeroed before any convolution kernel executes nearby.
  3. **`2 // PIXELATE`** overwrites raw `ImageData` using adaptive coarse blocks (`Math.max(12, Math.round(Math.min(w, h) * 0.22))`) strictly clamped to region bounds.
  4. **`3 // BLUR`** first quantizes the clamped sub-rectangle (`Math.max(8, Math.round(Math.min(w, h) * 0.16))`) to destroy glyph spatial frequencies, then runs a 3-pass separable box blur (`radius >= 10`) clamped strictly to region boundaries.
  5. **`4 // SPOTLIGHT`** keeps the union of focus windows 100% bit-exact crisp while quantizing, 3-pass blurring, and dimming strictly exterior pixels (computed *after* inner `blackout`/`pixelate`/`blur` regions are burned in) with zero cross-boundary pixel bleed.
  6. **`5 // ARROW`** and **`6 // BADGE`** (`01`, `02`, ...) crimson vector callouts composited last.
- **Secret Guard Heuristic (`src/security.js`):**
  Defaults to `1 // BLACKOUT` and raises a non-blocking amber warning whenever a `blur` region matches a single-line credential aspect (`h < 48` px and `w / h > 2.5`), allowing one-key `[1]` upgrade to solid blackout.
- **`@codin-gg/exif` Ingest Audit & Post-Export Gate (`src/export.js`):**
  - Audits incoming JPEG/PNG/WebP bytes via `inspect()` to surface GPS, thumbnail, EXIF, XMP, IPTC, text chunks, and trailing bytes.
  - Scrubs exported bytes (`PNG`, `JPEG` `0.88`, `WebP` `0.90`, with automatic iOS Safari `image/webp` -> `image/png` fallback detection) via `scrub(bytes, { preserveOrientation: false, preserveColorProfile: true })` and asserts `verifyClean(cleanBytes, { allowOrientationOnly: false }).clean === true` before clipboard write or disk download.

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘V` / `Ctrl+V` | Paste screenshot directly from clipboard |
| `1` – `4` | Select `BLACKOUT`, `PIXELATE`, `BLUR`, or `SPOTLIGHT` (or switch selected region mode) |
| `5` – `6` | Select crimson `ARROW` or auto-numbered `BADGE` (`01`, `02`, ...) |
| `Space + Drag` | Pan canvas viewport (or middle-mouse / two-finger touch pan & pinch-zoom) |
| `0` | Fit screenshot to viewport |
| `⌘Z` / `⇧⌘Z` | 100-step immutable Undo / Redo (`Ctrl+Z` / `Ctrl+Y`) |
| `Backspace` / `Delete` | Delete selected region |
| `⌘C` / `Ctrl+C` | Flatten, strip & verify 0-EXIF, and copy clean PNG to clipboard |
| `⌘S` / `Ctrl+S` | Flatten, strip & verify 0-EXIF, and download image file |

## Local Development & Verification

Zero external npm dependencies (`"dependencies": {}`):

```sh
# Optional: sync upstream @codin-gg/exif sources when available in node_modules or ../exif
npm run sync:exif

# Run pixel-destruction, EXIF gate, and strict-CSP unit tests
npm test

# Serve locally with strict Content-Security-Policy HTTP headers on http://127.0.0.1:4173
npm run serve
```
