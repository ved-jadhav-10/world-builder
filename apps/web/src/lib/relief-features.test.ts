import { describe, expect, it } from 'vitest';
import { HEIGHT_MAX, type MapFeature, type MapPoint } from '@atlas/shared';
import { arrowHeadPoints, circleOutline, linePositions, planFeatures } from './relief-features';
import { buildTerrain } from './relief-geometry';

const grid = buildTerrain(
  { width: 32, height: 16, data: new Uint16Array(32 * 16).fill(Math.round(HEIGHT_MAX * 0.6)) },
  { width: 1000, depth: 500, seaLevel: 0.2 },
);
const options = { grid, mapWidth: 2000, mapHeight: 1000 };

function feature(partial: Partial<MapFeature> & Pick<MapFeature, 'kind' | 'points'>): MapFeature {
  return {
    id: partial.id ?? 'f1',
    label: '',
    lineStyle: 'solid',
    pointDays: null,
    entity: null,
    ...partial,
  } as unknown as MapFeature;
}

describe('circleOutline', () => {
  it('is closed and every point is one radius from the centre, measured in pixels', () => {
    const centre: MapPoint = [0.5, 0.5];
    const rim: MapPoint = [0.6, 0.5];
    const ring = circleOutline(centre, rim, 2000, 1000);
    expect(ring[0]![0]).toBeCloseTo(ring[ring.length - 1]![0]);
    expect(ring[0]![1]).toBeCloseTo(ring[ring.length - 1]![1]);
    for (const [x, y] of ring) {
      expect(Math.hypot((x - 0.5) * 2000, (y - 0.5) * 1000)).toBeCloseTo(200, 3);
    }
  });

  it('stays on the map', () => {
    const ring = circleOutline([0.95, 0.95], [0.5, 0.5], 1000, 1000);
    for (const [x, y] of ring) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
    }
  });
});

describe('arrowHeadPoints', () => {
  it('puts the tip at the end and the wings behind it, either side of the line', () => {
    const [a, tip, b] = arrowHeadPoints([0.2, 0.5], [0.8, 0.5], 40, 1000, 1000) as [
      MapPoint,
      MapPoint,
      MapPoint,
    ];
    expect(tip).toEqual([0.8, 0.5]);
    expect(a[0]).toBeLessThan(0.8);
    expect(b[0]).toBeLessThan(0.8);
    expect(a[0]).toBeCloseTo(b[0]);
    expect(a[1]).toBeCloseTo(0.5 + (20 / 1000) * 1, 5);
    expect(b[1]).toBeCloseTo(0.5 - 20 / 1000, 5);
  });

  it('keeps the head short on a short arrow', () => {
    const [a, tip] = arrowHeadPoints([0.5, 0.5], [0.51, 0.5], 100, 1000, 1000) as [
      MapPoint,
      MapPoint,
      MapPoint,
    ];
    expect(tip[0] - a[0]).toBeLessThanOrEqual(0.01 * 0.6 + 1e-9);
  });
});

describe('planFeatures', () => {
  it('stands a pin and a text label as anchors on the ground', () => {
    const plan = planFeatures(
      [
        feature({ id: 'p', kind: 'pin', points: [[0.5, 0.5]] }),
        feature({ id: 't', kind: 'label', points: [[0.25, 0.75]], label: 'The Deep' }),
      ],
      options,
    );
    expect(plan.lines).toHaveLength(0);
    const [pin, text] = plan.anchors;
    expect(pin).toMatchObject({ featureId: 'p', role: 'pin' });
    expect(pin!.point[0]).toBeCloseTo(0);
    expect(pin!.point[2]).toBeCloseTo(0);
    expect(pin!.point[1]).toBeCloseTo(0.4 * 80, 0);
    expect(text).toMatchObject({ featureId: 't', role: 'text' });
    expect(text!.point[0]).toBeCloseTo(-250);
    expect(text!.point[2]).toBeCloseTo(125);
  });

  it('drapes a path and names it halfway along', () => {
    const plan = planFeatures(
      [
        feature({
          id: 'r',
          kind: 'path',
          label: 'King’s Road',
          points: [
            [0.1, 0.5],
            [0.9, 0.5],
          ],
        }),
      ],
      options,
    );
    expect(plan.lines).toHaveLength(1);
    expect(plan.lines[0]!.closed).toBe(false);
    expect(plan.lines[0]!.points.length).toBeGreaterThan(10);
    const name = plan.anchors.find((a) => a.role === 'name');
    expect(name).toBeDefined();
    expect(name!.point[0]).toBeCloseTo(0, 0);
  });

  it('closes a region and puts its name at the middle', () => {
    const plan = planFeatures(
      [
        feature({
          id: 'g',
          kind: 'region',
          label: 'The March',
          points: [
            [0.2, 0.2],
            [0.6, 0.2],
            [0.6, 0.6],
            [0.2, 0.6],
          ],
        }),
      ],
      options,
    );
    const line = plan.lines[0]!;
    expect(line.closed).toBe(true);
    expect(line.points[0]).toEqual(line.points[line.points.length - 1]);
    const name = plan.anchors.find((a) => a.role === 'name')!;
    expect(name.point[0]).toBeCloseTo((0.4 - 0.5) * 1000);
    expect(name.point[2]).toBeCloseTo((0.4 - 0.5) * 500);
  });

  it('gives an arrow a head, a journey its stops, and a circle a ring', () => {
    const plan = planFeatures(
      [
        feature({
          id: 'a',
          kind: 'arrow',
          points: [
            [0.2, 0.2],
            [0.5, 0.4],
          ],
        }),
        feature({
          id: 'j',
          kind: 'journey',
          lineStyle: 'dashed',
          points: [
            [0.1, 0.1],
            [0.2, 0.3],
            [0.4, 0.3],
          ],
          pointDays: [10, null, 30],
        }),
        feature({
          id: 'c',
          kind: 'circle',
          points: [
            [0.5, 0.5],
            [0.6, 0.5],
          ],
        }),
      ],
      options,
    );
    expect(plan.lines.filter((l) => l.featureId === 'a').map((l) => l.role)).toEqual([
      'line',
      'head',
    ]);
    const stops = plan.anchors.filter((a) => a.role === 'stop');
    expect(stops.map((s) => s.stop)).toEqual([
      { index: 0, dated: true },
      { index: 1, dated: false },
      { index: 2, dated: true },
    ]);
    expect(plan.lines.find((l) => l.featureId === 'j')!.lineStyle).toBe('dashed');
    expect(plan.lines.find((l) => l.featureId === 'c')!.closed).toBe(true);
  });

  it('leaves out reveal areas and shapes with too few points', () => {
    const plan = planFeatures(
      [
        feature({
          id: 'v',
          kind: 'reveal',
          points: [
            [0.1, 0.1],
            [0.5, 0.1],
            [0.5, 0.5],
          ],
        }),
        feature({ id: 'c', kind: 'circle', points: [[0.5, 0.5]] }),
      ],
      options,
    );
    expect(plan.lines).toHaveLength(0);
    expect(plan.anchors).toHaveLength(0);
  });
});

describe('linePositions', () => {
  it('scales heights by the exaggeration and lifts the line', () => {
    const out = linePositions(
      [
        [1, 10, 2],
        [3, 20, 4],
      ],
      2,
      1.5,
    );
    expect(Array.from(out)).toEqual([1, 21.5, 2, 3, 41.5, 4]);
  });

  it('writes into a buffer it is given', () => {
    const buffer = new Float32Array(3);
    const out = linePositions([[0, 5, 0]], 1, 0, buffer);
    expect(out).toBe(buffer);
    expect(buffer[1]).toBe(5);
  });
});
