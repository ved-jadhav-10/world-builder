import { MarkerType, type Edge } from '@xyflow/react';
import type { BoardItem, BoardLink } from '@atlas/shared';
import type { BoardNode } from './context';

// ---- Between the saved document and what React Flow draws ---------------------------------------

export function toNode(item: BoardItem, selected = false): BoardNode {
  return {
    id: item.id,
    type: item.type,
    position: { x: item.x, y: item.y },
    width: item.w,
    height: item.h,
    // Frames lie under everything else, so what is inside them can be reached.
    zIndex: item.type === 'frame' ? -1 : 0,
    selected,
    // A stroke is hit only along its line, so the big box around a loop never blocks what is
    // inside it. (The line itself switches pointer events back on.)
    ...(item.type === 'drawing' ? { style: { pointerEvents: 'none' as const } } : {}),
    data: { item },
  };
}

export function toEdge(link: BoardLink): Edge {
  return {
    id: link.id,
    source: link.from,
    target: link.to,
    label: link.label || undefined,
    markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
    labelBgPadding: [6, 3],
    labelBgBorderRadius: 3,
  };
}

/** Which sides of two items an arrow should join: the pair facing each other. */
export function facingSides(a: BoardNode, b: BoardNode): [string, string] {
  const centre = (node: BoardNode) => ({
    x: node.position.x + (node.width ?? 0) / 2,
    y: node.position.y + (node.height ?? 0) / 2,
  });
  const from = centre(a);
  const to = centre(b);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? ['r', 'l'] : ['l', 'r'];
  return dy >= 0 ? ['b', 't'] : ['t', 'b'];
}

/** Each arrow joined to the two sides that face each other; arrows to something missing are dropped. */
export function withFacingSides(nodes: BoardNode[], edges: Edge[]): Edge[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return edges.flatMap((edge) => {
    const from = byId.get(edge.source);
    const to = byId.get(edge.target);
    if (!from || !to) return [];
    const [sourceHandle, targetHandle] = facingSides(from, to);
    return [{ ...edge, sourceHandle, targetHandle }];
  });
}
