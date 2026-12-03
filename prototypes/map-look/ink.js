/*
 * The ink layer: coast, water-lining, rivers, road, stamps (mountains, hills, trees, reeds, towns),
 * the border, compass rose, cartouche and lettering. Drawn on a 2D canvas the size of the picture
 * and laid over the painting by the shader. Stamps are ink outlines with a watercolour fill, with
 * a little hand wobble so that no two are the same.
 */
import { washColour } from './palettes.js';

const FONT = "'EB Garamond', 'Iowan Old Style', Georgia, serif";

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function rng(seed) {
  let a = (seed * 2654435761) >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rgba = (c, a = 1) =>
  `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;
const mixc = (a, b, t) => a.map((v, i) => v * (1 - t) + b[i] * t);

/** What the screen shows is controlled by the zoom: how strongly each kind of mark is drawn. */
export function zoomBalance(z) {
  return {
    stamps: 1 - smoothstep(0.85, 2.3, z),
    trees: 1 - smoothstep(1.5, 3.2, z),
    detail: smoothstep(0.7, 3.2, z),
    relief: 0.5 + 0.5 * smoothstep(0.6, 2.6, z),
  };
}

// --------------------------------------------------------------------------------- helpers

function wobbly(points, steps, amp, r) {
  const out = [points[0]];
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const w = s === steps ? 0 : (r() - 0.5) * 2 * amp;
      out.push([ax + dx * t - (dy / len) * w, ay + dy * t + (dx / len) * w]);
    }
  }
  return out;
}

function pathPoly(ctx, pts, close = false) {
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  if (close) ctx.closePath();
}

function catmull(points, per = 12) {
  const out = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    for (let s = 0; s < per; s++) {
      const t = s / per;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

// ---------------------------------------------------------------------------------- stamps

function mountainStamp(ctx, x, y, w, seed, k) {
  const r = rng(seed);
  const hgt = w * (0.86 + r() * 0.28);
  const baseY = y + w * 0.2;
  const peak = [x + (r() - 0.5) * w * 0.14, baseY - hgt];
  const left = [x - w * 0.5 * (0.92 + r() * 0.16), baseY + (r() - 0.5) * w * 0.05];
  const right = [x + w * 0.5 * (0.92 + r() * 0.16), baseY + (r() - 0.5) * w * 0.05];
  const foot = [peak[0] + w * (0.04 + r() * 0.08), baseY + w * 0.04];
  const amp = w * 0.022;
  const lEdge = wobbly([left, [(left[0] + peak[0]) / 2 + w * 0.02, (left[1] + peak[1]) / 2 + w * 0.03], peak], 3, amp, r);
  const rEdge = wobbly([peak, [(right[0] + peak[0]) / 2 - w * 0.01, (right[1] + peak[1]) / 2 + w * 0.05], right], 3, amp, r);
  const ridge = wobbly([peak, [(peak[0] + foot[0]) / 2 + w * 0.03, (peak[1] + foot[1]) / 2], foot], 3, amp * 0.8, r);
  const basePts = [right, [(right[0] + foot[0]) / 2, right[1] + w * 0.03], foot, [(left[0] + foot[0]) / 2, left[1] + w * 0.03], left];

  const lit = k.fills.lit;
  const dark = k.fills.dark;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // Watercolour: lit face warm, shadowed face cool; the two never quite meet the line.
  ctx.fillStyle = rgba(lit, k.washA);
  ctx.beginPath();
  pathPoly(ctx, [...lEdge, ...ridge.slice().reverse(), ...basePts.slice(3)]);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = rgba(dark, k.washA);
  ctx.beginPath();
  pathPoly(ctx, [...rEdge, ...basePts.slice(0, 3), ...ridge.slice().reverse().slice(1)]);
  ctx.closePath();
  ctx.fill();
  // Snow on the top: left bare, with a cool shadow on its right half.
  if (k.snow) {
    const cutL = lEdge[Math.round((lEdge.length - 1) * 0.72)];
    const cutR = rEdge[Math.round((rEdge.length - 1) * 0.3)];
    const mid = ridge[Math.round((ridge.length - 1) * 0.34)];
    const cap = [cutL, [cutL[0] + w * 0.1, cutL[1] + w * 0.07], [mid[0] - w * 0.06, mid[1] - w * 0.04], [mid[0] + w * 0.04, mid[1] + w * 0.07], [cutR[0] - w * 0.05, cutR[1] + w * 0.05], cutR, peak];
    ctx.fillStyle = rgba(k.paper, 0.9 * k.washA + 0.1);
    ctx.beginPath();
    pathPoly(ctx, cap, true);
    ctx.fill();
    ctx.fillStyle = rgba(k.fills.snowShade, k.washA * 0.8);
    ctx.beginPath();
    pathPoly(ctx, [peak, mid, [mid[0] + w * 0.04, mid[1] + w * 0.07], [cutR[0] - w * 0.05, cutR[1] + w * 0.05], cutR], true);
    ctx.fill();
  }
  // Ink.
  ctx.strokeStyle = rgba(k.ink, k.aMul);
  ctx.lineWidth = Math.max(0.9, w * 0.05) * k.wMul;
  ctx.beginPath();
  pathPoly(ctx, lEdge);
  ctx.moveTo(rEdge[0][0], rEdge[0][1]);
  for (let i = 1; i < rEdge.length; i++) ctx.lineTo(rEdge[i][0], rEdge[i][1]);
  ctx.stroke();
  ctx.lineWidth = Math.max(0.7, w * 0.034) * k.wMul;
  ctx.beginPath();
  pathPoly(ctx, ridge);
  ctx.stroke();
  // Hachures down the shadowed face, in the engraver's manner.
  const n = Math.max(3, Math.round(w / 3.6));
  ctx.lineWidth = Math.max(0.6, w * 0.022) * k.wMul;
  ctx.strokeStyle = rgba(k.ink, k.aMul * 0.85);
  ctx.beginPath();
  for (let i = 1; i <= n; i++) {
    const t = i / (n + 1);
    const a = ridge[Math.round(t * (ridge.length - 1))];
    const e = rEdge[Math.min(rEdge.length - 1, Math.round((0.2 + t * 0.78) * (rEdge.length - 1)))];
    const f = 0.5 + r() * 0.42;
    ctx.moveTo(a[0] + (e[0] - a[0]) * 0.1, a[1] + (e[1] - a[1]) * 0.1 + w * 0.02);
    ctx.lineTo(a[0] + (e[0] - a[0]) * f, a[1] + (e[1] - a[1]) * f + w * 0.05);
  }
  ctx.stroke();
  // A few short strokes on the lit face, close to the ridge, for the turn of the slope.
  ctx.strokeStyle = rgba(k.ink, k.aMul * 0.5);
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    const t = 0.35 + i * 0.2 + r() * 0.08;
    const a = ridge[Math.round(t * (ridge.length - 1))];
    ctx.moveTo(a[0] - w * 0.02, a[1]);
    ctx.lineTo(a[0] - w * (0.1 + r() * 0.1), a[1] + w * 0.06);
  }
  ctx.stroke();
}

function hillStamp(ctx, x, y, w, seed, k) {
  const r = rng(seed);
  const h = w * (0.32 + r() * 0.12);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(x - w * 0.5, y + h * 0.4);
    ctx.bezierCurveTo(x - w * 0.34, y - h * 1.15, x - w * 0.04, y - h * 1.05, x + w * 0.02, y - h * 0.5);
    ctx.bezierCurveTo(x + w * 0.1, y - h * 1.2, x + w * 0.38, y - h * 0.9, x + w * 0.5, y + h * 0.4);
  };
  path();
  ctx.lineTo(x + w * 0.5, y + h * 0.45);
  ctx.lineTo(x - w * 0.5, y + h * 0.45);
  ctx.closePath();
  ctx.fillStyle = rgba(k.fills.hill, k.washA * 0.85);
  ctx.fill();
  path();
  ctx.strokeStyle = rgba(k.ink, k.aMul * 0.9);
  ctx.lineWidth = Math.max(0.8, w * 0.05) * k.wMul;
  ctx.stroke();
  ctx.lineWidth = Math.max(0.6, w * 0.03) * k.wMul;
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    const t = i / 2;
    ctx.moveTo(x + w * (0.1 + t * 0.2), y - h * (0.3 - t * 0.2));
    ctx.lineTo(x + w * (0.16 + t * 0.2), y + h * 0.3);
  }
  ctx.stroke();
}

function treeStamp(ctx, x, y, s, seed, k) {
  const r = rng(seed);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.7, s * 0.085) * k.wMul;
  ctx.strokeStyle = rgba(k.ink, k.aMul * 0.9);
  if (k.treeStyle === 'fir') {
    const tiers = 3;
    ctx.fillStyle = rgba(k.fills.tree, k.washA);
    ctx.beginPath();
    for (let i = 0; i < tiers; i++) {
      const top = y - s * (1.15 - i * 0.34);
      const bw = s * (0.34 + i * 0.16);
      const by = top + s * 0.5;
      ctx.moveTo(x, top);
      ctx.lineTo(x + bw, by);
      ctx.lineTo(x - bw, by);
      ctx.closePath();
    }
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x, y + s * 0.3);
    ctx.lineTo(x, y + s * 0.55);
    ctx.stroke();
    return;
  }
  if (k.treeStyle === 'palm') {
    ctx.beginPath();
    ctx.moveTo(x, y + s * 0.5);
    ctx.quadraticCurveTo(x + s * 0.12, y - s * 0.1, x + s * 0.05, y - s * 0.7);
    ctx.stroke();
    ctx.fillStyle = rgba(k.fills.tree, k.washA);
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (i - 2) * 0.62 + (r() - 0.5) * 0.2;
      const cx = x + s * 0.05;
      const cy = y - s * 0.7;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo(cx + Math.cos(a) * s * 0.5, cy + Math.sin(a) * s * 0.5 - s * 0.1, cx + Math.cos(a) * s * 0.7, cy + Math.sin(a) * s * 0.7 + s * 0.2);
      ctx.quadraticCurveTo(cx + Math.cos(a) * s * 0.4, cy + Math.sin(a) * s * 0.4 + s * 0.05, cx, cy);
      ctx.fill();
      ctx.stroke();
    }
    return;
  }
  // A round crown, drawn as a scalloped cloud, and a short trunk.
  const crown = [];
  const lobes = 6;
  const cy = y - s * 0.35;
  for (let i = 0; i < lobes; i++) {
    const a0 = (i / lobes) * Math.PI * 2;
    const a1 = ((i + 1) / lobes) * Math.PI * 2;
    const rr = s * (0.52 + (r() - 0.5) * 0.1);
    crown.push([x + Math.cos(a0) * rr, cy + Math.sin(a0) * rr * 0.9, x + Math.cos((a0 + a1) / 2) * rr * 1.28, cy + Math.sin((a0 + a1) / 2) * rr * 1.2, x + Math.cos(a1) * rr, cy + Math.sin(a1) * rr * 0.9]);
  }
  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(crown[0][0], crown[0][1]);
    for (const c of crown) ctx.quadraticCurveTo(c[2], c[3], c[4], c[5]);
    ctx.closePath();
  };
  trace();
  ctx.fillStyle = rgba(k.fills.tree, k.washA);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x, cy + s * 0.55);
  ctx.lineTo(x, y + s * 0.52);
  ctx.stroke();
  // Shade on the lower right of the crown.
  ctx.lineWidth = Math.max(0.5, s * 0.06) * k.wMul;
  ctx.beginPath();
  ctx.arc(x + s * 0.06, cy + s * 0.04, s * 0.38, 0.2, 1.5);
  ctx.stroke();
}

function reedStamp(ctx, x, y, s, k) {
  ctx.strokeStyle = rgba(k.waterInk, k.aMul * 0.7);
  ctx.lineWidth = Math.max(0.6, s * 0.08) * k.wMul;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - s * 0.7, y + s * 0.2);
  ctx.lineTo(x + s * 0.7, y + s * 0.2);
  ctx.moveTo(x - s * 0.3, y + s * 0.2);
  ctx.lineTo(x - s * 0.4, y - s * 0.35);
  ctx.moveTo(x, y + s * 0.2);
  ctx.lineTo(x, y - s * 0.5);
  ctx.moveTo(x + s * 0.3, y + s * 0.2);
  ctx.lineTo(x + s * 0.42, y - s * 0.3);
  ctx.stroke();
}

function house(ctx, x, y, w, h, roofH, k, roofColour) {
  ctx.fillStyle = rgba(k.paper, 0.92);
  ctx.fillRect(x - w / 2, y - h, w, h);
  ctx.beginPath();
  ctx.moveTo(x - w / 2 - w * 0.08, y - h);
  ctx.lineTo(x, y - h - roofH);
  ctx.lineTo(x + w / 2 + w * 0.08, y - h);
  ctx.closePath();
  ctx.fillStyle = rgba(roofColour, 0.92);
  ctx.fill();
  ctx.strokeStyle = rgba(k.ink, k.aMul);
  ctx.stroke();
  ctx.strokeRect(x - w / 2, y - h, w, h);
  // A little door and a window.
  ctx.fillStyle = rgba(k.ink, k.aMul * 0.8);
  ctx.fillRect(x - w * 0.12, y - h * 0.5, w * 0.22, h * 0.5);
}

function tower(ctx, x, y, w, h, k, roofColour) {
  ctx.fillStyle = rgba(k.paper, 0.92);
  ctx.fillRect(x - w / 2, y - h, w, h);
  ctx.beginPath();
  ctx.moveTo(x - w * 0.62, y - h);
  ctx.lineTo(x, y - h - w * 1.5);
  ctx.lineTo(x + w * 0.62, y - h);
  ctx.closePath();
  ctx.fillStyle = rgba(roofColour, 0.95);
  ctx.fill();
  ctx.strokeStyle = rgba(k.ink, k.aMul);
  ctx.stroke();
  ctx.strokeRect(x - w / 2, y - h, w, h);
}

function townStamp(ctx, kind, x, y, s, k) {
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.9, s * 0.06) * k.wMul;
  const roof = k.roof;
  // Ground shadow, then the buildings from back to front.
  ctx.fillStyle = rgba(k.fills.shadow, 0.35);
  ctx.beginPath();
  ctx.ellipse(x + s * 0.05, y + s * 0.03, s * (kind === 'city' ? 0.8 : 0.55), s * 0.14, 0, 0, Math.PI * 2);
  ctx.fill();
  if (kind === 'city') {
    // A walled harbour town: wall, two towers, houses, a keep with a flag.
    ctx.strokeStyle = rgba(k.ink, k.aMul);
    ctx.fillStyle = rgba(k.paper, 0.85);
    ctx.beginPath();
    ctx.moveTo(x - s * 0.78, y);
    ctx.lineTo(x - s * 0.78, y - s * 0.28);
    ctx.lineTo(x + s * 0.78, y - s * 0.28);
    ctx.lineTo(x + s * 0.78, y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    for (let i = -3; i <= 3; i++) ctx.strokeRect(x + i * s * 0.22 - s * 0.05, y - s * 0.28 - s * 0.07, s * 0.1, s * 0.07);
    house(ctx, x - s * 0.5, y - s * 0.28, s * 0.3, s * 0.26, s * 0.2, k, roof);
    house(ctx, x + s * 0.5, y - s * 0.28, s * 0.3, s * 0.3, s * 0.22, k, roof);
    house(ctx, x - s * 0.18, y - s * 0.28, s * 0.28, s * 0.3, s * 0.2, k, roof);
    tower(ctx, x - s * 0.78, y, s * 0.22, s * 0.52, k, roof);
    tower(ctx, x + s * 0.78, y, s * 0.22, s * 0.52, k, roof);
    house(ctx, x + s * 0.14, y - s * 0.28, s * 0.3, s * 0.5, s * 0.25, k, roof);
    // Flag on the keep.
    ctx.beginPath();
    ctx.moveTo(x + s * 0.14, y - s * 1.03);
    ctx.lineTo(x + s * 0.14, y - s * 1.3);
    ctx.stroke();
    ctx.fillStyle = rgba(k.rubric, 0.95);
    ctx.beginPath();
    ctx.moveTo(x + s * 0.14, y - s * 1.3);
    ctx.lineTo(x + s * 0.42, y - s * 1.22);
    ctx.lineTo(x + s * 0.14, y - s * 1.14);
    ctx.fill();
    ctx.stroke();
  } else if (kind === 'town') {
    house(ctx, x - s * 0.4, y, s * 0.34, s * 0.3, s * 0.22, k, roof);
    house(ctx, x + s * 0.38, y, s * 0.34, s * 0.34, s * 0.24, k, roof);
    tower(ctx, x, y - s * 0.02, s * 0.24, s * 0.6, k, roof);
    house(ctx, x - s * 0.05, y + s * 0.12, s * 0.3, s * 0.24, s * 0.18, k, roof);
  } else if (kind === 'hall') {
    house(ctx, x, y, s * 0.9, s * 0.46, s * 0.34, k, roof);
    ctx.strokeStyle = rgba(k.ink, k.aMul);
    ctx.beginPath();
    ctx.moveTo(x, y - s * 0.8);
    ctx.lineTo(x, y - s * 1.1);
    ctx.stroke();
    ctx.fillStyle = rgba(k.waterInk, 0.9);
    ctx.beginPath();
    ctx.moveTo(x, y - s * 1.1);
    ctx.lineTo(x + s * 0.3, y - s * 1.02);
    ctx.lineTo(x, y - s * 0.94);
    ctx.fill();
  } else if (kind === 'inn') {
    house(ctx, x, y, s * 0.7, s * 0.4, s * 0.3, k, roof);
    ctx.fillStyle = rgba(k.rubric, 0.9);
    ctx.fillRect(x + s * 0.3, y - s * 0.6, s * 0.16, s * 0.22);
  } else if (kind === 'lighthouse') {
    ctx.fillStyle = rgba(k.paper, 0.95);
    ctx.beginPath();
    ctx.moveTo(x - s * 0.26, y);
    ctx.lineTo(x - s * 0.15, y - s * 1.1);
    ctx.lineTo(x + s * 0.15, y - s * 1.1);
    ctx.lineTo(x + s * 0.26, y);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = rgba(k.ink, k.aMul);
    ctx.stroke();
    ctx.fillStyle = rgba(roof, 0.9);
    ctx.fillRect(x - s * 0.2, y - s * 0.62, s * 0.4, s * 0.2);
    ctx.fillStyle = rgba(k.warm, 0.95);
    ctx.fillRect(x - s * 0.15, y - s * 1.3, s * 0.3, s * 0.2);
    ctx.strokeRect(x - s * 0.15, y - s * 1.3, s * 0.3, s * 0.2);
    ctx.beginPath();
    ctx.moveTo(x - s * 0.2, y - s * 1.3);
    ctx.lineTo(x, y - s * 1.55);
    ctx.lineTo(x + s * 0.2, y - s * 1.3);
    ctx.stroke();
    ctx.strokeStyle = rgba(k.ink, k.aMul * 0.6);
    ctx.lineWidth *= 0.8;
    ctx.beginPath();
    for (const a of [-0.4, -0.15, 0.15, 0.4]) {
      ctx.moveTo(x + Math.sin(a) * s * 0.3, y - s * 1.2 - Math.cos(a) * s * 0.05);
      ctx.lineTo(x + Math.sin(a * 1.7) * s * 0.95, y - s * 1.2 - Math.cos(a * 1.4) * s * 0.4 + s * 0.2);
    }
    ctx.stroke();
  } else if (kind === 'wreck') {
    ctx.strokeStyle = rgba(k.ink, k.aMul);
    ctx.fillStyle = rgba(k.fills.hill, 0.8);
    ctx.beginPath();
    ctx.moveTo(x - s * 0.7, y - s * 0.15);
    ctx.quadraticCurveTo(x - s * 0.1, y + s * 0.4, x + s * 0.7, y - s * 0.2);
    ctx.lineTo(x + s * 0.5, y - s * 0.3);
    ctx.lineTo(x - s * 0.5, y - s * 0.28);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - s * 0.05, y - s * 0.28);
    ctx.lineTo(x - s * 0.25, y - s * 1.0);
    ctx.moveTo(x - s * 0.17, y - s * 0.8);
    ctx.lineTo(x + s * 0.3, y - s * 0.62);
    ctx.stroke();
    ctx.strokeStyle = rgba(k.waterInk, k.aMul * 0.8);
    ctx.beginPath();
    ctx.moveTo(x - s * 0.9, y + s * 0.05);
    ctx.quadraticCurveTo(x - s * 0.7, y - s * 0.1, x - s * 0.5, y + s * 0.05);
    ctx.moveTo(x + s * 0.5, y);
    ctx.quadraticCurveTo(x + s * 0.7, y - s * 0.15, x + s * 0.9, y);
    ctx.stroke();
  }
}

// ---------------------------------------------------------------------------------- lettering

function setFont(ctx, style, size, weight = 500) {
  ctx.font = `${style} ${weight} ${size.toFixed(1)}px ${FONT}`;
}

function measure(ctx, text, spacing) {
  return ctx.measureText(text).width + spacing * Math.max(0, text.length - 1);
}

/** Lays text out glyph by glyph along a polyline. Returns the points it covered. */
function textAlong(ctx, text, pts, spacing, draw) {
  const total = measure(ctx, text, spacing);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const len = cum[cum.length - 1];
  if (total > len * 1.0) return null;
  let dist = (len - total) / 2;
  const used = [];
  const at = (d) => {
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const t = (d - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
    return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t, Math.atan2(pts[i][1] - pts[i - 1][1], pts[i][0] - pts[i - 1][0])];
  };
  for (const ch of text) {
    const w = ctx.measureText(ch).width;
    const [x, y, a] = at(dist + w / 2);
    used.push([x, y]);
    if (draw) draw(ch, x, y, a, w);
    dist += w + spacing;
  }
  return used;
}

function boundsOf(points, pad) {
  let x0 = 1e9;
  let y0 = 1e9;
  let x1 = -1e9;
  let y1 = -1e9;
  for (const [x, y] of points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

const overlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

// ------------------------------------------------------------------------------------ labels

export function labelItems(world) {
  const { places } = world;
  const P = places;
  return [
    // kind: town | region | range | water | island | minor | cape | road
    { text: 'Vesh', at: P.vesh, kind: 'town', prio: 100, minZ: 0, dy: 1 },
    { text: 'Saltmere', at: P.saltmere, kind: 'town', prio: 96, minZ: 0, dy: 1 },
    { text: 'Tide Guild', at: P.guildHall, kind: 'minor', prio: 60, minZ: 1.5, dx: -1 },
    { text: 'The Gilded Eel', at: P.eel, kind: 'minor', prio: 55, minZ: 1.9, dx: -1, dy: 1 },
    { text: 'Lamp Rock', at: P.lampRock, kind: 'islet', prio: 80, minZ: 0, dx: -1 },
    { text: 'The Heron, sunk', at: P.wreck, kind: 'water', small: true, prio: 50, minZ: 0.9, dx: 1 },
    { text: 'North Cape', at: P.northCape, kind: 'cape', prio: 70, minZ: 0.7 },
    { text: 'KALDOR', curve: [[560, 925], [1040, 868], [1520, 930]], kind: 'region', prio: 90, minZ: 0, size: 40, spacing: 0.34 },
    { text: 'THE BACKBONE', curve: [[690, 585], [960, 568], [1290, 770]], kind: 'range', prio: 85, minZ: 0, size: 17, spacing: 0.3 },
    { text: 'Sea of Lamps', curve: [[1960, 770], [2080, 740], [2200, 790]], kind: 'water', prio: 75, minZ: 0, size: 24, spacing: 0.1 },
    { text: 'The Grey Deep', curve: [[1020, 1450], [1400, 1420], [1780, 1470]], kind: 'water', prio: 74, minZ: 0, size: 30, spacing: 0.22 },
    { text: 'Tern Sound', curve: [[420, 680], [470, 770], [480, 880]], kind: 'water', prio: 60, minZ: 0, size: 20, spacing: 0.12 },
    { text: 'Gull Strait', curve: [[1660, 300], [1730, 255], [1790, 250]], kind: 'water', prio: 40, minZ: 0.6, size: 17, spacing: 0.1 },
    { text: 'Hollow Isle', at: [1930, 420], kind: 'island', prio: 55, minZ: 0.5, center: true },
    { text: 'Orm', at: [2060, 1000], kind: 'island', prio: 50, minZ: 0.5, center: true },
    { text: 'Scarth', at: [1790, 1300], kind: 'island', prio: 50, minZ: 0.5, center: true },
    { text: 'Marrow', at: [335, 330], kind: 'island', prio: 50, minZ: 0.5, center: true },
    { text: 'Greywater', at: [290, 1220], kind: 'island', prio: 50, minZ: 0.5, center: true },
    { text: 'The Salt Road', curve: 'road', kind: 'road', prio: 45, minZ: 1.25, size: 14, spacing: 0.08 },
  ];
}

/** The drawing kit for one palette, ink and colour level: line weights, wash strength and fills. */
function buildKit(pal, ink, colour, z, s) {
  const night = pal.night;
  const inkc = pal.ink;
  const paperc = pal.paper;
  const wMul = (0.55 + 1.2 * ink) * s;
  const aMul = Math.min(1, 0.3 + 0.95 * ink);
  const washA = 0.22 + 0.7 * colour;
  const fills = {
    lit: night ? mixc(pal.pigments.ochre, [1, 1, 0.85], 0.25) : mixc(washColour(pal, 'ochre', 0.55), washColour(pal, 'warm', 0.7), 0.4),
    dark: night ? mixc(pal.pigments.rock, [0, 0, 0.2], 0.35) : mixc(washColour(pal, 'rock', 1.0), washColour(pal, 'shadow', 0.95), 0.62),
    snowShade: night ? [0.45, 0.5, 0.7] : washColour(pal, 'shadow', 0.8),
    hill: night ? pal.pigments.ochre : mixc(washColour(pal, 'ochre', 0.7), washColour(pal, 'grass', 0.5), 0.3),
    tree: night ? pal.pigments.forest.map((v) => v * 1.35) : washColour(pal, 'forest', 0.95),
    shadow: night ? [0, 0, 0] : washColour(pal, 'shadow', 0.8),
  };
  const k = {
    ink: inkc,
    paper: paperc,
    rubric: pal.rubric,
    roof: pal.roof,
    warm: night ? [1, 0.9, 0.55] : [0.99, 0.9, 0.5],
    waterInk: pal.waterInk,
    wMul: wMul * Math.min(1.5, 0.85 + 0.12 * Math.log2(1 + z)),
    aMul,
    washA,
    fills,
    snow: true,
    treeStyle: pal.treeStyle,
  };
  return { k, wMul, aMul, washA, night, inkc, paperc };
}

/** A town, hall, inn, lighthouse or wreck stamp on its own small canvas (for the 3D labels). */
export function stampIcon(kind, size, pal, ink, colour) {
  const { k } = buildKit(pal, ink, colour, 2, 2);
  const dpr = 2;
  const w = Math.ceil(size * 2.3);
  const h = Math.ceil(size * 2.0);
  const c = document.createElement('canvas');
  c.width = w * dpr;
  c.height = h * dpr;
  const ctx = c.getContext('2d');
  ctx.scale(dpr, dpr);
  townStamp(ctx, kind, w / 2, h * 0.84, size, { ...k, wMul: k.wMul * 0.62 });
  return { url: c.toDataURL('image/png'), w, h, foot: h * 0.84 };
}

// ---------------------------------------------------------------------------------- the draw

export function drawInk(ctx, view, state) {
  const { width: W, height: H, cx, cy, zoom: z, s } = view;
  const { terrain, world, pal, bake } = state;
  const balance = zoomBalance(z);
  const ink = state.ink;
  const colour = state.colour;
  const { k, wMul, aMul, washA, night, inkc, paperc } = buildKit(pal, ink, colour, z, s);
  const X = (x) => (x - cx) * z + W / 2;
  const Y = (y) => (y - cy) * z + H / 2;
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  const visible = (x, y, pad = 60) => x > -pad && y > -pad && x < W + pad && y < H + pad;
  const boxes = [];

  // ---- water-lining: thin lines echoing the coast, thinning and fading out to sea
  const liningAlpha = [0.9, 0.7, 0.54, 0.4, 0.28, 0.18];
  const dashes = [[], [], [60, 5], [42, 9], [28, 16], [18, 22]];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  terrain.lining.forEach((chains, level) => {
    ctx.strokeStyle = rgba(night ? pal.waterInk : mixc(pal.waterInk, inkc, 0.35), liningAlpha[level] * aMul * 0.95);
    ctx.lineWidth = (1.05 - level * 0.09) * wMul * 0.8 * Math.min(1.6, 0.85 + 0.2 * Math.log2(1 + z));
    ctx.setLineDash(dashes[level].map((d) => d * s));
    ctx.beginPath();
    for (const chain of chains) {
      let started = false;
      let prevVisible = false;
      for (let i = 0; i < chain.length; i++) {
        const x = X(chain[i][0]);
        const y = Y(chain[i][1]);
        const v = visible(x, y, 80);
        if (v || prevVisible) {
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else ctx.lineTo(x, y);
        } else started = false;
        prevVisible = v;
      }
    }
    ctx.stroke();
  });
  ctx.setLineDash([]);

  // ---- rivers: ink banks of thin, varying width round a lighter wash; they taper to the source
  // and open out toward the mouth. Small streams (and everything at far zoom) are one ink stroke.
  const accMin = z < 0.9 ? 3600 : z < 1.7 ? 1100 : 0;
  const riverFill = night ? mixc(pal.pigments.seaMid, [0.3, 0.5, 0.7], 0.3) : mixc(washColour(pal, 'seaShallow', 1.3), washColour(pal, 'seaMid', 0.9), 0.55);
  const riverPool = night ? mixc(pal.pigments.seaMid, [0.35, 0.55, 0.8], 0.2) : washColour(pal, 'seaMid', 1.5);
  const bankInk = night ? mixc(pal.waterInk, inkc, 0.3) : mixc(inkc, pal.waterInk, 0.3);
  const colourK = 0.4 + 0.6 * colour;
  const bankFull = 3.4 * s; // the width at which a stream becomes two banks
  riverLoop: for (let ri = 0; ri < terrain.rivers.length; ri++) {
    const river = terrain.rivers[ri];
    let maxAcc = 0;
    for (const a of river.acc) if (a > maxAcc) maxAcc = a;
    if (maxAcc < accMin) continue;
    const src = river.pts;
    const n0 = src.length;
    // Arc length from the source, and to the mouth.
    const arc = [0];
    for (let i = 1; i < n0; i++) arc.push(arc[i - 1] + Math.hypot(src[i][0] - src[i - 1][0], src[i][1] - src[i - 1][1]));
    const total = arc[n0 - 1];
    // Thin the points to about one per 2.5 pixels, keeping the ends.
    const keep = [0];
    let lx = X(src[0][0]);
    let ly = Y(src[0][1]);
    let any = visible(lx, ly, 100);
    for (let i = 1; i < n0; i++) {
      const x = X(src[i][0]);
      const y = Y(src[i][1]);
      if (visible(x, y, 100)) any = true;
      if (i === n0 - 1 || Math.hypot(x - lx, y - ly) >= 2.5 * s) {
        keep.push(i);
        lx = x;
        ly = y;
      }
    }
    if (!any || keep.length < 2) continue riverLoop;
    const m = keep.length;
    const P = [];
    const W = [];
    for (let k = 0; k < m; k++) {
      const i = keep[k];
      const d = arc[i];
      const toMouth = total - d;
      const taper = 0.22 + 0.78 * smoothstep(0, 38, d);
      const flare = 1 + 0.4 * (1 - smoothstep(0, 46, toMouth));
      const wob = 1 + 0.16 * Math.sin(d * 0.07 + ri * 1.7) + 0.09 * Math.sin(d * 0.19 + ri * 0.6);
      P.push([X(src[i][0]), Y(src[i][1])]);
      W.push((0.45 + 0.05 * Math.sqrt(river.acc[i])) * z * taper * flare * wob);
    }
    // Unit normals along the river, and how "wide" (two banks) each point is: 0 for a thread, 1 for a river.
    const Nrm = [];
    const F = [];
    for (let k = 0; k < m; k++) {
      const a = P[Math.max(0, k - 1)];
      const b = P[Math.min(m - 1, k + 1)];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      Nrm.push([-dy / len, dx / len]);
      F.push(smoothstep(1.2 * s, bankFull, W[k]));
    }
    // A ribbon around the river, `off` from the centre line, `hw` half-wide. All ribbons given go in one path.
    const addRibbon = (off, hw) => {
      const lft = [];
      const rgt = [];
      for (let k = 0; k < m; k++) {
        const [nx, ny] = Nrm[k];
        const o = off(k);
        const h = hw(k);
        lft.push([P[k][0] + nx * (o + h), P[k][1] + ny * (o + h)]);
        rgt.push([P[k][0] + nx * (o - h), P[k][1] + ny * (o - h)]);
      }
      pathPoly(ctx, [...lft, ...rgt.reverse()], true);
    };
    const wideAny = F.some((f) => f > 0.5);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // The wash: a light fill the width of the river (a little more for the threads).
    ctx.fillStyle = rgba(riverFill, (wideAny ? 0.78 : 0.7) * colourK);
    ctx.beginPath();
    addRibbon(() => 0, (k) => W[k] * 0.5 + 1.2 * s * (1 - F[k]) + 0.3 * s);
    ctx.fill();
    if (wideAny) {
      // Pigment pools against the banks, inside the river.
      ctx.save();
      ctx.beginPath();
      addRibbon(() => 0, (k) => Math.max(0.5 * s, W[k] * 0.5));
      ctx.clip();
      ctx.strokeStyle = rgba(riverPool, 0.42 * colourK);
      ctx.lineWidth = Math.min(5, 1.8 + 0.12 * Math.max(...W)) * s;
      ctx.beginPath();
      for (const side of [1, -1]) {
        for (let k = 0; k < m; k++) {
          const hw = Math.max(0.5 * s, W[k] * 0.5);
          const x = P[k][0] + Nrm[k][0] * hw * side;
          const y = P[k][1] + Nrm[k][1] * hw * side;
          if (k) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }
    // The ink: two banks of thin, varying width that close into one stroke where the stream is a
    // thread. A single filled path, so the ink never builds up where ribbons overlap.
    const bankW = (0.7 + 1.35 * ink) * s * Math.min(1.5, 0.9 + 0.2 * Math.log2(1 + z));
    const bankA = Math.min(1, 0.28 + 1.0 * ink);
    const vAt = (k) => 0.92 + 0.34 * Math.sin(arc[keep[k]] * 0.23 + ri) * Math.sin(arc[keep[k]] * 0.071 + 2 * ri);
    const inkHw = (k) => {
      const narrow = Math.max(0.65 * s, W[k] * 0.75) * (0.55 + 0.6 * ink) * (0.88 + 0.24 * (vAt(k) - 0.6)) * 0.5;
      const bank = bankW * vAt(k) * 0.5;
      return narrow * (1 - F[k]) + bank * F[k];
    };
    ctx.fillStyle = rgba(bankInk, Math.min(1, bankA + 0.06));
    ctx.beginPath();
    addRibbon((k) => W[k] * 0.5 * F[k], inkHw);
    addRibbon((k) => -W[k] * 0.5 * F[k], inkHw);
    ctx.fill();
  }

  // ---- the road, dotted, and the sea lane, dashed in red
  const roadPts = catmull(world.road, 14);
  ctx.strokeStyle = rgba(inkc, aMul * 0.9);
  ctx.lineWidth = Math.max(1.6 * s, 0.9 * s * (1 + 0.35 * Math.log2(1 + z))) * (0.6 + 0.6 * ink);
  ctx.setLineDash([0.01, (5.4 + 1.4 * Math.log2(1 + z)) * s]);
  ctx.lineCap = 'round';
  ctx.beginPath();
  roadPts.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
  ctx.stroke();
  const lanePts = catmull(world.seaLane, 14);
  ctx.strokeStyle = rgba(pal.rubric, aMul * 0.85);
  ctx.lineWidth = 1.2 * wMul * 0.8;
  ctx.setLineDash([8 * s, 5 * s]);
  ctx.beginPath();
  lanePts.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
  ctx.stroke();
  ctx.setLineDash([]);

  // ---- stamps: trees, hills, mountains, reeds (not on the 3D bake)
  const stampsOn = !bake;
  if (stampsOn && balance.trees > 0.02) {
    const sz = (7.5 + 2.6 * Math.log2(1 + z)) * s;
    const kk = { ...k, washA: washA * balance.trees, aMul: aMul * balance.trees, wMul: k.wMul * 0.85 };
    const spacing = 11.5 * s;
    for (let i = 0; i < terrain.trees.length; i++) {
      const [x, y, d] = terrain.trees[i];
      if (d * z < spacing && i > 6) continue;
      const sx = X(x);
      const sy = Y(y);
      if (!visible(sx, sy, 20)) continue;
      treeStamp(ctx, sx, sy, sz, i, kk);
    }
  }
  if (stampsOn && balance.stamps > 0.02) {
    const kk = { ...k, washA: washA * balance.stamps, aMul: aMul * balance.stamps };
    const list = [];
    const hs = (13 + 3 * Math.log2(1 + z)) * s;
    for (let i = 0; i < terrain.hills.length; i++) {
      const [x, y, d] = terrain.hills[i];
      if (d * z < 30 * s) continue;
      const sx = X(x);
      const sy = Y(y);
      if (visible(sx, sy, 30)) list.push({ y: sy, draw: () => hillStamp(ctx, sx, sy, hs * (0.9 + (i % 5) * 0.06), i + 900, kk) });
    }
    for (let i = 0; i < terrain.mountains.length; i++) {
      const [x, y, d, h] = terrain.mountains[i];
      if (d * z < 30 * s) continue;
      const sx = X(x);
      const sy = Y(y);
      if (!visible(sx, sy, 50)) continue;
      const w = (14 + 22 * h) * (0.85 + 0.28 * Math.log2(1 + z)) * s;
      list.push({ y: sy, draw: () => mountainStamp(ctx, sx, sy, w, i + 77, { ...kk, snow: h > 0.62 }) });
    }
    list.sort((a, b) => a.y - b.y);
    for (const item of list) item.draw();
    if (z > 1.2) {
      const rs = (6 + 1.6 * Math.log2(1 + z)) * s;
      for (const [x, y, d] of terrain.reeds) {
        if (d * z < 16 * s) continue;
        const sx = X(x);
        const sy = Y(y);
        if (visible(sx, sy, 20)) reedStamp(ctx, sx, sy, rs, { ...kk, aMul: aMul * balance.stamps });
      }
    }
  }

  // ---- the coast: the engraver's line, heavier on the side away from the light
  ctx.strokeStyle = rgba(inkc, aMul);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const coastW = (1.05 + 0.1 * Math.log2(1 + z)) * wMul;
  terrain.rings.forEach((ring) => {
    const n = ring.length;
    const pts = ring.map(([x, y]) => [X(x), Y(y)]);
    let minX = 1e9;
    let maxX = -1e9;
    let minY = 1e9;
    let maxY = -1e9;
    for (const [x, y] of pts) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    if (maxX < -20 || minX > W + 20 || maxY < -20 || minY > H + 20) return;
    const chunk = Math.max(6, Math.round(24 / Math.max(0.6, z)));
    for (let i = 0; i < n; i += chunk) {
      const a = pts[i];
      if (!visible(a[0], a[1], 80 + chunk * z * 2)) continue;
      const p = pts[(i + n - 2) % n];
      const q = pts[Math.min(n - 1, i + chunk + 2) % n];
      const tx = q[0] - p[0];
      const ty = q[1] - p[1];
      const tl = Math.hypot(tx, ty) || 1;
      const face = (ty / tl) * 0.707 + (-tx / tl) * 0.707; // outward normal . south-east
      ctx.lineWidth = coastW * (1 + 0.45 * face);
      ctx.beginPath();
      ctx.moveTo(pts[i][0], pts[i][1]);
      for (let j = 1; j <= chunk + 1; j++) {
        const pj = pts[(i + j) % n];
        const pm = pts[(i + j - 1) % n];
        ctx.quadraticCurveTo(pm[0], pm[1], (pm[0] + pj[0]) / 2, (pm[1] + pj[1]) / 2);
      }
      ctx.stroke();
    }
  });

  // ---- towns and other marks
  const places = world.places;
  const townSize = Math.min(30, (13 + 6 * Math.log2(1 + z))) * s;
  const marks = [
    ['city', places.vesh, townSize * 1.15],
    ['town', places.saltmere, townSize * 0.95],
    ['hall', places.guildHall, townSize * 0.6],
    ['inn', places.eel, townSize * 0.5],
    ['lighthouse', places.lampRock, townSize * 0.8],
    ['wreck', places.wreck, townSize * 0.6],
  ];
  if (!bake) {
    for (const [kind, [x, y], size] of marks) {
      if (kind === 'hall' && z < 1.2) continue;
      if (kind === 'inn' && z < 1.6) continue;
      const sx = X(x);
      const sy = Y(y);
      if (!visible(sx, sy, 80)) continue;
      townStamp(ctx, kind, sx, sy, size, k);
      boxes.push([sx - size * 0.95, sy - size * 1.5, sx + size * 0.95, sy + size * 0.25]);
    }
  }

  // ---- the page: border, compass rose, cartouche, scale
  drawFurniture(ctx, { X, Y, z, s, pal, wMul, aMul, k, bake }, boxes, view);

  // ---- lettering
  drawLabels(ctx, view, state, { X, Y, k, wMul, aMul, boxes, balance });
  ctx.restore();
}

function drawFurniture(ctx, c, boxes, view) {
  const { X, Y, z, s, pal, wMul, aMul } = c;
  const inkc = pal.ink;
  const W = 2400;
  const Hh = 1600;
  const ink = (a = 1) => rgba(inkc, Math.min(1, a * aMul));
  // Border: a graduated band between two rules.
  ctx.lineJoin = 'miter';
  ctx.strokeStyle = ink(1);
  ctx.lineWidth = 1.2 * wMul;
  ctx.strokeRect(X(52), Y(52), (W - 104) * z, (Hh - 104) * z);
  ctx.lineWidth = Math.max(2, 4.2 * z * 0.7) * wMul * 0.8;
  ctx.strokeRect(X(70), Y(70), (W - 140) * z, (Hh - 140) * z);
  ctx.fillStyle = ink(1);
  const step = 56.5;
  for (let i = 0; i * step < W - 140; i++) {
    if (i % 2) continue;
    ctx.fillRect(X(70 + i * step), Y(52), Math.min(step, W - 70 - (70 + i * step)) * z, 18 * z);
    ctx.fillRect(X(70 + i * step), Y(Hh - 70), Math.min(step, W - 70 - (70 + i * step)) * z, 18 * z);
  }
  for (let i = 0; i * step * 0.9 < Hh - 140; i++) {
    if (i % 2) continue;
    const yy = 70 + i * step * 0.9;
    ctx.fillRect(X(52), Y(yy), 18 * z, Math.min(step * 0.9, Hh - 70 - yy) * z);
    ctx.fillRect(X(W - 70), Y(yy), 18 * z, Math.min(step * 0.9, Hh - 70 - yy) * z);
  }
  ctx.strokeStyle = ink(0.7);
  ctx.lineWidth = 0.7 * wMul;
  ctx.strokeRect(X(78), Y(78), (W - 156) * z, (Hh - 156) * z);

  // Compass rose.
  const rx = 2140;
  const ry = 1335;
  const R = 62 * z;
  if (X(rx) > -R * 2.5 && X(rx) < view.width + R * 2.5 && Y(ry) > -R * 2.5 && Y(ry) < view.height + R * 2.5 && R > 4) {
    compass(ctx, X(rx), Y(ry), R, c);
    boxes.push([X(rx) - R * 1.9, Y(ry) - R * 2.1, X(rx) + R * 1.9, Y(ry) + R * 1.6]);
  }

  // Cartouche.
  const cx0 = 690;
  const cy0 = 96;
  const cw = 560;
  const ch = 150;
  if (z > 0.2) {
    ctx.fillStyle = rgba(pal.paper, 0.94);
    ctx.fillRect(X(cx0), Y(cy0), cw * z, ch * z);
    ctx.strokeStyle = ink(1);
    ctx.lineWidth = 2.4 * wMul * Math.min(1.3, 0.7 + z * 0.3);
    ctx.strokeRect(X(cx0), Y(cy0), cw * z, ch * z);
    ctx.lineWidth = 0.9 * wMul;
    ctx.strokeRect(X(cx0 + 9), Y(cy0 + 9), (cw - 18) * z, (ch - 18) * z);
    ctx.fillStyle = ink(1);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    setFont(ctx, 'normal', 41 * z, 500);
    ctx.letterSpacing = `${4.5 * z}px`;
    ctx.fillText('THE SHATTERED REACH', X(cx0 + cw / 2), Y(cy0 + 70));
    ctx.letterSpacing = '0px';
    setFont(ctx, 'italic', 25 * z, 400);
    ctx.fillText('with the isle of Kaldor and its waters', X(cx0 + cw / 2), Y(cy0 + 112));
    // A small flourish.
    ctx.strokeStyle = ink(0.8);
    ctx.lineWidth = 1 * wMul;
    ctx.beginPath();
    ctx.moveTo(X(cx0 + cw / 2 - 80), Y(cy0 + 83));
    ctx.quadraticCurveTo(X(cx0 + cw / 2 - 30), Y(cy0 + 76), X(cx0 + cw / 2), Y(cy0 + 83));
    ctx.quadraticCurveTo(X(cx0 + cw / 2 + 30), Y(cy0 + 90), X(cx0 + cw / 2 + 80), Y(cy0 + 83));
    ctx.stroke();
    boxes.push([X(cx0), Y(cy0), X(cx0 + cw), Y(cy0 + ch)]);
  }

  // Scale of leagues.
  const sx0 = 150;
  const sy0 = 1430;
  ctx.lineWidth = 1.2 * wMul;
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 ? rgba(pal.paper, 0.95) : ink(1);
    ctx.fillRect(X(sx0 + i * 90), Y(sy0), 90 * z, 10 * z);
    ctx.strokeStyle = ink(1);
    ctx.strokeRect(X(sx0 + i * 90), Y(sy0), 90 * z, 10 * z);
  }
  ctx.fillStyle = ink(1);
  ctx.textAlign = 'left';
  setFont(ctx, 'italic', 22 * z, 400);
  ctx.fillText('0', X(sx0), Y(sy0 - 9));
  ctx.textAlign = 'right';
  ctx.fillText('40 leagues', X(sx0 + 360), Y(sy0 - 9));
  boxes.push([X(sx0 - 10), Y(sy0 - 34), X(sx0 + 370), Y(sy0 + 16)]);
}

function compass(ctx, x, y, R, c) {
  const { pal, wMul, aMul } = c;
  const ink = (a = 1) => rgba(pal.ink, Math.min(1, a * aMul));
  const paper = rgba(pal.paper, 1);
  ctx.save();
  ctx.translate(x, y);
  ctx.lineJoin = 'miter';
  ctx.lineCap = 'butt';
  // Disc and ticks.
  ctx.fillStyle = rgba(pal.paper, 0.85);
  ctx.beginPath();
  ctx.arc(0, 0, R * 1.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = ink(1);
  ctx.lineWidth = 1.4 * wMul;
  ctx.beginPath();
  ctx.arc(0, 0, R * 1.18, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 0.8 * wMul;
  ctx.beginPath();
  ctx.arc(0, 0, R * 1.04, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    const len = i % 4 === 0 ? 0.14 : 0.08;
    ctx.moveTo(Math.cos(a) * R * (1.18 - len), Math.sin(a) * R * (1.18 - len));
    ctx.lineTo(Math.cos(a) * R * 1.18, Math.sin(a) * R * 1.18);
  }
  ctx.stroke();
  // 16 points, each a dark half and a pale half.
  const spec = [];
  for (let i = 0; i < 16; i++) {
    const long = i % 4 === 0 ? 1.62 : i % 2 === 0 ? 1.12 : 0.78;
    const wide = i % 4 === 0 ? 0.15 : i % 2 === 0 ? 0.12 : 0.085;
    spec.push({ a: (i / 16) * Math.PI * 2 - Math.PI / 2, long, wide, rank: i % 4 === 0 ? 0 : i % 2 === 0 ? 1 : 2 });
  }
  spec.sort((a, b) => b.rank - a.rank);
  for (const p of spec) {
    ctx.save();
    ctx.rotate(p.a + Math.PI / 2);
    const dark = p.rank === 0 ? ink(1) : p.rank === 1 ? rgba(pal.rubric, 0.9 * aMul + 0.1) : ink(0.75);
    ctx.fillStyle = dark;
    ctx.beginPath();
    ctx.moveTo(0, -R * p.long);
    ctx.lineTo(R * p.wide, 0);
    ctx.lineTo(0, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = paper;
    ctx.beginPath();
    ctx.moveTo(0, -R * p.long);
    ctx.lineTo(0, 0);
    ctx.lineTo(-R * p.wide, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = ink(1);
    ctx.lineWidth = 0.9 * wMul;
    ctx.beginPath();
    ctx.moveTo(0, -R * p.long);
    ctx.lineTo(R * p.wide, 0);
    ctx.lineTo(0, R * p.wide * 0.4);
    ctx.lineTo(-R * p.wide, 0);
    ctx.closePath();
    ctx.moveTo(0, -R * p.long);
    ctx.lineTo(0, 0);
    ctx.stroke();
    ctx.restore();
  }
  ctx.fillStyle = rgba(pal.rubric, 1);
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.09, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = ink(1);
  ctx.stroke();
  // North: a fleur and the letter.
  ctx.fillStyle = ink(1);
  ctx.beginPath();
  ctx.moveTo(0, -R * 1.78);
  ctx.quadraticCurveTo(R * 0.17, -R * 1.62, R * 0.03, -R * 1.5);
  ctx.lineTo(-R * 0.03, -R * 1.5);
  ctx.quadraticCurveTo(-R * 0.17, -R * 1.62, 0, -R * 1.78);
  ctx.fill();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  setFont(ctx, 'normal', R * 0.46, 600);
  ctx.fillText('N', 0, -R * 1.92);
  ctx.restore();
}

function drawLabels(ctx, view, state, c) {
  const { X, Y, k, aMul, boxes, balance } = c;
  const { world, terrain, pal, bake } = state;
  const { width: W, height: H, zoom: z, s } = view;
  const items = labelItems(world);
  const halo = rgba(pal.paper, 0.78);
  const placed = [];
  const inkc = pal.ink;
  const sizeBoost = Math.min(1.55, 0.9 + 0.2 * Math.log2(1 + z));
  const sorted = items.slice().sort((a, b) => b.prio - a.prio);
  const margin = 4 * s;
  const clear = (b) => {
    if (b[0] < 0 || b[1] < 0 || b[2] > W || b[3] > H) return false;
    for (const o of boxes) if (overlaps(b, o)) return false;
    for (const o of placed) if (overlaps(b, o)) return false;
    return true;
  };
  for (const item of sorted) {
    if (z < item.minZ) continue;
    const water = item.kind === 'water' || item.kind === 'islet';
    if (bake && !(item.kind === 'water' && item.curve)) continue;
    // Lettering would smear down the slopes of the 3D relief, so a region name over high ground is left off.
    if (bake && item.kind === 'region' && item.curve.some(([x, y]) => terrain.heightAt(x, y) > 0.2)) continue;
    // Style.
    let style = 'normal';
    let size = 16;
    let weight = 500;
    let spacing = 0;
    let colour = inkc;
    let caps = false;
    switch (item.kind) {
      case 'town':
        size = 20;
        weight = 600;
        caps = true;
        spacing = 0.06;
        break;
      case 'region':
        size = item.size;
        weight = 500;
        spacing = item.spacing;
        colour = mixc(inkc, pal.rubric, night(pal) ? 0.3 : 0.25);
        break;
      case 'range':
        size = item.size;
        weight = 600;
        spacing = item.spacing;
        colour = inkc;
        break;
      case 'water':
        style = 'italic';
        size = item.size || 15;
        weight = 400;
        spacing = item.spacing || 0.05;
        colour = pal.waterInk;
        break;
      case 'islet':
        style = 'italic';
        size = 17;
        weight = 500;
        colour = pal.waterInk;
        spacing = 0.04;
        break;
      case 'island':
        size = 15;
        weight = 500;
        caps = true;
        spacing = 0.2;
        colour = mixc(inkc, pal.rubric, 0.2);
        break;
      case 'road':
        style = 'italic';
        size = item.size;
        weight = 400;
        spacing = item.spacing;
        break;
      case 'cape':
        style = 'italic';
        size = 15;
        weight = 500;
        break;
      default:
        style = 'italic';
        size = 14.5;
        weight = 500;
    }
    size *= sizeBoost * s;
    if (item.kind === 'region') size *= 0.75 + 0.25 * Math.min(1.7, Math.max(0.8, z * 0.9));
    const alpha = Math.min(1, aMul + 0.12);
    setFont(ctx, style, size, weight);
    ctx.textBaseline = 'alphabetic';
    const letter = spacing * size;
    ctx.letterSpacing = '0px';

    if (item.curve) {
      let pts;
      if (item.curve === 'road') {
        pts = catmull(world.road, 14).map(([x, y]) => [X(x), Y(y) - 7 * s]);
        // The road runs south-east then south-west; keep the text reading left to right.
        if (pts[0][0] > pts[pts.length - 1][0]) pts.reverse();
      } else {
        pts = catmull(item.curve.map(([x, y]) => [x, y]), 20).map(([x, y]) => [X(x), Y(y)]);
      }
      if (item.curve !== 'road') {
        // Longer arcs for bigger zoom keep the lettering in proportion to the land.
      }
      const text = item.text;
      const trial = textAlong(ctx, text, pts, letter, null);
      if (!trial) continue;
      const bounds = boundsOf(trial, size * 0.7);
      if (!clear(bounds) && item.prio < 90) continue;
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(2.5, size * 0.2);
      const draw = (ch, x, y, a) => {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(a);
        ctx.textAlign = 'center';
        ctx.strokeStyle = halo;
        ctx.strokeText(ch, 0, size * 0.32);
        ctx.fillStyle = rgba(colour, alpha);
        ctx.fillText(ch, 0, size * 0.32);
        ctx.restore();
      };
      textAlong(ctx, text, pts, letter, draw);
      placed.push(bounds);
      continue;
    }

    // Point labels: try a few places around the mark.
    let text = item.text;
    if (caps) text = text.toUpperCase();
    const smallCaps = item.kind === 'town';
    const [wx, wy] = item.at;
    const ax = X(wx);
    const ay = Y(wy);
    if (ax < -100 || ay < -100 || ax > W + 100 || ay > H + 100) continue;
    ctx.letterSpacing = `${letter}px`;
    let w;
    if (smallCaps) {
      const first = text[0];
      const rest = text.slice(1);
      setFont(ctx, style, size, weight);
      const w1 = ctx.measureText(first).width;
      setFont(ctx, style, size * 0.8, weight);
      w = w1 + ctx.measureText(rest).width;
    } else w = ctx.measureText(text).width;
    const h = size * 0.8;
    const offX = (item.dx || 0) * 1;
    const gap = (item.kind === 'town' ? 22 : item.kind === 'islet' ? 14 : item.kind === 'minor' ? 10 : 7) * s;
    const spots = [];
    if (item.center) spots.push([ax - w / 2, ay + h * 0.35]);
    else {
      const below = [ax - w / 2, ay + gap + h + (item.kind === 'town' ? 6 * z * 0 : 0)];
      const above = [ax - w / 2, ay - gap * (item.kind === 'town' ? 2.1 : 1.3)];
      const right = [ax + gap * 1.3, ay + h * 0.35];
      const left = [ax - gap * 1.3 - w, ay + h * 0.35];
      const order = offX < 0 ? [left, right, above, below] : item.dy ? [below, right, left, above] : [right, left, above, below];
      spots.push(...order);
    }
    let chosen = null;
    for (const [px, py] of spots) {
      const b = [px - margin, py - h - margin, px + w + margin, py + h * 0.3 + margin];
      if (clear(b)) {
        chosen = [px, py, b];
        break;
      }
    }
    if (!chosen) {
      ctx.letterSpacing = '0px';
      continue;
    }
    const [px, py, b] = chosen;
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(2.5, size * 0.2);
    ctx.textAlign = 'left';
    ctx.strokeStyle = halo;
    ctx.fillStyle = rgba(colour, alpha);
    if (smallCaps) {
      const first = text[0];
      const rest = text.slice(1);
      setFont(ctx, style, size, weight);
      const w1 = ctx.measureText(first).width + letter;
      ctx.strokeText(first, px, py);
      ctx.fillText(first, px, py);
      setFont(ctx, style, size * 0.8, weight);
      ctx.strokeText(rest, px + w1, py);
      ctx.fillText(rest, px + w1, py);
    } else {
      ctx.strokeText(text, px, py);
      ctx.fillText(text, px, py);
    }
    ctx.letterSpacing = '0px';
    placed.push(b);
  }
  void terrain;
  void water0;
  void balance;
  void k;
}

const night = (pal) => pal.night;
const water0 = 0;
