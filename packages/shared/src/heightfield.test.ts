import { describe, expect, it } from 'vitest';
import { reliefSchema, reliefUpdateSchema } from './schemas/atlas';
import { revealMaskSvgFull } from './fog';
import {
  applyBrush,
  copyRect,
  DEFAULT_RELIEF,
  drapeLine,
  emptyRaster,
  heightRasterSize,
  hillshade,
  pasteRect,
  rasterFromBytes,
  rasterToBytes,
  resizeRaster,
  sampleHeight,
  seaLevelValue,
  type HeightRaster,
} from './heightfield';

/** A raster whose value rises left to right: column x holds x * step. */
function ramp(width: number, height: number, step: number): HeightRaster {
  const data = new Uint16Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = x * step;
  return { width, height, data };
}

/** The same raster with every cell lifted well above the sea. */
function lifted(raster: HeightRaster, by = 20_000): HeightRaster {
  return { ...raster, data: raster.data.map((v) => v + by) };
}

function flat(width: number, height: number, value: number): HeightRaster {
  return { width, height, data: new Uint16Array(width * height).fill(value) };
}

describe('heightRasterSize', () => {
  it('keeps the long side at 1024 and the shape of the map', () => {
    expect(heightRasterSize(2400, 1600)).toEqual({ width: 1024, height: 683 });
    expect(heightRasterSize(1600, 2560)).toEqual({ width: 640, height: 1024 });
    expect(heightRasterSize(5000, 5000)).toEqual({ width: 1024, height: 1024 });
  });

  it('does not make a small map bigger, and keeps both sides at least 2', () => {
    expect(heightRasterSize(600, 400)).toEqual({ width: 600, height: 400 });
    expect(heightRasterSize(40000, 10)).toEqual({ width: 1024, height: 2 });
    expect(heightRasterSize(1, 1)).toEqual({ width: 2, height: 2 });
  });
});

describe('emptyRaster', () => {
  it('is all just below sea level', () => {
    const raster = emptyRaster({ width: 4, height: 3 }, 0.2);
    expect(raster.data).toHaveLength(12);
    expect(new Set(raster.data)).toEqual(new Set([seaLevelValue(0.2) - 1]));
  });

  it('copes with a sea level of zero', () => {
    expect(emptyRaster({ width: 2, height: 2 }, 0).data[0]).toBe(0);
  });
});

describe('bytes', () => {
  it('round-trips, little-endian, whatever the platform', () => {
    const raster = flat(3, 2, 0);
    raster.data.set([0, 1, 255, 256, 0x1234, 65535]);
    const bytes = rasterToBytes(raster);
    expect(bytes).toHaveLength(12);
    expect([...bytes]).toEqual([0, 0, 1, 0, 255, 0, 0, 1, 0x34, 0x12, 255, 255]);
    const back = rasterFromBytes(bytes, { width: 3, height: 2 });
    expect([...back.data]).toEqual([...raster.data]);
  });

  it('reads from a view into a bigger buffer', () => {
    const buffer = new Uint8Array([9, 9, 0x34, 0x12, 0x01, 0x00, 9]);
    const view = buffer.subarray(2, 6);
    expect([...rasterFromBytes(view, { width: 2, height: 1 }).data]).toEqual([0x1234, 1]);
  });

  it('refuses the wrong number of bytes', () => {
    expect(() => rasterFromBytes(new Uint8Array(10), { width: 3, height: 2 })).toThrow();
  });
});

describe('sampleHeight', () => {
  it('reads cell values at cell centres and blends between them', () => {
    const raster = ramp(4, 1, 1000); // 0, 1000, 2000, 3000
    expect(sampleHeight(raster, [0.125, 0.5])).toBeCloseTo(0);
    expect(sampleHeight(raster, [0.375, 0.5])).toBeCloseTo(1000);
    expect(sampleHeight(raster, [0.25, 0.5])).toBeCloseTo(500);
  });

  it('blends in both directions', () => {
    const raster = flat(2, 2, 0);
    raster.data.set([0, 100, 200, 300]);
    expect(sampleHeight(raster, [0.5, 0.5])).toBeCloseTo(150);
  });

  it('clamps points outside the map to its edge', () => {
    const raster = ramp(4, 4, 1000);
    expect(sampleHeight(raster, [-1, -1])).toBeCloseTo(0);
    expect(sampleHeight(raster, [2, 3])).toBeCloseTo(3000);
  });
});

describe('resizeRaster', () => {
  it('stretches a ramp to a new size, keeping its ends and its order', () => {
    const wide = resizeRaster(ramp(100, 10, 600), { width: 300, height: 20 });
    expect([wide.width, wide.height, wide.data.length]).toEqual([300, 20, 6000]);
    const row = [...wide.data.subarray(5 * 300, 6 * 300)];
    for (let x = 1; x < row.length; x++) expect(row[x]).toBeGreaterThanOrEqual(row[x - 1]!);
    expect(row[0]).toBeLessThan(400);
    expect(row[299]).toBeGreaterThan(58_000);
  });

  it('keeps a flat raster flat', () => {
    const out = resizeRaster(flat(7, 5, 1234), { width: 3, height: 11 });
    expect(new Set(out.data)).toEqual(new Set([1234]));
  });
});

describe('applyBrush', () => {
  const sea = 0.2;

  it('raises with a smooth falloff and leaves cells outside the radius alone', () => {
    const raster = flat(100, 100, 20_000);
    applyBrush(raster, { kind: 'raise', x: 0.5, y: 0.5, radius: 0.1, strength: 1 }, sea);
    const centre = raster.data[49 * 100 + 49]!;
    const edge = raster.data[49 * 100 + 57]!;
    expect(centre).toBeGreaterThan(20_000 + 2000);
    expect(edge).toBeGreaterThan(20_000);
    expect(edge).toBeLessThan(centre);
    expect(raster.data[49 * 100 + 70]).toBe(20_000);
    expect(raster.data[5 * 100 + 5]).toBe(20_000);
  });

  it('lowers, and clamps at the ends of the range', () => {
    const low = flat(50, 50, 10);
    applyBrush(low, { kind: 'lower', x: 0.5, y: 0.5, radius: 0.2, strength: 1 }, sea);
    expect(low.data[25 * 50 + 25]).toBe(0);
    const high = flat(50, 50, 65_530);
    applyBrush(high, { kind: 'raise', x: 0.5, y: 0.5, radius: 0.2, strength: 1 }, sea);
    expect(high.data[25 * 50 + 25]).toBe(65_535);
  });

  it('scales with strength', () => {
    const a = flat(50, 50, 30_000);
    const b = flat(50, 50, 30_000);
    applyBrush(a, { kind: 'raise', x: 0.5, y: 0.5, radius: 0.2, strength: 0.2 }, sea);
    applyBrush(b, { kind: 'raise', x: 0.5, y: 0.5, radius: 0.2, strength: 1 }, sea);
    expect(a.data[25 * 50 + 25]! - 30_000).toBeLessThan(b.data[25 * 50 + 25]! - 30_000);
  });

  it('smooths a spike toward its neighbours', () => {
    const raster = flat(21, 21, 10_000);
    raster.data[10 * 21 + 10] = 60_000;
    applyBrush(raster, { kind: 'smooth', x: 0.5, y: 0.5, radius: 0.2, strength: 1 }, sea);
    expect(raster.data[10 * 21 + 10]).toBeLessThan(60_000);
    expect(raster.data[10 * 21 + 10]).toBeGreaterThan(10_000);
    expect(raster.data[10 * 21 + 11]).toBeGreaterThan(10_000);
  });

  it('flattens toward a target, or toward the height under the centre', () => {
    const raster = ramp(50, 50, 1000);
    applyBrush(
      raster,
      { kind: 'flatten', x: 0.5, y: 0.5, radius: 0.3, strength: 1, target: 40_000 },
      sea,
    );
    const centre = raster.data[25 * 50 + 25]!;
    expect(Math.abs(centre - 40_000)).toBeLessThan(1500);

    const level = ramp(50, 50, 1000);
    const under = sampleHeight(level, [0.5, 0.5]);
    applyBrush(level, { kind: 'flatten', x: 0.5, y: 0.5, radius: 0.1, strength: 1 }, sea);
    expect(Math.abs(level.data[25 * 50 + 25]! - under)).toBeLessThan(1500);
  });

  it('sinks land under the waterline but never lifts water', () => {
    const raster = flat(40, 40, 30_000);
    raster.data[0] = 100;
    // A few strokes, since the centre is between cells and the rim is only partly covered.
    for (let i = 0; i < 4; i++) {
      applyBrush(raster, { kind: 'sea', x: 0.5, y: 0.5, radius: 0.3, strength: 1 }, sea);
    }
    expect(raster.data[20 * 40 + 20]).toBeLessThanOrEqual(seaLevelValue(sea) + 10);
    expect(raster.data[20 * 40 + 20]).toBeLessThan(30_000);
    const water = flat(40, 40, 100);
    applyBrush(water, { kind: 'sea', x: 0.5, y: 0.5, radius: 0.3, strength: 1 }, sea);
    expect(new Set(water.data)).toEqual(new Set([100]));
  });

  it('returns the box it touched, kept inside the map', () => {
    const raster = flat(100, 50, 20_000);
    const box = applyBrush(
      raster,
      { kind: 'raise', x: 0.5, y: 0.5, radius: 0.1, strength: 1 },
      sea,
    )!;
    // The radius is 10% of the long side (100) = 10 cells around cell (49.5, 24.5), and the box
    // is rounded outwards.
    expect(box).toEqual({ x: 39, y: 14, width: 22, height: 22 });

    const corner = applyBrush(
      raster,
      { kind: 'raise', x: 0, y: 0, radius: 0.1, strength: 1 },
      sea,
    )!;
    expect(corner.x).toBe(0);
    expect(corner.y).toBe(0);
    expect(corner.width).toBeLessThanOrEqual(11);
    expect(corner.height).toBeLessThanOrEqual(11);
  });

  it('changes nothing outside the returned box', () => {
    const raster = ramp(60, 60, 500);
    const before = Uint16Array.from(raster.data);
    for (const kind of ['raise', 'lower', 'smooth', 'flatten', 'sea'] as const) {
      const copy = { ...raster, data: Uint16Array.from(before) };
      const box = applyBrush(copy, { kind, x: 0.3, y: 0.6, radius: 0.1, strength: 0.8 }, sea)!;
      for (let y = 0; y < 60; y++) {
        for (let x = 0; x < 60; x++) {
          const inside =
            x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
          if (!inside) expect(copy.data[y * 60 + x], `${kind} ${x},${y}`).toBe(before[y * 60 + x]);
        }
      }
    }
  });

  it('supports undo by copying and pasting the box', () => {
    const raster = ramp(40, 40, 700);
    const before = Uint16Array.from(raster.data);
    const brush = { kind: 'raise', x: 0.5, y: 0.5, radius: 0.2, strength: 1 } as const;
    // Take the patch from a throwaway copy to learn the box, then do it for real.
    const box = applyBrush({ ...raster, data: Uint16Array.from(before) }, brush, sea)!;
    const patch = copyRect(raster, box);
    applyBrush(raster, brush, sea);
    expect(raster.data).not.toEqual(before);
    pasteRect(raster, box, patch);
    expect(raster.data).toEqual(before);
  });

  it('returns null for a brush wholly off the map', () => {
    const raster = flat(20, 20, 1000);
    expect(
      applyBrush(raster, { kind: 'raise', x: 5, y: 5, radius: 0.05, strength: 1 }, sea),
    ).toBeNull();
  });
});

describe('hillshade', () => {
  const sea = 0.2;

  it('leaves flat land and water unshaded', () => {
    const land = hillshade(flat(10, 10, 40_000), 0, 1, 2, sea);
    expect(new Set(land)).toEqual(new Set([255]));
    const water = hillshade(flat(10, 10, 100), 0, 1, 2, sea);
    expect(new Set(water)).toEqual(new Set([255]));
  });

  it('darkens slopes that face away from the light and not those that face it', () => {
    // Land rising to the east faces west, towards a light in the north-west, so it stays lit.
    // The same ground mirrored falls to the east, faces away, and goes dark.
    const eastRising = lifted(ramp(20, 20, 3000), 4000);
    const eastFalling = lifted(ramp(20, 20, 3000), 4000);
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 20; x++) eastFalling.data[y * 20 + x] = 4000 + (19 - x) * 3000;
    }
    const mid = 10 * 20 + 10;
    expect(hillshade(eastRising, 0, 1, 8, 0.05)[mid]).toBe(255);
    expect(hillshade(eastFalling, 0, 1, 8, 0.05)[mid]).toBeLessThan(150);
  });

  it('turns with the sun azimuth', () => {
    const raster = lifted(ramp(20, 20, 1500));
    const nw = hillshade(raster, 0, 1, 2, sea)[210]!;
    const se = hillshade(raster, 180, 1, 2, sea)[210]!;
    expect(nw).not.toBe(se);
  });

  it('scales with strength and exaggeration, and a strength of zero is no shading', () => {
    const raster = lifted(ramp(20, 20, 1500));
    const find = (strength: number, exaggeration: number) => {
      const out = hillshade(raster, 180, strength, exaggeration, sea);
      return Math.min(...out);
    };
    expect(find(0, 3)).toBe(255);
    expect(find(1, 3)).toBeLessThan(find(0.4, 3));
    expect(find(0.6, 4)).toBeLessThan(find(0.6, 0.5));
  });

  it('does not draw a cliff at the coast', () => {
    const raster = flat(20, 20, 100);
    for (let y = 0; y < 20; y++) for (let x = 10; x < 20; x++) raster.data[y * 20 + x] = 20_000;
    // Land barely above sea level beside deep water: no dark seam on the land side.
    const out = hillshade(raster, 180, 1, 1, 0.2);
    const sea = Math.floor(0.2 * 65535);
    expect(raster.data[10 * 20 + 10]!).toBeGreaterThan(0);
    expect(sea).toBeLessThan(20_000);
    expect(out[10 * 20 + 10]!).toBeGreaterThan(200);
  });
});

describe('drapeLine', () => {
  it('densifies a line and gives each point its height', () => {
    const raster = ramp(101, 11, 600);
    const line = drapeLine(
      raster,
      [
        [0.1, 0.5],
        [0.9, 0.5],
      ],
      0.1,
    );
    // 0.8 of the width over steps of 0.1 of the long side is 8 steps: 9 points.
    expect(line).toHaveLength(9);
    expect(line[0]![0]).toBeCloseTo(0.1);
    expect(line.at(-1)![0]).toBeCloseTo(0.9);
    for (let i = 1; i < line.length; i++) expect(line[i]![2]).toBeGreaterThan(line[i - 1]![2]);
    expect(line[0]![2]).toBeCloseTo(sampleHeight(raster, [0.1, 0.5]));
  });

  it('keeps every original point and handles short lists', () => {
    const raster = flat(10, 10, 5000);
    const through = drapeLine(
      raster,
      [
        [0, 0],
        [0.5, 0],
        [0.5, 0.5],
      ],
      0.25,
    );
    const xs = through.map(([x, y]) => `${x},${y}`);
    expect(xs).toContain('0.5,0');
    expect(xs).toContain('0.5,0.5');
    expect(drapeLine(raster, [], 0.1)).toEqual([]);
    expect(drapeLine(raster, [[0.2, 0.2]], 0.1)).toEqual([[0.2, 0.2, 5000]]);
  });

  it('never leaves more than a step between points', () => {
    const raster = flat(200, 100, 1000);
    const line = drapeLine(
      raster,
      [
        [0, 0],
        [1, 1],
      ],
      0.05,
    );
    for (let i = 1; i < line.length; i++) {
      const gap =
        Math.hypot((line[i]![0] - line[i - 1]![0]) * 200, (line[i]![1] - line[i - 1]![1]) * 100) /
        200;
      expect(gap).toBeLessThanOrEqual(0.05 + 1e-9);
    }
  });
});

describe('relief settings', () => {
  it('accepts the defaults and any part of them for an update', () => {
    expect(reliefSchema.parse(DEFAULT_RELIEF)).toEqual(DEFAULT_RELIEF);
    expect(reliefUpdateSchema.parse({ seaLevel: 0.4 })).toEqual({ seaLevel: 0.4 });
    expect(reliefUpdateSchema.parse({})).toEqual({});
  });

  it('rejects values out of range', () => {
    expect(reliefUpdateSchema.safeParse({ seaLevel: 1.5 }).success).toBe(false);
    expect(reliefUpdateSchema.safeParse({ shading: -0.1 }).success).toBe(false);
    expect(reliefUpdateSchema.safeParse({ exaggeration: 0 }).success).toBe(false);
    expect(reliefUpdateSchema.safeParse({ sunAzimuth: 400 }).success).toBe(false);
    expect(reliefUpdateSchema.safeParse({ shadingOn: 'yes' }).success).toBe(false);
  });
});

describe('revealMaskSvgFull', () => {
  it('draws the revealed areas at the raster size', () => {
    const svg = revealMaskSvgFull(
      [
        [
          [0.1, 0.2],
          [0.5, 0.2],
          [0.5, 0.6],
        ],
      ],
      { width: 200, height: 100 },
    );
    expect(svg).toContain('width="200" height="100"');
    expect(svg).toContain('points="20.00,20.00 100.00,20.00 100.00,60.00"');
  });
});
