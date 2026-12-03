import L from 'leaflet';
import { sampleHeight, type CellRect } from '@atlas/shared';
import {
  brushRadius,
  StrokeWalker,
  type BrushSettings,
  type HeightEditor,
} from '@/lib/height-editor';
import { unproject, type MapSize } from '@/lib/map-layers';

/*
 * Painting height on the Leaflet map: pointer strokes become brush steps on a HeightEditor, and a
 * circle follows the cursor to show the brush. Map dragging is off while the tool is on, so the
 * pointer paints; holding Space turns dragging back on to move the map.
 */

/** What the canvas needs from the page to paint. Read afresh on every step. */
export interface HeightPainter {
  editor: HeightEditor;
  brush: BrushSettings;
  seaLevel: number;
  /** Called when a stroke (or an undo) is done, to refresh buttons and schedule a save. */
  onStrokeEnd: () => void;
}

/** A step a little under a quarter of the brush radius apart reads as a smooth line. */
const SPACING_OF_RADIUS = 0.22;
/** While the pointer rests, the brush keeps working (raising a hill by holding still). */
const REPEAT_MS = 70;

export const isTextEntry = (target: EventTarget | null) =>
  !!(target as HTMLElement | null)?.closest?.(
    'textarea, select, [contenteditable="true"], input:not([type="range"]):not([type="checkbox"]):not([type="radio"])',
  );

export function attachHeightPainting(options: {
  map: L.Map;
  size: MapSize;
  painter: () => HeightPainter | null;
  onDirty: (rect: CellRect) => void;
}): () => void {
  const { map, size, painter, onDirty } = options;
  const container = map.getContainer();
  const cursor = L.layerGroup().addTo(map);
  const rings = [
    L.circle([0, 0], {
      radius: 1,
      color: '#ffffff',
      weight: 3,
      opacity: 0.85,
      fill: false,
      interactive: false,
    }),
    L.circle([0, 0], {
      radius: 1,
      color: '#1d2538',
      weight: 1.5,
      opacity: 0.95,
      fill: false,
      interactive: false,
    }),
  ];
  const long = Math.max(size.width, size.height);

  let stroke: {
    pointerId: number;
    walker: StrokeWalker;
    target: number;
    last: [number, number];
    lastMove: number;
  } | null = null;
  let repeat = 0;
  let panning = false;

  function showCursor(latlng: L.LatLng) {
    const active = painter();
    if (!active || panning) {
      hideCursor();
      return;
    }
    const radius = brushRadius(active.brush.size) * long;
    for (const ring of rings) {
      ring.setLatLng(latlng).setRadius(radius);
      if (!cursor.hasLayer(ring)) cursor.addLayer(ring);
    }
  }

  function hideCursor() {
    cursor.clearLayers();
  }

  function stampAt(point: [number, number]) {
    const active = painter();
    if (!active || !stroke) return;
    const rect = active.editor.stamp(
      {
        kind: active.brush.kind,
        x: point[0],
        y: point[1],
        radius: brushRadius(active.brush.size),
        strength: active.brush.strength,
        target: stroke.target,
      },
      active.seaLevel,
    );
    if (rect) onDirty(rect);
  }

  function finish() {
    if (!stroke) return;
    window.clearInterval(repeat);
    stroke = null;
    const active = painter();
    if (active) {
      active.editor.endStroke();
      active.onStrokeEnd();
    }
  }

  function pointAt(event: PointerEvent): [number, number] {
    return unproject(map.mouseEventToLatLng(event), size);
  }

  const onPointerDown = (event: PointerEvent) => {
    // A second finger is a pinch to move the map, not a second brush.
    if (!event.isPrimary) {
      finish();
      return;
    }
    const active = painter();
    if (!active || panning || event.button !== 0) return;
    if ((event.target as HTMLElement).closest('.leaflet-control, .leaflet-popup')) return;
    event.preventDefault();
    container.setPointerCapture(event.pointerId);
    const point = pointAt(event);
    active.editor.beginStroke();
    const walker = new StrokeWalker(size, brushRadius(active.brush.size) * SPACING_OF_RADIUS);
    stroke = {
      pointerId: event.pointerId,
      walker,
      target: sampleHeight(active.editor.raster, point),
      last: point,
      lastMove: performance.now(),
    };
    for (const step of walker.start(point)) stampAt(step);
    window.clearInterval(repeat);
    repeat = window.setInterval(() => {
      if (stroke && performance.now() - stroke.lastMove >= REPEAT_MS) stampAt(stroke.last);
    }, REPEAT_MS);
  };

  const onPointerMove = (event: PointerEvent) => {
    showCursor(map.mouseEventToLatLng(event));
    if (!stroke || event.pointerId !== stroke.pointerId) return;
    const point = pointAt(event);
    stroke.last = point;
    stroke.lastMove = performance.now();
    for (const step of stroke.walker.moveTo(point)) stampAt(step);
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (stroke && event.pointerId === stroke.pointerId) {
      if (container.hasPointerCapture(event.pointerId)) {
        container.releasePointerCapture(event.pointerId);
      }
      finish();
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.code !== 'Space' || isTextEntry(event.target)) return;
    event.preventDefault();
    if (panning || event.repeat) return;
    panning = true;
    hideCursor();
    map.dragging.enable();
    container.classList.add('atlas-panning');
  };

  const stopPanning = () => {
    if (!panning) return;
    panning = false;
    map.dragging.disable();
    container.classList.remove('atlas-panning');
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.code !== 'Space') return;
    if (panning) event.preventDefault();
    stopPanning();
  };

  map.dragging.disable();
  container.addEventListener('pointerdown', onPointerDown);
  container.addEventListener('pointermove', onPointerMove);
  container.addEventListener('pointerup', onPointerEnd);
  container.addEventListener('pointercancel', onPointerEnd);
  container.addEventListener('pointerleave', hideCursor);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', stopPanning);

  return () => {
    finish();
    stopPanning();
    window.clearInterval(repeat);
    container.removeEventListener('pointerdown', onPointerDown);
    container.removeEventListener('pointermove', onPointerMove);
    container.removeEventListener('pointerup', onPointerEnd);
    container.removeEventListener('pointercancel', onPointerEnd);
    container.removeEventListener('pointerleave', hideCursor);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', stopPanning);
    cursor.remove();
    map.dragging.enable();
  };
}
