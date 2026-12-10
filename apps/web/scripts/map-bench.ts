/*
 * Times the map's "what is drawn at this zoom" work on a crowded map (1,500 pins and 400 shapes,
 * in clumps like the scale test world), with no browser, and counts how many things each approach
 * puts on the page. The page count is the part that made zooming slow: Leaflet moves every marker
 * on the page at every zoom step.
 *
 *   apps/api/node_modules/.bin/tsx apps/web/scripts/map-bench.ts
 *
 * "Before" is what the map did: every pin or cluster and every shape shown at the zoom is on the
 * page. "After" is `nearScreen`: only those within the screen and a half-screen margin.
 */
import { performance } from 'node:perf_hooks';
import type { FeatureKind } from '@atlas/shared';
import {
  featureBox,
  NEAR_SCREEN,
  nearScreen,
  padBox,
  planVisibility,
  type Box,
  type PlanContext,
  type PlanItem,
} from '../src/lib/map-visibility';

const SIZE = { width: 12000, height: 8000 };
const FIT_ZOOM = -3;
const SCREEN = { width: 1400, height: 900 };

let seed = 11;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const gauss = () => (rand() + rand() + rand() + rand() - 2) / 2;

const items: PlanItem[] = [];
const boxes = new Map<string, Box>();
const add = (id: string, kind: FeatureKind, points: [number, number][], minZoom = 0) => {
  items.push({ id, kind, layerId: null, minZoom, point: points[0]! });
  boxes.set(id, featureBox(kind, points, SIZE));
};
const clumps = Array.from({ length: 25 }, () => [0.1 + rand() * 0.8, 0.1 + rand() * 0.8]);
const clamp = (n: number) => Math.min(0.999, Math.max(0.001, n));
for (let i = 0; i < 1500; i++) {
  const [cx, cy] = clumps[i % clumps.length]!;
  add(
    `pin${i}`,
    'pin',
    [[clamp(cx! + gauss() * 0.05), clamp(cy! + gauss() * 0.05)]],
    i % 5 ? 0 : 2,
  );
}
for (let i = 0; i < 400; i++) {
  const [x, y] = [rand() * 0.95, rand() * 0.95];
  add(`shape${i}`, i % 2 ? 'path' : 'region', [
    [x, y],
    [x + 0.02, y + 0.015],
    [x + 0.005, y + 0.03],
  ]);
}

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

console.log(
  `${items.filter((i) => i.kind === 'pin').length} pins, ${items.filter((i) => i.kind !== 'pin').length} shapes, fit zoom ${FIT_ZOOM}\n`,
);
console.log(
  'zoom | on the page before | on the page after | plan ms (a zoom step) | near-screen ms (a pan step)',
);
for (const zoom of [-4, -3, -2, -1, 0, 1, 2, 3]) {
  if (zoom < FIT_ZOOM - 1) continue;
  const ctx = ctxAt(zoom);
  const plan = planVisibility(items, ctx);
  const before = plan.clusters.length + plan.others.length;
  const area = padBox(screenAt(zoom), NEAR_SCREEN);
  const near = nearScreen(plan, boxes, area, SIZE, null);
  const after = near.pins.length + near.clusters.length + near.others.length;
  const planMs = time(() => planVisibility(items, ctx));
  const nearMs = time(() => nearScreen(plan, boxes, area, SIZE, null));
  console.log(
    `${String(zoom).padStart(4)} | ${String(before).padStart(19)} | ${String(after).padStart(17)} | ${planMs.toFixed(2).padStart(21)} | ${nearMs.toFixed(3).padStart(27)}`,
  );
}

// A step below the whole-map view, where the old rule hid every pin.
const below = planVisibility(items, ctxAt(FIT_ZOOM - 1));
console.log(
  `\nOne step below the whole-map view: ${below.clusters.length} pin groups and ${below.others.length} shapes are drawn (before the fix: 0 pins).`,
);
