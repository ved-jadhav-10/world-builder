import { HEIGHT_MAX, mapMaxZoom, sampleHeight, seaLevelValue, TILE_SIZE } from '@atlas/shared';
import type { HeightRaster } from '@atlas/shared';

/*
 * The maths behind the 3D relief view, with no three.js and no DOM so it can be tested. The map
 * stands in a world whose longer side is MAP_LONG_UNITS long: x runs east, z runs south (so the
 * top of the picture is north, at negative z) and y is up, with sea level at y = 0.
 */

/** The longer side of the map, in scene units. */
export const MAP_LONG_UNITS = 1000;
/** How tall the full height range stands against the long side at exaggeration 1: 8%, as in 2D. */
export const RELIEF_RANGE = 0.08;
/** The tallest the land can be at exaggeration 1, in scene units. */
export const RANGE_UNITS = MAP_LONG_UNITS * RELIEF_RANGE;
/** Most mesh segments along the longer side. */
export const MAX_SEGMENTS = 600;
/** The sun's height above the horizon, in degrees. */
export const SUN_ELEVATION = 38;

const DEG = Math.PI / 180;

/** The map's size in scene units. */
export function mapExtent(
  mapWidth: number,
  mapHeight: number,
): { width: number; depth: number; long: number } {
  const long = Math.max(mapWidth, mapHeight, 1);
  return {
    width: (MAP_LONG_UNITS * mapWidth) / long,
    depth: (MAP_LONG_UNITS * mapHeight) / long,
    long: MAP_LONG_UNITS,
  };
}

/**
 * Where the sun is, as a unit vector pointing from the ground towards it. Azimuth 0 puts the
 * light in the north-west and turns clockwise (as the 2D hillshade does).
 */
export function sunDirection(
  azimuthDeg: number,
  elevationDeg: number = SUN_ELEVATION,
): [number, number, number] {
  const bearing = (315 + azimuthDeg) * DEG;
  const elevation = elevationDeg * DEG;
  const flat = Math.cos(elevation);
  // Bearings turn clockwise from north; north is -z and east is +x.
  return [flat * Math.sin(bearing), Math.sin(elevation), -flat * Math.cos(bearing)];
}

// ---- The ground mesh --------------------------------------------------------

export interface TerrainGrid {
  segX: number;
  segY: number;
  /** The extent in scene units. */
  width: number;
  depth: number;
  /** Rows of vertices from the north edge down, (segX + 1) of them in each. */
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  /** The height of each vertex at exaggeration 1 (the y of `positions`). */
  heights: Float32Array;
}

/** How many segments to cut a raster into: about one per two cells, never more than the cap. */
export function terrainSegments(
  raster: { width: number; height: number },
  maxSegments: number = MAX_SEGMENTS,
): { segX: number; segY: number } {
  const long = Math.max(raster.width, raster.height);
  const scale = Math.min(0.5, maxSegments / long);
  return {
    segX: Math.max(2, Math.round(raster.width * scale)),
    segY: Math.max(2, Math.round(raster.height * scale)),
  };
}

/**
 * The ground as a mesh, heights at exaggeration 1. Water is flattened to sea level (y = 0), land
 * stands above it, and each height is a small 3x3 gaussian blend so noisy ridges do not turn into
 * spikes. Normals come from the full-resolution raster, which shades smoother than the facets.
 */
export function buildTerrain(
  raster: HeightRaster,
  options: {
    width: number;
    depth: number;
    seaLevel: number;
    maxSegments?: number;
  },
): TerrainGrid {
  const { width, depth } = options;
  const { segX, segY } = terrainSegments(raster, options.maxSegments);
  const sea = seaLevelValue(options.seaLevel);
  const perRaw = RANGE_UNITS / HEIGHT_MAX;
  const at = (u: number, v: number) => (Math.max(sea, sampleHeight(raster, [u, v])) - sea) * perRaw;

  const du = 1 / raster.width;
  const dv = 1 / raster.height;
  const count = (segX + 1) * (segY + 1);
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const heights = new Float32Array(count);

  for (let j = 0; j <= segY; j++) {
    const v = j / segY;
    for (let i = 0; i <= segX; i++) {
      const u = i / segX;
      const k = j * (segX + 1) + i;
      let h = 0;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          h += at(u + ox * du, v + oy * dv) * (ox ? 1 : 2) * (oy ? 1 : 2);
        }
      }
      h /= 16;
      heights[k] = h;
      positions[k * 3] = (u - 0.5) * width;
      positions[k * 3 + 1] = h;
      positions[k * 3 + 2] = (v - 0.5) * depth;
      uvs[k * 2] = u;
      uvs[k * 2 + 1] = 1 - v;

      const eu = 1.5 * du;
      const ev = 1.5 * dv;
      const slopeX = (at(u + eu, v) - at(u - eu, v)) / (2 * eu * width);
      const slopeZ = (at(u, v + ev) - at(u, v - ev)) / (2 * ev * depth);
      const length = Math.hypot(slopeX, slopeZ, 1);
      normals[k * 3] = -slopeX / length;
      normals[k * 3 + 1] = 1 / length;
      normals[k * 3 + 2] = -slopeZ / length;
    }
  }

  const indices = new Uint32Array(segX * segY * 6);
  let n = 0;
  for (let j = 0; j < segY; j++) {
    for (let i = 0; i < segX; i++) {
      const a = j * (segX + 1) + i;
      const b = a + 1;
      const c = a + segX + 1;
      const d = c + 1;
      // Counter-clockwise seen from above, so the faces point up.
      indices[n++] = a;
      indices[n++] = c;
      indices[n++] = b;
      indices[n++] = b;
      indices[n++] = c;
      indices[n++] = d;
    }
  }
  return { segX, segY, width, depth, positions, normals, uvs, indices, heights };
}

/** The height of the mesh at a point of the map (fractions, 0 to 1), at exaggeration 1. */
export function surfaceHeight(grid: TerrainGrid, u: number, v: number): number {
  const fx = Math.min(grid.segX, Math.max(0, u * grid.segX));
  const fy = Math.min(grid.segY, Math.max(0, v * grid.segY));
  const x0 = Math.min(grid.segX - 1, Math.floor(fx));
  const y0 = Math.min(grid.segY - 1, Math.floor(fy));
  const tx = fx - x0;
  const ty = fy - y0;
  const row = grid.segX + 1;
  const a = grid.heights[y0 * row + x0]!;
  const b = grid.heights[y0 * row + x0 + 1]!;
  const c = grid.heights[(y0 + 1) * row + x0]!;
  const d = grid.heights[(y0 + 1) * row + x0 + 1]!;
  return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
}

/** Scene x and z of a map point. */
export function toScene(
  [u, v]: readonly [number, number],
  extent: { width: number; depth: number },
): [number, number] {
  return [(u - 0.5) * extent.width, (v - 0.5) * extent.depth];
}

/**
 * A line laid on the mesh: points no further apart than `step` (a fraction of the map's long
 * side), each as `[x, h, z]` with h the mesh height at exaggeration 1. The original points stay.
 */
export function drapeOnSurface(
  grid: TerrainGrid,
  points: readonly (readonly [number, number])[],
  step: number,
): [number, number, number][] {
  const extent = { width: grid.width, depth: grid.depth };
  const long = Math.max(grid.width, grid.depth);
  const out: [number, number, number][] = [];
  const push = (u: number, v: number) => {
    const [x, z] = toScene([u, v], extent);
    out.push([x, surfaceHeight(grid, u, v), z]);
  };
  const first = points[0];
  if (!first) return out;
  push(first[0], first[1]);
  for (let k = 1; k < points.length; k++) {
    const [ax, ay] = points[k - 1]!;
    const [bx, by] = points[k]!;
    const length = Math.hypot((bx - ax) * grid.width, (by - ay) * grid.depth) / long;
    const pieces = Math.max(1, Math.ceil(length / Math.max(step, 1e-5) - 1e-9));
    for (let s = 1; s <= pieces; s++) {
      const t = s / pieces;
      push(ax + (bx - ax) * t, ay + (by - ay) * t);
    }
  }
  return out;
}

/**
 * Is the stretch of air from `from` to `to` blocked by the ground? Marches along it and compares
 * with the mesh (scaled by `exaggeration`). Used to hide pins that sit behind a ridge.
 */
export function isOccluded(
  grid: TerrainGrid,
  exaggeration: number,
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  steps = 40,
  margin = 1.5,
): boolean {
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const x = from[0] + (to[0] - from[0]) * t;
    const z = from[2] + (to[2] - from[2]) * t;
    const u = x / grid.width + 0.5;
    const v = z / grid.depth + 0.5;
    if (u < 0 || u > 1 || v < 0 || v > 1) continue;
    const y = from[1] + (to[1] - from[1]) * t;
    if (surfaceHeight(grid, u, v) * exaggeration > y + margin) return true;
  }
  return false;
}

// ---- The picture ------------------------------------------------------------

export interface TileLevel {
  /** The zoom level of the tile pyramid (0 is the whole map in one tile). */
  z: number;
  /** The whole map's size at that level, in pixels. */
  width: number;
  height: number;
  cols: number;
  rows: number;
}

/**
 * The deepest tile level whose whole picture fits `maxSide` pixels on its longer side (never
 * shallower than the one-tile overview). Level sizes round up, as the tile cutter does.
 */
export function pickTileLevel(mapWidth: number, mapHeight: number, maxSide: number): TileLevel {
  const deepest = mapMaxZoom(mapWidth, mapHeight);
  const level = (z: number): TileLevel => {
    const scale = 2 ** (z - deepest);
    const width = Math.max(1, Math.ceil(mapWidth * scale));
    const height = Math.max(1, Math.ceil(mapHeight * scale));
    return {
      z,
      width,
      height,
      cols: Math.ceil(width / TILE_SIZE),
      rows: Math.ceil(height / TILE_SIZE),
    };
  };
  for (let z = deepest; z > 0; z--) {
    const candidate = level(z);
    if (Math.max(candidate.width, candidate.height) <= maxSide) return candidate;
  }
  return level(0);
}
