import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { clampPoint, type Point } from './graph-pins';
import type { PanZoomView } from './use-pan-zoom';

/** Pixels the pointer must travel before a press on a node becomes a drag, not a click. */
const DRAG_THRESHOLD = 4;

/**
 * Dragging nodes about on an SVG that `usePanZoom` pans and zooms. A press on a node is handled
 * here and kept from the pan handlers on the SVG, so a drag moves the node and not the canvas;
 * a press on empty space still pans. Mouse, touch and pen all work (pointer events). While the
 * pointer is down the node follows it (`dragging`); on release `onDrop` is told where it ended.
 * A press that never moves is left alone, so the node's click still happens.
 */
export function useNodeDrag({
  svg,
  view,
  positionOf,
  onDrop,
}: {
  svg: SVGSVGElement | null;
  view: PanZoomView;
  positionOf: (id: string) => Point | undefined;
  onDrop: (id: string, at: Point) => void;
}) {
  const [dragging, setDragging] = useState<(Point & { id: string }) | null>(null);
  const session = useRef<{
    id: string;
    pointerId: number;
    startX: number;
    startY: number;
    /** From the pointer to the node's centre when pressed, so the node does not jump. */
    grabX: number;
    grabY: number;
    moved: boolean;
  } | null>(null);
  const justDragged = useRef(false);

  /** A screen point in the graph's own units (undoing the pan and zoom). */
  const toGraph = (clientX: number, clientY: number): Point | null => {
    const ctm = svg?.getScreenCTM();
    if (!svg || !ctm) return null;
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    const local = point.matrixTransform(ctm.inverse());
    return { x: (local.x - view.x) / view.k, y: (local.y - view.y) / view.k };
  };

  const finish = () => {
    session.current = null;
    setDragging(null);
  };

  const handlersFor = (id: string) => ({
    onPointerDown: (event: ReactPointerEvent<SVGGElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      // Keep the SVG's pan handlers out of it: this press belongs to the node.
      event.stopPropagation();
      const at = toGraph(event.clientX, event.clientY);
      const node = positionOf(id);
      if (!at || !node) return;
      session.current = {
        id,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        grabX: node.x - at.x,
        grabY: node.y - at.y,
        moved: false,
      };
      // From the press on, so a quick flick that leaves a small node before the first move event
      // still drags it. The click that follows goes to this same node, as it would anyway.
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: ReactPointerEvent<SVGGElement>) => {
      const s = session.current;
      if (!s || s.pointerId !== event.pointerId) return;
      event.stopPropagation();
      if (!s.moved) {
        if (Math.hypot(event.clientX - s.startX, event.clientY - s.startY) < DRAG_THRESHOLD) return;
        s.moved = true;
      }
      const at = toGraph(event.clientX, event.clientY);
      if (at) setDragging({ id: s.id, ...clampPoint({ x: at.x + s.grabX, y: at.y + s.grabY }) });
    },
    onPointerUp: (event: ReactPointerEvent<SVGGElement>) => {
      const s = session.current;
      if (!s || s.pointerId !== event.pointerId) return;
      event.stopPropagation();
      if (s.moved) {
        const at = toGraph(event.clientX, event.clientY);
        if (at) onDrop(s.id, clampPoint({ x: at.x + s.grabX, y: at.y + s.grabY }));
        // The click that follows the release must not count as a click on the node.
        justDragged.current = true;
        setTimeout(() => (justDragged.current = false), 0);
      }
      finish();
    },
    onPointerCancel: finish,
  });

  return { dragging, handlersFor, wasDrag: () => justDragged.current };
}
