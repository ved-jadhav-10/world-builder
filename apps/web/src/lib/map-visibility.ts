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
 * The part of a plan near the screen: features whose box meets `area`, and groups whose centre is
 * in it. The selected feature is always kept, wherever it is.
 */
export function nearScreen(
  plan: VisibilityPlan,
  boxes: ReadonlyMap<string, Box>,
  area: Box,
  size: { width: number; height: number },
  selectedId: string | null,
): NearScreen {
  const near = (id: string) => {
    if (id === selectedId) return true;
    const box = boxes.get(id);
    return !box || boxesOverlap(box, area);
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
