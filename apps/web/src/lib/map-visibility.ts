import { clusterPins, type FeatureKind, type MapPoint, type PinCluster } from '@atlas/shared';

/*
 * What a map draws at a zoom, and which of it is near enough to the screen to be worth putting on
 * the page. Kept apart from Leaflet (all plain numbers) so the rules can be tested and timed
 * without a browser; `map-layers.ts` does the drawing from these answers.
 *
 * A map can hold well over a thousand pins. Putting each one on the page, and moving each on every
 * zoom, is what made zooming slow, so only the features near the screen are ever added to it.
 */

/** An area in the map's own coordinates (the same ones Leaflet's simple projection uses). */
export interface Box {
  south: number;
  west: number;
  north: number;
  east: number;
}

export const boxesOverlap = (a: Box, b: Box): boolean =>
  a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south;

/** Whether `inner` lies wholly inside `outer`. */
export const boxHolds = (outer: Box, inner: Box): boolean =>
  outer.west <= inner.west &&
  outer.east >= inner.east &&
  outer.south <= inner.south &&
  outer.north >= inner.north;

export const boxHoldsPoint = (box: Box, lat: number, lng: number): boolean =>
  lng >= box.west && lng <= box.east && lat >= box.south && lat <= box.north;

/** The box grown on every side by this fraction of its own size. */
export function padBox(box: Box, fraction: number): Box {
  const dy = (box.north - box.south) * fraction;
  const dx = (box.east - box.west) * fraction;
  return {
    south: box.south - dy,
    north: box.north + dy,
    west: box.west - dx,
    east: box.east + dx,
  };
}

/**
 * How much of the map beyond the screen counts as "near": a half screen on every side, so a short
 * drag or a half-step of zoom out shows no gaps before the next update.
 */
export const NEAR_SCREEN = 0.5;

/** Where a feature lies, as a box in the map's coordinates (y grows upward, so lat is -y). */
export function featureBox(
  kind: FeatureKind,
  points: readonly MapPoint[],
  size: { width: number; height: number },
): Box {
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const [x, y] of points) {
    const lat = -y * size.height;
    const lng = x * size.width;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
    if (lng < west) west = lng;
    if (lng > east) east = lng;
  }
  if (kind === 'circle' && points.length >= 2) {
    // A circle is its centre and a point on its edge; it reaches that far every way.
    const [a, b] = [points[0]!, points[1]!];
    const radius = Math.hypot((b[0] - a[0]) * size.width, (b[1] - a[1]) * size.height);
    const lat = -a[1] * size.height;
    const lng = a[0] * size.width;
    return { south: lat - radius, north: lat + radius, west: lng - radius, east: lng + radius };
  }
  return { south, north, west, east };
}

/**
 * The outline of a line or area, for a closer test than its box. A road or a border that wanders
 * across the whole map has a box as big as the map, so a box test keeps it on the page at every
 * zoom; the outline test keeps it only while it passes near the screen.
 */
export interface ShapeGeometry {
  /** A line is open, an area is closed and filled, a disc is a filled circle. */
  form: 'line' | 'area' | 'disc';
  /** Corners as [lat, lng]; for a disc, only the centre. */
  corners: [number, number][];
  /** A disc's radius. */
  radius: number;
  /** Where an area's name is written (its centre of mass), so the name is never left off. */
  anchor: [number, number] | null;
}

/** The outline of a feature, or null for one that is a single point (pins and labels). */
export function featureShape(
  kind: FeatureKind,
  points: readonly MapPoint[],
  size: { width: number; height: number },
): ShapeGeometry | null {
  if (kind === 'pin' || kind === 'label' || points.length < 2) return null;
  const corners = points.map(([x, y]): [number, number] => [-y * size.height, x * size.width]);
  if (kind === 'circle') {
    const [a, b] = [points[0]!, points[1]!];
    const radius = Math.hypot((b[0] - a[0]) * size.width, (b[1] - a[1]) * size.height);
    return { form: 'disc', corners: [corners[0]!], radius, anchor: null };
  }
  if (kind === 'region' || kind === 'reveal') {
    return { form: 'area', corners, radius: 0, anchor: centreOfMass(corners) };
  }
  return { form: 'line', corners, radius: 0, anchor: null };
}

/** The centre of mass of a polygon (where Leaflet writes its name); null for a flat one. */
function centreOfMass(corners: readonly [number, number][]): [number, number] | null {
  let area = 0;
  let lat = 0;
  let lng = 0;
  for (let i = 0; i < corners.length; i++) {
    const [la, ga] = corners[i]!;
    const [lb, gb] = corners[(i + 1) % corners.length]!;
    const cross = ga * lb - gb * la;
    area += cross;
    lat += (la + lb) * cross;
    lng += (ga + gb) * cross;
  }
  if (Math.abs(area) < 1e-9) return null;
  return [lat / (3 * area), lng / (3 * area)];
}

/** Whether the line from a to b (each [lat, lng]) passes through the box (Liang-Barsky). */
export function segmentTouchesBox(
  a: readonly [number, number],
  b: readonly [number, number],
  box: Box,
): boolean {
  const dy = b[0] - a[0];
  const dx = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const edges: [number, number][] = [
    [-dx, a[1] - box.west],
    [dx, box.east - a[1]],
    [-dy, a[0] - box.south],
    [dy, box.north - a[0]],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return true;
}

/** Whether a point is inside a polygon (even-odd rule). */
function pointInPolygon(lat: number, lng: number, corners: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = corners.length - 1; i < corners.length; j = i++) {
    const [li, gi] = corners[i]!;
    const [lj, gj] = corners[j]!;
    if (li > lat !== lj > lat && lng < ((gj - gi) * (lat - li)) / (lj - li) + gi) inside = !inside;
  }
  return inside;
}

/** Whether a line, area or circle has any part inside the box (an area also when it covers it). */
export function shapeTouchesBox(shape: ShapeGeometry, box: Box): boolean {
  const { corners } = shape;
  if (shape.form === 'disc') {
    const [lat, lng] = corners[0]!;
    const dy = Math.max(box.south - lat, 0, lat - box.north);
    const dx = Math.max(box.west - lng, 0, lng - box.east);
    return dx * dx + dy * dy <= shape.radius * shape.radius;
  }
  const count = shape.form === 'area' ? corners.length : corners.length - 1;
  for (let i = 0; i < count; i++) {
    if (segmentTouchesBox(corners[i]!, corners[(i + 1) % corners.length]!, box)) return true;
  }
  if (shape.form !== 'area') return false;
  // No edge reaches the box, so it lies wholly inside the area or wholly outside it.
  if (pointInPolygon((box.south + box.north) / 2, (box.west + box.east) / 2, corners)) return true;
  return !!shape.anchor && boxHoldsPoint(box, shape.anchor[0], shape.anchor[1]);
}

export interface PlanItem {
  id: string;
  kind: FeatureKind;
  layerId: string | null;
  /** Zoom levels in from the whole-map view before it shows; 0 is "Always". */
  minZoom: number;
  /** Where it is, as fractions of the map; for a pin, the pin itself. */
  point: MapPoint;
}

export interface PlanContext {
  zoom: number;
  /** The zoom at which the whole map fits the screen. */
  fitZoom: number;
  maxZoom: number;
  hiddenLayers: ReadonlySet<string>;
  selectedId: string | null;
  /** The map's size in pixels at zoom 0. */
  width: number;
  height: number;
  /** Pins closer than this many screen pixels become one marker. */
  radiusPx: number;
}

/**
 * Whether a feature is drawn at a zoom: the selected one always; not when its layer is off; and
 * one with a "show from" level (1 and up) only once the map is zoomed in that far from the
 * whole-map view. A feature set to "Always" (0) has no minimum, so it stays at any zoom, however
 * far out.
 */
export function shownAtZoom(
  item: Pick<PlanItem, 'id' | 'layerId' | 'minZoom'>,
  ctx: Pick<PlanContext, 'zoom' | 'fitZoom' | 'hiddenLayers' | 'selectedId'>,
): boolean {
  if (item.id === ctx.selectedId) return true;
  if (item.layerId !== null && ctx.hiddenLayers.has(item.layerId)) return false;
  return item.minZoom <= 0 || ctx.zoom >= ctx.fitZoom + item.minZoom - 0.01;
}

export interface VisibilityPlan {
  /** Everything shown that is not a pin: lines, areas, labels, journeys. */
  others: string[];
  /** The pins, grouped: a group of one is a pin on its own. */
  clusters: PinCluster[];
}

/** What is drawn at a zoom, wherever it is on the map. It changes with the zoom, not the pan. */
export function planVisibility(items: readonly PlanItem[], ctx: PlanContext): VisibilityPlan {
  const others: string[] = [];
  const pins: PlanItem[] = [];
  for (const item of items) {
    if (!shownAtZoom(item, ctx)) continue;
    if (item.kind === 'pin') pins.push(item);
    else others.push(item.id);
  }
  // At the deepest zoom nothing separates further, so every pin is shown as itself.
  const canCluster = ctx.zoom < ctx.maxZoom - 0.01;
  const scale = 2 ** ctx.zoom;
  const clusters = canCluster
    ? clusterPins(
        pins.map((pin) => ({ id: pin.id, point: pin.point })),
        { width: ctx.width * scale, height: ctx.height * scale },
        ctx.radiusPx,
        new Set(ctx.selectedId ? [ctx.selectedId] : []),
      )
    : pins.map((pin) => ({ ids: [pin.id], point: pin.point }));
  return { others, clusters };
}

export interface NearScreen {
  others: string[];
  /** Pins that stand alone. */
  pins: string[];
  /** Groups of several pins. */
  clusters: PinCluster[];
}

/**
 * The part of a plan near the screen: features whose box meets `area` (and, for lines and areas
 * given in `shapes`, whose outline does too), and groups whose centre is in it. The selected
 * feature is always kept, wherever it is.
 */
export function nearScreen(
  plan: VisibilityPlan,
  boxes: ReadonlyMap<string, Box>,
  area: Box,
  size: { width: number; height: number },
  selectedId: string | null,
  shapes?: ReadonlyMap<string, ShapeGeometry>,
): NearScreen {
  const near = (id: string) => {
    if (id === selectedId) return true;
    const box = boxes.get(id);
    if (box && !boxesOverlap(box, area)) return false;
    // The box is only a first look: a long road across the map has a box as big as the map.
    const shape = shapes?.get(id);
    return !shape || shapeTouchesBox(shape, area);
  };
  const pins: string[] = [];
  const clusters: PinCluster[] = [];
  for (const cluster of plan.clusters) {
    if (cluster.ids.length === 1) {
      if (near(cluster.ids[0]!)) pins.push(cluster.ids[0]!);
    } else if (
      boxHoldsPoint(area, -cluster.point[1] * size.height, cluster.point[0] * size.width)
    ) {
      clusters.push(cluster);
    }
  }
  return { others: plan.others.filter(near), pins, clusters };
}

/**
 * Remembers the last few zoom levels' plans, so zooming in and out over the same few levels (the
 * usual back-and-forth) groups the pins once for each level instead of at every step. The oldest
 * level not used lately is dropped first. A plan only holds while the features, the layers
 * switched off, the selection and the whole-map zoom stay the same; the owner drops the cache
 * when any of them changes.
 */
export class ZoomCache<T> {
  private readonly levels = new Map<number, T>();

  constructor(private readonly limit = 6) {}

  get size(): number {
    return this.levels.size;
  }

  get(zoom: number): T | undefined {
    const value = this.levels.get(zoom);
    if (value === undefined) return undefined;
    // Used again: it moves to the back of the line for being dropped.
    this.levels.delete(zoom);
    this.levels.set(zoom, value);
    return value;
  }

  set(zoom: number, value: T): void {
    this.levels.delete(zoom);
    this.levels.set(zoom, value);
    while (this.levels.size > this.limit) this.levels.delete(this.levels.keys().next().value!);
  }

  clear(): void {
    this.levels.clear();
  }
}

/** How a group marker is written: the count, in a size that fits the round badge. */
export function clusterBadge(count: number): { text: string; fontPx: number } {
  return { text: String(count), fontPx: count < 100 ? 13 : count < 1000 ? 11 : 9 };
}
