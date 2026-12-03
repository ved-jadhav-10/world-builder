# Azgaar "JSON: Full" format (v1.160.0), as observed in `small-full.json`

Only the keys `azgaar-import.ts` uses are described. Everything below was read from the real file,
not from documentation. The export code is `getFullDataJson` in the generator's
`src/services/io/export-json.ts`.

## Top level

`{ info, settings, mapCoordinates, pack, grid, nameBases }`

| Key | What |
| --- | --- |
| `info` | `{ version: "1.160.0", exportedAt: ISO string, mapName: string, width: number, height: number, seed: string, mapId: number }`. `width` and `height` are the canvas size in pixels (800 x 600 here) and the unit of every coordinate in the file. |
| `settings` | Units and the full `options` tree (`options.map`, `.generation`, `.app`). Also `mapName`. Not used except as a fallback for the map name. |
| `mapCoordinates` | Latitude and longitude extent: `{ latT, latN, latS, lonT, lonW, lonE }`. Not used. |
| `pack` | The map the user sees. See below. |
| `grid` | The coarse generation grid (about 1000 to 100000 points), with its own `cells` and `vertices`. About half the file. Not used. |
| `nameBases` | Name generator data. About 40% of a small file. Not used. |

The "Minimal" export has no `pack.cells` or `pack.vertices` (only the object lists); the
"Pack cells" and "Grid cells" exports are `{ info, cells }` with no vertices. None of those can be
rasterised, so the importer asks for "Full".

## Coordinate space

Pixels on the canvas: x from 0 to `info.width` (right), y from 0 to `info.height` (down),
origin top-left, so `x / width, y / height` is already the app's 0 to 1 fractions. Cell centres
(`p`) lie inside the canvas, but **vertices can poke slightly outside it** (observed x from
-21 to 788, y from -1.7 to 610 on an 800 x 600 map), so clamp.

## `pack.cells`: array of objects (not struct-of-arrays)

`pack.cells[i]` has `i === i` (the index is the cell id used everywhere else). It only holds the
land and near-shore cells, not the open ocean (705 here, against 999 on the grid), so a raster
has gaps that need filling. Keys seen: `i, v, c, p, g, h, area, f, t, haven, harbor, fl, r, conf,
biome, s, pop, culture, burg, routes (only on some), state, religion, province, good, market,
development, prosperity`.

| Key | Type | Meaning |
| --- | --- | --- |
| `v` | number[] (3 to 12) | Indices into `pack.vertices`; the polygon's corners **in order around the cell** (3 to 12 of them). |
| `c` | number[] | Neighbouring cell ids. |
| `p` | [x, y] | Cell centre in canvas pixels (2 decimals). |
| `h` | integer 0..100 | Height. **Below 20 is water** (ocean and lakes), 20 and up is land. The tallest land here is 53. |
| `state` | integer | Owning state id; 0 is the neutral "state" (also ocean). |
| `burg` | integer | Burg id on this cell, 0 for none. |
| `t` | integer | Distance from the coast: negative water, positive land, 1 is the coastal land ring. |
| `f` | integer | Feature id (island, lake, ocean). |
| `r` | integer | River id through this cell, 0 for none. |

## `pack.vertices`: array of objects

`{ i, p: [x, y], v: [3 vertex ids], c: [3 cell ids] }`, `vertices[i].i === i`. `p` has full float
precision. A cell's polygon is `cell.v.map(i => vertices[i].p)`. An edge shared by two cells is the
same pair of vertex ids in both, which is how outlines are traced (an edge used once by a state's
cells is on its border).

## `pack.burgs`: array of objects with a placeholder at 0

`burgs[0]` is the number `0` here (older versions used `{}`); removed burgs keep their slot as a
placeholder too (`{ i, removed: true }` or `0`). Real burgs: `{ cell, x, y, i, state, culture,
feature, capital (0 or 1), port (0 or 1), name, population, type, group ('capital' | 'city' |
'town' | 'village' | 'fort' | ...), citadel, walls, ... }`. `x, y` are canvas pixels. `population`
is in thousands (0.11 to 40.8 here); it is used to rank towns. 236 burgs here, 23 capitals, 64 ports.

## `pack.states`: array of objects, index 0 is neutral

`states[0]` is `{ i: 0, name: 'Neutrals', ... }` with no `pole`; skip it. Others: `{ i, name,
fullName, form, formName, capital (burg id), center (cell id), color '#rrggbb', pole: [x, y],
cells (count), area, burgs, neighbors, diplomacy, ... }`. `pole` is the pole of inaccessibility in
canvas pixels, a good label spot. Removed states carry `removed: true`. A state has no polygon: its
shape is the set of `pack.cells` with `state === i`. A state can span several islands.

## `pack.rivers`: array of objects

`{ i, source, mouth (cell ids), discharge, length (number, map units), width, parent, basin, cells,
name, type, group, ... }`. **`cells` is an ordered list of cell ids from the source down to the
mouth**, and the last entry is the sea or lake cell the river runs into (its height is below 20).
There is no `points` list in this version; use the cells' centres. Rivers here have 3 or more cells.
`rivers[0]` is a real river (no placeholder), unlike burgs.

## `pack.markers`: array of objects

`{ i, type ('inns', 'dungeons', 'ruins', 'lighthouses', 'water-sources', ...), x, y, cell, icon
(an emoji glyph id like 'glyph-1f4a7', not usable here), name, note, tags }`. `x, y` canvas pixels.

## `pack.routes`: array of objects

`{ i, group ('roads' | 'trails' | 'searoutes'), feature, points: [[x, y, cellId], ...], name,
tags }`, points in order, canvas pixels. Roads are long, trails short, sea routes cross water.
(Very old exports may have no `routes`; the importer then skips them quietly.)

## Other `pack` keys (not used)

`features` (index 0 is `0`, then `{ i, type: 'ocean' | 'island' | 'lake', land, cells, ... }`),
`biomes`, `cultures`, `provinces` (index 0 is `0`), `religions`, `goods`, `events`, `markets`,
`deals`, `zones`, `measurers`, `journeys`.

## Surprising things

- Placeholders at index 0 (and for removed entries) are sometimes the number `0`, sometimes `{}`,
  sometimes an object with `removed: true`; check type before reading fields.
- The file can contain a lone UTF-16 surrogate escape (`\ud83d` with no pair), which `JSON.parse`
  accepts but Vite's JSON import rejects.
- Open-ocean cells are not in `pack`, so there is no height data far from land; the rest of the
  sea is "nearest cell" in the importer.
- The PNG export is the size of the browser viewport, so open the page at the map's size to get
  a PNG whose pixels match the canvas coordinates.
- The seed from the URL is only used for the first generation after the page loads, and the
  Points slider is remembered in `localStorage` (so set it before loading the seeded URL).
- Same seed and settings give identical cells on repeated runs, but a different version of the
  generator gives a different map.
