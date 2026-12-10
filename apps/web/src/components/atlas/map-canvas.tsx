import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';
import {
  mapMaxZoom,
  TILE_SIZE,
  type AtlasMap,
  type EntityType,
  type FeatureKind,
  type HeightRaster,
  type MapFeature,
  type MapPoint,
  type Relief,
} from '@atlas/shared';
import { tileUrlTemplate } from '@/api/atlas-queries';
import {
  buildFeature,
  buildHandles,
  isInsideMap,
  makeVectorRenderer,
  project,
  rebuildEntries,
  syncVisibility,
  watchView,
  unproject,
  type FeatureHandlers,
  type MapView,
} from '@/lib/map-layers';
import { HeightOverlay } from '@/lib/height-overlay';
import { attachHeightPainting, type HeightPainter } from '@/lib/height-paint';
import { createSpotApi, type MapSpotApi } from '@/lib/map-spot';
import { DEFAULT_COLORS } from '@/lib/map-style';
import { cn } from '@/lib/utils';

export type MapTool = 'select' | 'measure' | 'height' | FeatureKind;

/** The relief laid over the picture: shadows from the height field, and optionally its colours. */
export interface HeightViewProps {
  /** The field to show; null for a map without one. Painting changes it in place. */
  raster: HeightRaster | null;
  /** Bump when the raster was changed in place outside a stroke (undo, redo). */
  rev: number;
  relief: Relief;
  shadingOn: boolean;
  tintOn: boolean;
}

/** Asks the map to pan to a feature. A new nonce asks again, even for the same feature. */
export interface FocusRequest {
  id: string;
  nonce: number;
}

export interface MapCanvasProps {
  worldId: string;
  map: AtlasMap;
  features: MapFeature[];
  typeById: Map<string, EntityType>;
  tool: MapTool;
  canEdit: boolean;
  selectedId: string | null;
  focus: FocusRequest | null;
  /** Corners of the path or region being drawn, or the line being measured. */
  draft: MapPoint[];
  /** Layers switched off, whose features are not drawn. */
  hiddenLayers: Set<string>;
  /** The running length shown at the end of a measured line. */
  measureLabel: string | null;
  /** The in-world day the map is read at, if any; journeys show how far along they are. */
  asOfDay: number | null;
  /** A route to draw over the map (found between two pins); empty for none. */
  highlight: MapPoint[];
  /** Bump to return to the whole-map view. */
  fitRequest: number;
  /** Relief shading and height tint; leave out for none. */
  heightView?: HeightViewProps;
  /** Set while the Height tool is on and ready to paint. */
  painter?: HeightPainter | null;
  onSelect: (id: string | null) => void;
  onPlace: (kind: 'pin' | 'label', point: MapPoint) => void;
  onDraftAdd: (point: MapPoint) => void;
  onDraftFinish: () => void;
  onMovePoints: (id: string, points: MapPoint[]) => void;
  onOpenMap: (mapId: string, featureId: string) => void;
  /** Hands out what the drill-down transition needs from this map; null again when it goes. */
  onSpotApi?: (api: MapSpotApi | null) => void;
}

/** Keeps the newest props in a ref, so long-lived Leaflet handlers never see stale ones. */
function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}

const isDrawingTool = (tool: MapTool) =>
  tool === 'path' ||
  tool === 'region' ||
  tool === 'journey' ||
  tool === 'arrow' ||
  tool === 'circle' ||
  tool === 'reveal';
/** Tools that build up a line one click at a time. */
const isLineTool = (tool: MapTool) => isDrawingTool(tool) || tool === 'measure';
const MEASURE_COLOR = '#e11d48';

/**
 * The zoomable map. Leaflet owns the DOM inside; React tells it what to show. Positions are
 * fractions of the map's size, so the same features fit whatever size the image was uploaded at.
 */
export function MapCanvas(props: MapCanvasProps) {
  const { worldId, map: atlasMap, features, typeById, tool, canEdit, selectedId, draft } = props;
  const { hiddenLayers, measureLabel, asOfDay, highlight } = props;
  const { focus, fitRequest, heightView, painter } = props;
  const { id: mapId, width, height, imageVersion } = atlasMap;
  const sceneKey = `${mapId}:${width}x${height}:${imageVersion}`;

  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<MapView | null>(null);
  const latest = useLatest(props);
  const handledFit = useRef(fitRequest);
  const handledFocus = useRef<FocusRequest | null>(null);

  // Create the map once per image, and tear it down when the image changes or the page closes.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const size = { width, height };
    const nativeDepth = mapMaxZoom(width, height);
    const bounds = L.latLngBounds([-height, 0], [0, width]);
    // Zoom 0 shows the image at its real pixel size; each step out halves it, down to the
    // single-tile overview. A little extra zoom past the real size helps read small details.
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
    L.tileLayer(tileUrlTemplate(worldId, mapId, imageVersion), {
      tileSize: TILE_SIZE,
      // The server numbers tile levels from 0 (whole map) to nativeDepth (full size).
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

    const view: MapView = {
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
    map.on('click', (event: L.LeafletMouseEvent) => {
      const { tool: activeTool, onSelect, onPlace, onDraftAdd } = latest.current;
      if (activeTool === 'height') return; // the brush works on pointer strokes, not clicks
      if (activeTool === 'select') {
        onSelect(null);
      } else if (isInsideMap(event.latlng, size)) {
        const point = unproject(event.latlng, size);
        if (activeTool === 'pin' || activeTool === 'label') onPlace(activeTool, point);
        else onDraftAdd(point); // paths, regions and measuring
      }
    });
    map.on('dblclick', () => {
      if (isDrawingTool(latest.current.tool)) latest.current.onDraftFinish();
    });
    map.on('mousemove', (event: L.LeafletMouseEvent) => {
      const { tool: activeTool, draft: points } = latest.current;
      if (view.rubber && isLineTool(activeTool) && points.length > 0) {
        view.rubber.setLatLngs([...points.map((p) => project(p, size)), event.latlng]);
      }
    });

    // Leaflet only notices window resizes; the container also changes when panels open.
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ pan: false });
      view.fitZoom = fitZoom();
      map.setMinZoom(view.fitZoom - 1);
      syncVisibility(view, latest.current.selectedId);
    });
    observer.observe(container);

    handledFocus.current = null;
    return () => {
      observer.disconnect();
      map.remove();
      viewRef.current = null;
    };
  }, [sceneKey, worldId, mapId, width, height, imageVersion, latest]);

  // The transition between a map and the maps inside it moves this map's view and measures spots.
  useEffect(() => {
    const hand = latest.current.onSpotApi;
    hand?.(createSpotApi(() => viewRef.current));
    return () => hand?.(null);
  }, [sceneKey, latest]);

  // Drawing a path or region uses double-click to finish, so it can't also zoom.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (isLineTool(tool)) view.map.doubleClickZoom.disable();
    else view.map.doubleClickZoom.enable();
  }, [tool, sceneKey]);

  // Shadows and tint from the height field, laid over the picture and under the features.
  const overlayRef = useRef<HeightOverlay | null>(null);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const overlay = new HeightOverlay(view.map, view.size);
    overlayRef.current = overlay;
    return () => {
      overlay.destroy();
      overlayRef.current = null;
    };
  }, [sceneKey]);
  const heightRaster = heightView?.raster ?? null;
  const heightRev = heightView?.rev ?? 0;
  const heightRelief = heightView?.relief;
  const shadingOn = heightView?.shadingOn ?? false;
  const tintOn = heightView?.tintOn ?? false;
  useEffect(() => {
    if (!heightRelief) return;
    overlayRef.current?.set({
      raster: heightRaster,
      rev: heightRev,
      relief: heightRelief,
      shadingOn,
      tintOn,
    });
  }, [sceneKey, heightRaster, heightRev, heightRelief, shadingOn, tintOn]);

  // The Height tool: pointer strokes paint, so the map stops dragging while it is on.
  const painting = tool === 'height' && !!painter;
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !painting) return;
    return attachHeightPainting({
      map: view.map,
      size: view.size,
      painter: () => latest.current.painter ?? null,
      onDirty: (rect) => overlayRef.current?.markDirty(rect),
    });
  }, [sceneKey, painting, latest]);

  // Draw every feature. Only a change of selection rebuilds just the two features it touches (the
  // one let go and the one picked); anything else rebuilds them all.
  const lastBuild = useRef<{
    view: MapView;
    features: MapFeature[];
    typeById: Map<string, EntityType>;
    tool: MapTool;
    canEdit: boolean;
    hiddenLayers: Set<string>;
    asOfDay: number | null;
    selectedId: string | null;
  } | null>(null);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const handlers: FeatureHandlers = {
      select: (id) => latest.current.onSelect(id),
      open: (id, featureId) => latest.current.onOpenMap(id, featureId),
      move: (id, points) => latest.current.onMovePoints(id, points),
    };
    const buildOne = (feature: MapFeature) =>
      buildFeature(feature, {
        view,
        typeById,
        selected: feature.id === selectedId,
        interactive: tool === 'select',
        editable: canEdit && tool === 'select',
        handlers,
      });
    const last = lastBuild.current;
    const onlySelectionChanged =
      last !== null &&
      last.view === view &&
      last.features === features &&
      last.typeById === typeById &&
      last.tool === tool &&
      last.canEdit === canEdit &&
      last.hiddenLayers === hiddenLayers &&
      last.asOfDay === asOfDay;
    view.hiddenLayers = hiddenLayers;
    view.asOf = asOfDay;
    view.interactive = tool === 'select';
    view.handleLayer.clearLayers();
    if (onlySelectionChanged) {
      rebuildEntries(view, [last.selectedId, selectedId], buildOne);
    } else {
      view.featureLayer.clearLayers();
      view.entries = features.map(buildOne);
    }
    lastBuild.current = {
      view,
      features,
      typeById,
      tool,
      canEdit,
      hiddenLayers,
      asOfDay,
      selectedId,
    };
    syncVisibility(view, selectedId);

    const selected = view.entries.find((e) => e.feature.id === selectedId);
    if (selected && canEdit && tool === 'select' && selected.shapes.length > 0) {
      for (const handle of buildHandles(selected, view, handlers))
        view.handleLayer.addLayer(handle);
    }
  }, [sceneKey, features, typeById, selectedId, tool, canEdit, hiddenLayers, asOfDay, latest]);

  // The path or region being drawn, plus the line that follows the cursor.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.draftLayer.clearLayers();
    view.rubber = null;
    if (!isLineTool(tool) || draft.length === 0) return;
    const color = tool === 'measure' ? MEASURE_COLOR : DEFAULT_COLORS[tool as FeatureKind];
    const corners = draft.map((p) => project(p, view.size));
    if (tool === 'region' && corners.length >= 3) {
      view.draftLayer.addLayer(
        L.polygon(corners, {
          color,
          weight: 0,
          fillColor: color,
          fillOpacity: 0.15,
          interactive: false,
        }),
      );
    }
    view.draftLayer.addLayer(
      L.polyline(corners, { color, weight: 3, dashArray: '6 6', interactive: false }),
    );
    for (const [index, corner] of corners.entries()) {
      const dot = L.circleMarker(corner, {
        radius: 5,
        color: '#fff',
        weight: 2,
        fillColor: color,
        fillOpacity: 1,
        interactive: false,
      });
      if (tool === 'measure' && measureLabel && index === corners.length - 1 && index > 0) {
        dot.bindTooltip(measureLabel, { permanent: true, direction: 'top', offset: [0, -8] });
      }
      view.draftLayer.addLayer(dot);
    }
    view.rubber = L.polyline([corners[corners.length - 1]!], {
      color,
      weight: 2,
      dashArray: '2 6',
      opacity: 0.8,
      interactive: false,
    }).addTo(view.draftLayer);
  }, [sceneKey, draft, tool, measureLabel]);

  // A found route, drawn over everything with a pale edge so it reads on any map.
  const routeLayer = useRef<L.LayerGroup | null>(null);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    routeLayer.current?.remove();
    routeLayer.current = null;
    if (highlight.length < 2) return;
    const line = highlight.map((p) => project(p, view.size));
    routeLayer.current = L.layerGroup([
      L.polyline(line, { color: '#fff', weight: 9, opacity: 0.9, interactive: false }),
      L.polyline(line, { color: '#e11d48', weight: 5, interactive: false }),
    ]).addTo(view.map);
  }, [sceneKey, highlight]);

  // "Fit" returns to the whole-map view.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || handledFit.current === fitRequest) return;
    handledFit.current = fitRequest;
    view.map.setView(L.latLngBounds([-height, 0], [0, width]).getCenter(), view.fitZoom);
  }, [fitRequest, sceneKey, width, height]);

  // Jump to a feature chosen from search, an entry page or the list.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !focus || handledFocus.current === focus) return;
    const target = features.find((f) => f.id === focus.id);
    if (!target) return; // Not loaded yet; this runs again when the features arrive.
    handledFocus.current = focus;
    const bounds = L.latLngBounds(target.points.map((p) => project(p, view.size)));
    const reveal = view.fitZoom + target.minZoom;
    if (target.points.length === 1) {
      view.map.setView(bounds.getCenter(), Math.max(view.map.getZoom(), reveal));
    } else {
      view.map.fitBounds(bounds.pad(0.3), { maxZoom: Math.max(view.map.getZoom(), reveal) });
    }
  }, [focus, features, sceneKey]);

  return (
    <div
      className={cn(
        'relative isolate h-full w-full overflow-hidden',
        // The map element's own classes are managed by Leaflet, so the cursor is set from here.
        isLineTool(tool) || tool === 'pin' || tool === 'label' ? 'atlas-drawing' : '',
        tool === 'height' ? 'atlas-painting' : '',
      )}
    >
      <div ref={containerRef} className="atlas-map absolute inset-0" />
    </div>
  );
}
