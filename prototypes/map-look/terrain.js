/*
 * Builds the sample world's terrain from its geometry: a signed-distance coast, a height field
 * (mountain spine, hills, foothills), rivers that follow the water downhill, ground types
 * (forest, marsh, dry), water-lining contours and stamp positions. Everything is seeded, so the
 * same picture comes out every time.
 */
import { WIDTH, HEIGHT } from './world.js';

export const GW = 1200;
export const GH = 800;
export const CELL = 2;

// ---------------------------------------------------------------------------------- noise

function hash(ix, iy, seed) {
  let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ Math.imul(seed + 7, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function vnoise(x, y, seed = 0) {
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

export function fbm(x, y, octaves = 4, seed = 0) {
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

function ridged(x, y, octaves, seed) {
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

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ------------------------------------------------------------------------------- the coast

/** Samples the sample's smooth closed outline (quadratics through midpoints), then roughens it. */
function refineOutline(outline, seed, roughness) {
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const n = outline.length;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const p0 = mid(outline[(i + n - 1) % n], outline[i]);
    const c = outline[i];
    const p1 = mid(outline[i], outline[(i + 1) % n]);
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
  for (let i = 1; i < m; i++)
    arc.push(arc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = arc[m - 1] + Math.hypot(pts[0][0] - pts[m - 1][0], pts[0][1] - pts[m - 1][1]);
  // Wavelengths in world units and how far the coast may wander at each.
  const bands = [
    [90, 7],
    [41, 4.2],
    [19, 2.2],
    [9, 1.1],
    [4.5, 0.55],
  ];
  const out = [];
  for (let i = 0; i < m; i++) {
    const a = pts[(i + m - 1) % m];
    const b = pts[(i + 1) % m];
    let nx = b[1] - a[1];
    let ny = -(b[0] - a[0]);
    const len = Math.hypot(nx, ny) || 1;
    nx /= len;
    ny /= len;
    const angle = (arc[i] / total) * Math.PI * 2;
    let offset = 0;
    for (let k = 0; k < bands.length; k++) {
      const [wave, amp] = bands[k];
      const radius = total / wave / (Math.PI * 2);
      const v = vnoise(Math.cos(angle) * radius + 50 * k, Math.sin(angle) * radius + 9 * k, seed + k);
      offset += (v - 0.5) * 2 * amp * roughness;
    }
    out.push([pts[i][0] + nx * offset, pts[i][1] + ny * offset]);
  }
  return out;
}

// -------------------------------------------------------------------- distance transforms

function edtSquared(feature, w, h) {
  // Felzenszwalb and Huttenlocher; `feature` is 1 where the distance is zero.
  const INF = 1e12;
  const g = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = feature[i] ? 0 : INF;
  const n = Math.max(w, h);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const f = new Float64Array(n);
  const pass = (len, get, set) => {
    for (let i = 0; i < len; i++) f[i] = get(i);
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s;
      for (;;) {
        const p = v[k];
        s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
        if (s <= z[k] && k > 0) k--;
        else break;
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      const d = q - v[k];
      set(q, d * d + f[v[k]]);
    }
  };
  for (let x = 0; x < w; x++)
    pass(
      h,
      (y) => g[y * w + x],
      (y, val) => (g[y * w + x] = val),
    );
  for (let y = 0; y < h; y++)
    pass(
      w,
      (x) => g[y * w + x],
      (x, val) => (g[y * w + x] = val),
    );
  return g;
}

function buildSdf(rings) {
  const BAND = 46;
  const exact = new Float32Array(GW * GH).fill(1e9);
  for (const ring of rings) {
    const n = ring.length;
    for (let k = 0; k < n; k++) {
      const a = ring[k];
      const b = ring[(k + 1) % n];
      const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - BAND) / CELL - 0.5));
      const i1 = Math.min(GW - 1, Math.ceil((Math.max(a[0], b[0]) + BAND) / CELL - 0.5));
      const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - BAND) / CELL - 0.5));
      const j1 = Math.min(GH - 1, Math.ceil((Math.max(a[1], b[1]) + BAND) / CELL - 0.5));
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy || 1;
      for (let j = j0; j <= j1; j++) {
        const y = (j + 0.5) * CELL;
        for (let i = i0; i <= i1; i++) {
          const x = (i + 0.5) * CELL;
          let t = ((x - a[0]) * dx + (y - a[1]) * dy) / l2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const ex = x - (a[0] + dx * t);
          const ey = y - (a[1] + dy * t);
          const d = Math.sqrt(ex * ex + ey * ey);
          const idx = j * GW + i;
          if (d < exact[idx]) exact[idx] = d;
        }
      }
    }
  }
  // Land by even-odd scanlines.
  const land = new Uint8Array(GW * GH);
  for (const ring of rings) {
    const n = ring.length;
    for (let j = 0; j < GH; j++) {
      const y = (j + 0.5) * CELL;
      const xs = [];
      for (let k = 0, p = n - 1; k < n; p = k++) {
        const [xa, ya] = ring[k];
        const [xb, yb] = ring[p];
        if (ya > y !== yb > y) xs.push(((xb - xa) * (y - ya)) / (yb - ya) + xa);
      }
      xs.sort((a, b) => a - b);
      for (let s = 0; s + 1 < xs.length; s += 2) {
        const i0 = Math.max(0, Math.ceil(xs[s] / CELL - 0.5));
        const i1 = Math.min(GW - 1, Math.floor(xs[s + 1] / CELL - 0.5));
        for (let i = i0; i <= i1; i++) land[j * GW + i] = 1;
      }
    }
  }
  const seaFeature = new Uint8Array(GW * GH);
  for (let i = 0; i < seaFeature.length; i++) seaFeature[i] = land[i] ? 0 : 1;
  const toSea = edtSquared(seaFeature, GW, GH);
  const toLand = edtSquared(land, GW, GH);
  const sdf = new Float32Array(GW * GH);
  for (let i = 0; i < sdf.length; i++) {
    const far = land[i]
      ? Math.max(0.3, Math.sqrt(toSea[i]) - 0.5) * CELL
      : -Math.max(0.3, Math.sqrt(toLand[i]) - 0.5) * CELL;
    const e = exact[i];
    if (e < BAND) {
      const near = land[i] ? e : -e;
      const w = smooth(BAND - 18, BAND - 2, e);
      sdf[i] = near * (1 - w) + far * w;
    } else sdf[i] = far;
  }
  return { sdf, land };
}

// ---------------------------------------------------------------------- marching squares

/** Iso-contour of a grid field as chains of points, in world units. */
function contour(field, level) {
  const segs = [];
  const val = (i, j) => field[j * GW + i] - level;
  const edgePoint = (i, j, horizontal) => {
    // Crossing on the edge from (i,j) to (i+1,j) or (i,j+1).
    const a = val(i, j);
    const b = horizontal ? val(i + 1, j) : val(i, j + 1);
    const t = a / (a - b);
    return horizontal
      ? [(i + 0.5 + t) * CELL, (j + 0.5) * CELL]
      : [(i + 0.5) * CELL, (j + 0.5 + t) * CELL];
  };
  const edgeId = (i, j, horizontal) => (j * GW + i) * 2 + (horizontal ? 0 : 1);
  for (let j = 0; j < GH - 1; j++) {
    for (let i = 0; i < GW - 1; i++) {
      const v00 = val(i, j) > 0;
      const v10 = val(i + 1, j) > 0;
      const v01 = val(i, j + 1) > 0;
      const v11 = val(i + 1, j + 1) > 0;
      const code = (v00 ? 1 : 0) | (v10 ? 2 : 0) | (v11 ? 4 : 0) | (v01 ? 8 : 0);
      if (code === 0 || code === 15) continue;
      // Edges: top (i,j,h), right (i+1,j,v), bottom (i,j+1,h), left (i,j,v).
      const top = [edgeId(i, j, true), () => edgePoint(i, j, true)];
      const right = [edgeId(i + 1, j, false), () => edgePoint(i + 1, j, false)];
      const bottom = [edgeId(i, j + 1, true), () => edgePoint(i, j + 1, true)];
      const left = [edgeId(i, j, false), () => edgePoint(i, j, false)];
      const pairs = {
        1: [[left, top]],
        2: [[top, right]],
        3: [[left, right]],
        4: [[right, bottom]],
        5: [
          [left, top],
          [right, bottom],
        ],
        6: [[top, bottom]],
        7: [[left, bottom]],
        8: [[bottom, left]],
        9: [[top, bottom]],
        10: [
          [top, right],
          [bottom, left],
        ],
        11: [[right, bottom]],
        12: [[right, left]],
        13: [[top, right]],
        14: [[left, top]],
      }[code];
      for (const [a, b] of pairs) segs.push([a[0], b[0], a[1](), b[1]()]);
    }
  }
  // Chain the segments.
  const byEdge = new Map();
  segs.forEach((s, k) => {
    for (const id of [s[0], s[1]]) {
      if (!byEdge.has(id)) byEdge.set(id, []);
      byEdge.get(id).push(k);
    }
  });
  const used = new Uint8Array(segs.length);
  const chains = [];
  for (let k = 0; k < segs.length; k++) {
    if (used[k]) continue;
    used[k] = 1;
    const chain = [segs[k][2], segs[k][3]];
    let tailId = segs[k][1];
    let headId = segs[k][0];
    const extend = (atTail) => {
      for (;;) {
        const id = atTail ? tailId : headId;
        const next = (byEdge.get(id) || []).find((s) => !used[s]);
        if (next === undefined) return;
        used[next] = 1;
        const s = segs[next];
        const forward = s[0] === id;
        const point = forward ? s[3] : s[2];
        const nextId = forward ? s[1] : s[0];
        if (atTail) {
          chain.push(point);
          tailId = nextId;
        } else {
          chain.unshift(point);
          headId = nextId;
        }
      }
    };
    extend(true);
    extend(false);
    chains.push(chain);
  }
  return chains;
}

// ------------------------------------------------------------------------- terrain build

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy || 1;
  let t = ((px - ax) * dx + (py - ay) * dy) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function chaikin(points, closed, rounds = 1) {
  let pts = points;
  for (let r = 0; r < rounds; r++) {
    const out = [];
    const n = pts.length;
    if (!closed) out.push(pts[0]);
    const last = closed ? n : n - 1;
    for (let i = 0; i < last; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
      out.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    if (!closed) out.push(pts[n - 1]);
    pts = out;
  }
  return pts;
}

class MinHeap {
  constructor(keys) {
    this.keys = keys;
    this.items = [];
  }
  push(i) {
    const a = this.items;
    a.push(i);
    let c = a.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (this.keys[a[p]] <= this.keys[a[c]]) break;
      [a[p], a[c]] = [a[c], a[p]];
      c = p;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let p = 0;
      for (;;) {
        const l = p * 2 + 1;
        const r = l + 1;
        let m = p;
        if (l < a.length && this.keys[a[l]] < this.keys[a[m]]) m = l;
        if (r < a.length && this.keys[a[r]] < this.keys[a[m]]) m = r;
        if (m === p) break;
        [a[p], a[m]] = [a[m], a[p]];
        p = m;
      }
    }
    return top;
  }
  get size() {
    return this.items.length;
  }
}

/** Best-candidate sampling: later points are close together, early ones are far apart. */
function bestCandidate(count, valid, bounds, seedRandom, candidates = 8) {
  const cell = 14;
  const gw = Math.ceil(WIDTH / cell);
  const grid = new Map();
  const out = [];
  const nearest = (x, y, limit) => {
    let best = limit;
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    const r = Math.ceil(limit / cell);
    for (let j = cy - r; j <= cy + r; j++)
      for (let i = cx - r; i <= cx + r; i++) {
        const bucket = grid.get(j * gw + i);
        if (!bucket) continue;
        for (const q of bucket) {
          const d = Math.hypot(q[0] - x, q[1] - y);
          if (d < best) best = d;
        }
      }
    return best;
  };
  for (let n = 0; n < count; n++) {
    let bestPoint = null;
    let bestD = -1;
    for (let c = 0; c < candidates; c++) {
      let x = 0;
      let y = 0;
      let ok = false;
      for (let tries = 0; tries < 60 && !ok; tries++) {
        x = bounds[0] + seedRandom() * (bounds[2] - bounds[0]);
        y = bounds[1] + seedRandom() * (bounds[3] - bounds[1]);
        ok = valid(x, y);
      }
      if (!ok) continue;
      const d = out.length ? nearest(x, y, 80) : 80;
      if (d > bestD) {
        bestD = d;
        bestPoint = [x, y];
      }
    }
    if (!bestPoint) break;
    out.push([bestPoint[0], bestPoint[1], bestD]);
    const key = Math.floor(bestPoint[1] / cell) * gw + Math.floor(bestPoint[0] / cell);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(bestPoint);
  }
  return out;
}

function lcg(seed) {
  let a = seed >>> 0;
  return () => {
    a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

export function generateTerrain(world) {
  // The coast: the sample's outlines, finely sampled and roughened.
  const rings = world.islands.map((island, k) => {
    const radius = Math.max(...island.outline.map((p) => Math.hypot(p[0] - island.cx, p[1] - island.cy)));
    return refineOutline(island.outline, 100 + k * 11, Math.min(1.2, 0.55 + radius / 700));
  });
  const { sdf, land } = buildSdf(rings);

  // Mountain masses: the sample's peaks, a spur toward Vesh that I add, and the outliers.
  const masses = [];
  for (const p of world.peaks)
    masses.push({ x: p.x, y: p.y, h: 0.5 + 0.34 * ((p.s - 0.9) / 0.7), r: 44 + 28 * p.s });
  // The small islands' peaks are not cones: each is a short ridge with shoulders and a satellite
  // knob or two, laid at its own angle, so that the summit reads as a crest rather than a point.
  const islandMasses = [];
  world.outlierPeaks.forEach((p, k) => {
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
  const spur = [
    [1318, 828, 0.62, 68],
    [1392, 872, 0.58, 62],
    [1462, 905, 0.5, 58],
    [1535, 925, 0.4, 50],
  ];
  for (const [x, y, h, r] of spur) masses.push({ x, y, h, r });
  const spine = [...world.peaks].sort((a, b) => a.x - b.x);
  const spineSegs = [];
  for (let i = 0; i + 1 < spine.length; i++) {
    if (Math.hypot(spine[i + 1].x - spine[i].x, spine[i + 1].y - spine[i].y) < 150)
      spineSegs.push([spine[i].x, spine[i].y, spine[i + 1].x, spine[i + 1].y]);
  }
  spineSegs.push([1260, 780, 1318, 828], [1318, 828, 1392, 872], [1392, 872, 1462, 905]);

  const wood = (x, y) => {
    let s = 0;
    for (const [wx, wy] of world.woods) {
      const d2 = (x - wx) * (x - wx) + (y - wy) * (y - wy);
      if (d2 < 3600) s += Math.exp(-d2 / 700);
    }
    return Math.min(1, s * 0.55);
  };

  const H = new Float32Array(GW * GH);
  const raw = new Float32Array(GW * GH);
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      const idx = j * GW + i;
      const d = sdf[idx];
      if (d <= 0) continue;
      const x = (i + 0.5) * CELL;
      const y = (j + 0.5) * CELL;
      const wx = x + (fbm(x * 0.006 + 11, y * 0.006 + 3, 3, 3) - 0.5) * 90;
      const wy = y + (fbm(x * 0.006 - 5, y * 0.006 + 41, 3, 4) - 0.5) * 90;
      // Mountain mass.
      let sum = 0;
      for (const m of masses) {
        const d2 = ((wx - m.x) * (wx - m.x) + (wy - m.y) * (wy - m.y)) / (m.r * m.r);
        if (d2 < 9) sum += m.h * Math.exp(-d2);
      }
      for (const s of spineSegs) {
        const dd = distToSegment(wx, wy, s[0], s[1], s[2], s[3]);
        if (dd < 140) sum += 0.55 * Math.exp(-((dd / 52) * (dd / 52)));
      }
      const M = 1 - Math.exp(-1.25 * sum);
      const R = ridged(wx * 0.0125, wy * 0.0125, 6, 21);
      // The islands' own peaks: elongated masses, a stronger warp, gentler ridged noise.
      let sumI = 0;
      for (const m of islandMasses) {
        if (Math.abs(x - m.x) > m.r * m.asp * 3.4 + 40 || Math.abs(y - m.y) > m.r * m.asp * 3.4 + 40) continue;
        const iw = x + (fbm(x * 0.013 + 5, y * 0.013 + 9, 3, 61) - 0.5) * 70;
        const jw = y + (fbm(x * 0.013 - 8, y * 0.013 + 2, 3, 62) - 0.5) * 70;
        const ca = Math.cos(m.a);
        const sa = Math.sin(m.a);
        const ux = ((iw - m.x) * ca + (jw - m.y) * sa) / (m.r * m.asp);
        const uy = (-(iw - m.x) * sa + (jw - m.y) * ca) / m.r;
        const d2 = ux * ux + uy * uy;
        if (d2 < 9) sumI += m.h * Math.exp(-d2);
      }
      let Mi = 1 - Math.exp(-1.4 * sumI);
      const Rs = ridged(x * 0.011 + 3, y * 0.011 - 5, 4, 71);
      let Hi = Mi * (0.14 + 0.62 * Rs);
      Hi = Hi < 0.3 ? Hi : 0.3 + 0.2 * Math.tanh((Hi - 0.3) / 0.2);
      const rise = 0.17 * (1 - Math.exp(-d / 85)) * (0.75 + 0.5 * fbm(x * 0.004, y * 0.004, 3, 8));
      const roll = Math.max(0, fbm(x * 0.0058 + 20, y * 0.0058 - 7, 4, 5) - 0.36) * 0.34;
      const fine = (fbm(x * 0.03, y * 0.03, 3, 6) - 0.5) * 0.03 + (fbm(x * 0.012 + 3, y * 0.012 - 8, 3, 9) - 0.5) * 0.045;
      let h = rise + roll * smooth(15, 150, d) + fine * smooth(10, 60, d);
      h += M * (0.16 + 0.95 * Math.pow(R, 1.35)) + Hi;
      h *= smooth(0, 14, d) * 0.85 + 0.15 * smooth(0, 3, d);
      h = h < 0.72 ? h : 0.72 + 0.3 * Math.tanh((h - 0.72) / 0.3);
      raw[idx] = Math.min(1, Math.max(0.002, h));
    }
  }

  // Flow: fill hollows (priority flood from the coast) and let the water run downhill.
  const filled = new Float64Array(GW * GH);
  const down = new Int32Array(GW * GH).fill(-1);
  const closed = new Uint8Array(GW * GH);
  const heap = new MinHeap(filled);
  const order = [];
  const nb = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ];
  for (let j = 0; j < GH; j++)
    for (let i = 0; i < GW; i++) {
      const idx = j * GW + i;
      if (!land[idx] || sdf[idx] <= 0) continue;
      for (const [dx, dy] of nb) {
        const ii = i + dx;
        const jj = j + dy;
        if (ii < 0 || jj < 0 || ii >= GW || jj >= GH || !(sdf[jj * GW + ii] > 0)) {
          closed[idx] = 1;
          filled[idx] = raw[idx];
          down[idx] = ii < 0 || jj < 0 || ii >= GW || jj >= GH ? -1 : jj * GW + ii;
          heap.push(idx);
          break;
        }
      }
    }
  while (heap.size) {
    const idx = heap.pop();
    order.push(idx);
    const i = idx % GW;
    const j = (idx / GW) | 0;
    for (const [dx, dy] of nb) {
      const ii = i + dx;
      const jj = j + dy;
      if (ii < 0 || jj < 0 || ii >= GW || jj >= GH) continue;
      const k = jj * GW + ii;
      if (closed[k] || !(sdf[k] > 0)) continue;
      closed[k] = 1;
      filled[k] = Math.max(raw[k], filled[idx] + 1e-5);
      down[k] = idx;
      heap.push(k);
    }
  }
  const acc = new Float32Array(GW * GH);
  for (const idx of order) acc[idx] = 1;
  for (let n = order.length - 1; n >= 0; n--) {
    const idx = order[n];
    const to = down[idx];
    if (to >= 0 && sdf[to] > 0) acc[to] += acc[idx];
  }

  // Rivers: trace each stream from its head down to the sea.
  const SOURCE = 520;
  const MAJOR = 5200;
  const hasUp = new Uint8Array(GW * GH);
  for (const idx of order) {
    const to = down[idx];
    if (acc[idx] >= SOURCE && to >= 0 && sdf[to] > 0) hasUp[to] = 1;
  }
  const seen = new Uint8Array(GW * GH);
  const rivers = [];
  const heads = order.filter((idx) => acc[idx] >= SOURCE && !hasUp[idx]);
  heads.sort((a, b) => acc[b] - acc[a]);
  for (const head of heads) {
    const pts = [];
    const flows = [];
    let idx = head;
    let joined = false;
    for (let guard = 0; guard < 4000; guard++) {
      const i = idx % GW;
      const j = (idx / GW) | 0;
      pts.push([(i + 0.5) * CELL, (j + 0.5) * CELL]);
      flows.push(acc[idx]);
      if (seen[idx]) {
        joined = true;
        break;
      }
      seen[idx] = 1;
      const to = down[idx];
      if (to < 0) break;
      if (!(sdf[to] > 0)) {
        pts.push([((to % GW) + 0.5) * CELL, (((to / GW) | 0) + 0.5) * CELL]);
        flows.push(acc[idx]);
        break;
      }
      idx = to;
    }
    if (pts.length < 8) continue;
    // Smooth the staircase and let it wander a little.
    let sm = pts.map((p) => [p[0], p[1]]);
    for (let pass = 0; pass < 3; pass++)
      sm = sm.map((p, k) => {
        if (k === 0 || k === sm.length - 1) return p;
        const lo = Math.max(0, k - 3);
        const hi = Math.min(sm.length - 1, k + 3);
        let sx = 0;
        let sy = 0;
        for (let q = lo; q <= hi; q++) {
          sx += sm[q][0];
          sy += sm[q][1];
        }
        const c = hi - lo + 1;
        return [sx / c, sy / c];
      });
    const fl = flows.slice();
    let smooth2 = chaikin(sm, false, 1);
    const flows2 = [];
    for (let k = 0; k < smooth2.length; k++) flows2.push(fl[Math.min(fl.length - 1, Math.round((k / (smooth2.length - 1)) * (fl.length - 1)))]);
    // Cut at the coast.
    const sdfAt = (x, y) => {
      const i = Math.min(GW - 1, Math.max(0, Math.round(x / CELL - 0.5)));
      const j = Math.min(GH - 1, Math.max(0, Math.round(y / CELL - 0.5)));
      return sdf[j * GW + i];
    };
    let cut = smooth2.length;
    for (let k = 0; k < smooth2.length; k++)
      if (sdfAt(smooth2[k][0], smooth2[k][1]) <= 0.5) {
        cut = k + 1;
        break;
      }
    smooth2 = smooth2.slice(0, cut);
    if (smooth2.length < 6) continue;
    rivers.push({
      pts: smooth2,
      acc: flows2.slice(0, cut),
      major: Math.max(...flows2) >= MAJOR,
      joined,
    });
  }

  // Carve the valleys: the river lowers the ground along its path.
  for (const river of rivers) {
    for (let k = 0; k + 1 < river.pts.length; k++) {
      const a = river.pts[k];
      const b = river.pts[k + 1];
      const f = river.acc[k];
      const width = 4 + Math.min(12, Math.sqrt(f) * 0.08);
      const depth = Math.min(0.02, 0.004 + f * 0.0000018);
      const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - width * 2) / CELL - 0.5));
      const i1 = Math.min(GW - 1, Math.ceil((Math.max(a[0], b[0]) + width * 2) / CELL - 0.5));
      const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - width * 2) / CELL - 0.5));
      const j1 = Math.min(GH - 1, Math.ceil((Math.max(a[1], b[1]) + width * 2) / CELL - 0.5));
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const idx = j * GW + i;
          if (!(sdf[idx] > 0)) continue;
          const d = distToSegment((i + 0.5) * CELL, (j + 0.5) * CELL, a[0], a[1], b[0], b[1]);
          if (d < width * 2) {
            const w = Math.exp(-((d / width) * (d / width)));
            raw[idx] = Math.max(0.002, raw[idx] - depth * w * smooth(0, 10, sdf[idx]));
          }
        }
    }
  }
  for (let i = 0; i < H.length; i++) H[i] = sdf[i] > 0 ? raw[i] : 0;

  // Cavity: height against its own neighbourhood.
  const blurred = new Float32Array(GW * GH);
  {
    const tmp = new Float32Array(GW * GH);
    const R = 9;
    for (let j = 0; j < GH; j++) {
      let sum = 0;
      for (let i = -R; i <= R; i++) sum += H[j * GW + Math.min(GW - 1, Math.max(0, i))];
      for (let i = 0; i < GW; i++) {
        tmp[j * GW + i] = sum / (2 * R + 1);
        sum += H[j * GW + Math.min(GW - 1, i + R + 1)] - H[j * GW + Math.max(0, i - R)];
      }
    }
    for (let i = 0; i < GW; i++) {
      let sum = 0;
      for (let j = -R; j <= R; j++) sum += tmp[Math.min(GH - 1, Math.max(0, j)) * GW + i];
      for (let j = 0; j < GH; j++) {
        blurred[j * GW + i] = sum / (2 * R + 1);
        sum += tmp[Math.min(GH - 1, j + R + 1) * GW + i] - tmp[Math.max(0, j - R) * GW + i];
      }
    }
  }

  // Ground types.
  const forest = new Float32Array(GW * GH);
  const marsh = new Float32Array(GW * GH);
  const dry = new Float32Array(GW * GH);
  for (let j = 0; j < GH; j++)
    for (let i = 0; i < GW; i++) {
      const idx = j * GW + i;
      const d = sdf[idx];
      if (d <= 0) continue;
      const x = (i + 0.5) * CELL;
      const y = (j + 0.5) * CELL;
      const h = H[idx];
      const gx = (H[j * GW + Math.min(GW - 1, i + 1)] - H[j * GW + Math.max(0, i - 1)]) / (2 * CELL);
      const gy = (H[Math.min(GH - 1, j + 1) * GW + i] - H[Math.max(0, j - 1) * GW + i]) / (2 * CELL);
      const slope = Math.hypot(gx, gy) * 100;
      const w = wood(x, y);
      const patch = fbm(x * 0.0085 + 40, y * 0.0085 + 12, 4, 31);
      const f = smooth(0.46, 0.62, 0.5 * w + 0.62 * patch + 0.06 - slope * 0.05);
      forest[idx] = f * (1 - smooth(0.4, 0.55, h)) * smooth(0.012, 0.05, h);
      const wet = fbm(x * 0.011 + 70, y * 0.011 - 30, 4, 41);
      marsh[idx] = smooth(0.5, 0.6, wet) * (1 - smooth(0.045, 0.085, h)) * smooth(0, 6, d);
      const zone =
        Math.exp(-(((x - 1520) / 240) ** 2 + ((y - 1190) / 170) ** 2)) +
        0.9 * Math.exp(-(((x - 2060) / 70) ** 2 + ((y - 1010) / 90) ** 2));
      const dryNoise = fbm(x * 0.006 + 90, y * 0.006 + 5, 4, 51);
      dry[idx] = smooth(0.48, 0.7, zone * 0.8 + dryNoise * 0.55 - 0.18) * (1 - smooth(0.4, 0.6, h));
      forest[idx] *= 1 - dry[idx];
      marsh[idx] *= 1 - dry[idx];
    }

  // Pack the two textures.
  const texA = new Float32Array(GW * GH * 4);
  const texB = new Float32Array(GW * GH * 4);
  for (let j = 0; j < GH; j++)
    for (let i = 0; i < GW; i++) {
      const idx = j * GW + i;
      const il = Math.max(0, i - 1);
      const ir = Math.min(GW - 1, i + 1);
      const ju = Math.max(0, j - 1);
      const jd = Math.min(GH - 1, j + 1);
      texA[idx * 4] = H[idx];
      texA[idx * 4 + 1] = (H[j * GW + ir] - H[j * GW + il]) / ((ir - il) * CELL);
      texA[idx * 4 + 2] = (H[jd * GW + i] - H[ju * GW + i]) / ((jd - ju) * CELL);
      texA[idx * 4 + 3] = H[idx] - blurred[idx];
      texB[idx * 4] = sdf[idx];
      texB[idx * 4 + 1] = forest[idx];
      texB[idx * 4 + 2] = marsh[idx];
      texB[idx * 4 + 3] = dry[idx];
    }

  // Water-lining: contours of the distance to the coast, a little way out to sea.
  const liningLevels = [4.5, 10.5, 17.5, 26, 36, 48];
  const lining = liningLevels.map((level) =>
    contour(sdf, -level)
      .filter((c) => c.length > 8)
      .map((c) => chaikin(c, false, 1)),
  );

  // Stamp positions, ranked so that the first few are widely spaced.
  const rnd = lcg(424242);
  const sample = (x, y, m) => {
    const i = Math.min(GW - 1, Math.max(0, Math.floor(x / CELL)));
    const j = Math.min(GH - 1, Math.max(0, Math.floor(y / CELL)));
    return m[j * GW + i];
  };
  const trees = bestCandidate(
    3200,
    (x, y) => sample(x, y, forest) > 0.5 && sample(x, y, sdf) > 5,
    [0, 0, WIDTH, HEIGHT],
    rnd,
  );
  const mountains = bestCandidate(
    900,
    (x, y) => sample(x, y, H) > 0.38 && sample(x, y, sdf) > 8,
    [0, 0, WIDTH, HEIGHT],
    rnd,
  ).map(([x, y, d]) => [x, y, d, sample(x, y, H)]);
  const hills = bestCandidate(
    1400,
    (x, y) => {
      const h = sample(x, y, H);
      return h > 0.17 && h < 0.4 && sample(x, y, forest) < 0.4 && sample(x, y, sdf) > 14;
    },
    [0, 0, WIDTH, HEIGHT],
    rnd,
  ).map(([x, y, d]) => [x, y, d, sample(x, y, H)]);
  const reeds = bestCandidate(
    700,
    (x, y) => sample(x, y, marsh) > 0.5 && sample(x, y, sdf) > 3,
    [0, 0, WIDTH, HEIGHT],
    rnd,
  );

  const heightAt = (x, y) => {
    const fx = Math.min(GW - 1.001, Math.max(0, x / CELL - 0.5));
    const fy = Math.min(GH - 1.001, Math.max(0, y / CELL - 0.5));
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const tx = fx - i;
    const ty = fy - j;
    const a = H[j * GW + i];
    const b = H[j * GW + i + 1];
    const c = H[(j + 1) * GW + i];
    const d = H[(j + 1) * GW + i + 1];
    return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
  };
  const sdfAt = (x, y) => sample(x, y, sdf);
  const forestAt = (x, y) => sample(x, y, forest);

  return {
    rings,
    H,
    sdf,
    texA,
    texB,
    rivers,
    lining,
    trees,
    mountains,
    hills,
    reeds,
    heightAt,
    sdfAt,
    forestAt,
    chaikin,
  };
}
