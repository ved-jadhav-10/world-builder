import type { FeatureKind, MapFeature, MapPoint } from '@atlas/shared';
import {
  drapeOnSurface,
  MAP_LONG_UNITS,
  surfaceHeight,
  toScene,
  type TerrainGrid,
} from './relief-geometry';

/*
 * What the 3D view draws for each map item, worked out as plain data: lines laid on the ground
 * and anchors where HTML markers (pins, text, names, journey stops) stand. The view turns these
 * into three.js objects. Heights are those of the mesh at exaggeration 1, as `[x, h, z]`.
 */

export type LineRole = 'line' | 'head';

export interface PlannedLine {
  featureId: string;
  kind: FeatureKind;
  role: LineRole;
  /** `[x, h, z]`, h the mesh height at exaggeration 1. */
  points: [number, number, number][];
  closed: boolean;
  lineStyle: MapFeature['lineStyle'];
}

export type AnchorRole = 'pin' | 'text' | 'name' | 'stop';

export interface PlannedAnchor {
  featureId: string;
  role: AnchorRole;
  point: [number, number, number];
  /** For a journey stop: its place in the journey, and whether it has a date. */
  stop?: { index: number; dated: boolean };
}

export interface FeaturePlan {
  lines: PlannedLine[];
  anchors: PlannedAnchor[];
}

/** Kinds this view draws; reveal areas are fog tools and stay in 2D. */
export const RELIEF_KINDS: readonly FeatureKind[] = [
  'pin',
  'label',
  'path',
  'region',
  'journey',
  'arrow',
  'circle',
];

const CIRCLE_SEGMENTS = 72;

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** The outline of a circle given its centre and a point on its rim, as map points. */
export function circleOutline(
  centre: MapPoint,
  rim: MapPoint,
  mapWidth: number,
  mapHeight: number,
): MapPoint[] {
  // The radius is a distance across the picture, so it is measured in its pixels.
  const radius = Math.hypot((rim[0] - centre[0]) * mapWidth, (rim[1] - centre[1]) * mapHeight);
  const out: MapPoint[] = [];
  for (let k = 0; k <= CIRCLE_SEGMENTS; k++) {
    const angle = (k / CIRCLE_SEGMENTS) * Math.PI * 2;
    out.push([
      clamp01(centre[0] + (radius * Math.cos(angle)) / mapWidth),
      clamp01(centre[1] + (radius * Math.sin(angle)) / mapHeight),
    ]);
  }
  return out;
}

/** The two wing tips and the point of an arrow head, as map points: wing, tip, wing. */
export function arrowHeadPoints(
  from: MapPoint,
  to: MapPoint,
  headLength: number,
  mapWidth: number,
  mapHeight: number,
): MapPoint[] {
  // Work in picture pixels so the head is not squashed on a wide or tall map.
  const dx = (to[0] - from[0]) * mapWidth;
  const dy = (to[1] - from[1]) * mapHeight;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  const px = -uy;
  const py = ux;
  const back = Math.min(headLength, length * 0.6);
  const half = back * 0.5;
  const wing = (side: number): MapPoint => [
    clamp01(to[0] + (-ux * back + px * half * side) / mapWidth),
    clamp01(to[1] + (-uy * back + py * half * side) / mapHeight),
  ];
  return [wing(1), [to[0], to[1]], wing(-1)];
}

function centroid(points: readonly MapPoint[]): MapPoint {
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p[0];
    y += p[1];
  }
  return [x / points.length, y / points.length];
}

export interface PlanOptions {
  grid: TerrainGrid;
  mapWidth: number;
  mapHeight: number;
}

/** Works out the lines and marker positions for a set of items. */
export function planFeatures(features: readonly MapFeature[], options: PlanOptions): FeaturePlan {
  const { grid, mapWidth, mapHeight } = options;
  const long = Math.max(mapWidth, mapHeight);
  const extent = { width: grid.width, depth: grid.depth };
  const step = 0.5 / Math.max(grid.segX, grid.segY);
  // Scene units per picture pixel, for sizes that are given in pixels.
  const unitsPerPixel = MAP_LONG_UNITS / long;
  const lines: PlannedLine[] = [];
  const anchors: PlannedAnchor[] = [];

  const anchorAt = (p: MapPoint): [number, number, number] => {
    const [x, z] = toScene(p, extent);
    return [x, surfaceHeight(grid, p[0], p[1]), z];
  };

  for (const feature of features) {
    if (!RELIEF_KINDS.includes(feature.kind) || feature.points.length === 0) continue;
    const id = feature.id;
    const named = !!(feature.label || feature.entity?.name);

    if (feature.kind === 'pin') {
      anchors.push({ featureId: id, role: 'pin', point: anchorAt(feature.points[0]!) });
      continue;
    }
    if (feature.kind === 'label') {
      anchors.push({ featureId: id, role: 'text', point: anchorAt(feature.points[0]!) });
      continue;
    }

    let outline: MapPoint[] = feature.points;
    let closed = false;
    if (feature.kind === 'circle') {
      if (feature.points.length < 2) continue;
      outline = circleOutline(feature.points[0]!, feature.points[1]!, mapWidth, mapHeight);
      closed = true;
    } else if (feature.kind === 'region') {
      outline = [...feature.points, feature.points[0]!];
      closed = true;
    }
    if (outline.length < 2) continue;

    const draped = drapeOnSurface(grid, outline, step);
    lines.push({
      featureId: id,
      kind: feature.kind,
      role: 'line',
      points: draped,
      closed,
      lineStyle: feature.lineStyle,
    });

    if (feature.kind === 'arrow' && feature.points.length >= 2) {
      const last = feature.points[feature.points.length - 1]!;
      const before = feature.points[feature.points.length - 2]!;
      const headUnits = 14;
      const head = arrowHeadPoints(before, last, headUnits / unitsPerPixel, mapWidth, mapHeight);
      lines.push({
        featureId: id,
        kind: 'arrow',
        role: 'head',
        points: drapeOnSurface(grid, head, step),
        closed: false,
        lineStyle: 'solid',
      });
    }

    if (feature.kind === 'journey') {
      feature.points.forEach((p, index) => {
        anchors.push({
          featureId: id,
          role: 'stop',
          point: anchorAt(p),
          stop: { index, dated: feature.pointDays?.[index] != null },
        });
      });
    }

    if (named) {
      // Closed shapes are named at their middle, lines halfway along.
      const at: MapPoint =
        feature.kind === 'region'
          ? centroid(feature.points)
          : feature.kind === 'circle'
            ? feature.points[0]!
            : (() => {
                const mid = draped[Math.floor(draped.length / 2)]!;
                return [mid[0] / grid.width + 0.5, mid[2] / grid.depth + 0.5] as MapPoint;
              })();
      anchors.push({ featureId: id, role: 'name', point: anchorAt(at) });
    }
  }
  return { lines, anchors };
}

/** Flat `[x, y, z]` positions for a line at an exaggeration, lifted off the ground by `lift`. */
export function linePositions(
  points: readonly (readonly [number, number, number])[],
  exaggeration: number,
  lift: number,
  into?: Float32Array,
): Float32Array {
  const out = into ?? new Float32Array(points.length * 3);
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    out[i * 3] = p[0];
    out[i * 3 + 1] = p[1] * exaggeration + lift;
    out[i * 3 + 2] = p[2];
  }
  return out;
}
