import { useReactFlow } from '@xyflow/react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { drawingPath, type DrawingWidth, type Point } from '@atlas/shared';
import { strokeColor } from './stroke';

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 3;
/** More than any stroke needs; a hand that keeps going past this just stops adding points. */
const MAX_RAW_POINTS = 20_000;

const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

/**
 * A transparent sheet over the board while the Draw tool is on. One finger, a pen or a mouse
 * button draws a stroke and hands its points (in board coordinates) to `onStroke` when lifted.
 * Nothing under the sheet pans, selects or moves. A second finger cancels the stroke and the two
 * fingers pan and zoom the board instead, and the mouse wheel zooms, so a phone stays usable.
 * Leaving Draw mode gives back the usual one-finger pan.
 */
export function DrawLayer({
  color,
  width,
  onStroke,
}: {
  color: string;
  width: DrawingWidth;
  onStroke: (points: Point[]) => void;
}) {
  const flow = useReactFlow();
  const sheet = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const stroke = useRef<{ id: number; points: Point[] } | null>(null);
  /** After two fingers, the one left must lift before a new stroke can start. */
  const waitForLift = useRef(false);
  const gesture = useRef<{ x: number; y: number; distance: number } | null>(null);
  const frame = useRef(0);
  const [live, setLive] = useState<{ points: Point[]; zoom: number } | null>(null);

  const show = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const rect = sheet.current?.getBoundingClientRect();
      const current = stroke.current;
      if (!rect || !current) return;
      setLive({
        points: current.points.map(([x, y]) => [x - rect.left, y - rect.top] as Point),
        zoom: flow.getZoom(),
      });
    });
  };

  const stop = () => {
    cancelAnimationFrame(frame.current);
    stroke.current = null;
    setLive(null);
  };

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // The wheel zooms around the pointer, as it does on the board itself.
  useEffect(() => {
    const element = sheet.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const view = flow.getViewport();
      const unit = event.deltaMode === 1 ? 16 : 1;
      const zoom = clampZoom(
        view.zoom * 2 ** (-event.deltaY * unit * (event.ctrlKey ? 0.01 : 0.002)),
      );
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const ratio = zoom / view.zoom;
      void flow.setViewport({ x: px - (px - view.x) * ratio, y: py - (py - view.y) * ratio, zoom });
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [flow]);

  const centreOfTwo = () => {
    const [a, b] = [...pointers.current.values()];
    if (!a || !b) return null;
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    };
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // A mouse draws with its main button only.
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size >= 2) {
      // A second finger: this is a pan or a pinch, not a stroke.
      stop();
      waitForLift.current = true;
      gesture.current = centreOfTwo();
      return;
    }
    if (waitForLift.current) return;
    stroke.current = { id: event.pointerId, points: [[event.clientX, event.clientY]] };
    show();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const known = pointers.current.get(event.pointerId);
    if (!known) return;
    known.x = event.clientX;
    known.y = event.clientY;

    if (pointers.current.size >= 2) {
      const now = centreOfTwo();
      const before = gesture.current;
      gesture.current = now;
      if (!now || !before) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const view = flow.getViewport();
      const zoom = clampZoom(view.zoom * (now.distance / before.distance));
      const ratio = zoom / view.zoom;
      // Keep the board point under the fingers' middle under the fingers' middle.
      const px = before.x - rect.left;
      const py = before.y - rect.top;
      void flow.setViewport({
        x: px - (px - view.x) * ratio + (now.x - before.x),
        y: py - (py - view.y) * ratio + (now.y - before.y),
        zoom,
      });
      return;
    }

    const current = stroke.current;
    if (!current || current.id !== event.pointerId) return;
    // A fast pen reports several positions per frame; keep them all.
    const moves = event.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const move of moves.length > 0 ? moves : [event.nativeEvent]) {
      const last = current.points[current.points.length - 1]!;
      if (Math.hypot(move.clientX - last[0], move.clientY - last[1]) < 1.5) continue;
      if (current.points.length < MAX_RAW_POINTS) current.points.push([move.clientX, move.clientY]);
    }
    show();
  };

  const finish = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    pointers.current.delete(event.pointerId);
    const current = stroke.current;
    if (pointers.current.size < 2) gesture.current = null;
    if (pointers.current.size === 0) waitForLift.current = false;
    if (!current || current.id !== event.pointerId) return;
    stop();
    if (cancelled) return;
    onStroke(
      current.points.map(([x, y]) => {
        const at = flow.screenToFlowPosition({ x, y });
        return [at.x, at.y] as Point;
      }),
    );
  };

  return (
    <div
      ref={sheet}
      data-draw-layer
      role="application"
      aria-label="Drawing area. Draw with a mouse, pen or finger. Press Escape to stop drawing."
      className="absolute inset-0 z-[4] cursor-crosshair select-none"
      style={{ touchAction: 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finish(event, false)}
      onPointerCancel={(event) => finish(event, true)}
      onContextMenu={(event) => event.preventDefault()}
    >
      {live ? (
        <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden>
          <path
            d={drawingPath(live.points)}
            fill="none"
            stroke={strokeColor(color)}
            strokeWidth={width * live.zoom}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
    </div>
  );
}
