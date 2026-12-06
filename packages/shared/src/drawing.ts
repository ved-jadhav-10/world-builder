import {
  DRAWING_INK,
  MAX_DRAWING_POINTS,
  type BoardItem,
  type DrawingWidth,
} from './schemas/boards';

export type Point = readonly [number, number];
export type DrawingItem = Extract<BoardItem, { type: 'drawing' }>;

/** The longest side an item may have (see the board schema). */
const MAX_SIDE = 6_000;
const MIN_SIDE = 24;

/** How far a point is from the segment a-b. */
function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * Ramer–Douglas–Peucker: drops the points that lie within `tolerance` of the line between the
 * points kept on either side, so a long wobbly stroke keeps its shape with far fewer points. The
 * first and last points are always kept. Written with a stack, not recursion, so a stroke of any
 * length is safe.
 */
export function simplifyStroke(points: readonly Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points.map((p) => [p[0], p[1]]);
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = true;
  keep[points.length - 1] = true;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let farthest = -1;
    let distance = tolerance;
    for (let i = first + 1; i < last; i++) {
      const d = distanceToSegment(points[i]!, points[first]!, points[last]!);
      if (d > distance) {
        distance = d;
        farthest = i;
      }
    }
    if (farthest >= 0) {
      keep[farthest] = true;
      stack.push([first, farthest], [farthest, last]);
    }
  }
  return points.filter((_, i) => keep[i]).map((p) => [p[0], p[1]]);
}

/** Above this many points a stroke is thinned by spacing before it is simplified. */
const PRE_THIN_ABOVE = 3_000;

/** Keeps the first and last points and any point at least `spacing` from the one kept before. */
function thinBySpacing(points: readonly Point[], spacing: number): Point[] {
  const kept: Point[] = [points[0]!];
  for (let i = 1; i < points.length - 1; i++) {
    const last = kept[kept.length - 1]!;
    const p = points[i]!;
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= spacing) kept.push(p);
  }
  kept.push(points[points.length - 1]!);
  return kept;
}

/**
 * Simplifies a stroke, loosening the tolerance until it fits `limit` points. Always returns at
 * least one point and at most `limit`.
 */
export function simplifyToLimit(
  points: readonly Point[],
  tolerance: number,
  limit = MAX_DRAWING_POINTS,
): Point[] {
  // Simplifying can take time in proportion to the square of the points in the worst case, so a
  // very long stroke is first thinned by spacing, which costs a single pass and loses only detail
  // finer than the tolerance.
  let thinned = points;
  let spacing = tolerance / 2;
  while (thinned.length > PRE_THIN_ABOVE) {
    thinned = thinBySpacing(points, spacing);
    spacing *= 2;
  }
  let result = simplifyStroke(thinned, tolerance);
  let loosened = tolerance;
  while (result.length > limit && loosened < 10_000) {
    loosened *= 2;
    result = simplifyStroke(thinned, loosened);
  }
  return result.length > limit ? result.slice(0, limit) : result;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Why a stroke could not become an item. */
export type StrokeProblem = 'empty' | 'too-large';

/**
 * Turns the points of a stroke, in board coordinates, into a drawing item (without an ID, which
 * the caller gives): the points are simplified, the box is the stroke's bounds plus half the pen
 * width on every side (never smaller than the smallest an item may be), and the points are
 * measured from the box's top-left corner. The corner and size are whole numbers, so saving and
 * loading never shifts the stroke.
 */
export function buildDrawing(
  raw: readonly Point[],
  options: { width: DrawingWidth; color: string },
): { item: Omit<DrawingItem, 'id'> } | { problem: StrokeProblem } {
  const finite = raw.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (finite.length === 0) return { problem: 'empty' };
  const simplified = simplifyToLimit(finite, Math.max(0.6, options.width / 4));

  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [px, py] of simplified) {
    left = Math.min(left, px);
    top = Math.min(top, py);
    right = Math.max(right, px);
    bottom = Math.max(bottom, py);
  }
  const pad = options.width / 2 + 1;
  const spanX = Math.max(MIN_SIDE, Math.ceil(right - left + pad * 2));
  const spanY = Math.max(MIN_SIDE, Math.ceil(bottom - top + pad * 2));
  if (spanX + 1 > MAX_SIDE || spanY + 1 > MAX_SIDE) return { problem: 'too-large' };

  // Centre the stroke in its box, then fix the corner to a whole number.
  const x = Math.floor((left + right) / 2 - spanX / 2);
  const y = Math.floor((top + bottom) / 2 - spanY / 2);
  const w = spanX + 1;
  const h = spanY + 1;
  return {
    item: {
      type: 'drawing',
      x,
      y,
      w,
      h,
      gmOnly: false,
      color: options.color,
      width: options.width,
      points: simplified.map(([px, py]) => [round1(px - x), round1(py - y)] as [number, number]),
    },
  };
}

/**
 * A smooth SVG path through the points: straight to the first midpoint, then a quadratic curve
 * through each midpoint with the point between as its control, so corners are rounded but the
 * line passes close to every point. One point makes a dot.
 */
export function drawingPath(points: readonly Point[]): string {
  if (points.length === 0) return '';
  const f = (n: number) => String(round1(n));
  const first = points[0]!;
  if (points.length === 1) return `M${f(first[0])} ${f(first[1])}l0.01 0`;
  if (points.length === 2) {
    const second = points[1]!;
    return `M${f(first[0])} ${f(first[1])}L${f(second[0])} ${f(second[1])}`;
  }
  let d = `M${f(first[0])} ${f(first[1])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    const next = points[i + 1]!;
    const midX = (p[0] + next[0]) / 2;
    const midY = (p[1] + next[1]) / 2;
    d += i === 1 ? `L${f((first[0] + p[0]) / 2)} ${f((first[1] + p[1]) / 2)}` : '';
    d += `Q${f(p[0])} ${f(p[1])} ${f(midX)} ${f(midY)}`;
  }
  const last = points[points.length - 1]!;
  return `${d}L${f(last[0])} ${f(last[1])}`;
}

/** The pen colours offered on a board: the theme's ink, then a few inks and paints. */
export const DRAWING_COLORS: readonly { value: string; label: string }[] = [
  { value: DRAWING_INK, label: 'Ink' },
  { value: '#b3392f', label: 'Red' },
  { value: '#c9892b', label: 'Amber' },
  { value: '#3f6f6a', label: 'Teal' },
  { value: '#3b5b9a', label: 'Blue' },
  { value: '#6b4a8f', label: 'Purple' },
];
