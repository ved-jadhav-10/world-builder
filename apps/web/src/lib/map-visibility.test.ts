import { describe, expect, it } from 'vitest';
import type { FeatureKind } from '@atlas/shared';
import {
  boxHolds,
  boxesOverlap,
  featureBox,
  NEAR_SCREEN,
  nearScreen,
  padBox,
  planVisibility,
  shownAtZoom,
  type Box,
  type PlanContext,
  type PlanItem,
} from './map-visibility';

const SIZE = { width: 8000, height: 6000 };

const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({
  zoom: -2,
  fitZoom: -2,
  maxZoom: 3,
  hiddenLayers: new Set(),
  selectedId: null,
  ...SIZE,
  radiusPx: 34,
  ...over,
});

const item = (id: string, over: Partial<PlanItem> = {}): PlanItem => ({
  id,
  kind: 'pin',
  layerId: null,
  minZoom: 0,
  point: [0.5, 0.5],
  ...over,
});

describe('shownAtZoom', () => {
  it('keeps a feature with no minimum zoom at any zoom, even below the whole-map view', () => {
    const always = item('a', { minZoom: 0 });
    for (const zoom of [-3, -2.5, -2, -1, 0, 3]) {
      expect(shownAtZoom(always, ctx({ zoom })), `zoom ${zoom}`).toBe(true);
    }
  });

  it('holds back a feature with a minimum zoom until the map is zoomed in that far', () => {
    const later = item('a', { minZoom: 2 });
    expect(shownAtZoom(later, ctx({ zoom: -3 }))).toBe(false);
    expect(shownAtZoom(later, ctx({ zoom: -2 }))).toBe(false);
    expect(shownAtZoom(later, ctx({ zoom: -0.5 }))).toBe(false);
    expect(shownAtZoom(later, ctx({ zoom: 0 }))).toBe(true);
    expect(shownAtZoom(later, ctx({ zoom: 2 }))).toBe(true);
    // Counted from where the map fits the screen, not from zoom 0.
    expect(shownAtZoom(later, ctx({ zoom: 1.9, fitZoom: 0 }))).toBe(false);
    expect(shownAtZoom(later, ctx({ zoom: 2, fitZoom: 0 }))).toBe(true);
  });

  it('hides what is on a switched-off layer, except the selected feature', () => {
    const onLayer = item('a', { layerId: 'l1' });
    const hidden = new Set(['l1']);
    expect(shownAtZoom(onLayer, ctx({ hiddenLayers: hidden }))).toBe(false);
    expect(shownAtZoom(onLayer, ctx({ hiddenLayers: new Set(['other']) }))).toBe(true);
    expect(shownAtZoom(onLayer, ctx({ hiddenLayers: hidden, selectedId: 'a' }))).toBe(true);
    expect(shownAtZoom(item('a', { minZoom: 5 }), ctx({ selectedId: 'a' }))).toBe(true);
  });
});

describe('planVisibility', () => {
  it('shows pins below the whole-map view, grouped, and sorts shapes apart from pins', () => {
    const items = [
      item('p1', { point: [0.2, 0.2] }),
      item('p2', { point: [0.2001, 0.2001] }),
      item('p3', { point: [0.9, 0.9] }),
      item('road', { kind: 'path', point: [0.1, 0.1] }),
      item('late', { minZoom: 3, point: [0.4, 0.4] }),
    ];
    const plan = planVisibility(items, ctx({ zoom: -3 }));
    expect(plan.others).toEqual(['road']);
    expect(plan.clusters.map((c) => c.ids)).toEqual([['p1', 'p2'], ['p3']]);
  });

  it('keeps the selected pin on its own and stops grouping at the deepest zoom', () => {
    const items = [item('p1', { point: [0.2, 0.2] }), item('p2', { point: [0.2001, 0.2001] })];
    const selected = planVisibility(items, ctx({ zoom: -3, selectedId: 'p1' }));
    expect(selected.clusters.map((c) => c.ids)).toEqual([['p1'], ['p2']]);
    const deepest = planVisibility(items, ctx({ zoom: 3 }));
    expect(deepest.clusters.map((c) => c.ids)).toEqual([['p1'], ['p2']]);
  });

  it('leaves out hidden layers and features that are not due yet', () => {
    const items = [
      item('a', { layerId: 'off' }),
      item('b', { minZoom: 4, point: [0.7, 0.7] }),
      item('c', { point: [0.3, 0.3] }),
    ];
    const plan = planVisibility(items, ctx({ zoom: -2, hiddenLayers: new Set(['off']) }));
    expect(plan.clusters.flatMap((c) => c.ids)).toEqual(['c']);
  });
});

describe('boxes', () => {
  it('measures where features lie, with a circle reaching its radius every way', () => {
    expect(featureBox('pin', [[0.5, 0.25]], SIZE)).toEqual({
      south: -1500,
      north: -1500,
      west: 4000,
      east: 4000,
    });
    expect(
      featureBox(
        'path',
        [
          [0.25, 0.5],
          [0.75, 1],
        ],
        SIZE,
      ),
    ).toEqual({ south: -6000, north: -3000, west: 2000, east: 6000 });
    const circle = featureBox(
      'circle' as FeatureKind,
      [
        [0.5, 0.5],
        [0.6, 0.5],
      ],
      SIZE,
    );
    expect(circle).toEqual({ south: -3800, north: -2200, west: 3200, east: 4800 });
  });

  it('pads, overlaps and holds', () => {
    const box: Box = { south: -100, north: 0, west: 0, east: 200 };
    expect(padBox(box, 0.5)).toEqual({ south: -150, north: 50, west: -100, east: 300 });
    expect(boxesOverlap(box, { south: -50, north: 50, west: 150, east: 400 })).toBe(true);
    expect(boxesOverlap(box, { south: 10, north: 50, west: 0, east: 100 })).toBe(false);
    expect(boxHolds(padBox(box, 0.5), box)).toBe(true);
    expect(boxHolds(box, padBox(box, 0.5))).toBe(false);
  });
});

/** A map like the scale test's: many pins in a few clumps, and a few hundred shapes. */
function crowdedMap(pins = 1500, shapes = 400) {
  let seed = 7;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const items: PlanItem[] = [];
  const boxes = new Map<string, Box>();
  const add = (id: string, kind: FeatureKind, points: [number, number][]) => {
    items.push({ id, kind, layerId: null, minZoom: 0, point: points[0]! });
    boxes.set(id, featureBox(kind, points, SIZE));
  };
  for (let i = 0; i < pins; i++) add(`pin${i}`, 'pin', [[rand(), rand()]]);
  for (let i = 0; i < shapes; i++) {
    const [x, y] = [rand() * 0.95, rand() * 0.95];
    add(`shape${i}`, i % 2 ? 'path' : 'region', [
      [x, y],
      [x + 0.03, y + 0.02],
      [x + 0.01, y + 0.04],
    ]);
  }
  return { items, boxes };
}

describe('nearScreen', () => {
  const { items, boxes } = crowdedMap();
  const view = (zoom: number): Box => {
    // A 1200 x 800 screen at this zoom, centred on the middle of the map.
    const scale = 2 ** zoom;
    const halfW = 600 / scale;
    const halfH = 400 / scale;
    return {
      south: -3000 - halfH,
      north: -3000 + halfH,
      west: 4000 - halfW,
      east: 4000 + halfW,
    };
  };

  it('keeps most of a crowded map off the page when zoomed in', () => {
    const plan = planVisibility(items, ctx({ zoom: 1 }));
    const near = nearScreen(plan, boxes, padBox(view(1), NEAR_SCREEN), SIZE, null);
    const total = plan.clusters.length + plan.others.length;
    const drawn = near.pins.length + near.clusters.length + near.others.length;
    expect(total).toBeGreaterThan(1500);
    expect(drawn).toBeLessThan(total * 0.05);
    expect(drawn).toBeGreaterThan(0);
  });

  it('draws everything when the whole map is in view', () => {
    const plan = planVisibility(items, ctx({ zoom: -3 }));
    const everywhere = padBox({ south: -6000, north: 0, west: 0, east: 8000 }, NEAR_SCREEN);
    const near = nearScreen(plan, boxes, everywhere, SIZE, null);
    expect(near.pins.length + near.clusters.length).toBe(plan.clusters.length);
    expect(near.others.length).toBe(plan.others.length);
  });

  it('always keeps the selected feature, wherever it is', () => {
    const plan = planVisibility(items, ctx({ zoom: 2, selectedId: 'pin0' }));
    const tiny: Box = { south: 0, north: 1, west: 0, east: 1 };
    const near = nearScreen(plan, boxes, tiny, SIZE, 'pin0');
    expect(near.pins).toContain('pin0');
  });

  it('puts the same feature in the same place as the full plan says', () => {
    const plan = planVisibility(items, ctx({ zoom: 0 }));
    const area = padBox(view(0), NEAR_SCREEN);
    const near = nearScreen(plan, boxes, area, SIZE, null);
    const inPlan = new Set(plan.others);
    for (const id of near.others) expect(inPlan.has(id)).toBe(true);
    // Nothing near the screen is missed: every shape whose box meets the area is kept.
    const expected = plan.others.filter((id) => boxesOverlap(boxes.get(id)!, area));
    expect(near.others.sort()).toEqual(expected.sort());
  });
});
