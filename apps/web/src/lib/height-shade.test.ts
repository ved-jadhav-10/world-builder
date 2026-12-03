import { describe, expect, it } from 'vitest';
import { applyBrush, emptyRaster, hillshade } from '@atlas/shared';
import { shadeRegion } from './height-shade';

function hills() {
  const raster = emptyRaster({ width: 120, height: 80 }, 0.2);
  for (let i = 0; i < 30; i++) {
    applyBrush(
      raster,
      { kind: 'raise', x: (i * 0.37) % 1, y: (i * 0.61) % 1, radius: 0.07, strength: 1 },
      0.2,
    );
  }
  return raster;
}

describe('shadeRegion', () => {
  it('matches the full hillshade inside the rectangle', () => {
    const raster = hills();
    const full = hillshade(raster, 40, 1, 2.5, 0.2);
    for (const rect of [
      { x: 30, y: 20, width: 25, height: 18 },
      { x: 0, y: 0, width: 17, height: 9 },
      { x: 100, y: 60, width: 20, height: 20 },
    ]) {
      const part = shadeRegion(raster, rect, 40, 1, 2.5, 0.2);
      for (let y = 0; y < rect.height; y++) {
        for (let x = 0; x < rect.width; x++) {
          const want = full[(rect.y + y) * raster.width + rect.x + x]!;
          expect(part[y * rect.width + x]).toBe(want);
        }
      }
    }
  });
});
