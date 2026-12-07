import L from 'leaflet';
import type { MapPoint } from '@atlas/shared';
import { project, type MapSize } from '@/lib/map-layers';
import { screenRect, spotZoom, type Rect, type Size } from '@/lib/map-transition';

/*
 * The Leaflet side of the drill-down transition: where a spot is on screen, which view frames
 * it, and moving between views. The geometry itself lives in `map-transition.ts`.
 */

/** Where a map was looking: its centre in map units and its zoom. */
export interface SavedView {
  lat: number;
  lng: number;
  zoom: number;
}

/** What the transition may ask of a map, whichever component draws it. */
export interface MapSpotApi {
  /** The Leaflet container element, which can take focus. */
  element(): HTMLElement | null;
  /** The size of the map area in pixels. */
  size(): Size | null;
  /** Where the map looks now. */
  getView(): SavedView | null;
  /** The whole-map view the map opens at. */
  fitView(): SavedView | null;
  /** A closer view that frames a spot with room around it, or null when it cannot be worked out. */
  spotView(points: readonly MapPoint[]): SavedView | null;
  /** The area a spot covers on screen right now, relative to the map area. */
  rectOf(points: readonly MapPoint[]): Rect | null;
  /** Jumps to a view with no animation. */
  jumpTo(view: SavedView): void;
  /** Glides to a view; resolves when it arrives, is interrupted or takes too long. */
  flyTo(view: SavedView, ms: number): Promise<void>;
  /** Stops a glide that is in progress. */
  stop(): void;
}

interface LiveMap {
  map: L.Map;
  size: MapSize;
  fitZoom: number;
}

const snap = (zoom: number) => Math.round(zoom * 4) / 4;

export function createSpotApi(live: () => LiveMap | null): MapSpotApi {
  const waiting = new Set<() => void>();
  const finishAll = () => {
    for (const done of [...waiting]) done();
  };

  const viewOf = (map: L.Map): SavedView => {
    const center = map.getCenter();
    return { lat: center.lat, lng: center.lng, zoom: map.getZoom() };
  };

  return {
    element: () => live()?.map.getContainer() ?? null,
    size() {
      const view = live();
      if (!view) return null;
      const size = view.map.getSize();
      return size.x > 0 && size.y > 0 ? { width: size.x, height: size.y } : null;
    },
    getView: () => {
      const view = live();
      return view ? viewOf(view.map) : null;
    },
    fitView() {
      const view = live();
      if (!view) return null;
      const center = L.latLngBounds([-view.size.height, 0], [0, view.size.width]).getCenter();
      return { lat: center.lat, lng: center.lng, zoom: view.fitZoom };
    },
    spotView(points) {
      const view = live();
      if (!view || points.length === 0) return null;
      const bounds = L.latLngBounds(points.map((p) => project(p, view.size)));
      const size = view.map.getSize();
      const center = bounds.getCenter();
      const zoom = spotZoom({
        // Units are pixels at zoom 0 in this map's coordinate system.
        extent: {
          width: bounds.getEast() - bounds.getWest(),
          height: bounds.getNorth() - bounds.getSouth(),
        },
        container: { width: size.x, height: size.y },
        current: view.map.getZoom(),
        max: view.map.getMaxZoom(),
      });
      return { lat: center.lat, lng: center.lng, zoom: snap(zoom) };
    },
    rectOf(points) {
      const view = live();
      if (!view) return null;
      const size = view.map.getSize();
      return screenRect(
        points,
        (point) => {
          const at = view.map.latLngToContainerPoint(project(point, view.size));
          return { x: at.x, y: at.y };
        },
        { width: size.x, height: size.y },
      );
    },
    jumpTo(target) {
      const view = live();
      if (!view) return;
      finishAll();
      view.map.setView([target.lat, target.lng], target.zoom, { animate: false });
    },
    flyTo(target, ms) {
      const view = live();
      if (!view) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const { map } = view;
        const finish = () => {
          clearTimeout(timer);
          map.off('moveend', finish);
          waiting.delete(finish);
          resolve();
        };
        // moveend does not fire if the glide is cut short, so a timer settles it too.
        const timer = setTimeout(finish, ms + 250);
        waiting.add(finish);
        map.once('moveend', finish);
        map.flyTo([target.lat, target.lng], target.zoom, { duration: ms / 1000 });
      });
    },
    stop() {
      const view = live();
      view?.map.stop();
      finishAll();
    },
  };
}
