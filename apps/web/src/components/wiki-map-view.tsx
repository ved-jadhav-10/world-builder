import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useMemo, useRef } from 'react';
import {
  mapMaxZoom,
  TILE_SIZE,
  type MapFeature,
  type WikiMapItem,
  type WikiMapView,
} from '@atlas/shared';
import {
  buildFeature,
  makeVectorRenderer,
  syncVisibility,
  watchView,
  type FeatureHandlers,
  type MapView as LeafletView,
} from '@/lib/map-layers';
import { createSpotApi, type MapSpotApi } from '@/lib/map-spot';
import type { TypeLook } from '@/lib/map-style';

/*
 * The read-only map for the reader wiki. It draws with the same Leaflet helpers as the app's map
 * (pins that cluster, labels, paths, regions, journeys) but has no editing, no height, no
 * measuring and no account queries: it is given exactly what the wiki API sent.
 */

/** A wiki item in the shape the shared drawing code takes. Everything the reader may not have is empty. */
function itemToFeature(item: WikiMapItem, mapId: string): MapFeature {
  return {
    id: item.id,
    mapId,
    kind: item.kind,
    points: item.points,
    label: item.label,
    notes: item.notes,
    gmNotes: '',
    layerId: item.layerId,
    entityId: item.entry?.id ?? null,
    entity: item.entry
      ? { id: item.entry.id, name: item.entry.name, typeId: item.entry.typeKey, summary: '' }
      : null,
    linkMapId: item.linkMapId,
    icon: item.icon,
    color: item.color,
    size: item.size,
    lineStyle: item.lineStyle,
    minZoom: item.minZoom,
    pointDays: null,
    validFromDay: null,
    validToDay: null,
    visibility: 'public',
    updatedAt: '',
  };
}

interface WikiMapViewProps {
  data: WikiMapView;
  /** Layers switched off, whose items are not drawn. */
  hiddenLayers: Set<string>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onOpenMap: (mapId: string, featureId: string) => void;
  /** Hands out what the drill-down transition needs from this map; null again when it goes. */
  onSpotApi?: (api: MapSpotApi | null) => void;
}

export function WikiMapViewer({
  data,
  hiddenLayers,
  selectedId,
  onSelect,
  onOpenMap,
  onSpotApi,
}: WikiMapViewProps) {
  const { id: mapId, width, height, tileUrl } = data.map;
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<LeafletView | null>(null);
  const latest = useRef({ selectedId, onSelect, onOpenMap, onSpotApi });
  useEffect(() => {
    latest.current = { selectedId, onSelect, onOpenMap, onSpotApi };
  });

  const features = useMemo(
    () => data.items.map((item) => itemToFeature(item, mapId)),
    [data.items, mapId],
  );
  const looks = useMemo(
    () =>
      new Map<string, TypeLook>(
        data.types.map((type) => [type.key, { color: type.color, icon: type.icon }]),
      ),
    [data.types],
  );

  // One Leaflet map per picture; it is torn down when the reader moves to another map.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const size = { width, height };
    const nativeDepth = mapMaxZoom(width, height);
    const bounds = L.latLngBounds([-height, 0], [0, width]);
    const deepest = 3;
    const shallowest = -nativeDepth - 3;

    const map = L.map(container, {
      crs: L.CRS.Simple,
      zoomControl: false,
      attributionControl: false,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      wheelPxPerZoomLevel: 120,
      minZoom: shallowest,
      maxZoom: deepest,
    });
    L.tileLayer(tileUrl, {
      tileSize: TILE_SIZE,
      zoomOffset: nativeDepth,
      minNativeZoom: -nativeDepth,
      maxNativeZoom: 0,
      minZoom: shallowest,
      maxZoom: deepest,
      noWrap: true,
      bounds,
      keepBuffer: 3,
    }).addTo(map);
    L.control.zoom({ position: 'bottomright' }).addTo(map);

    const fitZoom = () => Math.min(map.getBoundsZoom(bounds), 1);
    map.setView(bounds.getCenter(), fitZoom(), { animate: false });
    map.setMinZoom(fitZoom() - 1);
    map.setMaxBounds(bounds.pad(0.4));

    const view: LeafletView = {
      map,
      size,
      fitZoom: fitZoom(),
      featureLayer: L.layerGroup().addTo(map),
      renderer: makeVectorRenderer(),
      clusterLayer: L.layerGroup().addTo(map),
      handleLayer: L.layerGroup().addTo(map),
      draftLayer: L.layerGroup().addTo(map),
      entries: [],
      hiddenLayers: new Set<string>(),
      interactive: true,
      rubber: null,
      asOf: null,
    };
    viewRef.current = view;

    watchView(view, () => latest.current.selectedId);
    map.on('click', () => latest.current.onSelect(null));
    // The container also changes size when the page reflows, which Leaflet does not notice.
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ pan: false });
      view.fitZoom = fitZoom();
      map.setMinZoom(view.fitZoom - 1);
      syncVisibility(view, latest.current.selectedId);
    });
    observer.observe(container);
    const hand = latest.current.onSpotApi;
    hand?.(createSpotApi(() => viewRef.current));
    return () => {
      hand?.(null);
      observer.disconnect();
      map.remove();
      viewRef.current = null;
    };
  }, [mapId, width, height, tileUrl]);

  // Draw the items. Rebuilding is cheap at the size of a map's item list.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const handlers: FeatureHandlers = {
      select: (id) => latest.current.onSelect(id),
      open: (id, featureId) => latest.current.onOpenMap(id, featureId),
      move: () => undefined,
    };
    view.hiddenLayers = hiddenLayers;
    view.featureLayer.clearLayers();
    view.entries = features.map((feature) =>
      buildFeature(feature, {
        view,
        typeById: looks,
        selected: feature.id === selectedId,
        interactive: true,
        editable: false,
        handlers,
      }),
    );
    syncVisibility(view, selectedId);
  }, [mapId, features, looks, selectedId, hiddenLayers]);

  return (
    <div className="relative isolate h-[65dvh] min-h-80 w-full overflow-hidden rounded-lg border">
      <div
        ref={containerRef}
        className="atlas-map absolute inset-0"
        role="application"
        aria-label={`Map of ${data.map.name}`}
      />
    </div>
  );
}
