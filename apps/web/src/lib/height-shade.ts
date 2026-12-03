import { copyRect, hillshade, type CellRect, type HeightRaster } from '@atlas/shared';

/** `rect` grown by `by` cells each way, kept inside a raster of the given size. */
export function growRect(rect: CellRect, by: number, width: number, height: number): CellRect {
  const x = Math.max(0, rect.x - by);
  const y = Math.max(0, rect.y - by);
  const right = Math.min(width, rect.x + rect.width + by);
  const bottom = Math.min(height, rect.y + rect.height + by);
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * The hillshade of just one rectangle of the raster, the same values a full `hillshade` gives
 * there, for redrawing while painting without shading every cell again. Shade at a cell reads its
 * eight neighbours, so the work is done on the rectangle plus a one-cell margin.
 */
export function shadeRegion(
  raster: HeightRaster,
  rect: CellRect,
  sunAzimuthDeg: number,
  strength: number,
  exaggeration: number,
  seaLevel: number,
): Uint8ClampedArray {
  const margin = growRect(rect, 1, raster.width, raster.height);
  const part: HeightRaster = {
    width: margin.width,
    height: margin.height,
    data: copyRect(raster, margin),
  };
  // Slopes are scaled by the longer side of the raster given, so stand in for the whole one.
  const fix = Math.max(raster.width, raster.height) / Math.max(part.width, part.height);
  const shade = hillshade(part, sunAzimuthDeg, strength, exaggeration * fix, seaLevel);
  const out = new Uint8ClampedArray(rect.width * rect.height);
  for (let y = 0; y < rect.height; y++) {
    const from = (rect.y - margin.y + y) * margin.width + (rect.x - margin.x);
    out.set(shade.subarray(from, from + rect.width), y * rect.width);
  }
  return out;
}
