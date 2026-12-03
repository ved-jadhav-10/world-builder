import { MAX_IMPORT_ITEMS } from './geojson-import';
import type { HeightRaster } from './heightfield';
import { FEATURE_POINT_LIMITS } from './schemas/atlas';

/*
 * Reads the "Full" JSON export of Azgaar's Fantasy Map Generator (checked against v1.160.0, see
 * __fixtures__/azgaar/FORMAT.md) and turns it into what a map here needs: a height raster for
 * the 3D relief and the places, rivers, roads and countries as map items. Pure: no DOM, no I/O.
 */

export type AzgaarPoint = [number, number];

export interface AzgaarItem {
  kind: 'pin' | 'label' | 'path' | 'region';
  /** 0-1 fractions of the map, origin top-left. */
  points: AzgaarPoint[];
  label?: string;
  icon?: string;
}

export interface AzgaarMap {
  name: string;
  /** Azgaar's canvas size in pixels: make the blank map this size so the PNG matches. */
  size: { width: number; height: number };
  /** Fraction of the raster's range at or below which a cell is water. */
  seaLevel: number;
  raster: HeightRaster;
  /** Most important first: countries, capitals, towns, rivers, markers, then routes. */
  items: AzgaarItem[];
  /** How many of the kept items are of each sort (a country counts once, not as shape plus label). */
  counts: AzgaarCounts;
  /** Human-readable notes on anything dropped or capped. */
  skipped: string[];
}

export interface AzgaarCounts {
  countries: number;
  capitals: number;
  towns: number;
  rivers: number;
  roads: number;
  markers: number;
}

export interface AzgaarOptions {
  rasterSize: { width: number; height: number };
  /** Cap on items; defaults to the import limit. */
  maxItems?: number;
}

/** Azgaar heights run 0..100 and anything below 20 is water. */
const MAX_HEIGHT = 100;
const WATER_BELOW = 20;
const SEA_LEVEL = WATER_BELOW / MAX_HEIGHT;
const RASTER_MAX = 65535;
/**
 * Land is lifted half a height step so even the lowest land (20) sits clearly above the 0.2
 * sea level; the app treats a value equal to the sea level as water.
 */
const LAND_LIFT = 0.5;
const MAX_RASTER_SIDE = 4096;

const FRIENDLY_NOT_AZGAAR =
  "This doesn't look like an Azgaar Fantasy Map Generator export. In the generator choose Export, then JSON: Full.";
const FRIENDLY_NO_GEOMETRY =
  'This export has no map geometry (it looks like a Minimal or cells-only export). In the generator choose Export, then JSON: Full.';

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isNum = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isPair = (value: unknown): value is [number, number, ...unknown[]] =>
  Array.isArray(value) && isNum(value[0]) && isNum(value[1]);

interface Cell {
  /** Polygon corners in canvas pixels. */
  xs: number[];
  ys: number[];
  /** Vertex indices, for tracing outlines. */
  v: number[];
  h: number;
  state: number;
  cx: number;
  cy: number;
}

interface Source {
  name: string;
  width: number;
  height: number;
  cells: (Cell | null)[];
  vertices: ([number, number] | null)[];
  burgs: unknown[];
  states: unknown[];
  rivers: unknown[];
  markers: unknown[];
  routes: unknown[];
}

function readSource(json: unknown): Source {
  if (!isRec(json) || !isRec(json.info) || !isRec(json.pack)) throw new Error(FRIENDLY_NOT_AZGAAR);
  const { info, pack } = json;
  const width = info.width;
  const height = info.height;
  if (!isNum(width) || !isNum(height) || width <= 0 || height <= 0) {
    throw new Error(FRIENDLY_NOT_AZGAAR);
  }
  if (!Array.isArray(pack.cells) || !Array.isArray(pack.vertices) || pack.cells.length === 0) {
    throw new Error(FRIENDLY_NO_GEOMETRY);
  }

  const vertices = pack.vertices.map((vertex): [number, number] | null =>
    isRec(vertex) && isPair(vertex.p) ? [vertex.p[0], vertex.p[1]] : null,
  );
  const cells = pack.cells.map((raw): Cell | null => {
    if (!isRec(raw) || !Array.isArray(raw.v) || !isNum(raw.h)) return null;
    const xs: number[] = [];
    const ys: number[] = [];
    const v: number[] = [];
    for (const index of raw.v) {
      const vertex = isNum(index) ? vertices[index] : null;
      if (!vertex) continue;
      xs.push(vertex[0]);
      ys.push(vertex[1]);
      v.push(index as number);
    }
    if (v.length < 3) return null;
    const centre = isPair(raw.p) ? raw.p : null;
    return {
      xs,
      ys,
      v,
      h: raw.h,
      state: isNum(raw.state) ? raw.state : 0,
      cx: centre ? centre[0] : xs.reduce((a, b) => a + b, 0) / xs.length,
      cy: centre ? centre[1] : ys.reduce((a, b) => a + b, 0) / ys.length,
    };
  });
  if (!cells.some(Boolean)) throw new Error(FRIENDLY_NO_GEOMETRY);

  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const rawName =
    isRec(json.settings) && typeof json.settings.mapName === 'string' ? json.settings.mapName : '';
  const name = (typeof info.mapName === 'string' ? info.mapName : rawName).trim().slice(0, 120);
  return {
    name: name || 'Azgaar map',
    width,
    height,
    cells,
    vertices,
    burgs: list(pack.burgs),
    states: list(pack.states),
    rivers: list(pack.rivers),
    markers: list(pack.markers),
    routes: list(pack.routes),
  };
}

/* ---------- height raster ---------- */

function heightValue(h: number): number {
  const clamped = Math.min(MAX_HEIGHT, Math.max(0, h));
  const lifted = clamped < WATER_BELOW ? clamped : Math.min(MAX_HEIGHT, clamped + LAND_LIFT);
  return Math.round((lifted / MAX_HEIGHT) * RASTER_MAX);
}

/** Fills each cell's polygon by scanlines, then the gaps from the nearest filled pixel. */
function rasterise(source: Source, rasterWidth: number, rasterHeight: number): HeightRaster {
  const size = rasterWidth * rasterHeight;
  const data = new Uint16Array(size);
  const filled = new Uint8Array(size);
  const water = new Uint8Array(size);
  const sx = rasterWidth / source.width;
  const sy = rasterHeight / source.height;
  const crossings: number[] = [];

  for (const cell of source.cells) {
    if (!cell) continue;
    const n = cell.xs.length;
    const px = new Float64Array(n);
    const py = new Float64Array(n);
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      px[i] = cell.xs[i]! * sx;
      py[i] = cell.ys[i]! * sy;
      if (py[i]! < minY) minY = py[i]!;
      if (py[i]! > maxY) maxY = py[i]!;
    }
    const value = heightValue(cell.h);
    const isWater = cell.h < WATER_BELOW ? 1 : 0;
    const rowStart = Math.max(0, Math.ceil(minY - 0.5));
    const rowEnd = Math.min(rasterHeight - 1, Math.floor(maxY - 0.5));
    for (let row = rowStart; row <= rowEnd; row++) {
      const yc = row + 0.5;
      crossings.length = 0;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const y0 = py[j]!;
        const y1 = py[i]!;
        if ((y0 <= yc && yc < y1) || (y1 <= yc && yc < y0)) {
          const x = px[j]! + ((yc - y0) / (y1 - y0)) * (px[i]! - px[j]!);
          // Insertion sort: a polygon crosses a row only a few times.
          let k = crossings.length;
          crossings.push(x);
          while (k > 0 && crossings[k - 1]! > x) {
            crossings[k] = crossings[k - 1]!;
            k--;
          }
          crossings[k] = x;
        }
      }
      for (let c = 0; c + 1 < crossings.length; c += 2) {
        const from = Math.max(0, Math.ceil(crossings[c]! - 0.5));
        const to = Math.min(rasterWidth - 1, Math.floor(crossings[c + 1]! - 0.5));
        const base = row * rasterWidth;
        for (let x = from; x <= to; x++) {
          data[base + x] = value;
          filled[base + x] = 1;
          water[base + x] = isWater;
        }
      }
    }
  }

  fillGaps(data, filled, water, rasterWidth, rasterHeight);
  blur(data, water, rasterWidth, rasterHeight, source.cells.length);
  return { width: rasterWidth, height: rasterHeight, data };
}

/** Breadth-first from every filled pixel beside a gap: each gap takes its nearest cell's height. */
function fillGaps(
  data: Uint16Array,
  filled: Uint8Array,
  water: Uint8Array,
  width: number,
  height: number,
) {
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  const hasGapNeighbour = (x: number, y: number, i: number) =>
    (x > 0 && !filled[i - 1]) ||
    (x < width - 1 && !filled[i + 1]) ||
    (y > 0 && !filled[i - width]) ||
    (y < height - 1 && !filled[i + width]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (filled[i] && hasGapNeighbour(x, y, i)) queue[tail++] = i;
    }
  }
  // Nothing was drawn at all (every cell off the map): leave it as open sea.
  if (tail === 0 && !filled[0]) {
    water.fill(1);
    return;
  }
  const take = (from: number, to: number) => {
    if (filled[to]) return;
    filled[to] = 1;
    data[to] = data[from]!;
    water[to] = water[from]!;
    queue[tail++] = to;
  };
  while (head < tail) {
    const i = queue[head++]!;
    const x = i % width;
    if (x > 0) take(i, i - 1);
    if (x < width - 1) take(i, i + 1);
    if (i >= width) take(i, i - width);
    if (i < width * (height - 1)) take(i, i + width);
  }
}

/**
 * One box-blur pass along rows (or columns): each output is the sum over the window of `radius`
 * either side, divided by the full window width (so near an edge the window just holds less).
 * Values and weights are blurred alike and divided afterwards, which makes the final mean exact.
 * Running sums keep it linear however wide the window is.
 */
function boxPass(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
  vertical: boolean,
) {
  const scale = 1 / (2 * radius + 1);
  if (!vertical) {
    for (let y = 0; y < height; y++) {
      const base = y * width;
      let sum = 0;
      for (let k = 0; k <= Math.min(width - 1, radius); k++) sum += src[base + k]!;
      for (let x = 0; x < width; x++) {
        dst[base + x] = sum * scale;
        if (x + radius + 1 < width) sum += src[base + x + radius + 1]!;
        if (x - radius >= 0) sum -= src[base + x - radius]!;
      }
    }
    return;
  }
  // Down the columns, a whole row at a time, so memory is read in order.
  const sums = new Float64Array(width);
  for (let y = 0; y <= Math.min(height - 1, radius); y++) {
    for (let x = 0; x < width; x++) sums[x]! += src[y * width + x]!;
  }
  for (let y = 0; y < height; y++) {
    const base = y * width;
    for (let x = 0; x < width; x++) dst[base + x] = sums[x]! * scale;
    const add = y + radius + 1;
    const drop = y - radius;
    if (add < height) for (let x = 0; x < width; x++) sums[x]! += src[add * width + x]!;
    if (drop >= 0) for (let x = 0; x < width; x++) sums[x]! -= src[drop * width + x]!;
  }
}

/** Two box passes in each direction: a soft bell of sigma about `radius` over 1.2. */
function gaussian(
  a: Float32Array,
  scratch: Float32Array,
  width: number,
  height: number,
  r: number,
) {
  for (let pass = 0; pass < 2; pass++) {
    boxPass(a, scratch, width, height, r, false);
    boxPass(scratch, a, width, height, r, true);
  }
}

/**
 * Azgaar's heights are whole numbers per Voronoi cell, so the raster is a mosaic of flat tiles
 * with steps between them, which the shading turns into terraces. A gaussian a bit under one
 * cell wide (sigma half an average cell's diameter) rounds the steps into slopes. Land is
 * averaged with the water beside it counted as land at the shoreline, so coasts slope down to
 * the sea instead of standing as a low cliff; land is then held just above the sea level and
 * water only averages water, so the coastline stays exactly where Azgaar drew it.
 */
function blur(
  data: Uint16Array,
  water: Uint8Array,
  width: number,
  height: number,
  cellCount: number,
) {
  const cellDiameter = Math.sqrt((width * height) / Math.max(1, cellCount));
  const radius = Math.min(48, Math.max(2, Math.round(cellDiameter * 0.6)));
  const total = data.length;
  const values = new Float32Array(total);
  const weights = new Float32Array(total);
  const scratch = new Float32Array(total);
  const result = new Uint16Array(total);
  const shore = Math.floor(SEA_LEVEL * RASTER_MAX) + 1;
  for (const side of [0, 1]) {
    for (let i = 0; i < total; i++) {
      if (side === 0) {
        // Land: water counts too, as if it were land at the shoreline.
        weights[i] = 1;
        values[i] = water[i] ? shore : data[i]!;
      } else {
        const on = water[i] === 1 ? 1 : 0;
        weights[i] = on;
        values[i] = on ? data[i]! : 0;
      }
    }
    gaussian(values, scratch, width, height, radius);
    gaussian(weights, scratch, width, height, radius);
    for (let i = 0; i < total; i++) {
      if (water[i] !== side) continue;
      const v = Math.round(values[i]! / Math.max(weights[i]!, 1e-6));
      result[i] = side === 0 ? Math.max(shore, v) : v;
    }
  }
  data.set(result);
}

/* ---------- items ---------- */

type Category = 'country' | 'capital' | 'town' | 'river' | 'marker' | 'route';
const CATEGORY_NOUN: Record<Category, string> = {
  country: 'country shapes and labels',
  capital: 'capitals',
  town: 'towns',
  river: 'rivers',
  marker: 'markers',
  route: 'routes',
};

interface Ranked {
  category: Category;
  item: AzgaarItem;
}

const MARKER_ICONS: Record<string, string> = {
  battlefields: 'swords',
  dungeons: 'skull',
  necropolises: 'skull',
  ruins: 'landmark',
  'sacred-forests': 'tree-pine',
  mines: 'gem',
  libraries: 'book-open',
  lighthouses: 'anchor',
  'sea-monsters': 'ship',
  pirates: 'ship',
};

const round6 = (n: number) => Math.round(n * 1_000_000) / 1_000_000;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

function cleanLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim().slice(0, 120);
  return text || undefined;
}

/** Keeps at most `limit` points of a line, evenly spaced, always keeping both ends. */
function thin<T>(points: T[], limit: number): T[] {
  if (points.length <= limit) return points;
  const out: T[] = [];
  for (let i = 0; i < limit; i++)
    out.push(points[Math.round((i * (points.length - 1)) / (limit - 1))]!);
  return out;
}

function distanceToSegment(p: AzgaarPoint, a: AzgaarPoint, b: AzgaarPoint): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  let t = lengthSquared === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared;
  t = Math.min(1, Math.max(0, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Douglas-Peucker over an open polyline: which points survive at this tolerance. */
function simplifyKeep(points: AzgaarPoint[], tolerance: number): boolean[] {
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = true;
  keep[points.length - 1] = true;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [from, to] = stack.pop()!;
    let worst = -1;
    let worstDistance = tolerance;
    for (let i = from + 1; i < to; i++) {
      const d = distanceToSegment(points[i]!, points[from]!, points[to]!);
      if (d > worstDistance) {
        worst = i;
        worstDistance = d;
      }
    }
    if (worst >= 0) {
      keep[worst] = true;
      stack.push([from, worst], [worst, to]);
    }
  }
  return keep;
}

/** A closed outline cut down to at most `limit` points, keeping its shape. */
function simplifyRing(ring: AzgaarPoint[], limit: number): AzgaarPoint[] {
  if (ring.length <= limit) return ring;
  // Cut the loop at its first point and walk it back to the start so it is one open line.
  const line = [...ring, ring[0]!];
  let low = 0;
  let high = 1;
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2;
    const kept = simplifyKeep(line, middle).filter(Boolean).length - 1;
    if (kept > limit) low = middle;
    else high = middle;
  }
  const keep = simplifyKeep(line, high);
  const out = ring.filter((_, i) => keep[i]);
  return out.length <= limit ? out : thin(out, limit);
}

function ringArea(ring: AzgaarPoint[]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += ring[j]![0] * ring[i]![1] - ring[i]![0] * ring[j]![1];
  }
  return Math.abs(sum) / 2;
}

/**
 * The outline rings of a set of cells: an edge shared by two of them is inside, every other
 * edge is on the boundary, and boundary edges are chained into closed rings.
 */
function outlineRings(cells: Cell[]): number[][] {
  const edgeCount = new Map<number, number>();
  const edges = new Map<number, [number, number]>();
  const key = (a: number, b: number) => (a < b ? a * 4_194_304 + b : b * 4_194_304 + a);
  for (const cell of cells) {
    for (let i = 0, j = cell.v.length - 1; i < cell.v.length; j = i++) {
      const a = cell.v[j]!;
      const b = cell.v[i]!;
      if (a === b) continue;
      const k = key(a, b);
      edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1);
      edges.set(k, [a, b]);
    }
  }
  const next = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    const list = next.get(a);
    if (list) list.push(b);
    else next.set(a, [b]);
  };
  const used = new Set<number>();
  for (const [k, count] of edgeCount) {
    if (count !== 1) continue;
    const [a, b] = edges.get(k)!;
    link(a, b);
    link(b, a);
  }
  const rings: number[][] = [];
  for (const [k, count] of edgeCount) {
    if (count !== 1 || used.has(k)) continue;
    const [start, second] = edges.get(k)!;
    used.add(k);
    const ring = [start];
    let previous = start;
    let current = second;
    while (current !== start) {
      ring.push(current);
      const options = next.get(current) ?? [];
      let step = -1;
      for (const candidate of options) {
        if (candidate !== previous && !used.has(key(current, candidate))) {
          step = candidate;
          break;
        }
      }
      // A pinch point can offer the edge we came along only; accept any unused edge.
      if (step < 0) {
        for (const candidate of options) {
          if (!used.has(key(current, candidate))) {
            step = candidate;
            break;
          }
        }
      }
      if (step < 0) break;
      used.add(key(current, step));
      previous = current;
      current = step;
    }
    if (ring.length >= 3) rings.push(ring);
  }
  return rings;
}

/** Everything that becomes an item, in priority order, before the cap is applied. */
function buildItems(source: Source, skipped: string[]): Ranked[] {
  const { width, height } = source;
  const toPoint = (x: number, y: number): AzgaarPoint => [
    round6(clamp01(x / width)),
    round6(clamp01(y / height)),
  ];
  const ranked: Ranked[] = [];

  // Countries: a region traced from the outer edges of their cells, and a label.
  const cellsByState = new Map<number, Cell[]>();
  for (const cell of source.cells) {
    if (!cell || cell.state <= 0) continue;
    const list = cellsByState.get(cell.state);
    if (list) list.push(cell);
    else cellsByState.set(cell.state, [cell]);
  }
  const states = source.states
    .map((state, index) => ({ state, index }))
    .filter(({ state, index }) => index > 0 && isRec(state) && !state.removed)
    .map(({ state, index }) => ({
      state: state as Rec,
      id: isNum((state as Rec).i) ? ((state as Rec).i as number) : index,
    }))
    .sort((a, b) => (cellsByState.get(b.id)?.length ?? 0) - (cellsByState.get(a.id)?.length ?? 0));
  let extraOutlines = 0;
  let tracedFewer = 0;
  for (const { state, id } of states) {
    const cells = cellsByState.get(id) ?? [];
    if (cells.length === 0) continue;
    const name = cleanLabel(state.name) ?? `State ${id}`;
    const rings = outlineRings(cells)
      .map((ring) => ring.map((v) => source.vertices[v]).filter((p): p is [number, number] => !!p))
      .filter((ring) => ring.length >= 3)
      .map((ring) => ({ ring, area: ringArea(ring) }))
      .sort((a, b) => b.area - a.area);
    if (rings.length > 0) {
      extraOutlines += rings.length - 1;
      const ring = simplifyRing(
        rings[0]!.ring.map(([x, y]): AzgaarPoint => toPoint(x, y)),
        FEATURE_POINT_LIMITS.region.max,
      );
      ranked.push({ category: 'country', item: { kind: 'region', points: ring, label: name } });
    } else tracedFewer++;
    const pole = isPair(state.pole) ? state.pole : null;
    const at: AzgaarPoint = pole
      ? toPoint(pole[0], pole[1])
      : toPoint(
          cells.reduce((sum, c) => sum + c.cx, 0) / cells.length,
          cells.reduce((sum, c) => sum + c.cy, 0) / cells.length,
        );
    ranked.push({ category: 'country', item: { kind: 'label', points: [at], label: name } });
  }
  if (extraOutlines > 0) {
    skipped.push(
      `${extraOutlines} smaller country outline${extraOutlines === 1 ? '' : 's'} (islands, enclaves) left out; each country keeps its largest outline`,
    );
  }
  if (tracedFewer > 0) skipped.push(`${tracedFewer} countries had no outline to trace`);

  // Burgs (towns): capitals first, then by population. Azgaar keeps placeholders for removed ones.
  const burgs: { item: AzgaarItem; capital: boolean; population: number }[] = [];
  for (const raw of source.burgs) {
    if (!isRec(raw) || raw.removed || !isNum(raw.x) || !isNum(raw.y)) continue;
    const name = cleanLabel(raw.name);
    if (!name) continue;
    const capital = isNum(raw.capital) ? raw.capital > 0 : raw.capital === true;
    const icon = capital ? 'castle' : raw.port ? 'anchor' : undefined;
    burgs.push({
      capital,
      population: isNum(raw.population) ? raw.population : 0,
      item: {
        kind: 'pin',
        points: [toPoint(raw.x, raw.y)],
        label: name,
        ...(icon ? { icon } : {}),
      },
    });
  }
  burgs.sort((a, b) => Number(b.capital) - Number(a.capital) || b.population - a.population);
  for (const burg of burgs) {
    ranked.push({ category: burg.capital ? 'capital' : 'town', item: burg.item });
  }

  // Rivers: the centres of the cells they run through, source to mouth, longest first.
  const rivers: { item: AzgaarItem; length: number }[] = [];
  let shortRivers = 0;
  for (const raw of source.rivers) {
    if (!isRec(raw) || !Array.isArray(raw.cells)) continue;
    const line: AzgaarPoint[] = [];
    for (const index of raw.cells) {
      const cell = isNum(index) && index >= 0 ? source.cells[index] : null;
      if (cell) line.push(toPoint(cell.cx, cell.cy));
    }
    if (line.length < FEATURE_POINT_LIMITS.path.min) {
      shortRivers++;
      continue;
    }
    rivers.push({
      length: isNum(raw.length) ? raw.length : line.length,
      item: {
        kind: 'path',
        points: thin(line, FEATURE_POINT_LIMITS.path.max),
        label: cleanLabel(raw.name),
      },
    });
  }
  if (shortRivers > 0) skipped.push(`${shortRivers} rivers too short to draw`);
  rivers.sort((a, b) => b.length - a.length);
  for (const river of rivers) ranked.push({ category: 'river', item: river.item });

  // Markers: dungeons, inns, ruins and the like.
  for (const raw of source.markers) {
    if (!isRec(raw) || !isNum(raw.x) || !isNum(raw.y)) continue;
    const type = typeof raw.type === 'string' ? raw.type : '';
    const label =
      cleanLabel(raw.name) ?? (type ? type.replace(/-/g, ' ').replace(/s$/, '') : undefined);
    const icon = MARKER_ICONS[type];
    ranked.push({
      category: 'marker',
      item: { kind: 'pin', points: [toPoint(raw.x, raw.y)], label, ...(icon ? { icon } : {}) },
    });
  }

  // Routes: roads first, then sea routes, then trails.
  const groupOrder = (group: unknown) =>
    group === 'roads' ? 0 : group === 'searoutes' ? 1 : group === 'trails' ? 2 : 3;
  const routes = source.routes
    .filter(isRec)
    .map((raw) => {
      const line = (Array.isArray(raw.points) ? raw.points : [])
        .filter(isPair)
        .map((p): AzgaarPoint => toPoint(p[0], p[1]));
      return { raw, line };
    })
    .filter(({ line }) => line.length >= FEATURE_POINT_LIMITS.path.min)
    .sort(
      (a, b) => groupOrder(a.raw.group) - groupOrder(b.raw.group) || b.line.length - a.line.length,
    );
  for (const { raw, line } of routes) {
    ranked.push({
      category: 'route',
      item: {
        kind: 'path',
        points: thin(line, FEATURE_POINT_LIMITS.path.max),
        label: cleanLabel(raw.name),
      },
    });
  }
  return ranked;
}

function countKept(kept: Ranked[]): AzgaarCounts {
  const counts: AzgaarCounts = {
    countries: 0,
    capitals: 0,
    towns: 0,
    rivers: 0,
    roads: 0,
    markers: 0,
  };
  for (const { category, item } of kept) {
    if (category === 'country') counts.countries += item.kind === 'label' ? 1 : 0;
    else if (category === 'capital') counts.capitals++;
    else if (category === 'town') counts.towns++;
    else if (category === 'river') counts.rivers++;
    else if (category === 'route') counts.roads++;
    else counts.markers++;
  }
  return counts;
}

/** Turns an Azgaar "JSON: Full" export into a height raster and map items. */
export function azgaarToMap(json: unknown, opts: AzgaarOptions): AzgaarMap {
  const source = readSource(json);
  const rasterWidth = Math.round(opts.rasterSize.width);
  const rasterHeight = Math.round(opts.rasterSize.height);
  if (
    !(rasterWidth >= 2 && rasterHeight >= 2) ||
    rasterWidth > MAX_RASTER_SIDE ||
    rasterHeight > MAX_RASTER_SIDE
  ) {
    throw new Error(`The height raster must be between 2 and ${MAX_RASTER_SIDE} pixels a side`);
  }
  const maxItems = Math.max(0, Math.floor(opts.maxItems ?? MAX_IMPORT_ITEMS));

  const skipped: string[] = [];
  const raster = rasterise(source, rasterWidth, rasterHeight);
  const ranked = buildItems(source, skipped);

  const kept = ranked.slice(0, maxItems);
  if (ranked.length > kept.length) {
    const cut = new Map<Category, number>();
    for (const { category } of ranked.slice(maxItems))
      cut.set(category, (cut.get(category) ?? 0) + 1);
    const parts = [...cut].map(([category, count]) => `${count} ${CATEGORY_NOUN[category]}`);
    skipped.push(
      `Left out ${ranked.length - kept.length} items to stay within the limit of ${maxItems}: ${parts.join(', ')}`,
    );
  }

  return {
    name: source.name,
    size: { width: source.width, height: source.height },
    seaLevel: SEA_LEVEL,
    raster,
    items: kept.map((r) => r.item),
    counts: countKept(kept),
    skipped,
  };
}
