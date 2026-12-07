import { describe, expect, it } from 'vitest';
import {
  chooseMotion,
  isPlainClick,
  clampRect,
  coverAspect,
  easeInOutCubic,
  findSpot,
  interpolateRect,
  parseMapPath,
  rectTransform,
  screenRect,
  spotVisible,
  spotZoom,
  transformCss,
  transitionDirection,
  type FogView,
} from './map-transition';

const container = { width: 800, height: 600 };
// A map 1000 px wide, drawn at 0.5 scale and shifted 10 px right.
const project = ([x, y]: [number, number]) => ({ x: x * 500 + 10, y: y * 400 });

describe('screenRect', () => {
  it('covers the corners of a region', () => {
    const rect = screenRect(
      [
        [0.2, 0.2],
        [0.6, 0.5],
      ],
      project,
      container,
    )!;
    expect(rect.x).toBeCloseTo(110);
    expect(rect.y).toBeCloseTo(80);
    expect(rect.width).toBeCloseTo(200);
    expect(rect.height).toBeCloseTo(120);
  });

  it('gives a pin a rectangle of its own, centred on it', () => {
    const rect = screenRect([[0.5, 0.5]], project, container, 80)!;
    expect(rect.width).toBe(80);
    expect(rect.height).toBe(80);
    expect(rect.x + 40).toBeCloseTo(260);
    expect(rect.y + 40).toBeCloseTo(200);
  });

  it('keeps a spot at the edge inside the container', () => {
    const rect = screenRect([[1, 1]], project, container, 80)!;
    expect(rect.x + rect.width).toBeLessThanOrEqual(container.width);
    expect(rect.y + rect.height).toBeLessThanOrEqual(container.height);
    expect(rect.x).toBeGreaterThanOrEqual(0);
  });

  it('has no rectangle for a spot that is out of view', () => {
    expect(screenRect([[3, 0.5]], project, container)).toBeNull();
    expect(screenRect([[-3, 0.5]], project, container)).toBeNull();
  });

  it('answers null when there is nothing to measure', () => {
    expect(screenRect([], project, container)).toBeNull();
    expect(screenRect([[0.5, 0.5]], project, { width: 0, height: 600 })).toBeNull();
    expect(screenRect([[0.5, 0.5]], () => ({ x: NaN, y: 0 }), container)).toBeNull();
  });
});

describe('clampRect and coverAspect', () => {
  it('shrinks and shifts a rectangle that sticks out', () => {
    expect(clampRect({ x: -50, y: 500, width: 100, height: 200 }, container)).toEqual({
      x: 0,
      y: 400,
      width: 100,
      height: 200,
    });
    expect(clampRect({ x: 0, y: 0, width: 2000, height: 100 }, container).width).toBe(800);
  });

  it('gives a spot the container shape around its centre', () => {
    const grown = coverAspect({ x: 300, y: 250, width: 80, height: 80 }, container);
    expect(grown.width / grown.height).toBeCloseTo(800 / 600);
    expect(grown.x + grown.width / 2).toBeCloseTo(340);
    expect(grown.y + grown.height / 2).toBeCloseTo(290);
  });

  it('keeps the container shape even in a corner', () => {
    const grown = coverAspect({ x: 0, y: 0, width: 40, height: 400 }, container);
    expect(grown.width / grown.height).toBeCloseTo(800 / 600);
    expect(grown.x).toBeGreaterThanOrEqual(0);
    expect(grown.x + grown.width).toBeLessThanOrEqual(800 + 1e-9);
    expect(grown.y + grown.height).toBeLessThanOrEqual(600 + 1e-9);
  });
});

describe('transforms and interpolation', () => {
  it('maps a full box onto a rectangle', () => {
    const t = rectTransform({ x: 100, y: 50, width: 400, height: 300 }, container);
    expect(t).toEqual({ x: 100, y: 50, scaleX: 0.5, scaleY: 0.5 });
    expect(transformCss(t)).toBe('translate(100.00px, 50.00px) scale(0.5000, 0.5000)');
  });

  it('moves a rectangle between two others', () => {
    const a = { x: 0, y: 0, width: 100, height: 100 };
    const b = { x: 100, y: 200, width: 300, height: 100 };
    expect(interpolateRect(a, b, 0)).toEqual(a);
    expect(interpolateRect(a, b, 1)).toEqual(b);
    expect(interpolateRect(a, b, 0.5)).toEqual({ x: 50, y: 100, width: 200, height: 100 });
  });

  it('eases from 0 to 1 and stays within them', () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5);
    expect(easeInOutCubic(0.25)).toBeLessThan(0.25);
  });
});

describe('spotZoom', () => {
  const base = { container, current: 0, max: 3 };
  it('zooms a little way into a pin', () => {
    expect(spotZoom({ ...base, extent: { width: 0, height: 0 } })).toBe(1.5);
  });
  it('zooms until the area fills the chosen share of the container', () => {
    // 200 px wide at zoom 0; 45% of 800 is 360, so about 0.85 levels in.
    expect(spotZoom({ ...base, extent: { width: 200, height: 50 } })).toBeCloseTo(
      Math.log2(360 / 200),
    );
  });
  it('never zooms out, past the limit, or by more than the step', () => {
    expect(spotZoom({ ...base, current: 1, extent: { width: 4000, height: 3000 } })).toBe(1);
    expect(spotZoom({ ...base, current: 2.5, extent: { width: 0, height: 0 } })).toBe(3);
    expect(spotZoom({ ...base, extent: { width: 1, height: 1 } })).toBe(3);
    expect(spotZoom({ ...base, max: 10, extent: { width: 1, height: 1 } })).toBe(3);
  });
});

describe('transitionDirection', () => {
  const base = {
    fromId: 'world',
    fromParentId: null,
    toId: 'city',
    toParentId: 'world',
    leavingSpot: true,
    arrivingSpot: false,
  };
  it('goes down into a map inside the one being left', () => {
    expect(transitionDirection(base)).toBe('down');
  });
  it('goes up to the map this one sits inside', () => {
    expect(
      transitionDirection({
        fromId: 'city',
        fromParentId: 'world',
        toId: 'world',
        toParentId: null,
        leavingSpot: false,
        arrivingSpot: true,
      }),
    ).toBe('up');
  });
  it('does nothing when the spot is unknown', () => {
    expect(transitionDirection({ ...base, leavingSpot: false })).toBeNull();
    expect(
      transitionDirection({
        fromId: 'city',
        fromParentId: 'world',
        toId: 'world',
        toParentId: null,
        leavingSpot: true,
        arrivingSpot: false,
      }),
    ).toBeNull();
  });
  it('does nothing between maps that are not parent and child', () => {
    expect(transitionDirection({ ...base, toParentId: 'elsewhere' })).toBeNull();
    expect(transitionDirection({ ...base, toId: 'world', toParentId: null })).toBeNull();
  });
  it('lets a map that links both ways go down from the parent, up from the child', () => {
    const both = { leavingSpot: true, arrivingSpot: true };
    expect(transitionDirection({ ...base, ...both })).toBe('down');
    expect(
      transitionDirection({
        fromId: 'city',
        fromParentId: 'world',
        toId: 'world',
        toParentId: null,
        ...both,
      }),
    ).toBe('up');
  });
});

describe('parseMapPath', () => {
  it('reads app and wiki addresses', () => {
    expect(parseMapPath('/w/aerth/atlas/abc')).toEqual({ scope: '/w/aerth', id: 'abc' });
    expect(parseMapPath('/wiki/aerth/maps/abc/')).toEqual({ scope: '/wiki/aerth', id: 'abc' });
    expect(parseMapPath('/maps/abc')).toEqual({ scope: '', id: 'abc' });
  });
  it('ignores other pages', () => {
    expect(parseMapPath('/w/aerth/atlas')).toBeNull();
    expect(parseMapPath('/w/aerth/codex/abc')).toBeNull();
    expect(parseMapPath('/w/aerth/atlas/abc/extra')).toBeNull();
  });
});

describe('findSpot', () => {
  const f = (id: string, linkMapId: string | null, kind: 'pin' | 'reveal' = 'pin') => ({
    id,
    kind,
    linkMapId,
    points: [[0.5, 0.5]] as [number, number][],
  });
  it('finds the feature that opens a map, preferring the one asked for', () => {
    const list = [f('b', 'city'), f('a', 'city'), f('c', 'port')];
    expect(findSpot(list, 'city', 'b')!.id).toBe('b');
    expect(findSpot(list, 'city')!.id).toBe('a');
    expect(findSpot(list, 'port', 'b')!.id).toBe('c');
  });
  it('is null without a linked, drawable feature', () => {
    expect(findSpot([f('a', null)], 'city')).toBeNull();
    expect(findSpot([f('a', 'city', 'reveal')], 'city')).toBeNull();
    expect(findSpot([{ ...f('a', 'city'), points: [] }], 'city')).toBeNull();
  });
});

describe('spotVisible under fog', () => {
  const pin: [number, number][] = [[0.5, 0.5]];
  const region: [number, number][] = [
    [0.2, 0.2],
    [0.8, 0.2],
    [0.8, 0.8],
    [0.2, 0.8],
  ];
  const none: FogView = { applies: false, reveals: null };
  const unknown: FogView = { applies: true, reveals: null };
  const around = (cx: number, cy: number): [number, number][] => [
    [cx - 0.1, cy - 0.1],
    [cx + 0.1, cy - 0.1],
    [cx + 0.1, cy + 0.1],
    [cx - 0.1, cy + 0.1],
  ];

  it('allows anything without fog, and nothing without points', () => {
    expect(spotVisible(region, none)).toBe(true);
    expect(spotVisible([], none)).toBe(false);
  });
  it('allows a pin when the viewer cannot see the fog (the server sent it, so it is revealed)', () => {
    expect(spotVisible(pin, unknown)).toBe(true);
  });
  it('does not animate toward an area when the viewer cannot tell how much of it is revealed', () => {
    expect(spotVisible(region, unknown)).toBe(false);
  });
  it('allows an area whose middle is revealed, and refuses one whose middle is fogged', () => {
    expect(spotVisible(region, { applies: true, reveals: [around(0.5, 0.5)] })).toBe(true);
    expect(spotVisible(region, { applies: true, reveals: [around(0.15, 0.15)] })).toBe(false);
    expect(spotVisible(region, { applies: true, reveals: [] })).toBe(false);
  });
});

describe('isPlainClick', () => {
  const click = {
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
  };
  it('is a plain left click only', () => {
    expect(isPlainClick(click)).toBe(true);
    expect(isPlainClick({ ...click, button: 1 })).toBe(false);
    expect(isPlainClick({ ...click, ctrlKey: true })).toBe(false);
    expect(isPlainClick({ ...click, metaKey: true })).toBe(false);
    expect(isPlainClick({ ...click, shiftKey: true })).toBe(false);
    expect(isPlainClick({ ...click, defaultPrevented: true })).toBe(false);
  });
});

describe('chooseMotion', () => {
  it('zooms, fades for reduced motion, or does nothing', () => {
    expect(chooseMotion({ direction: 'down', reducedMotion: false })).toBe('zoom');
    expect(chooseMotion({ direction: 'up', reducedMotion: true })).toBe('fade');
    expect(chooseMotion({ direction: null, reducedMotion: false })).toBe('none');
  });
});
