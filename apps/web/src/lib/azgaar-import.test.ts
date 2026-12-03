import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { heightRasterSize } from '@atlas/shared';
import {
  ASPECT_TOLERANCE,
  aspectDifference,
  aspectMismatch,
  blankCanvasSize,
  countsSummary,
  parseAzgaarText,
  readAzgaar,
} from './azgaar-import';

describe('aspectMismatch', () => {
  it('accepts the same shape at any size', () => {
    expect(aspectDifference({ width: 800, height: 600 }, { width: 1600, height: 1200 })).toBe(0);
    expect(aspectMismatch({ width: 1600, height: 1200 }, { width: 800, height: 600 })).toBe(false);
  });

  it('allows a couple of percent, from rounding in the export', () => {
    expect(aspectMismatch({ width: 1919, height: 1080 }, { width: 1920, height: 1080 })).toBe(
      false,
    );
    const wider = {
      width: Math.round(1080 * (1920 / 1080) * (1 + ASPECT_TOLERANCE * 0.9)),
      height: 1080,
    };
    expect(aspectMismatch(wider, { width: 1920, height: 1080 })).toBe(false);
  });

  it('flags a different shape either way round', () => {
    expect(aspectMismatch({ width: 1000, height: 1000 }, { width: 800, height: 600 })).toBe(true);
    expect(aspectMismatch({ width: 800, height: 600 }, { width: 1000, height: 1000 })).toBe(true);
    expect(aspectMismatch({ width: 1920, height: 1080 }, { width: 1920, height: 1130 })).toBe(true);
  });
});

describe('countsSummary', () => {
  it('counts capitals with towns and leaves out what is missing', () => {
    expect(
      countsSummary({ countries: 1, capitals: 1, towns: 4, rivers: 0, roads: 12, markers: 0 }),
    ).toEqual([
      { label: '1 country', count: 1 },
      { label: '5 towns', count: 5 },
      { label: '12 roads', count: 12 },
    ]);
    expect(
      countsSummary({ countries: 0, capitals: 0, towns: 0, rivers: 0, roads: 0, markers: 0 }),
    ).toEqual([]);
  });
});

describe('parseAzgaarText', () => {
  it('reads JSON and refuses anything else in plain words', () => {
    expect(parseAzgaarText('{"a":1}')).toEqual({ a: 1 });
    expect(() => parseAzgaarText('<html>')).toThrow(/valid JSON/);
  });
});

describe('blankCanvasSize', () => {
  it('keeps Azgaar sizes as they are', () => {
    expect(blankCanvasSize({ width: 1920, height: 1080 })).toEqual({ width: 1920, height: 1080 });
  });

  it('brings extreme sizes inside what the server draws, keeping the shape', () => {
    const big = blankCanvasSize({ width: 16384, height: 8192 });
    expect(big).toEqual({ width: 8192, height: 4096 });
    const thin = blankCanvasSize({ width: 100, height: 50 });
    expect(thin.height).toBe(256);
    expect(thin.width).toBe(512);
  });
});

describe('readAzgaar', () => {
  const path = new URL(
    '../../../../packages/shared/src/__fixtures__/azgaar/small-full.json',
    import.meta.url,
  );
  const json = parseAzgaarText(readFileSync(path, 'utf8'));

  it('summarises the fixture and makes the raster for the size the map turned out to be', () => {
    const parsed = readAzgaar(json);
    expect(parsed.map.size).toEqual({ width: 800, height: 600 });
    expect(parsed.map.counts.countries).toBeGreaterThan(0);
    const mapSize = { width: 1600, height: 1200 };
    const raster = parsed.rasterFor(mapSize);
    expect(raster).toMatchObject(heightRasterSize(1600, 1200));
    expect(raster.data.length).toBe(raster.width * raster.height);
  });

  it('refuses things that are not an Azgaar export in plain words', () => {
    expect(() => readAzgaar({ hello: 'world' })).toThrow(/Azgaar/);
  });
});
