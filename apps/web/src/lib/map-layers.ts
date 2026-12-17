import L from 'leaflet';
import {
  FEATURE_POINT_LIMITS,
  journeyProgress,
  type MapFeature,
  type MapPoint,
} from '@atlas/shared';
import { doubleClickAction } from '@/lib/map-dblclick';
import {
  boxHolds,
  clusterBadge,
  featureBox,
  featureShape,
  NEAR_SCREEN,
  nearScreen,
  padBox,
  planVisibility,
  type Box,
  type ShapeGeometry,
  type VisibilityPlan,
  ZoomCache,
} from '@/lib/map-visibility';
import {
  LINE_WEIGHT,
  pinElement,
  resolveStyle,
  textLabelElement,
  type TypeLook,
} from '@/lib/map-style';

/*
 * Leaflet's "simple" coordinate system puts the map's top-left corner at (0, 0) with y growing
 * upward, and one unit is one pixel of the full-size image at zoom 0. Features are stored as
 * fractions of the map's size, so these two functions are the only place the two meet.
 */

export interface MapSize {
  width: number;
  height: number;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export const project = ([x, y]: MapPoint, size: MapSize) =>
  L.latLng(-y * size.height, x * size.width);

export const unproject = (latlng: L.LatLng, size: MapSize): MapPoint => [
  clamp01(latlng.lng / size.width),
  clamp01(-latlng.lat / size.height),
];

export const isInsideMap = (latlng: L.LatLng, size: MapSize) =>
  latlng.lng >= 0 && latlng.lng <= size.width && latlng.lat <= 0 && latlng.lat >= -size.height;

export interface FeatureHandlers {
  select: (id: string) => void;
  /** Opens the map a feature leads to; `featureId` is the feature it was opened from. */
  open: (mapId: string, featureId: string) => void;
  move: (id: string, points: MapPoint[]) => void;
}

/** Lines (paths) and areas (regions) share the calls used to draw and reshape them. */
type Shape = L.Polyline | L.Polygon;

export interface FeatureEntry {
  feature: MapFeature;
  layer: L.Layer;
  /** The drawn lines or areas, for live reshaping while a handle is dragged. */
  shapes: Shape[];
}

export interface MapView {
  map: L.Map;
  size: MapSize;
  /** The zoom at which the whole map fits the screen; "show from" levels count up from here. */
  fitZoom: number;
  featureLayer: L.LayerGroup;
  /**
   * Draws every line, area, circle and stop dot on one canvas instead of one SVG element each.
   * Without it (null) Leaflet's own SVG renderer is used.
   */
  renderer: L.Renderer | null;
  handleLayer: L.LayerGroup;
  draftLayer: L.LayerGroup;
  /** The round "5 places" badges that stand in for pins too close together (drawn on the shared canvas). */
  clusterLayer: L.LayerGroup;
  entries: FeatureEntry[];
  /** Layers switched off; what is on them is not drawn. */
  hiddenLayers: Set<string>;
  /** Whether clusters take clicks (off while a drawing tool is active). */
  interactive: boolean;
  /** The line from the last point drawn to the cursor. */
  rubber: L.Polyline | null;
  /** The in-world day the map is being read at; journeys show how far along they are. */
  asOf: number | null;
}

interface BuildOptions {
  view: MapView;
  typeById: ReadonlyMap<string, TypeLook>;
  selected: boolean;
  /** Whether the item takes clicks (off while a drawing tool is active). */
  interactive: boolean;
  /** Whether the selected item can be dragged and reshaped. */
  editable: boolean;
  handlers: FeatureHandlers;
}

/**
 * A canvas renderer for a map's lines and areas. Hundreds of SVG paths each cost a style update and
 * a re-projection on every zoom step; on a canvas they are only redrawn, and what is off the screen
 * is skipped. The padding keeps a little more than the screen drawn, so a short drag shows no gap.
 */
export const makeVectorRenderer = (): L.Renderer => L.canvas({ padding: 0.25 });

/** The option that puts a shape on the map's shared renderer. */
const onRenderer = (view: MapView): Pick<L.PathOptions, 'renderer'> =>
  view.renderer ? { renderer: view.renderer } : {};

/** A triangle at the head of an arrow, turned to point along it. */
function arrowHead(latlngs: L.LatLng[], color: string, weight: number): L.Marker {
  const [from, to] = [latlngs[0]!, latlngs[1]!];
  // The map's y axis grows upward, the screen's downward.
  const angle = (-Math.atan2(to.lat - from.lat, to.lng - from.lng) * 180) / Math.PI;
  const size = 10 + weight * 2;
  return L.marker(to, {
    interactive: false,
    keyboard: false,
    icon: L.divIcon({
      className: 'atlas-arrow-wrap',
      html: `<svg width="${size}" height="${size}" viewBox="0 0 10 10" style="transform:rotate(${angle}deg);display:block"><path d="M0 1 L10 5 L0 9 Z" fill="${color}"/></svg>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
    }),
  });
}

/** A small dot at a stop of a journey; filled when the stop has a date. */
function stopDot(
  view: MapView,
  at: L.LatLng,
  color: string,
  index: number,
  dated: boolean,
): L.CircleMarker {
  return L.circleMarker(at, {
    ...onRenderer(view),
    radius: index === 0 ? 6 : 4,
    color,
    weight: 2,
    fillColor: dated ? color : '#fff',
    fillOpacity: 1,
    interactive: false,
  });
}

/** A journey read at a day: the part travelled solid, the rest faint, a marker where they are. */
function buildJourneyAsOf(
  feature: MapFeature,
  latlngs: L.LatLng[],
  color: string,
  opts: BuildOptions,
): FeatureEntry {
  const { view, selected, interactive, handlers } = opts;
  const progress = journeyProgress(feature.points, feature.pointDays, view.asOf!);
  const toLatLngs = (points: MapPoint[]) => points.map((p) => project(p, view.size));
  const parts: L.Layer[] = [];
  const ahead = L.polyline(toLatLngs(progress.ahead), {
    ...onRenderer(view),
    color,
    weight: 3,
    opacity: 0.3,
    dashArray: '6 6',
    interactive: false,
  });
  parts.push(ahead);
  if (progress.travelled.length > 1) {
    parts.push(
      L.polyline(toLatLngs(progress.travelled), {
        ...onRenderer(view),
        color,
        weight: selected ? 5 : 4,
        interactive: false,
      }),
    );
  }
  if (progress.position) {
    parts.push(
      L.circleMarker(project(progress.position, view.size), {
        ...onRenderer(view),
        radius: 8,
        color: '#fff',
        weight: 3,
        fillColor: color,
        fillOpacity: 1,
        interactive,
      }),
    );
  }
  const hit = L.polyline(latlngs, {
    ...onRenderer(view),
    weight: 18,
    opacity: 0,
    interactive,
    bubblingMouseEvents: false,
  });
  hit.on('click', () => handlers.select(feature.id));
  parts.push(hit);
  return { feature, layer: L.featureGroup(parts), shapes: [hit] };
}

function dashFor(lineStyle: MapFeature['lineStyle'], weight: number): string | undefined {
  if (lineStyle === 'dashed') return `${weight * 2.5} ${weight * 2}`;
  if (lineStyle === 'dotted') return `1 ${weight * 2}`;
  return undefined;
}

/** Where to insert a new point for a double-click near the line, and how far the click was from it. */
function insertionPoint(
  map: L.Map,
  latlngs: L.LatLng[],
  closed: boolean,
  at: L.LatLng,
): { index: number; distance: number } {
  const click = map.latLngToLayerPoint(at);
  const count = closed ? latlngs.length : latlngs.length - 1;
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < count; i++) {
    const a = map.latLngToLayerPoint(latlngs[i]!);
    const b = map.latLngToLayerPoint(latlngs[(i + 1) % latlngs.length]!);
    const distance = L.LineUtil.pointToSegmentDistance(click, a, b);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return { index: best + 1, distance: bestDistance };
}

/** Builds the Leaflet layer for one feature. */
export function buildFeature(feature: MapFeature, opts: BuildOptions): FeatureEntry {
  const { view, typeById, selected, interactive, editable, handlers } = opts;
  const style = resolveStyle(feature, typeById);
  const latlngs = feature.points.map((p) => project(p, view.size));

  if (feature.kind === 'pin' || feature.kind === 'label') {
    const options = { interactive, draggable: editable && selected, bubblingMouseEvents: false };
    let marker: L.Marker;
    if (feature.kind === 'pin') {
      const { element, px } = pinElement({
        name: style.name,
        color: style.color,
        icon: style.icon,
        size: feature.size,
        selected,
      });
      marker = L.marker(latlngs[0]!, {
        ...options,
        keyboard: false,
        icon: L.divIcon({
          className: 'atlas-pin-wrap',
          html: element,
          iconSize: [px, px],
          iconAnchor: [px / 2, px / 2],
        }),
      });
    } else {
      marker = L.marker(latlngs[0]!, {
        ...options,
        keyboard: false,
        icon: L.divIcon({
          className: 'atlas-text-wrap',
          html: textLabelElement({
            text: style.name,
            color: style.color,
            size: feature.size,
            selected,
          }),
          iconSize: [0, 0],
        }),
      });
    }
    marker.on('click', () => handlers.select(feature.id));
    marker.on('dblclick', () => {
      if (feature.linkMapId) handlers.open(feature.linkMapId, feature.id);
    });
    marker.on('dragend', () =>
      handlers.move(feature.id, [unproject(marker.getLatLng(), view.size)]),
    );
    return { feature, layer: marker, shapes: [] };
  }

  if (feature.kind === 'journey' && view.asOf !== null && feature.pointDays) {
    return buildJourneyAsOf(feature, latlngs, style.color, opts);
  }

  const closed = feature.kind === 'region' || feature.kind === 'reveal';
  const weight = closed ? Math.max(2, LINE_WEIGHT[feature.size] - 1) : LINE_WEIGHT[feature.size];
  const shapeOptions: L.PolylineOptions = {
    ...onRenderer(view),
    color: style.color,
    weight: selected ? weight + 1 : weight,
    dashArray: dashFor(feature.lineStyle, weight),
    lineCap: 'round',
    lineJoin: 'round',
    interactive,
    bubblingMouseEvents: false,
  };
  const shape =
    feature.kind === 'circle'
      ? L.circle(latlngs[0]!, {
          ...shapeOptions,
          radius: Math.hypot(latlngs[1]!.lat - latlngs[0]!.lat, latlngs[1]!.lng - latlngs[0]!.lng),
          fillColor: style.color,
          fillOpacity: selected ? 0.25 : 0.12,
        })
      : closed
        ? L.polygon(latlngs, {
            ...shapeOptions,
            fillColor: style.color,
            fillOpacity: selected ? 0.32 : feature.kind === 'reveal' ? 0.08 : 0.18,
          })
        : L.polyline(latlngs, shapeOptions);
  if (style.name) {
    shape.bindTooltip(style.name, {
      permanent: true,
      direction: 'center',
      className: 'atlas-tooltip',
    });
  }

  const parts: L.Layer[] = [];
  // A circle has no corners to reshape live; its handles move the radius line below instead.
  const shapes: Shape[] = shape instanceof L.Circle ? [] : [shape];
  // A pale outline marks the selection; a fat invisible line makes thin roads easy to hit.
  if (selected && feature.kind !== 'circle') {
    const haloOptions: L.PolylineOptions = {
      ...onRenderer(view),
      color: '#fff',
      weight: weight + 6,
      opacity: 0.9,
      fill: false,
      interactive: false,
    };
    const halo = closed ? L.polygon(latlngs, haloOptions) : L.polyline(latlngs, haloOptions);
    parts.push(halo);
    shapes.push(halo);
  }
  parts.push(shape);
  const hitTargets: L.Path[] = [shape];
  // A circle is dragged by two handles (centre and edge), which reshape this line between them.
  if (feature.kind === 'circle') {
    const radius = L.polyline(latlngs, {
      ...onRenderer(view),
      weight: 1,
      opacity: selected ? 0.8 : 0,
      color: style.color,
      dashArray: '4 4',
      interactive: false,
    });
    parts.push(radius);
    shapes.push(radius);
  }
  if (feature.kind === 'arrow') parts.push(arrowHead(latlngs, style.color, weight));
  if (feature.kind === 'journey') {
    for (const [index, stop] of latlngs.entries()) {
      parts.push(stopDot(view, stop, style.color, index, feature.pointDays?.[index] != null));
    }
  }
  if (!closed && feature.kind !== 'circle') {
    const hit = L.polyline(latlngs, {
      ...onRenderer(view),
      weight: 18,
      opacity: 0,
      interactive,
      bubblingMouseEvents: false,
    });
    parts.push(hit);
    shapes.push(hit);
    hitTargets.push(hit);
  }
  for (const target of hitTargets) {
    target.on('click', () => handlers.select(feature.id));
    target.on('dblclick', (event: L.LeafletMouseEvent) => {
      L.DomEvent.stop(event.originalEvent);
      const { index, distance } = insertionPoint(view.map, latlngs, closed, event.latlng);
      const action = doubleClickAction({
        editable,
        selected,
        closed,
        hasLink: Boolean(feature.linkMapId),
        canInsert: feature.points.length < FEATURE_POINT_LIMITS[feature.kind].max,
        edgeDistancePx: distance,
      });
      if (action === 'insert') {
        const next = feature.points.slice();
        next.splice(index, 0, unproject(event.latlng, view.size));
        handlers.move(feature.id, next);
      } else if (action === 'open') {
        handlers.open(feature.linkMapId!, feature.id);
      }
    });
  }
  return { feature, layer: L.featureGroup(parts), shapes };
}

/** Square handles at each corner of the selected path or region. */
export function buildHandles(
  entry: FeatureEntry,
  view: MapView,
  handlers: FeatureHandlers,
): L.Marker[] {
  const { feature, shapes } = entry;
  const min = FEATURE_POINT_LIMITS[feature.kind].min;
  const latlngs = feature.points.map((p) => project(p, view.size));
  return latlngs.map((start, index) => {
    const marker = L.marker(start, {
      draggable: true,
      keyboard: false,
      bubblingMouseEvents: false,
      zIndexOffset: 1000,
      icon: L.divIcon({ className: 'atlas-handle', iconSize: [12, 12] }),
    });
    marker.on('drag', () => {
      latlngs[index] = marker.getLatLng();
      for (const shape of shapes) shape.setLatLngs(latlngs);
    });
    marker.on('dragend', () =>
      handlers.move(
        feature.id,
        latlngs.map((p) => unproject(p, view.size)),
      ),
    );
    // Right-click (or long-press) removes a corner, down to the fewest the shape needs.
    marker.on('contextmenu', (event: L.LeafletMouseEvent) => {
      L.DomEvent.preventDefault(event.originalEvent);
      if (feature.points.length > min) {
        handlers.move(
          feature.id,
          feature.points.filter((_, i) => i !== index),
        );
      }
    });
    return marker;
  });
}

/** Pins closer than this many screen pixels are shown as one numbered marker. */
const CLUSTER_RADIUS_PX = 34;

const clusterName = (feature: MapFeature) => feature.label || feature.entity?.name || 'Unnamed pin';

/** What a group's hover card says: the first few names, and how many more. */
function clusterTitle(members: readonly FeatureEntry[]): string {
  const names = members.map((m) => clusterName(m.feature));
  const shown = names.slice(0, 6).map((n) => n.replace(/[<>&]/g, ''));
  const more = names.length > shown.length ? `, and ${names.length - shown.length} more` : '';
  return shown.join(', ') + more;
}

/** Zooms to a group of pins. Pins on nearly the same spot only part at the deepest zoom. */
function openCluster(view: MapView, members: readonly FeatureEntry[]) {
  const bounds = L.latLngBounds(members.map((m) => project(m.feature.points[0]!, view.size)));
  view.map.fitBounds(bounds, { padding: [90, 90], maxZoom: view.map.getMaxZoom() });
}

/** The round badge's size, and its look; the same as the page version the canvas stands in for. */
const CLUSTER_RADIUS = 17;
const CLUSTER_FILL = '#334155';
const CLUSTER_FILL_HOT = '#1e293b';

let clusterFont: string | null = null;
/** The page's own font, read once (reading a style for each badge would cost a style pass). */
function clusterFontFamily(map: L.Map): string {
  clusterFont ??= getComputedStyle(map.getContainer()).fontFamily || 'system-ui, sans-serif';
  return clusterFont;
}

interface ClusterDotInternals {
  _renderer: { _drawing: boolean; _ctx: CanvasRenderingContext2D };
  _point: L.Point;
  _empty: () => boolean;
  _count: number;
  _hot: boolean;
  _font: string;
}

/**
 * A group of pins drawn on the shared canvas, with the count in it: no element on the page, so
 * hundreds of them cost one redraw instead of hundreds of markers to build and move at every
 * zoom. It is a circle marker underneath, so Leaflet's canvas does the hit test, the pointer
 * cursor, click and hover; only how it is painted is ours (the badge and the number).
 */
const ClusterDot = L.CircleMarker.extend({
  _updatePath(this: L.CircleMarker & ClusterDotInternals) {
    const renderer = this._renderer;
    if (!renderer._drawing || this._empty()) return;
    const { x, y } = this._point;
    const ctx = renderer._ctx;
    const badge = clusterBadge(this._count);
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    // The pale ring round the badge, then the disc with its white edge.
    ctx.beginPath();
    ctx.arc(x, y, CLUSTER_RADIUS + 1.5, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.35)';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, CLUSTER_RADIUS - 1.5, 0, Math.PI * 2);
    ctx.fillStyle = this._hot ? CLUSTER_FILL_HOT : CLUSTER_FILL;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `700 ${badge.fontPx}px ${this._font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badge.text, x, y + 0.5);
    ctx.restore();
  },
}) as unknown as new (latlng: L.LatLngExpression, options: L.CircleMarkerOptions) => L.CircleMarker;

/** A group on the canvas; the hover card is only built when the pointer first rests on it. */
function clusterDot(
  view: MapView,
  members: FeatureEntry[],
  point: MapPoint,
  renderer: L.Renderer,
): L.CircleMarker {
  const dot = new ClusterDot(project(point, view.size), {
    renderer,
    // The ring round the badge counts (its edge is 3 px past the disc), so a redraw never clips it.
    radius: CLUSTER_RADIUS + 3,
    stroke: false,
    fill: false,
    interactive: view.interactive,
    bubblingMouseEvents: false,
  });
  const internals = dot as unknown as ClusterDotInternals;
  internals._count = members.length;
  internals._hot = false;
  internals._font = clusterFontFamily(view.map);
  let tipped = false;
  dot.on('mouseover', () => {
    internals._hot = true;
    dot.redraw();
    if (!tipped) {
      tipped = true;
      dot.bindTooltip(clusterTitle(members), { direction: 'top', offset: [0, -19] });
      dot.openTooltip();
    }
  });
  dot.on('mouseout', () => {
    internals._hot = false;
    dot.redraw();
  });
  dot.on('click', () => openCluster(view, members));
  return dot;
}

/** A group as a marker on the page, for a map with no canvas to draw on. */
function clusterMarker(view: MapView, members: FeatureEntry[], point: MapPoint): L.Marker {
  const count = members.length;
  const marker = L.marker(project(point, view.size), {
    interactive: view.interactive,
    keyboard: false,
    bubblingMouseEvents: false,
    zIndexOffset: 500,
    icon: L.divIcon({
      className: 'atlas-cluster-wrap',
      html: `<div class="atlas-cluster" role="img" aria-label="${count} places close together">${count}</div>`,
      iconSize: [34, 34],
      iconAnchor: [17, 17],
    }),
  });
  marker.bindTooltip(clusterTitle(members), { direction: 'top', offset: [0, -14] });
  marker.on('click', () => openCluster(view, members));
  return marker;
}

/** What marks a group on the map: a badge on the canvas when there is one, else a marker. */
type ClusterMark = L.CircleMarker | L.Marker;

function makeClusterMark(view: MapView, members: FeatureEntry[], point: MapPoint): ClusterMark {
  return view.renderer
    ? clusterDot(view, members, point, view.renderer)
    : clusterMarker(view, members, point);
}

/**
 * Replaces the entries of the given features with freshly built ones, leaving the rest as they
 * are. For a change that touches only a few features (which one is selected), so the whole map is
 * not rebuilt. Call `syncVisibility` afterwards.
 */
export function rebuildEntries(
  view: MapView,
  ids: readonly (string | null)[],
  build: (feature: MapFeature) => FeatureEntry,
) {
  const wanted = new Set(ids.filter((id): id is string => id !== null));
  if (wanted.size === 0) return;
  view.entries = view.entries.map((entry) => {
    if (!wanted.has(entry.feature.id)) return entry;
    view.featureLayer.removeLayer(entry.layer);
    return build(entry.feature);
  });
}

/** What is drawn at one zoom level: how pins group, and the marks made for the groups so far. */
interface ZoomPlan {
  plan: VisibilityPlan;
  /** Marks made for this plan's groups, by the pins in them; kept so a return to this zoom reuses them. */
  marks: Map<string, ClusterMark>;
}

/**
 * What the last call of `syncVisibility` worked out, so a pan or a resize does not redo it: the
 * plan (what is drawn at a zoom, and how pins group) only changes with the zoom, the features,
 * the layers switched off and the selection. The last few zoom levels' plans are kept, so zooming
 * back and forth does not group the pins again or make the group marks again.
 */
interface SyncState {
  entries: FeatureEntry[];
  hiddenLayers: ReadonlySet<string>;
  selectedId: string | null;
  fitZoom: number;
  zoom: number;
  /** The plan for `zoom`. */
  current: ZoomPlan;
  plans: ZoomCache<ZoomPlan>;
  boxes: Map<string, Box>;
  /** The outlines of lines and areas, for a closer test than the box. */
  shapes: Map<string, ShapeGeometry>;
  byId: Map<string, FeatureEntry>;
  shownClusters: Set<ClusterMark>;
  /** The area (the screen and a margin) the markers were last put on the page for. */
  area: Box | null;
}

const syncStates = new WeakMap<MapView, SyncState>();

const toBox = (bounds: L.LatLngBounds): Box => ({
  south: bounds.getSouth(),
  west: bounds.getWest(),
  north: bounds.getNorth(),
  east: bounds.getEast(),
});

function planAt(view: MapView, selectedId: string | null, zoom: number): VisibilityPlan {
  return planVisibility(
    view.entries.map(({ feature }) => ({
      id: feature.id,
      kind: feature.kind,
      layerId: feature.layerId,
      minZoom: feature.minZoom,
      point: feature.points[0]!,
    })),
    {
      zoom,
      fitZoom: view.fitZoom,
      maxZoom: view.map.getMaxZoom(),
      hiddenLayers: view.hiddenLayers,
      selectedId,
      width: view.size.width,
      height: view.size.height,
      radiusPx: CLUSTER_RADIUS_PX,
    },
  );
}

function planFor(view: MapView, selectedId: string | null): SyncState {
  const zoom = view.map.getZoom();
  const old = syncStates.get(view);
  if (
    old &&
    old.entries === view.entries &&
    old.hiddenLayers === view.hiddenLayers &&
    old.selectedId === selectedId &&
    old.fitZoom === view.fitZoom
  ) {
    if (old.zoom !== zoom) {
      // Only the zoom moved: take this level's plan from the cache, or work it out once.
      let level = old.plans.get(zoom);
      if (!level) {
        level = { plan: planAt(view, selectedId, zoom), marks: new Map() };
        old.plans.set(zoom, level);
      }
      old.zoom = zoom;
      old.current = level;
    }
    return old;
  }
  const sameEntries = old?.entries === view.entries;
  const boxes =
    sameEntries && old
      ? old.boxes
      : new Map(
          view.entries.map(({ feature }) => [
            feature.id,
            featureBox(feature.kind, feature.points, view.size),
          ]),
        );
  const shapes =
    sameEntries && old
      ? old.shapes
      : new Map(
          view.entries.flatMap(({ feature }): [string, ShapeGeometry][] => {
            const shape = featureShape(feature.kind, feature.points, view.size);
            return shape ? [[feature.id, shape]] : [];
          }),
        );
  const byId =
    sameEntries && old ? old.byId : new Map(view.entries.map((entry) => [entry.feature.id, entry]));
  // Group marks belong to one set of features and one selection; a new state starts with none.
  view.clusterLayer.clearLayers();
  const current: ZoomPlan = { plan: planAt(view, selectedId, zoom), marks: new Map() };
  const plans = new ZoomCache<ZoomPlan>();
  plans.set(zoom, current);
  const state: SyncState = {
    entries: view.entries,
    hiddenLayers: view.hiddenLayers,
    selectedId,
    fitZoom: view.fitZoom,
    zoom,
    current,
    plans,
    boxes,
    shapes,
    byId,
    shownClusters: new Set(),
    area: null,
  };
  syncStates.set(view, state);
  return state;
}

/**
 * Decides what is drawn: each feature only once the map is zoomed in far enough (a feature set to
 * "Always" at any zoom), and not when its layer is off; the selected one always shows. Pins that
 * would overlap become one cluster, drawn on the shared canvas. Only what is near the screen is
 * put on the page (a line or area by its outline, not its box), so a map with thousands of
 * features stays quick to zoom; `watchView` calls this again as the view moves.
 */
export function syncVisibility(view: MapView, selectedId: string | null) {
  const state = planFor(view, selectedId);
  const area = padBox(toBox(view.map.getBounds()), NEAR_SCREEN);
  state.area = area;
  const near = nearScreen(
    state.current.plan,
    state.boxes,
    area,
    view.size,
    selectedId,
    state.shapes,
  );

  const wanted = new Set<L.Layer>();
  for (const id of near.others) wanted.add(state.byId.get(id)!.layer);
  for (const id of near.pins) wanted.add(state.byId.get(id)!.layer);
  for (const { layer } of view.entries) {
    const shown = view.featureLayer.hasLayer(layer);
    const want = wanted.has(layer);
    if (want && !shown) view.featureLayer.addLayer(layer);
    else if (!want && shown) view.featureLayer.removeLayer(layer);
  }

  // Groups go on after the lines and areas, so on the shared canvas they are drawn over them.
  const wantedClusters = new Set<ClusterMark>();
  for (const cluster of near.clusters) {
    const key = cluster.ids.join(',');
    let mark = state.current.marks.get(key);
    if (!mark) {
      mark = makeClusterMark(
        view,
        cluster.ids.map((id) => state.byId.get(id)!),
        cluster.point,
      );
      state.current.marks.set(key, mark);
    }
    wantedClusters.add(mark);
  }
  for (const mark of state.shownClusters) {
    if (!wantedClusters.has(mark)) view.clusterLayer.removeLayer(mark);
  }
  for (const mark of wantedClusters) {
    if (!state.shownClusters.has(mark)) view.clusterLayer.addLayer(mark);
  }
  state.shownClusters = wantedClusters;
}

/**
 * Keeps a map's features in step with its view: after every zoom or pan, and while dragging once
 * the screen reaches past the area that was filled in. Call once, when the map is made.
 */
export function watchView(view: MapView, selectedId: () => string | null) {
  const { map } = view;
  map.on('moveend', () => syncVisibility(view, selectedId()));
  map.on('move', () => {
    const state = syncStates.get(view);
    // A zoom in progress is settled by its moveend; here only a drag past the filled-in area.
    if (!state?.area || map.getZoom() !== state.zoom) return;
    if (!boxHolds(state.area, toBox(map.getBounds()))) syncVisibility(view, selectedId());
  });
}
