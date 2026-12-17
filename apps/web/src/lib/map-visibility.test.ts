import { describe, expect, it } from 'vitest';
import type { FeatureKind } from '@atlas/shared';
import {
  boxHolds,
  clusterBadge,
  boxesOverlap,
  featureBox,
  featureShape,
  NEAR_SCREEN,
  nearScreen,
  padBox,
  planVisibility,
  segmentTouchesBox,
  shapeTouchesBox,
  shownAtZoom,
  type Box,
  type PlanContext,
  type PlanItem,
  ZoomCache,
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

describe('outlines', () => {
  const area: Box = { south: -300, north: -100, west: 100, east: 300 };

  it('tests a line against a box by where it passes, not by its own box', () => {
    expect(segmentTouchesBox([-500, 0], [0, 400], area)).toBe(true); // crosses the middle
    expect(segmentTouchesBox([-200, 0], [-200, 50], area)).toBe(false); // stops short
    expect(segmentTouchesBox([-150, 150], [-250, 250], area)).toBe(true); // wholly inside
    expect(segmentTouchesBox([0, 0], [-1000, 90], area)).toBe(false); // runs alongside
    expect(segmentTouchesBox([-100, 0], [-100, 400], area)).toBe(true); // along the edge
    expect(segmentTouchesBox([-50, 0], [-50, 400], area)).toBe(false); // parallel, outside
  });

  it('keeps an area that covers the box, or whose name falls in it, but not one that is apart', () => {
    const big = featureShape(
      'region',
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
      SIZE,
    )!;
    // No edge comes near the box, but the box is inside the area.
    expect(shapeTouchesBox(big, { south: -3100, north: -2900, west: 3900, east: 4100 })).toBe(true);
    const small = featureShape(
      'region',
      [
        [0.5, 0.5],
        [0.6, 0.5],
        [0.55, 0.6],
      ],
      SIZE,
    )!;
    expect(shapeTouchesBox(small, { south: -300, north: -100, west: 100, east: 300 })).toBe(false);
    expect(shapeTouchesBox(small, { south: -3100, north: -2900, west: 4000, east: 4200 })).toBe(
      true,
    );
    // A C-shaped area whose centre of mass lies in the notch still keeps its name on screen.
    const c = featureShape(
      'region',
      [
        [0, 0],
        [1, 0],
        [1, 0.3],
        [0.3, 0.3],
        [0.3, 0.7],
        [1, 0.7],
        [1, 1],
        [0, 1],
      ],
      SIZE,
    )!;
    const [lat, lng] = c.anchor!;
    const notch: Box = { south: lat - 10, north: lat + 10, west: lng - 10, east: lng + 10 };
    expect(shapeTouchesBox(c, notch)).toBe(true);
  });

  it('tests a circle by the nearest point of the box', () => {
    const circle = featureShape(
      'circle',
      [
        [0.5, 0.5],
        [0.55, 0.5],
      ],
      SIZE,
    )!; // centre (4000, -3000), radius 400
    expect(shapeTouchesBox(circle, { south: -3100, north: -2900, west: 3900, east: 4100 })).toBe(
      true,
    );
    expect(shapeTouchesBox(circle, { south: -3100, north: -2900, west: 4300, east: 4600 })).toBe(
      true,
    );
    expect(shapeTouchesBox(circle, { south: -3100, north: -2900, west: 4500, east: 4700 })).toBe(
      false,
    );
    // Its box corner is within reach of the box, but the circle is not.
    expect(shapeTouchesBox(circle, { south: -2600, north: -2500, west: 4350, east: 4500 })).toBe(
      false,
    );
  });

  it('has no outline for a pin or a label', () => {
    expect(featureShape('pin', [[0.5, 0.5]], SIZE)).toBeNull();
    expect(featureShape('label', [[0.5, 0.5]], SIZE)).toBeNull();
  });
});

describe('nearScreen with outlines', () => {
  const items: PlanItem[] = [];
  const boxes = new Map<string, Box>();
  const shapes = new Map<string, NonNullable<ReturnType<typeof featureShape>>>();
  const add = (id: string, kind: FeatureKind, points: [number, number][]) => {
    items.push({ id, kind, layerId: null, minZoom: 0, point: points[0]! });
    boxes.set(id, featureBox(kind, points, SIZE));
    const shape = featureShape(kind, points, SIZE);
    if (shape) shapes.set(id, shape);
  };
  // A road from the top-left to the bottom-right corner: its box is the whole map, but it only
  // passes near the screen at the middle. A second road runs corner to corner the other way.
  add('road', 'path', [
    [0, 0],
    [1, 1],
  ]);
  add('road2', 'path', [
    [0, 1],
    [1, 0],
  ]);
  add('border', 'region', [
    [0.05, 0.05],
    [0.95, 0.05],
    [0.95, 0.95],
    [0.05, 0.95],
  ]);
  add('inside', 'label', [[0.5, 0.5]]);
  add('far-label', 'label', [[0.05, 0.9]]);
  add('hill', 'circle', [
    [0.9, 0.1],
    [0.95, 0.1],
  ]);
  const plan = planVisibility(items, ctx({ zoom: 1 }));
  // A 1200 x 800 screen at zoom 1 (600 x 400 map units), in the upper right of the map.
  const upperRight: Box = { south: -1000, north: -600, west: 6800, east: 7400 };
  const area = padBox(upperRight, NEAR_SCREEN);

  it('drops a long line whose box meets the screen but whose path does not', () => {
    const boxOnly = nearScreen(plan, boxes, area, SIZE, null);
    expect(boxOnly.others).toContain('road');
    const exact = nearScreen(plan, boxes, area, SIZE, null, shapes);
    expect(exact.others).not.toContain('road');
    expect(exact.others).toContain('road2'); // this one does cross the corner
    expect(exact.others).not.toContain('inside');
    expect(exact.others).not.toContain('far-label');
    expect(exact.others).toContain('hill');
    // The border runs round the map edge; its right edge is at x = 7600, which is near.
    expect(exact.others).toContain('border');
  });

  it('keeps an area that surrounds the screen and drops one whose outline is far from it', () => {
    const middle = padBox({ south: -3200, north: -2800, west: 3700, east: 4300 }, NEAR_SCREEN);
    const near = nearScreen(plan, boxes, middle, SIZE, null, shapes);
    expect(near.others).toContain('road');
    expect(near.others).toContain('inside');
    expect(near.others).toContain('border'); // the screen is inside it
    expect(near.others).not.toContain('hill');
    expect(near.others).not.toContain('far-label');
  });

  it('always keeps the selected line, wherever it is', () => {
    const exact = nearScreen(plan, boxes, area, SIZE, 'road', shapes);
    expect(exact.others).toContain('road');
  });

  it('puts a few of a scale-test style map on the page when zoomed in', () => {
    let seed = 5;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const many: PlanItem[] = [];
    const manyBoxes = new Map<string, Box>();
    const manyShapes = new Map<string, NonNullable<ReturnType<typeof featureShape>>>();
    for (let i = 0; i < 236; i++) {
      const kind: FeatureKind = i % 3 ? 'path' : 'region';
      const count = 4 + (i % 5);
      const points: [number, number][] = Array.from({ length: count }, () => [rand(), rand()]);
      many.push({ id: `s${i}`, kind, layerId: null, minZoom: 0, point: points[0]! });
      manyBoxes.set(`s${i}`, featureBox(kind, points, SIZE));
      manyShapes.set(`s${i}`, featureShape(kind, points, SIZE)!);
    }
    const manyPlan = planVisibility(many, ctx({ zoom: 1 }));
    const nearArea = padBox({ south: -3050, north: -2950, west: 3925, east: 4075 }, NEAR_SCREEN);
    const byBox = nearScreen(manyPlan, manyBoxes, nearArea, SIZE, null).others.length;
    const byOutline = nearScreen(manyPlan, manyBoxes, nearArea, SIZE, null, manyShapes).others
      .length;
    expect(byOutline).toBeLessThan(byBox * 0.5);
    // What the outline test drops is never on the screen: every one it keeps is a real crossing.
    for (const id of nearScreen(manyPlan, manyBoxes, nearArea, SIZE, null, manyShapes).others) {
      expect(shapeTouchesBox(manyShapes.get(id)!, nearArea)).toBe(true);
    }
  });
});

describe('ZoomCache', () => {
  it('hands back what was kept for a zoom, and nothing for a zoom not seen', () => {
    const cache = new ZoomCache<string>();
    expect(cache.get(1)).toBeUndefined();
    cache.set(1, 'one');
    cache.set(1.25, 'one and a quarter');
    expect(cache.get(1)).toBe('one');
    expect(cache.get(1.25)).toBe('one and a quarter');
    expect(cache.size).toBe(2);
  });

  it('drops the level not used for longest once it is full', () => {
    const cache = new ZoomCache<number>(3);
    for (const zoom of [0, 1, 2]) cache.set(zoom, zoom);
    // Using 0 again makes 1 the oldest.
    expect(cache.get(0)).toBe(0);
    cache.set(3, 3);
    expect(cache.size).toBe(3);
    expect(cache.get(1)).toBeUndefined();
    expect(cache.get(0)).toBe(0);
    expect(cache.get(2)).toBe(2);
    expect(cache.get(3)).toBe(3);
  });

  it('replaces a level that is set again, and can be emptied', () => {
    const cache = new ZoomCache<string>(2);
    cache.set(1, 'a');
    cache.set(1, 'b');
    expect(cache.size).toBe(1);
    expect(cache.get(1)).toBe('b');
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get(1)).toBeUndefined();
  });

  it('keeps a level whose plan is falsy-looking but present', () => {
    const cache = new ZoomCache<number>();
    cache.set(2, 0);
    expect(cache.get(2)).toBe(0);
  });
});

describe('clusterBadge', () => {
  it('writes the count in full, smaller as it gets longer, so it fits the badge', () => {
    expect(clusterBadge(2)).toEqual({ text: '2', fontPx: 13 });
    expect(clusterBadge(99)).toEqual({ text: '99', fontPx: 13 });
    expect(clusterBadge(100)).toEqual({ text: '100', fontPx: 11 });
    expect(clusterBadge(999).fontPx).toBe(11);
    expect(clusterBadge(1500)).toEqual({ text: '1500', fontPx: 9 });
  });
});

describe('a plan is the same every time it is worked out', () => {
  // What the zoom cache relies on: a level's plan can be kept and reused without going stale.
  it('groups the same way for the same zoom, and differently for another', () => {
    const items = Array.from({ length: 60 }, (_, i) =>
      item(`p${i}`, { point: [(i % 10) / 10 + 0.001 * i, Math.floor(i / 10) / 6 + 0.001] }),
    );
    const far = planVisibility(items, ctx({ zoom: -6 }));
    const again = planVisibility(items, ctx({ zoom: -6 }));
    expect(again).toEqual(far);
    const closer = planVisibility(items, ctx({ zoom: 1 }));
    expect(closer.clusters.length).toBeGreaterThan(far.clusters.length);
  });
});
