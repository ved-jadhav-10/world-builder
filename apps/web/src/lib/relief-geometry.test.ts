import { describe, expect, it } from 'vitest';
import { HEIGHT_MAX, mapMaxZoom, TILE_SIZE, type HeightRaster } from '@atlas/shared';
import {
  buildTerrain,
  drapeOnSurface,
  isOccluded,
  mapExtent,
  pickTileLevel,
  RANGE_UNITS,
  sunDirection,
  surfaceHeight,
  terrainSegments,
} from './relief-geometry';

/** A raster whose height is f(x, y) with x, y in 0..1. */
function raster(width: number, height: number, f: (x: number, y: number) => number): HeightRaster {
  const data = new Uint16Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data[y * width + x] = Math.round(f((x + 0.5) / width, (y + 0.5) / height) * HEIGHT_MAX);
    }
  }
  return { width, height, data };
}

describe('mapExtent', () => {
  it('puts the long side at 1000 units and keeps the shape', () => {
    const wide = mapExtent(2400, 1600);
    expect(wide.width).toBeCloseTo(1000);
    expect(wide.depth).toBeCloseTo(666.67, 1);
    const tall = mapExtent(1000, 2000);
    expect(tall.depth).toBeCloseTo(1000);
    expect(tall.width).toBeCloseTo(500);
  });
});

describe('sunDirection', () => {
  it('lights from the north-west at azimuth 0 (west is -x, north is -z)', () => {
    const [x, y, z] = sunDirection(0);
    expect(x).toBeLessThan(0);
    expect(z).toBeLessThan(0);
    expect(x).toBeCloseTo(z);
    expect(y).toBeGreaterThan(0.5);
  });

  it('turns clockwise: 90 degrees puts the light in the north-east', () => {
    const [x, , z] = sunDirection(90);
    expect(x).toBeGreaterThan(0);
    expect(z).toBeLessThan(0);
  });

  it('is a unit vector', () => {
    const [x, y, z] = sunDirection(137, 41);
    expect(Math.hypot(x, y, z)).toBeCloseTo(1);
  });
});

describe('terrainSegments', () => {
  it('uses about one segment per two cells, capped on the long side', () => {
    expect(terrainSegments({ width: 200, height: 100 })).toEqual({ segX: 100, segY: 50 });
    const big = terrainSegments({ width: 1024, height: 683 });
    expect(big.segX).toBe(512);
    expect(terrainSegments({ width: 1024, height: 683 }, 300).segX).toBe(300);
  });
});

describe('buildTerrain', () => {
  const extent = { width: 1000, depth: 500, seaLevel: 0.2 };

  it('flattens everything at or below sea level to y = 0', () => {
    const flat = raster(32, 16, () => 0.1);
    const grid = buildTerrain(flat, extent);
    expect(Math.max(...grid.heights)).toBe(0);
    // And its normals point straight up.
    expect(grid.normals[1]).toBeCloseTo(1);
  });

  it('stands land above the sea, scaled so the full range is RANGE_UNITS', () => {
    const peak = raster(32, 16, () => 1);
    const grid = buildTerrain(peak, extent);
    const expected = RANGE_UNITS * (1 - 0.2);
    expect(grid.heights[0]).toBeCloseTo(expected, 0);
    expect(grid.positions[1]).toBeCloseTo(grid.heights[0]!, 5);
  });

  it('lays vertices over the whole extent, north edge first', () => {
    const grid = buildTerrain(
      raster(32, 16, () => 0.5),
      extent,
    );
    expect(grid.positions[0]).toBeCloseTo(-500);
    expect(grid.positions[2]).toBeCloseTo(-250);
    const last = (grid.segX + 1) * (grid.segY + 1) - 1;
    expect(grid.positions[last * 3]).toBeCloseTo(500);
    expect(grid.positions[last * 3 + 2]).toBeCloseTo(250);
    // The north-west corner is the top-left of the picture.
    expect(grid.uvs[0]).toBe(0);
    expect(grid.uvs[1]).toBe(1);
  });

  it('has unit normals that lean away from rising ground', () => {
    // Height rises towards the east, so normals tilt west (-x).
    const ramp = raster(64, 32, (x) => 0.3 + x * 0.6);
    const grid = buildTerrain(ramp, extent);
    const k = (Math.floor(grid.segY / 2) * (grid.segX + 1) + Math.floor(grid.segX / 2)) * 3;
    const [nx, ny, nz] = [grid.normals[k]!, grid.normals[k + 1]!, grid.normals[k + 2]!];
    expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1);
    expect(nx).toBeLessThan(0);
    expect(ny).toBeGreaterThan(0);
    expect(Math.abs(nz)).toBeLessThan(1e-3);
  });

  it('builds faces that point up', () => {
    const grid = buildTerrain(
      raster(16, 16, () => 0.5),
      extent,
    );
    const [a, b, c] = [grid.indices[0]!, grid.indices[1]!, grid.indices[2]!];
    const p = (i: number) => [
      grid.positions[i * 3]!,
      grid.positions[i * 3 + 1]!,
      grid.positions[i * 3 + 2]!,
    ];
    const [pa, pb, pc] = [p(a), p(b), p(c)];
    const u = [pb[0]! - pa[0]!, pb[1]! - pa[1]!, pb[2]! - pa[2]!];
    const v = [pc[0]! - pa[0]!, pc[1]! - pa[1]!, pc[2]! - pa[2]!];
    const ny = u[2]! * v[0]! - u[0]! * v[2]!;
    expect(ny).toBeGreaterThan(0);
  });
});

describe('surfaceHeight and drapeOnSurface', () => {
  const grid = buildTerrain(
    raster(64, 32, (x) => 0.2 + x * 0.8),
    { width: 1000, depth: 500, seaLevel: 0.2 },
  );

  it('reads heights that rise with the ramp', () => {
    expect(surfaceHeight(grid, 0.1, 0.5)).toBeLessThan(surfaceHeight(grid, 0.9, 0.5));
    expect(surfaceHeight(grid, 0, 0)).toBeCloseTo(grid.heights[0]!);
  });

  it('densifies a line, keeps its corners and follows the ground', () => {
    const line = drapeOnSurface(
      grid,
      [
        [0.1, 0.5],
        [0.9, 0.5],
      ],
      0.05,
    );
    expect(line.length).toBeGreaterThan(10);
    expect(line[0]![0]).toBeCloseTo(-400);
    expect(line[line.length - 1]![0]).toBeCloseTo(400);
    expect(line[line.length - 1]![1]).toBeGreaterThan(line[0]![1]);
    for (let i = 1; i < line.length; i++) {
      const gap = Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![2] - line[i - 1]![2]);
      expect(gap).toBeLessThanOrEqual(0.05 * 1000 + 1e-6);
    }
  });

  it('returns nothing for no points', () => {
    expect(drapeOnSurface(grid, [], 0.1)).toEqual([]);
  });
});

describe('isOccluded', () => {
  // A wall of high ground across the middle of the map.
  const wall = raster(64, 64, (x) => (x > 0.45 && x < 0.55 ? 1 : 0.1));
  const grid = buildTerrain(wall, { width: 1000, depth: 1000, seaLevel: 0.2 });

  it('hides a point behind a ridge seen from low down', () => {
    expect(isOccluded(grid, 1, [-450, 5, 0], [450, 0, 0])).toBe(true);
  });

  it('shows it from high above', () => {
    expect(isOccluded(grid, 1, [-450, 500, 0], [450, 0, 0])).toBe(false);
  });

  it('shows a point on the same side of the ridge', () => {
    expect(isOccluded(grid, 1, [-450, 5, 0], [-200, 0, 0])).toBe(false);
  });

  it('lets exaggeration make a low ridge hide more', () => {
    const low = raster(64, 64, (x) => (x > 0.45 && x < 0.55 ? 0.3 : 0.1));
    const g = buildTerrain(low, { width: 1000, depth: 1000, seaLevel: 0.2 });
    expect(isOccluded(g, 1, [-450, 30, 0], [450, 20, 0])).toBe(false);
    expect(isOccluded(g, 8, [-450, 30, 0], [450, 20, 0])).toBe(true);
  });
});

describe('pickTileLevel', () => {
  it('takes the deepest level that fits, rounding sizes up like the tile cutter', () => {
    // 2400 x 1600 is cut to 5 levels (0..4): full size is level 4.
    expect(mapMaxZoom(2400, 1600)).toBe(4);
    const level = pickTileLevel(2400, 1600, 4096);
    expect(level.z).toBe(4);
    expect(level.width).toBe(2400);
    expect(level.cols).toBe(Math.ceil(2400 / TILE_SIZE));
    expect(level.rows).toBe(Math.ceil(1600 / TILE_SIZE));
  });

  it('steps down for big maps and small limits', () => {
    const big = pickTileLevel(10000, 6000, 4096);
    expect(Math.max(big.width, big.height)).toBeLessThanOrEqual(4096);
    expect(big.z).toBe(mapMaxZoom(10000, 6000) - 2);
    expect(big.width).toBe(Math.ceil(10000 / 4));
    const small = pickTileLevel(2400, 1600, 1024);
    expect(small.width).toBe(Math.ceil(2400 / 4));
  });

  it('falls back to the one-tile overview', () => {
    const level = pickTileLevel(4000, 3000, 100);
    expect(level.z).toBe(0);
    expect(level.cols).toBe(1);
    expect(level.rows).toBe(1);
  });

  it('is the only level for a map that fits one tile', () => {
    const level = pickTileLevel(200, 100, 4096);
    expect(level.z).toBe(0);
    expect(level.width).toBe(200);
  });
});
