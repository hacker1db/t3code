# Zerobit Code App Icon

## Concept

The **Zerobit Code** mark combines a bold, monospace-proportioned **zero (`0`)** with a single glowing **lit bit / terminal block cursor (`▮`)** centered inside its counter. A crisp 55° diagonal slash splits the ring into two symmetric interlocking halves—nodding both to the classic programmer's slashed zero and to parallel AI coding agents orchestrated around a shared terminal core. Heavy 116px strokes, generous counter spacing (~124–128px around the cursor), and clean geometric arcs keep the silhouette unmistakable from 1024×1024 down to 16×16 favicons and menu-bar templates, with zero resemblance to the legacy T3 wordmark. All three app icon variants share byte-for-byte identical glyph geometry centered inside the 80% safe area (`624×744` within a `1024×1024` full-bleed canvas, no pre-rounded corners).

## Palette

### Stable (`zerobit-stable`) — Eldritch Theme

| Role                                           | Hex Colors                                 |
| ---------------------------------------------- | ------------------------------------------ |
| Background (deep navy / near-black)            | `#292c47` → `#212337` → `#131524`          |
| Upper-left `0` arc (Eldritch purple)           | `#c6b3ff` → `#a48cf2` → `#7c63d8`          |
| Lower-right `0` arc (Eldritch cyan)            | `#6be9ff` → `#04d1f9` → `#009cc4`          |
| Central lit bit / cursor (Eldritch neon green) | `#9cffce` → `#37f499` → `#17cf79`          |
| Ambient blooms & depth shadow                  | `#37f499`, `#a48cf2`, `#04d1f9`, `#0a0b15` |

### Nightly (`zerobit-nightly`) — Warm Amber / Ember

| Role                                       | Hex Colors                                            |
| ------------------------------------------ | ----------------------------------------------------- |
| Background (deep obsidian-plum)            | `#2f2032` → `#211626` → `#130c17`                     |
| Upper-left `0` arc (Eldritch amber gold)   | `#ffe4b0` → `#f7c67f` → `#e09638`                     |
| Lower-right `0` arc (ember orange / coral) | `#ffa06b` → `#f27a44` → `#df535c`                     |
| Central lit bit / cursor (molten gold)     | `#fff8dc` → `#ffdc85` → `#f5a63b`                     |
| Ambient blooms & depth shadow              | `#ffdc85`, `#f7c67f`, `#f59e42`, `#f27a44`, `#0b070e` |

### Dev (`zerobit-dev`) — Blueprint

| Role                                         | Hex Colors                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------- |
| Background (cyanotype blue)                  | `#1d58ab` → `#134082` → `#0b2859`                                         |
| Vignette & grid / drafting guides            | `#70c6ff`, `#061736`, `#8ad1ff`, `#9ad6ff`                                |
| `0` arc line art & translucent wash          | `#f0f8ff` (24px stroke), `#e6f5ff` (22% fill)                             |
| Central lit bit / cursor (hatched blueprint) | `#ffffff` (18px stroke), `#ebf7ff` (hatch base), `#134082` (hatch stripe) |

### Monochrome (`zerobit-glyph-mono`)

| Role                                | Hex Colors |
| ----------------------------------- | ---------- |
| Glyph fill (transparent background) | `#000000`  |

## Production Notes

- **Vector sources (`zerobit-stable.svg`, `zerobit-nightly.svg`, `zerobit-dev.svg`, `zerobit-glyph-mono.svg`)**: Hand-authored clean SVGs on a `0 0 1024 1024` viewBox. Exact circular-arc and 55° diagonal-slash intersection coordinates were computed analytically in Python (`W=624`, `H=744`, `T=116`, `R_out=224`, `R_in=108`, `gap=72`, central cursor `136×264` with `rx=20`) so all four files share pure, mask-free closed `<path>` and `<rect>` geometry.
- **Raster renders (`zerobit-stable-1024.png`, `zerobit-nightly-1024.png`, `zerobit-dev-1024.png`)**: Rasterized directly from the exact SVG sources at 1:1 (`1024×1024`, 8-bit RGB PNG, opaque full-bleed) via Chromium's SVG renderer (`html_preview` at `width=1024`, zero page margins) and verified with `file` and `sips`.

## Shipped files

These sources are the approved artwork; do not edit the files generated from them. Run
`vp run icons:zerobit` (macOS; uses `sips` and `swift`) after changing a 1024px render here. It
writes `../prod`, `../nightly` and `../dev` (the Icon Composer project, iOS, Linux, macOS, Windows
and web icons) and the development web icons in `apps/web/public`; `vp run icons:zerobit:check`
verifies them without writing. `BRAND_ASSET_DIRECTORY` in `packages/brand` points every build at
this tree, so stock T3 Code's `assets/prod`, `assets/nightly` and `assets/dev` stay untouched for
upstream merges.

The macOS icon follows upstream's "macOS pre-Tahoe" treatment: an 824×824 continuous-corner body
inset 100px on the 1024 canvas, with a soft shadow (`scripts/lib/zerobit-macos-icon.swift`). The
Icon Composer projects hold the full-bleed render as one opaque layer without glass effects.
