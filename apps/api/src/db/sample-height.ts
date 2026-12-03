/*
 * The sample world's height field: elevation for the chart that sample-map.ts draws, built from
 * the same islands and mountains. A signed-distance coast (roughened so it is not a smooth blob),
 * a mountain spine with a spur toward Vesh, hills, foothills and fine noise. It is all seeded,
 * so the same field comes out every time. Ported from the height part of the map-look prototype.
 */
import {
  DEFAULT_RELIEF,
  HEIGHT_MAX,
  heightRasterSize,
  seaLevelValue,
  type HeightRaster,
} from '@atlas/shared';
import type { SampleGeometry } from './sample-map';

type Point = [number, number];

// ---- Noise -------------------------------------------------------------------------------

function hash(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ Math.imul(seed + 7, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise, 0 to 1. */
function vnoise(x: number, y: number, seed = 0): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash(ix, iy, seed);
  const b = hash(ix + 1, iy, seed);
  const c = hash(ix, iy + 1, seed);
  const d = hash(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** Layers of noise, each finer and fainter than the last. */
function fbm(x: number, y: number, octaves = 4, seed = 0): number {
  let sum = 0;
  let amp = 0.5;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * vnoise(x, y, seed + o * 13);
    total += amp;
    x = x * 2.03 + 17.3;
    y = y * 2.03 - 9.1;
    amp *= 0.5;
  }
  return sum / total;
}

/** Noise with sharp ridges, for the rock of the mountains. */
function ridged(x: number, y: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.55;
  let total = 0;
  let weight = 1;
  for (let o = 0; o < octaves; o++) {
    let n = 1 - Math.abs(2 * vnoise(x, y, seed + o * 29) - 1);
    n = n * n;
    n *= weight;
    weight = Math.min(1, Math.max(0, n * 1.6));
    sum += amp * n;
    total += amp;
    x = x * 2.1 + 31.7;
    y = y * 2.1 - 12.9;
    amp *= 0.5;
  }
  return sum / total;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---- The coast ---------------------------------------------------------------------------

/** Samples a smooth closed outline (quadratics through midpoints) finely, then roughens it. */
function refineOutline(outline: Point[], seed: number, roughness: number): Point[] {
  const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const n = outline.length;
  const pts: Point[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = mid(outline[(i + n - 1) % n]!, outline[i]!);
    const c = outline[i]!;
    const p1 = mid(outline[i]!, outline[(i + 1) % n]!);
    const len = Math.hypot(c[0] - p0[0], c[1] - p0[1]) + Math.hypot(p1[0] - c[0], p1[1] - c[1]);
    const k = Math.max(2, Math.ceil(len / 1.5));
    for (let s = 0; s < k; s++) {
      const t = s / k;
      const u = 1 - t;
      pts.push([
        u * u * p0[0] + 2 * u * t * c[0] + t * t * p1[0],
        u * u * p0[1] + 2 * u * t * c[1] + t * t * p1[1],
      ]);
    }
  }
  const m = pts.length;
  const arc = [0];
  for (let i = 1; i < m; i++) {
    arc.push(arc[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
  }
  const total = arc[m - 1]! + Math.hypot(pts[0]![0] - pts[m - 1]![0], pts[0]![1] - pts[m - 1]![1]);
  // Wavelengths in chart units and how far the coast may wander at each.
  const bands: [number, number][] = [
    [90, 7],
    [41, 4.2],
    [19, 2.2],
    [9, 1.1],
    [4.5, 0.55],
  ];
  const out: Point[] = [];
  for (let i = 0; i < m; i++) {
    const a = pts[(i + m - 1) % m]!;
    const b = pts[(i + 1) % m]!;
    let nx = b[1] - a[1];
    let ny = -(b[0] - a[0]);
    const len = Math.hypot(nx, ny) || 1;
    nx /= len;
    ny /= len;
    const angle = (arc[i]! / total) * Math.PI * 2;
    let offset = 0;
    for (const [k, [wave, amp]] of bands.entries()) {
      const radius = total / wave / (Math.PI * 2);
      const v = vnoise(
        Math.cos(angle) * radius + 50 * k,
        Math.sin(angle) * radius + 9 * k,
        seed + k,
      );
      offset += (v - 0.5) * 2 * amp * roughness;
    }
    out.push([pts[i]![0] + nx * offset, pts[i]![1] + ny * offset]);
  }
  return out;
}

/** Squared distance from every cell to the nearest cell where `feature` is set. */
function edtSquared(feature: Uint8Array, w: number, h: number): Float64Array {
  // Felzenszwalb and Huttenlocher.
  const INF = 1e12;
  const g = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = feature[i] ? 0 : INF;
  const n = Math.max(w, h);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const f = new Float64Array(n);
  const pass = (
    len: number,
    get: (i: number) => number,
    set: (i: number, value: number) => void,
  ) => {
    for (let i = 0; i < len; i++) f[i] = get(i);
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s: number;
      for (;;) {
        const p = v[k]!;
        s = (f[q]! + q * q - (f[p]! + p * p)) / (2 * q - 2 * p);
        if (s <= z[k]! && k > 0) k--;
        else break;
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1]! < q) k++;
      const d = q - v[k]!;
      set(q, d * d + f[v[k]!]!);
    }
  };
  for (let x = 0; x < w; x++) {
    pass(
      h,
      (y) => g[y * w + x]!,
      (y, val) => (g[y * w + x] = val),
    );
  }
  for (let y = 0; y < h; y++) {
    pass(
      w,
      (x) => g[y * w + x]!,
      (x, val) => (g[y * w + x] = val),
    );
  }
  return g;
}

interface Grid {
  w: number;
  h: number;
  /** Chart units per cell, across and down. */
  sx: number;
  sy: number;
}

/**
 * Distance to the coast for every cell: positive inland, negative at sea, in chart units. Near
 * the coast it is measured exactly against the outline; farther out it comes from a distance
 * transform of the land mask, blended in smoothly.
 */
function buildSdf(rings: Point[][], grid: Grid): { sdf: Float32Array; land: Uint8Array } {
  const { w, h, sx, sy } = grid;
  const BAND = 46;
  const exact = new Float32Array(w * h).fill(1e9);
  for (const ring of rings) {
    const n = ring.length;
    for (let k = 0; k < n; k++) {
      const a = ring[k]!;
      const b = ring[(k + 1) % n]!;
      const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - BAND) / sx - 0.5));
      const i1 = Math.min(w - 1, Math.ceil((Math.max(a[0], b[0]) + BAND) / sx - 0.5));
      const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - BAND) / sy - 0.5));
      const j1 = Math.min(h - 1, Math.ceil((Math.max(a[1], b[1]) + BAND) / sy - 0.5));
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy || 1;
      for (let j = j0; j <= j1; j++) {
        const y = (j + 0.5) * sy;
        for (let i = i0; i <= i1; i++) {
          const x = (i + 0.5) * sx;
          let t = ((x - a[0]) * dx + (y - a[1]) * dy) / l2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const ex = x - (a[0] + dx * t);
          const ey = y - (a[1] + dy * t);
          const d = Math.sqrt(ex * ex + ey * ey);
          const idx = j * w + i;
          if (d < exact[idx]!) exact[idx] = d;
        }
      }
    }
  }
  // Land by even-odd scanlines.
  const land = new Uint8Array(w * h);
  for (const ring of rings) {
    const n = ring.length;
    for (let j = 0; j < h; j++) {
      const y = (j + 0.5) * sy;
      const xs: number[] = [];
      for (let k = 0, p = n - 1; k < n; p = k++) {
        const [xa, ya] = ring[k]!;
        const [xb, yb] = ring[p]!;
        if (ya > y !== yb > y) xs.push(((xb - xa) * (y - ya)) / (yb - ya) + xa);
      }
      xs.sort((a, b) => a - b);
      for (let s = 0; s + 1 < xs.length; s += 2) {
        const i0 = Math.max(0, Math.ceil(xs[s]! / sx - 0.5));
        const i1 = Math.min(w - 1, Math.floor(xs[s + 1]! / sx - 0.5));
        for (let i = i0; i <= i1; i++) land[j * w + i] = 1;
      }
    }
  }
  const seaFeature = new Uint8Array(w * h);
  for (let i = 0; i < seaFeature.length; i++) seaFeature[i] = land[i] ? 0 : 1;
  const toSea = edtSquared(seaFeature, w, h);
  const toLand = edtSquared(land, w, h);
  const cell = (sx + sy) / 2;
  const sdf = new Float32Array(w * h);
  for (let i = 0; i < sdf.length; i++) {
    const far = land[i]
      ? Math.max(0.3, Math.sqrt(toSea[i]!) - 0.5) * cell
      : -Math.max(0.3, Math.sqrt(toLand[i]!) - 0.5) * cell;
    const e = exact[i]!;
    if (e < BAND) {
      const near = land[i] ? e : -e;
      const blend = smooth(BAND - 18, BAND - 2, e);
      sdf[i] = near * (1 - blend) + far * blend;
    } else sdf[i] = far;
  }
  return { sdf, land };
}

function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy || 1;
  let t = ((px - ax) * dx + (py - ay) * dy) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

// ---- The height field --------------------------------------------------------------------

interface Mass {
  x: number;
  y: number;
  h: number;
  r: number;
}

/** A mass stretched along an axis: its angle, and how much longer than wide it is. */
interface IslandMass extends Mass {
  a: number;
  asp: number;
}

/** A spur of foothills running from Kaldor's spine toward Vesh, in chart units: x, y, height, radius. */
const SPUR: [number, number, number, number][] = [
  [1318, 828, 0.62, 68],
  [1392, 872, 0.58, 62],
  [1462, 905, 0.5, 58],
  [1535, 925, 0.4, 50],
];
const SPUR_RIDGE: [number, number, number, number][] = [
  [1260, 780, 1318, 828],
  [1318, 828, 1392, 872],
  [1392, 872, 1462, 905],
];

/**
 * Elevation for the sample chart at the raster size for a chart of `width` x `height`. Sea (and
 * its shelf) sits below the default sea level, land above it, and the mountains near the top.
 */
export function generateSampleHeight(
  geometry: SampleGeometry,
  width: number,
  height: number,
): HeightRaster {
  const size = heightRasterSize(width, height);
  const grid: Grid = {
    w: size.width,
    h: size.height,
    sx: width / size.width,
    sy: height / size.height,
  };
  const { w, h, sx, sy } = grid;

  const rings = geometry.islands.map((island, k) => {
    const radius = Math.max(
      ...island.outline.map((p) => Math.hypot(p[0] - island.cx, p[1] - island.cy)),
    );
    return refineOutline(island.outline, 100 + k * 11, Math.min(1.2, 0.55 + radius / 700));
  });
  const { sdf } = buildSdf(rings, grid);

  // Mountain masses: the chart's peaks and the spur, broad and soft; the islands' own peaks are
  // each a short ridge with shoulders and a satellite knob or two, laid at its own angle, so that
  // a summit reads as a crest and not as a cone.
  const masses: Mass[] = [];
  for (const p of geometry.peaks) {
    masses.push({ x: p.x, y: p.y, h: 0.5 + 0.34 * ((p.s - 0.9) / 0.7), r: 52 + 30 * p.s });
  }
  const islandMasses: IslandMass[] = [];
  geometry.outlierPeaks.forEach((p, k) => {
    const a = (hash(k, 3, 17) - 0.5) * Math.PI * 1.6 + 0.4;
    const r = 30 + 22 * p.s;
    const h = 0.4 + 0.26 * ((p.s - 0.7) / 0.4);
    islandMasses.push({ x: p.x, y: p.y, h, r, a, asp: 1.55 + hash(k, 5, 17) * 0.8 });
    for (const sgn of [-1, 1]) {
      const along = sgn * r * (1.5 + hash(k, 7 + sgn, 17) * 0.9);
      const off = (hash(k, 11 + sgn, 17) - 0.5) * r * 0.9;
      islandMasses.push({
        x: p.x + Math.cos(a) * along - Math.sin(a) * off,
        y: p.y + Math.sin(a) * along + Math.cos(a) * off,
        h: h * (0.42 + hash(k, 13 + sgn, 17) * 0.22),
        r: r * (0.62 + hash(k, 19 + sgn, 17) * 0.2),
        a: a + (hash(k, 23 + sgn, 17) - 0.5) * 0.9,
        asp: 1.3,
      });
    }
  });
  for (const [x, y, mh, r] of SPUR) masses.push({ x, y, h: mh * 0.9, r: r * 1.15 });
  const spine = [...geometry.peaks].sort((a, b) => a.x - b.x);
  const spineSegs: [number, number, number, number][] = [];
  for (let i = 0; i + 1 < spine.length; i++) {
    const a = spine[i]!;
    const b = spine[i + 1]!;
    if (Math.hypot(b.x - a.x, b.y - a.y) < 150) spineSegs.push([a.x, a.y, b.x, b.y]);
  }
  spineSegs.push(...SPUR_RIDGE);

  const sea = seaLevelValue(DEFAULT_RELIEF.seaLevel);
  const landRange = HEIGHT_MAX - sea - 1;
  const data = new Uint16Array(w * h);

  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const idx = j * w + i;
      const d = sdf[idx]!;
      if (d <= 0) {
        // Open water, shelving gently away from the coast.
        data[idx] = sea - 1 - Math.round(smooth(0, 140, -d) * 3000);
        continue;
      }
      const x = (i + 0.5) * sx;
      const y = (j + 0.5) * sy;
      const wx = x + (fbm(x * 0.006 + 11, y * 0.006 + 3, 3, 3) - 0.5) * 90;
      const wy = y + (fbm(x * 0.006 - 5, y * 0.006 + 41, 3, 4) - 0.5) * 90;
      // The main range: a broad massif that thins to spurs and foothills.
      let sum = 0;
      for (const m of masses) {
        const d2 = ((wx - m.x) * (wx - m.x) + (wy - m.y) * (wy - m.y)) / (m.r * m.r);
        if (d2 < 9) sum += m.h * Math.exp(-d2);
      }
      for (const s of spineSegs) {
        const dd = distToSegment(wx, wy, s[0], s[1], s[2], s[3]);
        if (dd < 160) sum += 0.5 * Math.exp(-((dd / 62) * (dd / 62)));
      }
      const mountain = 1 - Math.exp(-1.1 * sum);
      const rock = mountain > 0.003 ? ridged(wx * 0.0085 + 7, wy * 0.0085 - 3, 4, 21) : 0;
      // The islands' own peaks: elongated masses, a stronger warp, gentler ridged noise.
      let sumI = 0;
      for (const m of islandMasses) {
        if (
          Math.abs(x - m.x) > m.r * m.asp * 3.4 + 40 ||
          Math.abs(y - m.y) > m.r * m.asp * 3.4 + 40
        ) {
          continue;
        }
        const iw = x + (fbm(x * 0.013 + 5, y * 0.013 + 9, 3, 61) - 0.5) * 70;
        const jw = y + (fbm(x * 0.013 - 8, y * 0.013 + 2, 3, 62) - 0.5) * 70;
        const ca = Math.cos(m.a);
        const sa = Math.sin(m.a);
        const ux = ((iw - m.x) * ca + (jw - m.y) * sa) / (m.r * m.asp);
        const uy = (-(iw - m.x) * sa + (jw - m.y) * ca) / m.r;
        const d2 = ux * ux + uy * uy;
        if (d2 < 9) sumI += m.h * Math.exp(-d2);
      }
      const islandMountain = 1 - Math.exp(-1.4 * sumI);
      const islandRock = sumI > 0.003 ? ridged(x * 0.011 + 3, y * 0.011 - 5, 3, 71) : 0;
      // Lowland uses a good share of the range: a long rise from the coast, rolling hills, and
      // low swells, so that even flat country has relief to shade.
      const rise = 0.2 * (1 - Math.exp(-d / 110)) * (0.75 + 0.5 * fbm(x * 0.004, y * 0.004, 3, 8));
      const roll = Math.max(0, fbm(x * 0.0058 + 20, y * 0.0058 - 7, 4, 5) - 0.34) * 0.5;
      const swell = (fbm(x * 0.017 + 9, y * 0.017 + 4, 4, 6) - 0.5) * 0.1;
      let elevation = rise + roll * smooth(15, 150, d) + swell * smooth(8, 60, d);
      elevation += mountain * (0.14 + 0.62 * Math.pow(rock, 1.15));
      elevation += islandMountain * (0.12 + 0.46 * islandRock);
      elevation *= smooth(0, 22, d) * 0.88 + 0.12 * smooth(0, 3, d);
      // The top is compressed, so summits are a few times the foothills and not ten.
      elevation = elevation < 0.55 ? elevation : 0.55 + 0.4 * Math.tanh((elevation - 0.55) / 0.4);
      elevation = Math.min(1, Math.max(0.002, elevation));
      data[idx] = sea + 1 + Math.round(elevation * landRange);
    }
  }
  return { width: w, height: h, data };
}
