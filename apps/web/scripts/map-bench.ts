/*
 * Times the map's "what is drawn at this zoom" work on a crowded map shaped like the scale test
 * world's big one (1,500 pins, 150 text labels, 150 paths, 86 regions and 36 journeys, the lines
 * wandering across the whole map), with no browser, and counts how many things each approach puts
 * on the page. The page count is the part that made zooming slow: Leaflet moves every marker on the
 * page at every zoom step and rewrites every SVG path.
 *
 *   apps/api/node_modules/.bin/tsx apps/web/scripts/map-bench.ts
 *
 * Three rows of numbers per zoom:
 *  - "before": everything the plan shows at the zoom is on the page.
 *  - "box": only what is near the screen by bounding box (the pins-and-boxes window of Milestone 95).
 *  - "outline": a line or area is kept only while its outline passes near the screen.
 * "SVG paths" counts the elements the old SVG renderer made: a path is its line plus a wide
 * invisible one for clicking (2), a region is 1, a journey is its line, its click line and a dot per
 * stop. With the canvas renderer none of these are elements at all; the shapes are drawn into one
 * canvas, and only those near the screen are even added to it.
 */
import { performance } from 'node:perf_hooks';
import type { FeatureKind, MapPoint } from '@atlas/shared';
import {
  featureBox,
  featureShape,
  NEAR_SCREEN,
  nearScreen,
  padBox,
  planVisibility,
  type Box,
  type PlanContext,
  type PlanItem,
  type ShapeGeometry,
} from '../src/lib/map-visibility';

const SIZE = { width: 1272, height: 850 };
const FIT_ZOOM = 0;
const SCREEN = { width: 1400, height: 900 };

let seed = 11;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const gauss = () => (rand() + rand() + rand() + rand() - 2) / 2;

const items: PlanItem[] = [];
const boxes = new Map<string, Box>();
const shapes = new Map<string, ShapeGeometry>();
const kinds = new Map<string, FeatureKind>();
const stops = new Map<string, number>();
const add = (id: string, kind: FeatureKind, points: MapPoint[], minZoom = 0) => {
  items.push({ id, kind, layerId: null, minZoom, point: points[0]! });
  boxes.set(id, featureBox(kind, points, SIZE));
  kinds.set(id, kind);
  stops.set(id, points.length);
  const shape = featureShape(kind, points, SIZE);
  if (shape) shapes.set(id, shape);
};
const clumps = Array.from({ length: 25 }, () => [0.1 + rand() * 0.8, 0.1 + rand() * 0.8]);
const clamp = (n: number) => Math.min(0.999, Math.max(0.001, n));
const randomPoints = (min: number, max: number): MapPoint[] =>
  Array.from({ length: min + Math.floor(rand() * (max - min + 1)) }, () => [rand(), rand()]);

for (let i = 0; i < 1500; i++) {
  const [cx, cy] = clumps[i % clumps.length]!;
  add(
    `pin${i}`,
    'pin',
    [[clamp(cx! + gauss() * 0.05), clamp(cy! + gauss() * 0.05)]],
    [0, 0, 0, 1, 2, 3][i % 6],
  );
}
for (let i = 0; i < 150; i++) add(`label${i}`, 'label', [[rand(), rand()]]);
for (let i = 0; i < 150; i++) add(`path${i}`, 'path', randomPoints(3, 8));
for (let i = 0; i < 86; i++) add(`region${i}`, 'region', randomPoints(4, 9));
for (let i = 0; i < 36; i++) add(`journey${i}`, 'journey', randomPoints(3, 6));

/** The elements the SVG renderer made for the shapes among these ids. */
function svgPaths(ids: string[]): number {
  let count = 0;
  for (const id of ids) {
    const kind = kinds.get(id);
    if (kind === 'path') count += 2;
    else if (kind === 'region') count += 1;
    else if (kind === 'journey') count += 2 + stops.get(id)!;
  }
  return count;
}
const labelsIn = (ids: string[]) => ids.filter((id) => kinds.get(id) === 'label').length;
const shapesIn = (ids: string[]) =>
  ids.filter((id) => {
    const kind = kinds.get(id);
    return kind === 'path' || kind === 'region' || kind === 'journey';
  });

const ctxAt = (zoom: number): PlanContext => ({
  zoom,
  fitZoom: FIT_ZOOM,
  maxZoom: 3,
  hiddenLayers: new Set(),
  selectedId: null,
  ...SIZE,
  radiusPx: 34,
});

/** The screen at a zoom, centred on one of the clumps. */
function screenAt(zoom: number): Box {
  const scale = 2 ** zoom;
  const [cx, cy] = clumps[3]!;
  const [x, y] = [cx! * SIZE.width, cy! * SIZE.height];
  return {
    south: -y - SCREEN.height / 2 / scale,
    north: -y + SCREEN.height / 2 / scale,
    west: x - SCREEN.width / 2 / scale,
    east: x + SCREEN.width / 2 / scale,
  };
}

/** Median of a few runs, in milliseconds. */
function time(run: () => unknown, runs = 25): number {
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    run();
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b)[Math.floor(runs / 2)]!;
}

const pad = (value: string | number, width: number) => String(value).padStart(width);

console.log(
  `${items.filter((i) => i.kind === 'pin').length} pins, ${labelsIn(items.map((i) => i.id))} labels, ${shapesIn(items.map((i) => i.id)).length} paths, regions and journeys, fit zoom ${FIT_ZOOM}\n`,
);
console.log(
  [
    'zoom',
    'pins/clusters',
    'shapes before',
    'box',
    'outline',
    'SVG paths before',
    'box',
    'outline',
    'labels before',
    'near',
    'plan ms',
    'near ms',
  ].join(' | '),
);
for (const zoom of [-1, 0, 1, 2, 3]) {
  const ctx = ctxAt(zoom);
  const plan = planVisibility(items, ctx);
  const area = padBox(screenAt(zoom), NEAR_SCREEN);
  const byBox = nearScreen(plan, boxes, area, SIZE, null);
  const byOutline = nearScreen(plan, boxes, area, SIZE, null, shapes);
  const planMs = time(() => planVisibility(items, ctx));
  const nearMs = time(() => nearScreen(plan, boxes, area, SIZE, null, shapes));
  console.log(
    [
      pad(zoom, 4),
      pad(`${byOutline.pins.length + byOutline.clusters.length}/${plan.clusters.length}`, 13),
      pad(shapesIn(plan.others).length, 13),
      pad(shapesIn(byBox.others).length, 3),
      pad(shapesIn(byOutline.others).length, 7),
      pad(svgPaths(plan.others), 16),
      pad(svgPaths(byBox.others), 3),
      pad(svgPaths(byOutline.others), 7),
      pad(labelsIn(plan.others), 13),
      pad(labelsIn(byOutline.others), 4),
      pad(planMs.toFixed(2), 7),
      pad(nearMs.toFixed(3), 7),
    ].join(' | '),
  );
}

// A step below the whole-map view, where the old rule hid every pin.
const below = planVisibility(items, ctxAt(FIT_ZOOM - 1));
console.log(
  `\nOne step below the whole-map view: ${below.clusters.length} pin groups and ${below.others.length} lines, areas and labels are drawn (before the fix: 0 pins).`,
);

/*
 * Milestone 102: what a zoom step costs the page. Group badges used to be page markers (one built,
 * with its hover card, and added for every group at every zoom level, the old ones removed); now
 * they are drawn on the shared canvas, and the last few zoom levels' plans are kept. A lone pin is
 * still a page marker. Counted over a slow zoom in and back out, 0.25 of a level at a time.
 */
console.log('\nZoom steps, 0 to 2 and back in quarter levels (page markers made or removed):');
const stepZooms = [
  0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 1.75, 1.5, 1.25, 1, 0.75, 0.5, 0.25, 0,
];
const before = { markersOnPage: 0, badges: 0, pinChurn: 0, planMs: 0, peakDom: 0 };
const after = { markersOnPage: 0, badges: 0, pinChurn: 0, planMs: 0, peakDom: 0 };
let previousPins = new Set<string>();
let previousBadges = new Set<string>();
const seenBadges = new Set<string>();
const planned = new Set<number>();
for (const zoom of stepZooms) {
  const ctx = ctxAt(zoom);
  const area = padBox(screenAt(zoom), NEAR_SCREEN);
  const start = performance.now();
  const plan = planVisibility(items, ctx);
  const planMs = performance.now() - start;
  const near = nearScreen(plan, boxes, area, SIZE, null, shapes);
  const pins = new Set(near.pins);
  const badges = new Set(near.clusters.map((c) => c.ids.join(',')));
  const pinChurn =
    [...pins].filter((id) => !previousPins.has(id)).length +
    [...previousPins].filter((id) => !pins.has(id)).length;
  // Before: every badge is a fresh marker at every level, and the last level's all go.
  const badgeChurn = badges.size + previousBadges.size;
  before.badges += badgeChurn;
  before.pinChurn += pinChurn;
  before.planMs += planMs;
  before.peakDom = Math.max(before.peakDom, pins.size + badges.size);
  // After: no badge is a page marker; a level seen before is not planned again.
  after.pinChurn += pinChurn;
  after.planMs += planned.has(zoom) ? 0 : planMs;
  after.peakDom = Math.max(after.peakDom, pins.size);
  planned.add(zoom);
  for (const key of badges) seenBadges.add(key);
  previousPins = pins;
  previousBadges = badges;
}
console.log(
  `  before: ${before.badges} badge markers built or removed + ${before.pinChurn} lone pins added or removed, most on the page at once ${before.peakDom}, planning ${before.planMs.toFixed(1)} ms in all`,
);
console.log(
  `  after:  0 badge markers (${seenBadges.size} distinct badges are painted on the canvas) + ${after.pinChurn} lone pins added or removed, most on the page at once ${after.peakDom}, planning ${after.planMs.toFixed(1)} ms in all`,
);
