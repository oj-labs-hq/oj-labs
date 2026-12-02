# OJ Labs brand assets

The OJ mark: an "O" ring and a "J" bowl joined by a diagonal channel. The SVG files are the source of truth; `source/` holds the original raster concepts the vector mark was rebuilt from.

| File | Use |
| --- | --- |
| `oj-labs-mark.svg` | Primary mark in brand teal, for light backgrounds |
| `oj-labs-mark-on-dark.svg` | Mark in bright teal, for dark backgrounds |
| `oj-labs-mark-white.svg` | Single-colour mark for teal or photographic backgrounds |
| `oj-labs-icon.svg` | App icon and favicon: white mark on a teal rounded square |
| `oj-labs-icon-{512,192,32}.png` | PNG exports of the app icon (regenerate with `node scripts/brand/export.mjs`) |

## Colours

| Token | Hex | Use |
| --- | --- | --- |
| Teal 700 | `#0F766E` | Primary brand colour, mark on light backgrounds |
| Teal 400 | `#2DD4BF` | Mark and accents on dark backgrounds |
| Stone 900 | `#1C1917` | Text on light backgrounds |
| Stone 100 | `#F5F5F4` | Text on dark backgrounds |

## Usage

- Keep clear space around the mark of at least the width of the slit in the "O" ring.
- Don't recolour the mark outside the palette, add effects (shadows, gradients, outlines), stretch it, or rotate it.
- The wordmark is set as text ("OJ Labs") next to the mark in a geometric sans-serif such as Inter or Geist, weight 700–800.
- Below 24px, prefer `oj-labs-icon.svg`: the channels in the bare mark become too thin to see.
