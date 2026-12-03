import { describe, expect, it } from 'vitest';
import { azgaarToMap } from './azgaar-import';
import { MAX_IMPORT_ITEMS } from './geojson-import';
import { FEATURE_POINT_LIMITS } from './schemas/atlas';

/* Tests run against a real v1.160.0 "JSON: Full" export, see __fixtures__/azgaar/README.md. */

interface FixtureCell {
  p: [number, number];
  h: number;
}
interface Fixture {
  info: { mapName: string; width: number; height: number };
  pack: {
    cells: FixtureCell[];
    burgs: (
      { removed?: boolean; name?: string; capital?: number; x: number; y: number } | number
    )[];
    states: { i: number; name: string; pole?: [number, number]; removed?: boolean }[];
    rivers: { i: number; name: string; cells: number[] }[];
    markers: unknown[];
    routes: unknown[];
  };
}

// The shared package has no Node or DOM typings, so say what is used here. (The fixture is read
// with fs rather than imported: it holds a lone surrogate that Vite's JSON plugin refuses.)
declare const console: { log(...args: unknown[]): void };
const load = <T>(name: string) => import(name) as Promise<T>;
const { readFileSync } = await load<{ readFileSync(path: string, encoding: 'utf8'): string }>(
  'node:fs',
);
const { fileURLToPath } = await load<{ fileURLToPath(url: string): string }>('node:url');
const fixturePath = fileURLToPath(
  (import.meta as unknown as { url: string }).url.replace(
    /[^/]*$/,
    '__fixtures__/azgaar/small-full.json',
  ),
);
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Fixture;
const SIZE = { width: 1024, height: 768 };

const started = Date.now();
const map = azgaarToMap(fixture, { rasterSize: SIZE });
const parseMs = Date.now() - started;

const inside = (ring: [number, number][], [x, y]: [number, number]) => {
  let result = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) result = !result;
  }
  return result;
};

const sample = ([x, y]: [number, number]) => {
  const px = Math.min(SIZE.width - 1, Math.floor((x / fixture.info.width) * SIZE.width));
  const py = Math.min(SIZE.height - 1, Math.floor((y / fixture.info.height) * SIZE.height));
  return map.raster.data[py * SIZE.width + px]!;
};

describe('azgaarToMap', () => {
  it('reads the map name and canvas size', () => {
    expect(map.name).toBe('Violantia');
    expect(map.size).toEqual({ width: 800, height: 600 });
    expect(map.seaLevel).toBeCloseTo(0.2, 6);
  });

  it('logs how long a full parse takes, under two seconds', () => {
    console.log(
      `azgaarToMap: ${parseMs.toFixed(0)} ms for ${fixture.pack.cells.length} cells at ${SIZE.width}x${SIZE.height}`,
    );
    expect(parseMs).toBeLessThan(2000);
  });

  it('makes a raster of the requested size', () => {
    expect(map.raster.width).toBe(SIZE.width);
    expect(map.raster.height).toBe(SIZE.height);
    expect(map.raster.data).toBeInstanceOf(Uint16Array);
    expect(map.raster.data.length).toBe(SIZE.width * SIZE.height);
  });

  it('has water where Azgaar has water and land above sea level elsewhere', () => {
    const sea = map.seaLevel * 65535;
    let wrong = 0;
    for (const cell of fixture.pack.cells) {
      const value = sample(cell.p);
      if (cell.h < 20 ? value > sea : value <= sea) wrong++;
    }
    // A cell's centre can fall just past a coast the blur kept in place, so allow a sliver.
    expect(wrong / fixture.pack.cells.length).toBeLessThan(0.01);
    const water = fixture.pack.cells.find((c) => c.h < 20 && c.p[0] > 20 && c.p[0] < 780)!;
    const land = fixture.pack.cells.find((c) => c.h >= 25 && c.p[0] > 20 && c.p[0] < 780)!;
    expect(sample(water.p)).toBeLessThanOrEqual(sea);
    expect(sample(land.p)).toBeGreaterThan(sea);
  });

  it('keeps taller land taller', () => {
    const tall = fixture.pack.cells.filter((c) => c.h >= 40);
    const low = fixture.pack.cells.filter((c) => c.h >= 20 && c.h <= 24);
    const mean = (cells: FixtureCell[]) =>
      cells.reduce((sum, c) => sum + sample(c.p), 0) / cells.length;
    expect(tall.length).toBeGreaterThan(0);
    expect(mean(tall)).toBeGreaterThan(mean(low));
  });

  it('smooths the cells into slopes, with no terraces between neighbouring land pixels', () => {
    const { width, height, data } = map.raster;
    const sea = map.seaLevel * 65535;
    // One Azgaar height step, as raster units: a raw mosaic jumps by this or more at cell edges.
    const oneStep = 65535 / 100;
    let biggest = 0;
    let jumps = 0;
    let pairs = 0;
    const look = (a: number, b: number) => {
      if (a <= sea || b <= sea) return;
      const step = Math.abs(a - b);
      biggest = Math.max(biggest, step);
      pairs++;
      if (step > oneStep / 4) jumps++;
    };
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const here = data[y * width + x]!;
        if (x + 1 < width) look(here, data[y * width + x + 1]!);
        if (y + 1 < height) look(here, data[(y + 1) * width + x]!);
      }
    }
    expect(pairs).toBeGreaterThan(10_000);
    // The worst step is well under a single height step (it was several steps before smoothing),
    // and few are even a quarter of one (raw cell edges are all jumps of a whole step or more;
    // what remains is mostly the deliberate slope of the coasts down to the sea).
    expect(biggest).toBeLessThan(oneStep * 0.75);
    expect(jumps / pairs).toBeLessThan(0.1);
  });

  it('pins every real burg and none of the placeholders', () => {
    const real = fixture.pack.burgs.filter(
      (b) => typeof b === 'object' && !b.removed && b.name,
    ).length;
    const capitals = fixture.pack.burgs.filter(
      (b) => typeof b === 'object' && !b.removed && b.name && b.capital,
    ).length;
    const pins = bigMap().items.filter((i) => i.kind === 'pin');
    expect(real).toBeGreaterThan(100);
    expect(fixture.pack.burgs[0]).toBe(0);
    // Burgs first, then one pin for each marker.
    expect(pins).toHaveLength(real + fixture.pack.markers.length);
    expect(pins.filter((p) => p.icon === 'castle')).toHaveLength(capitals);
  });

  it('puts a known burg where it stands, marking capitals with a castle', () => {
    const burg = fixture.pack.burgs[1] as { name: string; x: number; y: number };
    const pin = map.items.find((i) => i.kind === 'pin' && i.label === burg.name)!;
    expect(pin).toBeDefined();
    expect(pin.points[0]![0]).toBeCloseTo(burg.x / 800, 5);
    expect(pin.points[0]![1]).toBeCloseTo(burg.y / 600, 5);
    expect(pin.icon).toBe('castle');
  });

  it('gives every country a label at its pole and a closed region around it', () => {
    const states = fixture.pack.states.filter((s) => s.i > 0 && !s.removed && s.pole);
    expect(states.length).toBeGreaterThan(10);
    let withPole = 0;
    for (const state of states) {
      const label = map.items.find((i) => i.kind === 'label' && i.label === state.name);
      const region = map.items.find((i) => i.kind === 'region' && i.label === state.name);
      expect(label, state.name).toBeDefined();
      expect(region, state.name).toBeDefined();
      const pole: [number, number] = [state.pole![0] / 800, state.pole![1] / 600];
      expect(label!.points[0]![0]).toBeCloseTo(pole[0], 5);
      expect(region!.points.length).toBeGreaterThanOrEqual(FEATURE_POINT_LIMITS.region.min);
      expect(region!.points.length).toBeLessThanOrEqual(FEATURE_POINT_LIMITS.region.max);
      // Closed: the last point is not repeated and every point lies on the map.
      expect(region!.points.at(-1)).not.toEqual(region!.points[0]);
      for (const [x, y] of region!.points) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(1);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(1);
      }
      if (inside(region!.points, pole)) withPole++;
    }
    // A country spread over several islands keeps only its biggest outline.
    expect(withPole / states.length).toBeGreaterThan(0.85);
  });

  it('skips the neutral state', () => {
    expect(map.items.some((i) => i.label === 'Neutrals')).toBe(false);
  });

  it('draws rivers as paths through their cells in order, source first', () => {
    const river = fixture.pack.rivers.find((r) => r.cells.length >= 4)!;
    const path = map.items.find((i) => i.kind === 'path' && i.label === river.name)!;
    expect(path).toBeDefined();
    expect(path.points).toHaveLength(river.cells.length);
    river.cells.forEach((index, n) => {
      const [x, y] = fixture.pack.cells[index]!.p;
      expect(path.points[n]![0]).toBeCloseTo(x / 800, 5);
      expect(path.points[n]![1]).toBeCloseTo(y / 600, 5);
    });
  });

  it('turns roads and trails into paths', () => {
    const paths = bigMap().items.filter((i) => i.kind === 'path');
    expect(paths.length).toBeGreaterThan(fixture.pack.rivers.length);
    for (const path of paths) expect(path.points.length).toBeGreaterThanOrEqual(2);
  });

  it('counts what it kept by sort, adding up to the items', () => {
    const { countries, capitals, towns, rivers, roads, markers } = map.counts;
    const states = fixture.pack.states.filter((s) => s.i > 0 && !s.removed).length;
    expect(countries).toBe(states);
    expect(capitals + towns).toBe(map.items.filter((i) => i.kind === 'pin').length - markers);
    expect(rivers).toBeGreaterThan(0);
    expect(roads).toBeGreaterThan(0);
    expect(countries * 2 + capitals + towns + rivers + roads + markers).toBeLessThanOrEqual(
      map.items.length,
    );
    const cut = azgaarToMap(fixture, { rasterSize: { width: 64, height: 48 }, maxItems: 30 });
    expect(Object.values(cut.counts).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(30);
  });

  it('never goes past the item cap and says what it cut', () => {
    expect(map.items.length).toBeLessThanOrEqual(MAX_IMPORT_ITEMS);
    const tiny = azgaarToMap(fixture, { rasterSize: { width: 64, height: 48 }, maxItems: 30 });
    expect(tiny.items).toHaveLength(30);
    expect(tiny.skipped.join(' ')).toMatch(/limit of 30/);
    // Countries come first, so a tight cap keeps them and drops routes before anything else.
    expect(tiny.items.slice(0, 4).every((i) => i.kind === 'region' || i.kind === 'label')).toBe(
      true,
    );
    const roomy = azgaarToMap(fixture, { rasterSize: { width: 64, height: 48 }, maxItems: 100000 });
    expect(roomy.skipped.join(' ')).not.toMatch(/limit of/);
  });

  it('puts capitals ahead of other towns when the cap bites', () => {
    const capitals = fixture.pack.states.filter((s) => s.i > 0 && !s.removed).length;
    const countryItems = capitals * 2;
    const cut = azgaarToMap(fixture, {
      rasterSize: { width: 64, height: 48 },
      maxItems: countryItems + 5,
    });
    const pins = cut.items.filter((i) => i.kind === 'pin');
    expect(pins).toHaveLength(5);
    expect(pins.every((p) => p.icon === 'castle')).toBe(true);
  });

  it('throws a friendly error for things that are not an Azgaar export', () => {
    const opts = { rasterSize: { width: 32, height: 32 } };
    for (const garbage of [null, 42, 'text', [], {}, { type: 'FeatureCollection', features: [] }]) {
      expect(() => azgaarToMap(garbage, opts)).toThrow(/Azgaar/);
    }
  });

  it('throws a friendly error for a minimal export with no cell geometry', () => {
    const minimal = {
      info: fixture.info,
      pack: { burgs: fixture.pack.burgs, states: fixture.pack.states },
    };
    expect(() => azgaarToMap(minimal, { rasterSize: { width: 32, height: 32 } })).toThrow(/Full/);
  });
});

function bigMap() {
  return azgaarToMap(fixture, { rasterSize: { width: 32, height: 24 }, maxItems: 100000 });
}
