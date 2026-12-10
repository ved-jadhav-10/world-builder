/**
 * A force-directed layout for the relationship graph: every node pushes the others away, every
 * link pulls its two ends together, and a weak pull toward the middle keeps separate clusters
 * from drifting off. It is deterministic (nodes start on a circle in the order given and nothing
 * is random), so the same data always draws the same picture and the tests can check it.
 */

export interface LayoutNode {
  id: string;
}
export interface LayoutEdge {
  sourceId: string;
  targetId: string;
}
export interface PlacedNode {
  id: string;
  x: number;
  y: number;
}

export interface LayoutOptions {
  width?: number;
  height?: number;
  /** Held at the centre, so the picture is organised around it. */
  pinnedId?: string | null;
  iterations?: number;
  /**
   * Nodes a person has put somewhere by hand, by id, in the same units as the frame. They stay
   * exactly where they are (even outside the frame, and instead of the centre for `pinnedId`).
   * Everyone else is laid out as usual, then eased around the fixed nodes: they start from where
   * the automatic layout put them, so dragging one node does not shuffle the whole picture.
   */
  fixed?: Record<string, { x: number; y: number }>;
}

/** The distance two nodes would like to keep, so labels have room. */
const IDEAL_PER_NODE = 1;

const MARGIN = 60;
/** How hard a node settling around fixed ones is pulled back to where the automatic layout put it. */
const TETHER = 20;

export function layoutGraph(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  options: LayoutOptions = {},
): PlacedNode[] {
  const { fixed, ...rest } = options;
  const held = new Map<string, { x: number; y: number }>();
  for (const node of nodes) {
    const at = fixed?.[node.id];
    if (at !== undefined && Number.isFinite(at.x) && Number.isFinite(at.y)) held.set(node.id, at);
  }
  if (held.size === 0) return layoutFree(nodes, edges, rest, null);
  // The automatic picture first; the fixed nodes are then moved to where they were put and the
  // rest settle around them.
  return layoutFree(nodes, edges, rest, { base: layoutFree(nodes, edges, rest, null), held });
}

interface Settle {
  base: PlacedNode[];
  held: Map<string, { x: number; y: number }>;
}

function layoutFree(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  { width = 1000, height = 700, pinnedId = null, iterations = 300 }: LayoutOptions,
  settle: Settle | null,
): PlacedNode[] {
  const n = nodes.length;
  if (n === 0) return [];
  const cx = width / 2;
  const cy = height / 2;
  if (n === 1) {
    const only = settle?.held.get(nodes[0]!.id);
    return [{ id: nodes[0]!.id, x: only?.x ?? cx, y: only?.y ?? cy }];
  }

  const index = new Map(nodes.map((node, i) => [node.id, i]));
  // Links between nodes that are in the picture; repeats and loops add nothing.
  const links: [number, number][] = [];
  const seen = new Set<string>();
  for (const edge of edges) {
    const a = index.get(edge.sourceId);
    const b = index.get(edge.targetId);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push([a, b]);
  }

  const pinned = pinnedId === null ? -1 : (index.get(pinnedId) ?? -1);
  const area = width * height;
  // Fruchterman-Reingold's ideal edge length, scaled to the space available.
  const k = Math.sqrt((area / n) * IDEAL_PER_NODE) * 0.8;

  // Start on a circle, the pinned node in the middle. The order is the data's order.
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const radius = Math.min(width, height) * 0.35;
  let slot = 0;
  const ring = pinned === -1 ? n : n - 1;
  for (let i = 0; i < n; i++) {
    if (i === pinned) {
      x[i] = cx;
      y[i] = cy;
      continue;
    }
    const angle = (slot++ / Math.max(1, ring)) * Math.PI * 2;
    x[i] = cx + Math.cos(angle) * radius;
    y[i] = cy + Math.sin(angle) * radius;
  }

  // Settling around fixed nodes: start from the automatic picture, with the fixed ones moved to
  // where they were put, and only nudge the rest (a short, cool run).
  const frozen = new Array<boolean>(n).fill(false);
  if (settle) {
    nodes.forEach((node, i) => {
      const held = settle.held.get(node.id);
      const from = settle.base[i]!;
      x[i] = held ? held.x : from.x;
      y[i] = held ? held.y : from.y;
      frozen[i] = held !== undefined;
    });
    if (frozen.every(Boolean)) {
      return nodes.map((node, i) => ({ id: node.id, x: x[i]!, y: y[i]! }));
    }
  }

  const dx = new Float64Array(n);
  const dy = new Float64Array(n);
  /** The pushes and pulls on every node at positions px, py, written into dx and dy. */
  const forcesAt = (px: Float64Array, py: Float64Array) => {
    dx.fill(0);
    dy.fill(0);
    // Repulsion between every pair.
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let ex = px[i]! - px[j]!;
        let ey = py[i]! - py[j]!;
        let dist = Math.sqrt(ex * ex + ey * ey);
        if (dist < 0.01) {
          // Exactly on top of each other: nudge apart in a fixed direction per pair.
          ex = ((i + j) % 2 === 0 ? 1 : -1) * 0.01;
          ey = ((i * 7 + j) % 2 === 0 ? 1 : -1) * 0.01;
          dist = Math.sqrt(ex * ex + ey * ey);
        }
        const force = (k * k) / dist;
        const fx = (ex / dist) * force;
        const fy = (ey / dist) * force;
        dx[i]! += fx;
        dy[i]! += fy;
        dx[j]! -= fx;
        dy[j]! -= fy;
      }
    }
    // Attraction along links.
    for (const [a, b] of links) {
      const ex = px[a]! - px[b]!;
      const ey = py[a]! - py[b]!;
      const dist = Math.max(0.01, Math.sqrt(ex * ex + ey * ey));
      const force = (dist * dist) / k;
      const fx = (ex / dist) * force;
      const fy = (ey / dist) * force;
      dx[a]! -= fx;
      dy[a]! -= fy;
      dx[b]! += fx;
      dy[b]! += fy;
    }
    // A weak pull to the middle.
    for (let i = 0; i < n; i++) {
      dx[i]! += (cx - px[i]!) * 0.05;
      dy[i]! += (cy - py[i]!) * 0.05;
    }
  };

  // When settling around fixed nodes the automatic picture is treated as at rest (the forces on
  // it are taken off), so only what the fixed nodes changed moves anything, and a weak spring
  // keeps each node near where it was.
  const baseX = new Float64Array(n);
  const baseY = new Float64Array(n);
  const restX = new Float64Array(n);
  const restY = new Float64Array(n);
  if (settle) {
    settle.base.forEach((p, i) => {
      baseX[i] = p.x;
      baseY[i] = p.y;
    });
    forcesAt(baseX, baseY);
    restX.set(dx);
    restY.set(dy);
  }
  const gain = settle ? 0.02 : 1;
  const steps = settle ? Math.max(100, Math.round(iterations / 2)) : iterations;
  let temperature = Math.min(width, height) / (settle ? 40 : 8);
  const cooling = temperature / (steps + 1);

  for (let step = 0; step < steps; step++) {
    forcesAt(x, y);
    // Then move, no further than the temperature allows.
    for (let i = 0; i < n; i++) {
      if (i === pinned || frozen[i]) continue;
      if (settle) {
        dx[i]! += (baseX[i]! - x[i]!) * TETHER - restX[i]!;
        dy[i]! += (baseY[i]! - y[i]!) * TETHER - restY[i]!;
      }
      // Settling takes small steps (a fraction of the force), so a stiff link cannot overshoot.
      const move = Math.hypot(dx[i]!, dy[i]!) * gain;
      if (move > 0) {
        const limited = Math.min(move, temperature);
        x[i]! += (dx[i]! / Math.hypot(dx[i]!, dy[i]!)) * limited;
        y[i]! += (dy[i]! / Math.hypot(dx[i]!, dy[i]!)) * limited;
      }
      if (settle) {
        // Not fitted afterwards, so the free nodes are kept inside the frame as they go.
        x[i] = Math.min(width - MARGIN, Math.max(MARGIN, x[i]!));
        y[i] = Math.min(height - MARGIN, Math.max(MARGIN, y[i]!));
      }
    }
    temperature = Math.max(0.5, temperature - cooling);
  }

  if (settle) return nodes.map((node, i) => ({ id: node.id, x: x[i]!, y: y[i]! }));

  // Fit the result into the frame with a margin, keeping its shape.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    minX = Math.min(minX, x[i]!);
    maxX = Math.max(maxX, x[i]!);
    minY = Math.min(minY, y[i]!);
    maxY = Math.max(maxY, y[i]!);
  }
  const margin = MARGIN;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const scale = Math.min((width - margin * 2) / spanX, (height - margin * 2) / spanY);
  const offsetX = (width - spanX * scale) / 2 - minX * scale;
  const offsetY = (height - spanY * scale) / 2 - minY * scale;
  return nodes.map((node, i) => ({
    id: node.id,
    x: x[i]! * scale + offsetX,
    y: y[i]! * scale + offsetY,
  }));
}
