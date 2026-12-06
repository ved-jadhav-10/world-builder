import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

export interface PanZoomView {
  x: number;
  y: number;
  k: number;
}
const HOME: PanZoomView = { x: 0, y: 0, k: 1 };

export const MIN_ZOOM = 0.3;
export const MAX_ZOOM = 6;

/**
 * Pan by dragging, zoom with the wheel, the buttons or (on a touch screen) two fingers. `width`
 * and `height` are the size of the SVG's view box. Returns what the SVG needs. Shared by the
 * relationship graph in the app and the connections page on the reader wiki.
 */
export function usePanZoom(svg: SVGSVGElement | null, width: number, height: number) {
  const [view, setView] = useState<PanZoomView>(HOME);
  const drag = useRef<{ x: number; y: number; view: PanZoomView; moved: boolean } | null>(null);
  // Fingers (or the mouse) currently down, and how far apart two of them were last time.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<number | null>(null);

  const zoomAt = (factor: number, clientX?: number, clientY?: number) => {
    setView((v) => {
      const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.k * factor));
      let px = width / 2;
      let py = height / 2;
      const ctm = svg?.getScreenCTM();
      if (svg && ctm && clientX !== undefined && clientY !== undefined) {
        const point = svg.createSVGPoint();
        point.x = clientX;
        point.y = clientY;
        const local = point.matrixTransform(ctm.inverse());
        px = local.x;
        py = local.y;
      }
      // Keep the point under the cursor where it is.
      return { k, x: px - (px - v.x) * (k / v.k), y: py - (py - v.y) * (k / v.k) };
    });
  };

  // Wheel zoom needs a non-passive listener, or the page scrolls as well.
  useEffect(() => {
    if (!svg) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomAt(event.deltaY < 0 ? 1.15 : 1 / 1.15, event.clientX, event.clientY);
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- zoomAt only uses the svg, the size and setState
  }, [svg, width, height]);

  const release = (event: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId);
    pinch.current = null;
    // After a pinch, the finger left down carries on as a fresh drag from where it is.
    if (pointers.current.size === 1 && drag.current) {
      const [rest] = [...pointers.current.values()];
      drag.current = { x: rest!.x, y: rest!.y, view, moved: true };
    }
    // A short delay, so the click that follows a drag can tell it was a drag.
    if (pointers.current.size === 0) setTimeout(() => (drag.current = null), 0);
  };

  const handlers = {
    onPointerDown: (event: ReactPointerEvent<SVGSVGElement>) => {
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      pinch.current = null;
      // The pointer is captured only once it moves: capturing now would send the click that
      // follows to the background instead of to the entry that was pressed.
      drag.current = { x: event.clientX, y: event.clientY, view, moved: false };
    },
    onPointerMove: (event: ReactPointerEvent<SVGSVGElement>) => {
      if (pointers.current.has(event.pointerId)) {
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      }
      if (pointers.current.size >= 2) {
        // Two fingers: zoom about their middle, and no longer a drag.
        const [a, b] = [...pointers.current.values()];
        const gap = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        if (pinch.current !== null && pinch.current > 0 && gap > 0) {
          zoomAt(gap / pinch.current, (a!.x + b!.x) / 2, (a!.y + b!.y) / 2);
        }
        pinch.current = gap;
        if (drag.current) drag.current.moved = true;
        return;
      }
      const d = drag.current;
      const ctm = svg?.getScreenCTM();
      if (!d || !ctm) return;
      const dx = (event.clientX - d.x) / ctm.a;
      const dy = (event.clientY - d.y) / ctm.d;
      if (!d.moved && Math.abs(dx) + Math.abs(dy) > 3) {
        d.moved = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      if (!d.moved) return;
      setView({ ...d.view, x: d.view.x + dx, y: d.view.y + dy });
    },
    onPointerUp: release,
    onPointerCancel: release,
  };
  return {
    view,
    setView,
    handlers,
    wasDrag: () => drag.current?.moved ?? false,
    zoomIn: () => zoomAt(1.3),
    zoomOut: () => zoomAt(1 / 1.3),
    reset: () => setView(HOME),
  };
}
