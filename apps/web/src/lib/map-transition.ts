import { pointInPolygon, type MapFeature, type MapPoint } from '@atlas/shared';

/*
 * The geometry and the rules behind the drill-down transition: opening a map inside another one
 * looks like zooming into the spot on the parent and the child growing out of it, and going back
 * up plays that in reverse. Nothing here touches Leaflet or the DOM, so it can be tested alone;
 * `map-spot.ts` and the stage component do the drawing.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

/** How long each part takes, in milliseconds. The whole drill-down stays near half a second. */
export const TRANSITION_MS = {
  /** Down: the parent zooms toward the spot, then the child grows out of it. */
  fly: 280,
  grow: 280,
  /** Up: the child shrinks into its spot while the parent zooms back out. */
  up: 480,
  /** With reduced motion: a plain crossfade. */
  fade: 160,
  /** A snapshot older than this belongs to some other navigation and is ignored. */
  maxAge: 4000,
  /** How long to wait for a map's data before giving up on animating. */
  wait: 1200,
} as const;

export const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function interpolateRect(a: Rect, b: Rect, t: number): Rect {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    width: lerp(a.width, b.width, t),
    height: lerp(a.height, b.height, t),
  };
}

const finiteRect = (r: Rect) =>
  [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;

/** Moves a rectangle inside the container (shrinking it first if it is bigger than the container). */
export function clampRect(rect: Rect, container: Size): Rect {
  const width = Math.min(rect.width, container.width);
  const height = Math.min(rect.height, container.height);
  return {
    x: Math.min(Math.max(rect.x, 0), container.width - width),
    y: Math.min(Math.max(rect.y, 0), container.height - height),
    width,
    height,
  };
}

/**
 * The rectangle a spot covers on screen. `project` turns a point of the map (fractions) into
 * pixels in the container. A pin or a thin path has no size of its own, so the rectangle is at
 * least `minSize` pixels each way. Null when there is nothing sensible to measure, or the spot is
 * out of view.
 */
export function screenRect(
  points: readonly MapPoint[],
  project: (point: MapPoint) => { x: number; y: number },
  container: Size,
  minSize = 72,
): Rect | null {
  if (points.length === 0 || container.width <= 0 || container.height <= 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    const p = project(point);
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const width = Math.max(maxX - minX, minSize);
  const height = Math.max(maxY - minY, minSize);
  const rect = {
    x: (minX + maxX) / 2 - width / 2,
    y: (minY + maxY) / 2 - height / 2,
    width,
    height,
  };
  if (!finiteRect(rect)) return null;
  // A spot that is entirely off screen has nowhere on screen to grow from.
  const offscreen =
    rect.x + rect.width <= 0 ||
    rect.y + rect.height <= 0 ||
    rect.x >= container.width ||
    rect.y >= container.height;
  return offscreen ? null : clampRect(rect, container);
}

/**
 * Grows the shorter side of a rectangle until it has the container's shape, around the same
 * centre, so the child map can be scaled evenly out of it (no stretching) and still end up
 * filling the container. Kept inside the container.
 */
export function coverAspect(rect: Rect, container: Size): Rect {
  const aspect = container.width / container.height;
  let { width, height } = rect;
  if (width / height < aspect) width = height * aspect;
  else height = width / aspect;
  const grown = clampRect(
    {
      x: rect.x + rect.width / 2 - width / 2,
      y: rect.y + rect.height / 2 - height / 2,
      width,
      height,
    },
    container,
  );
  // Clamping can squeeze one side; restore the shape by trimming the other.
  if (grown.width / grown.height > aspect) grown.width = grown.height * aspect;
  else grown.height = grown.width / aspect;
  return grown;
}

/** The move and scale that turn a full container-sized box into `rect`. */
export function rectTransform(rect: Rect, container: Size) {
  return {
    x: rect.x,
    y: rect.y,
    scaleX: rect.width / container.width,
    scaleY: rect.height / container.height,
  };
}

export const transformCss = (t: ReturnType<typeof rectTransform>) =>
  `translate(${t.x.toFixed(2)}px, ${t.y.toFixed(2)}px) scale(${t.scaleX.toFixed(4)}, ${t.scaleY.toFixed(4)})`;

/**
 * How far to zoom in so a spot fills about `fill` of the container. `extent` is the spot's size
 * in pixels at zoom 0 (zero for a pin). It never zooms out, never zooms past `max`, and goes at
 * most `maxStep` levels in, so the move stays quick and the picture stays recognisable.
 */
export function spotZoom(options: {
  extent: Size;
  container: Size;
  current: number;
  max: number;
  fill?: number;
  /** Levels to zoom in on a pin, which has no size of its own. */
  pinStep?: number;
  maxStep?: number;
}): number {
  const { extent, container, current, max, fill = 0.45, pinStep = 1.5, maxStep = 3 } = options;
  const fits: number[] = [];
  if (extent.width > 0) fits.push(Math.log2((fill * container.width) / extent.width));
  if (extent.height > 0) fits.push(Math.log2((fill * container.height) / extent.height));
  const wanted = fits.length > 0 ? Math.min(...fits) : current + pinStep;
  const target = Math.min(Math.max(wanted, current), current + maxStep, max);
  return Number.isFinite(target) ? target : current;
}

// ---- Which way, and whether at all ---------------------------------------------------------

export type Direction = 'down' | 'up';

/**
 * Which way a move between two maps goes: down into a map inside the one being left, up to the
 * map this one sits inside, or neither (then nothing is animated). Each way also needs the spot
 * on the bigger map to be known; without it the move is a plain page change.
 */
export function transitionDirection(options: {
  fromId: string;
  fromParentId: string | null;
  toId: string;
  toParentId: string | null;
  /** The leaving map has a spot that opens the destination. */
  leavingSpot: boolean;
  /** The arriving map has a spot that opens the map being left. */
  arrivingSpot: boolean;
}): Direction | null {
  const { fromId, fromParentId, toId, toParentId, leavingSpot, arrivingSpot } = options;
  if (fromId === toId) return null;
  if (toParentId === fromId && leavingSpot) return 'down';
  if (fromParentId === toId && arrivingSpot) return 'up';
  return null;
}

/** The pieces of a map's address that matter here: which world's maps, and which map. */
export function parseMapPath(pathname: string): { scope: string; id: string } | null {
  const match = /^(.*?)\/(?:atlas|maps)\/([^/?#]+)\/?$/.exec(pathname);
  return match ? { scope: match[1]!, id: decodeURIComponent(match[2]!) } : null;
}

/** The feature on a map that opens `childId`, preferring `preferredId`; null when there is none. */
export function findSpot<T extends Pick<MapFeature, 'id' | 'kind' | 'points' | 'linkMapId'>>(
  features: readonly T[],
  childId: string,
  preferredId?: string | null,
): T | null {
  const candidates = features.filter(
    (f) => f.linkMapId === childId && f.kind !== 'reveal' && f.points.length > 0,
  );
  if (candidates.length === 0) return null;
  return (
    candidates.find((f) => f.id === preferredId) ??
    candidates.slice().sort((a, b) => a.id.localeCompare(b.id))[0]!
  );
}

/**
 * What the viewer is allowed to know about the fog on a map. `applies` is true for players and
 * readers of a map with fog of war. `reveals` are the revealed areas when the viewer can see
 * them, and null when they cannot (they are only sent to the GM).
 */
export interface FogView {
  applies: boolean;
  reveals: readonly MapPoint[][] | null;
}

export const NO_FOG: FogView = { applies: false, reveals: null };

/**
 * May the transition move toward this spot? Under fog the server only sends an item that has a
 * point in a revealed area, so a lone pin is certainly in view. Anything bigger (a region, a
 * path) may stick out into the fog, and the viewer cannot tell how far, so it is not animated
 * toward unless its middle is known to be revealed. When this says no, the app just navigates.
 */
export function spotVisible(points: readonly MapPoint[], fog: FogView): boolean {
  if (points.length === 0) return false;
  if (!fog.applies) return true;
  if (fog.reveals === null) return points.length === 1;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const middle: MapPoint = [
    (Math.min(...xs) + Math.max(...xs)) / 2,
    (Math.min(...ys) + Math.max(...ys)) / 2,
  ];
  return fog.reveals.some((area) => pointInPolygon(middle, area));
}

export type Motion = 'zoom' | 'fade' | 'none';

/** Full motion, a crossfade for people who asked for less motion, or nothing. */
export function chooseMotion(options: {
  direction: Direction | null;
  reducedMotion: boolean;
}): Motion {
  const { direction, reducedMotion } = options;
  if (!direction) return 'none';
  return reducedMotion ? 'fade' : 'zoom';
}

/** A plain left click, which the app handles itself; anything else (new tab, new window) is left to the browser. */
export function isPlainClick(event: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    !event.defaultPrevented
  );
}
