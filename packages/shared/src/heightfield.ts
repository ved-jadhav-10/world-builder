/*
 * Height fields: the elevation of a map as a grid of 16-bit values, plus the maths for editing it
 * with brushes, shading it as relief and draping lines over it. Everything here is pure (no DOM,
 * no Node APIs), so the browser, the server and the tests all share it.
 *
 * The grid ("raster") is row-major with its origin at the top-left. Values are linear elevation,
 * 0 to 65535. Positions are fractions of the map (0 to 1 across and down), the way the Atlas
 * stores everything, so a raster survives any image size.
 */

export interface HeightRaster {
  width: number;
  height: number;
  /** Row-major, origin top-left, 0..65535. */
  data: Uint16Array;
}

export interface Relief {
  /** How much taller the land looks than it is, as a multiplier. */
  exaggeration: number;
  /** Degrees. 0 puts the light in the north-west; it turns clockwise from there. */
  sunAzimuth: number;
  /** A fraction (0 to 1) of 65535. At or below it is water. */
  seaLevel: number;
  /** How dark the shaded side gets, 0 to 1. */
  shading: number;
  shadingOn: boolean;
}

export const DEFAULT_RELIEF: Relief = {
  exaggeration: 1.6,
  sunAzimuth: 0,
  seaLevel: 0.2,
  shading: 0.6,
  shadingOn: true,
};

export const HEIGHT_MAX = 65535;
/** The longest side of a height raster, in cells. */
export const HEIGHT_RASTER_MAX_SIDE = 1024;

/**
 * The raster size for a map: the long side is 1024 (or the map's own, if smaller), the shape is
 * kept, and each side is at least 2.
 */
export function heightRasterSize(
  mapWidth: number,
  mapHeight: number,
): { width: number; height: number } {
  const long = Math.max(mapWidth, mapHeight, 1);
  const target = Math.min(HEIGHT_RASTER_MAX_SIDE, long);
  const scale = target / long;
  return {
    width: Math.max(2, Math.round(mapWidth * scale)),
    height: Math.max(2, Math.round(mapHeight * scale)),
  };
}

/** The raw value of sea level: at or below it is water. */
export function seaLevelValue(seaLevel: number): number {
  return Math.floor(Math.min(1, Math.max(0, seaLevel)) * HEIGHT_MAX);
}

/** A raster of the given size, all of it just below sea level (open water). */
export function emptyRaster(
  size: { width: number; height: number },
  seaLevel: number = DEFAULT_RELIEF.seaLevel,
): HeightRaster {
  const data = new Uint16Array(size.width * size.height);
  data.fill(Math.max(0, seaLevelValue(seaLevel) - 1));
  return { width: size.width, height: size.height, data };
}

// ---- Bytes ------------------------------------------------------------------

/** The bytes a raster is stored and sent as: little-endian 16-bit values, row after row. */
export function rasterToBytes(raster: HeightRaster): Uint8Array {
  const bytes = new Uint8Array(raster.data.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < raster.data.length; i++) view.setUint16(i * 2, raster.data[i]!, true);
  return bytes;
}

/** Reads those bytes back. Throws unless there are exactly width * height * 2 of them. */
export function rasterFromBytes(
  bytes: Uint8Array,
  size: { width: number; height: number },
): HeightRaster {
  const count = size.width * size.height;
  if (bytes.byteLength !== count * 2) {
    throw new Error(`Expected ${count * 2} bytes for ${size.width} x ${size.height}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const data = new Uint16Array(count);
  for (let i = 0; i < count; i++) data[i] = view.getUint16(i * 2, true);
  return { width: size.width, height: size.height, data };
}

// ---- Sampling ---------------------------------------------------------------

const clamp = (value: number, min: number, max: number) =>
  value < min ? min : value > max ? max : value;

/**
 * The elevation (0..65535, not rounded) at a point of the map, blended from the four nearest
 * cells. Points outside the map read as its nearest edge.
 */
export function sampleHeight(raster: HeightRaster, [x, y]: readonly [number, number]): number {
  const { width, height, data } = raster;
  const fx = clamp(x * width - 0.5, 0, width - 1);
  const fy = clamp(y * height - 0.5, 0, height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const a = data[y0 * width + x0]!;
  const b = data[y0 * width + x1]!;
  const c = data[y1 * width + x0]!;
  const d = data[y1 * width + x1]!;
  return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
}

/**
 * The raster stretched to another size (bilinear), as when a map's picture changes shape. The
 * map stays the same on screen, since positions are fractions of it.
 */
export function resizeRaster(
  raster: HeightRaster,
  size: { width: number; height: number },
): HeightRaster {
  const data = new Uint16Array(size.width * size.height);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const value = sampleHeight(raster, [(x + 0.5) / size.width, (y + 0.5) / size.height]);
      data[y * size.width + x] = Math.round(value);
    }
  }
  return { width: size.width, height: size.height, data };
}

// ---- Brushes ----------------------------------------------------------------

export const BRUSH_KINDS = ['raise', 'lower', 'smooth', 'flatten', 'sea'] as const;
export type BrushKind = (typeof BRUSH_KINDS)[number];

export interface Brush {
  kind: BrushKind;
  /** The centre, as fractions of the map. */
  x: number;
  y: number;
  /** As a fraction of the map's longer side. */
  radius: number;
  /** 0 to 1. Raise and lower move up to strength * 5% of the whole range per stroke step. */
  strength: number;
  /** For flatten: the elevation (0..65535) to level to. Defaults to the height under the centre. */
  target?: number;
}

/** A rectangle of cells: `x`, `y` is the top-left cell, and it covers `width` by `height` cells. */
export interface CellRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The most elevation raise and lower add in one step at full strength: 5% of the range. */
export const BRUSH_STEP = 0.05;

const smoothstep = (t: number) => t * t * (3 - 2 * t);

/**
 * Paints one brush step onto the raster, in place, and says which cells it could have changed
 * (null if the brush is wholly off the map), so an undo patch only needs that rectangle.
 * The strength falls off smoothly from the centre to the rim.
 */
export function applyBrush(
  raster: HeightRaster,
  brush: Brush,
  seaLevel: number = DEFAULT_RELIEF.seaLevel,
): CellRect | null {
  const { width, height, data } = raster;
  const long = Math.max(width, height);
  const cx = brush.x * width - 0.5;
  const cy = brush.y * height - 0.5;
  const radius = Math.max(0.5, brush.radius * long);
  const strength = clamp(brush.strength, 0, 1);

  const x0 = Math.max(0, Math.floor(cx - radius));
  const x1 = Math.min(width - 1, Math.ceil(cx + radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const y1 = Math.min(height - 1, Math.ceil(cy + radius));
  if (x1 < x0 || y1 < y0) return null;
  const rect: CellRect = { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };

  const sea = seaLevelValue(seaLevel);
  const target =
    brush.kind === 'flatten'
      ? clamp(brush.target ?? sampleHeight(raster, [brush.x, brush.y]), 0, HEIGHT_MAX)
      : 0;
  // Smoothing reads what was there before this step, so the result does not depend on order.
  const beforeRect = rectAround(rect, width, height, 2);
  const before = brush.kind === 'smooth' ? copyRect(raster, beforeRect) : null;

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const distance = Math.hypot(x - cx, y - cy);
      if (distance >= radius) continue;
      const falloff = smoothstep(1 - distance / radius);
      const index = y * width + x;
      const current = data[index]!;
      let next = current;
      switch (brush.kind) {
        case 'raise':
          next = current + strength * falloff * BRUSH_STEP * HEIGHT_MAX;
          break;
        case 'lower':
          next = current - strength * falloff * BRUSH_STEP * HEIGHT_MAX;
          break;
        case 'smooth': {
          let sum = 0;
          let count = 0;
          for (let ny = Math.max(0, y - 2); ny <= Math.min(height - 1, y + 2); ny++) {
            for (let nx = Math.max(0, x - 2); nx <= Math.min(width - 1, x + 2); nx++) {
              sum += before![(ny - beforeRect.y) * beforeRect.width + (nx - beforeRect.x)]!;
              count++;
            }
          }
          next = current + (sum / count - current) * clamp(strength * falloff, 0, 1);
          break;
        }
        case 'flatten':
          next = current + (target - current) * clamp(strength * falloff, 0, 1);
          break;
        case 'sea': {
          // Sinks land to just under the waterline; water stays as deep as it was.
          const floor = Math.max(0, sea - 1);
          if (current > floor) next = current + (floor - current) * clamp(strength * falloff, 0, 1);
          break;
        }
      }
      data[index] = clamp(Math.round(next), 0, HEIGHT_MAX);
    }
  }
  return rect;
}

/** `rect` grown by `by` cells each way, kept inside a raster of the given size. */
function rectAround(rect: CellRect, width: number, height: number, by: number): CellRect {
  const x = Math.max(0, rect.x - by);
  const y = Math.max(0, rect.y - by);
  const right = Math.min(width, rect.x + rect.width + by);
  const bottom = Math.min(height, rect.y + rect.height + by);
  return { x, y, width: right - x, height: bottom - y };
}

/** A copy of the cells inside a rectangle (row-major), for an undo patch. */
export function copyRect(raster: HeightRaster, rect: CellRect): Uint16Array {
  const out = new Uint16Array(rect.width * rect.height);
  for (let row = 0; row < rect.height; row++) {
    const from = (rect.y + row) * raster.width + rect.x;
    out.set(raster.data.subarray(from, from + rect.width), row * rect.width);
  }
  return out;
}

/** Writes cells made by `copyRect` back in place. */
export function pasteRect(raster: HeightRaster, rect: CellRect, cells: Uint16Array): void {
  for (let row = 0; row < rect.height; row++) {
    const from = row * rect.width;
    raster.data.set(
      cells.subarray(from, from + rect.width),
      (rect.y + row) * raster.width + rect.x,
    );
  }
}

// ---- Relief shading ---------------------------------------------------------

/** How tall the full range stands against the map's longer side, before exaggeration. */
const RELIEF_BASE_HEIGHT = 0.08;
/** The sun is this high above the horizon. */
const SUN_ALTITUDE = (45 * Math.PI) / 180;

/**
 * Shade for each cell, 0..255, for laying over a picture with a multiply blend: 255 leaves the
 * picture alone and lower values darken it. Slopes facing away from the sun get dark; flat
 * ground, slopes facing the sun, and water (at or below `seaLevel`) stay at 255. `strength` is
 * how dark the darkest slope gets (0 = none, 1 = black).
 */
export function hillshade(
  raster: HeightRaster,
  sunAzimuthDeg: number,
  strength: number,
  exaggeration: number,
  seaLevel: number = DEFAULT_RELIEF.seaLevel,
): Uint8ClampedArray {
  const { width, height, data } = raster;
  const out = new Uint8ClampedArray(width * height).fill(255);
  const sea = seaLevelValue(seaLevel);
  const long = Math.max(width, height);
  // Height of one full range, in cells, so slopes are rise over run in the same units.
  const scale = (exaggeration * RELIEF_BASE_HEIGHT * long) / HEIGHT_MAX;
  const amount = clamp(strength, 0, 1);
  if (amount === 0) return out;

  // Zero degrees is light from the north-west; compass bearings turn clockwise from north.
  const bearing = ((315 + sunAzimuthDeg) * Math.PI) / 180;
  const lx = Math.cos(SUN_ALTITUDE) * Math.sin(bearing); // east
  const ly = -Math.cos(SUN_ALTITUDE) * Math.cos(bearing); // south (rows go down)
  const lz = Math.sin(SUN_ALTITUDE);

  // The sea is a flat floor, so a coast is not drawn as a cliff into the water.
  const at = (x: number, y: number) =>
    Math.max(sea, data[clamp(y, 0, height - 1) * width + clamp(x, 0, width - 1)]!);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[y * width + x]! <= sea) continue;
      const a = at(x - 1, y - 1);
      const b = at(x, y - 1);
      const c = at(x + 1, y - 1);
      const d = at(x - 1, y);
      const f = at(x + 1, y);
      const g = at(x - 1, y + 1);
      const h = at(x, y + 1);
      const i = at(x + 1, y + 1);
      const dx = ((c + 2 * f + i - (a + 2 * d + g)) / 8) * scale;
      const dy = ((g + 2 * h + i - (a + 2 * b + c)) / 8) * scale;
      // The surface normal is (-dx, -dy, 1); light on it relative to light on flat ground.
      const lit = (-dx * lx - dy * ly + lz) / Math.sqrt(dx * dx + dy * dy + 1) / lz;
      const dark = clamp(1 - lit, 0, 1);
      out[y * width + x] = Math.round(255 * (1 - amount * dark));
    }
  }
  return out;
}

// ---- Draping ----------------------------------------------------------------

/**
 * A line laid over the terrain: the polyline densified so no two points are further apart than
 * `stepFraction` of the map's longer side, each point as `[x, y, elevation]` (0..65535).
 * The original points are all kept.
 */
export function drapeLine(
  raster: HeightRaster,
  points: readonly (readonly [number, number])[],
  stepFraction: number,
): [number, number, number][] {
  const out: [number, number, number][] = [];
  if (points.length === 0) return out;
  const long = Math.max(raster.width, raster.height);
  const step = Math.max(stepFraction, 1e-5);
  const first = points[0]!;
  out.push([first[0], first[1], sampleHeight(raster, first)]);
  for (let k = 1; k < points.length; k++) {
    const [ax, ay] = points[k - 1]!;
    const [bx, by] = points[k]!;
    const length = Math.hypot((bx - ax) * raster.width, (by - ay) * raster.height) / long;
    const pieces = Math.max(1, Math.ceil(length / step - 1e-9));
    for (let s = 1; s <= pieces; s++) {
      const t = s / pieces;
      const x = ax + (bx - ax) * t;
      const y = ay + (by - ay) * t;
      out.push([x, y, sampleHeight(raster, [x, y])]);
    }
  }
  return out;
}
