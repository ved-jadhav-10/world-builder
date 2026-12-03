# Azgaar fixture

A real "JSON: Full" export and PNG from Azgaar's Fantasy Map Generator, used by
`azgaar-import.test.ts`. Nothing here was edited by hand or trimmed.

- **Generator:** Azgaar's Fantasy Map Generator **v1.160.0** (the page title and `info.version`
  both say so), the hosted build at https://azgaar.github.io/Fantasy-Map-Generator/
- **Date:** 2026-12-03
- **Seed:** `atlas1`
- **Map size:** 800 x 600 px
- **Settings:** Points slider (density) set to 1, which is 1000 grid points, so the file stays
  small; square lattice, jitter 0.9; template `archipelago` (what that seed picks); European
  culture set; 25 states limit. Everything else is the app's default. This gives 705 pack cells,
  24 states (23 plus the neutral one), 236 burgs, 42 rivers, 44 markers and 196 routes.
- **Map name in the file:** Violantia
- **Files:** `small-full.json` (about 1.46 MB, Export > JSON: Full), `small.png` (800 x 600,
  about 380 KB, Export > .png at scale 1, so its pixels line up with the canvas coordinates).

## How it was made

Playwright (`playwright-core`) drove the installed Chrome headlessly with a 800 x 600 viewport:

1. Open the app once, set `#pointsInput` to 1 (the app stores it in `localStorage`), then load
   `?seed=atlas1&width=800&height=600` (the seed only applies on a fresh page load).
2. Wait until `window.pack.cells.h.length > 0` and a few seconds more for the economy modules.
3. Click the real Export buttons from `#exportMapData` (the `Full` JSON button, then `.png`) and
   catch each file with Playwright's `waitForEvent('download')`.

Re-running with the same seed and settings produced a byte-for-byte identical `pack.cells`, so it
is reproducible, though the generator version changes the result.

## Quirks worth knowing

- The JSON contains a lone UTF-16 surrogate escape. `JSON.parse` accepts it, but Vite's JSON
  plugin does not, so the test reads the file with `fs` instead of `import`ing it.
- This folder is in `.prettierignore`; do not reformat the JSON.
