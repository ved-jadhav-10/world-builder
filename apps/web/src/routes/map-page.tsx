import {
  CalendarClock,
  Check,
  ChevronRight,
  Circle,
  Eye,
  Footprints,
  Maximize,
  MapPin,
  Mountain,
  MousePointer2,
  MoveUpRight,
  Pentagon,
  Play,
  Waypoints,
  RotateCcw,
  Route,
  Ruler,
  Settings,
  Type,
  Undo2,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import {
  FEATURE_POINT_LIMITS,
  FEATURE_KIND_LABELS,
  formatDistance,
  isActiveAt,
  pathLength,
  pointAtDay,
  type AtlasMap,
  type FeatureKind,
  type FeatureUpdateInput,
  type MapFeature,
  type MapLayer,
  type MapPoint,
} from '@atlas/shared';
import {
  useCreateFeature,
  useDeleteFeature,
  useMap,
  useMapFeatures,
  useMapLayers,
  prefetchMap,
  useMaps,
  useRetryMap,
  useUpdateFeature,
  useUpdateMap,
} from '@/api/atlas-queries';
import { errorMessage } from '@/api/client';
import { useMapHeight } from '@/api/height-queries';
import { useTimeline } from '@/api/timeline-queries';
import { FeaturePanel } from '@/components/atlas/feature-panel';
import { HeightPanel } from '@/components/atlas/height-panel';
import { LayersMenu } from '@/components/atlas/layers-menu';
import { MapCanvas, type FocusRequest, type MapTool } from '@/components/atlas/map-canvas';
import { MapInfoPanel } from '@/components/atlas/map-info-panel';
import { MapSettingsDialog } from '@/components/atlas/map-settings-dialog';
import { MapTransitionStage } from '@/components/atlas/map-transition-stage';
import { MeasurePanel } from '@/components/atlas/measure-panel';
import { RoutePanel } from '@/components/atlas/route-panel';
import { DateField } from '@/components/date-field';
import { PlaybackBar } from '@/components/playback-bar';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Input } from '@/components/ui/inputs';
import { EmptyState, PageSpinner, Spinner } from '@/components/ui/misc';
import { mapPath } from '@/lib/atlas-tree';
import { isTextEntry } from '@/lib/height-paint';
import type { MapSpotApi } from '@/lib/map-spot';
import { findSpot, spotVisible, type FogView } from '@/lib/map-transition';
import { chosenSpotOf } from '@/lib/map-transition-store';
import { useOpenFromSpot } from '@/lib/use-open-from-spot';
import { useDates } from '@/lib/use-dates';
import { useHeightField } from '@/lib/use-height-painter';
import { useReliefSettings } from '@/lib/use-relief-settings';
import { useWorld } from '@/lib/world-context';

// three.js is big, so the 3D view is fetched only when someone opens it.
const ReliefView = lazy(() => import('@/components/atlas/relief-view'));

const TOOLS: { tool: MapTool; label: string; icon: LucideIcon }[] = [
  // Placed first so the list below reads from simple marks to richer shapes.
  { tool: 'select', label: 'Select', icon: MousePointer2 },
  { tool: 'pin', label: 'Pin', icon: MapPin },
  { tool: 'label', label: 'Label', icon: Type },
  { tool: 'path', label: 'Path', icon: Route },
  { tool: 'region', label: 'Region', icon: Pentagon },
  { tool: 'journey', label: 'Journey', icon: Footprints },
  { tool: 'arrow', label: 'Arrow', icon: MoveUpRight },
  { tool: 'circle', label: 'Circle', icon: Circle },
  { tool: 'reveal', label: 'Reveal', icon: Eye },
  { tool: 'height', label: 'Height', icon: Mountain },
];

/** Read the map at an in-world date: features that do not hold then drop away. */
function MapAsOf({
  value,
  onChange,
  playFrom,
  byEntityDates,
  onByEntityDates,
}: {
  value: number | null;
  onChange: (day: number | null) => void;
  /** The first day worth playing from, or null when nothing on the map is dated. */
  playFrom: number | null;
  byEntityDates: boolean;
  onByEntityDates: (on: boolean) => void;
}) {
  const dates = useDates();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant={value === null ? 'ghost' : 'default'}
          size="sm"
          title="Read the map at a date"
        >
          <CalendarClock />
          <span className="hidden sm:inline">
            {value === null ? 'As of…' : `As of ${dates.date(value)}`}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-3">
        <p className="text-sm text-muted-foreground">
          Borders, roads and journeys that hold on a date. Map items can be given a start and an
          end; journeys show how far along they are.
        </p>
        <DateField label="Date" value={value} onChange={onChange} />
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={byEntityDates}
            onChange={(event) => onByEntityDates(event.target.checked)}
          />
          <span>
            Show places and people only within their own dates
            <span className="block text-xs text-muted-foreground">
              A pin for a city appears when it is founded and goes when it falls.
            </span>
          </span>
        </label>
        {value === null && playFrom !== null ? (
          <Button type="button" size="sm" onClick={() => onChange(playFrom)}>
            <Play /> Play through time
          </Button>
        ) : null}
        {value !== null ? (
          <Button type="button" size="sm" variant="outline" onClick={() => onChange(null)}>
            <X /> Back to now
          </Button>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

type DrawingTool = 'path' | 'region' | 'journey' | 'arrow' | 'circle' | 'reveal';
const isDrawing = (tool: MapTool): tool is DrawingTool =>
  tool === 'path' ||
  tool === 'region' ||
  tool === 'journey' ||
  tool === 'arrow' ||
  tool === 'circle' ||
  tool === 'reveal';
/** Shapes that are finished by their second click. */
const isTwoPoint = (tool: MapTool) => tool === 'arrow' || tool === 'circle';

/** Corners drawn almost on top of each other (the second click of a double-click) count once. */
function dedupe(points: MapPoint[]): MapPoint[] {
  return points.filter((p, i) => {
    const previous = points[i - 1];
    return !previous || Math.hypot(p[0] - previous[0], p[1] - previous[1]) > 0.0005;
  });
}

const EMPTY_LAYERS: MapLayer[] = [];
const EMPTY_POINTS: MapPoint[] = [];
const EMPTY_FEATURES: MapFeature[] = [];

/** Which layers this viewer switched on or off, remembered per map in this browser. */
function readLayerChoices(mapId: string): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(`atlas.layers.${mapId}`);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function Breadcrumbs({ map, maps }: { map: AtlasMap; maps: AtlasMap[] }) {
  const { base } = useWorld();
  const path = mapPath(maps, map.id);
  const trail = path.length > 0 ? path : [map];
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-sm">
      <Link to={`${base}/atlas`} className="shrink-0 text-muted-foreground hover:text-foreground">
        Atlas
      </Link>
      {trail.map((item, index) => (
        <span key={item.id} className="flex min-w-0 items-center gap-1">
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
          {index === trail.length - 1 ? (
            <span className="truncate font-medium" aria-current="page">
              {item.name}
            </span>
          ) : (
            <Link
              to={`${base}/atlas/${item.id}`}
              className="max-w-40 truncate text-muted-foreground hover:text-foreground"
            >
              {item.name}
            </Link>
          )}
        </span>
      ))}
    </nav>
  );
}

function MapWorkspace({
  map,
  maps,
  initialFeatureId,
}: {
  map: AtlasMap;
  maps: AtlasMap[];
  initialFeatureId: string | null;
}) {
  const { world, typeById, canEdit: canEditWorld, base, audience } = useWorld();
  // Reading the map at a date is a view, not a place to draw.
  const [asOf, setAsOf] = useState<number | null>(null);
  const [routing, setRouting] = useState(false);
  const [routeLine, setRouteLine] = useState<MapPoint[]>([]);
  const canEdit = canEditWorld && asOf === null;
  // 2D or 3D, kept in the link (?view=3d) so a reload stays where it was.
  const [searchParams, setSearchParams] = useSearchParams();
  const view3d = map.heightVersion != null && searchParams.get('view') === '3d';
  const heightQuery = useMapHeight(world.id, map, view3d);
  const updateMap = useUpdateMap(world.id);
  const navigate = useNavigate();
  const featuresQuery = useMapFeatures(world.id, map.id);
  const { data: timeline } = useTimeline(world.id);
  const [byEntityDates, setByEntityDates] = useState(true);
  // Read at a date, the map drops what does not hold then, and (optionally) places and people
  // outside their own dates. Done here, not by asking again, so playback is smooth.
  const entityDays = useMemo(
    () => new Map((timeline?.entities ?? []).map((e) => [e.id, e])),
    [timeline],
  );
  const allFeatures = featuresQuery.data ?? EMPTY_FEATURES;
  const features = useMemo(() => {
    if (asOf === null) return allFeatures;
    const point = pointAtDay(asOf);
    return allFeatures.filter((f) => {
      if (!isActiveAt(f.validFromDay, f.validToDay, point)) return false;
      const dated = byEntityDates && f.entityId ? entityDays.get(f.entityId) : undefined;
      return !dated || isActiveAt(dated.startDay, dated.endDay, point);
    });
  }, [allFeatures, asOf, byEntityDates, entityDays]);
  // The stretch of days anything on this map is dated across, for playback.
  const range = useMemo(() => {
    const days: number[] = [];
    for (const f of allFeatures) {
      for (const d of [f.validFromDay, f.validToDay, ...(f.pointDays ?? [])]) {
        if (d !== null && d !== undefined) days.push(d);
      }
      const dated = byEntityDates && f.entityId ? entityDays.get(f.entityId) : undefined;
      if (dated?.startDay != null) days.push(dated.startDay);
      if (dated?.endDay != null) days.push(dated.endDay);
    }
    if (days.length < 2) return null;
    const from = Math.min(...days);
    const to = Math.max(...days);
    return from === to ? null : { from, to };
  }, [allFeatures, byEntityDates, entityDays]);
  const layers = useMapLayers(world.id, map.id).data ?? EMPTY_LAYERS;
  const [layerChoices, setLayerChoices] = useState(() => readLayerChoices(map.id));
  const hiddenLayers = useMemo(
    () =>
      new Set(layers.filter((l) => !(layerChoices[l.id] ?? l.visibleByDefault)).map((l) => l.id)),
    [layers, layerChoices],
  );
  // The 3D view has no layer filter of its own, so it is given only what is switched on.
  const reliefFeatures = useMemo(
    () => features.filter((f) => !f.layerId || !hiddenLayers.has(f.layerId)),
    [features, hiddenLayers],
  );
  // Opening a map from its spot on this one: zoom toward the spot, then the page changes (see
  // MapTransitionStage). Under fog the viewer cannot see how much of an area is revealed, so only
  // a pin is zoomed toward; for anything else the page just changes.
  const queryClient = useQueryClient();
  const spotApi = useRef<MapSpotApi | null>(null);
  const handleSpotApi = useCallback((api: MapSpotApi | null) => {
    spotApi.current = api;
  }, []);
  const fog = useMemo<FogView>(
    () => ({ applies: map.fogEnabled && audience !== 'gm', reveals: null }),
    [map.fogEnabled, audience],
  );
  const spotFor = (childId: string) => {
    const feature = findSpot(reliefFeatures, childId, chosenSpotOf(map.id, childId));
    return feature && spotVisible(feature.points, fog)
      ? { featureId: feature.id, points: feature.points }
      : null;
  };
  const openFromSpot = useOpenFromSpot({
    api: spotApi,
    mapId: map.id,
    pointsOf: (id) =>
      reliefFeatures.find((f) => f.id === id && f.kind !== 'reveal')?.points ?? null,
    fog,
    enabled: !view3d,
    go: (to) => void navigate(to),
    prefetch: (childId) => prefetchMap(queryClient, world.id, childId),
  });
  const openMap = (childId: string, featureId: string) =>
    openFromSpot(featureId, childId, `${base}/atlas/${childId}`);
  const createFeature = useCreateFeature(world.id, map.id);
  const updateFeature = useUpdateFeature(world.id, map.id);
  const deleteFeature = useDeleteFeature(world.id, map.id);

  const [tool, setTool] = useState<MapTool>('select');
  const [draft, setDraft] = useState<MapPoint[]>([]);
  // `undefined` until something is clicked, so a feature from the link is selected to begin with.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const selectedId = picked === undefined ? initialFeatureId : picked;
  const [focus, setFocus] = useState<FocusRequest | null>(
    initialFeatureId ? { id: initialFeatureId, nonce: 0 } : null,
  );
  const [fitRequest, setFitRequest] = useState(0);
  const [newlyCreated, setNewlyCreated] = useState<string | null>(null);
  const [labelAt, setLabelAt] = useState<MapPoint | null>(null);

  // Relief: the height field's shadows for everyone, and the Height tool for those who can edit.
  // The terrain does not depend on the date, so reading "as of" a date keeps the saved settings.
  const reliefSettings = useReliefSettings(world.id, map, canEditWorld);
  const heightActive = tool === 'height' && canEdit;
  const field = useHeightField({
    worldId: world.id,
    map,
    relief: reliefSettings.relief,
    canEdit,
    active: heightActive,
  });

  const selected = features.find((f) => f.id === selectedId);
  const drawing = isDrawing(tool);
  const measuring = tool === 'measure';
  const measured = measuring && map.scale ? pathLength(draft, map, map.scale) : null;
  const measureLabel =
    measured !== null && map.scale && draft.length >= 2
      ? formatDistance(measured, map.scale.unit)
      : null;

  function toggleLayer(layerId: string) {
    const next = { ...layerChoices, [layerId]: hiddenLayers.has(layerId) };
    setLayerChoices(next);
    try {
      localStorage.setItem(`atlas.layers.${map.id}`, JSON.stringify(next));
    } catch {
      // Private windows can refuse storage; the choice then lasts until the page closes.
    }
  }

  function chooseView(next: '2d' | '3d') {
    if (next === '3d') {
      // Nothing is drawn or measured in 3D, so put those tools away.
      setTool('select');
      setDraft([]);
      setRouting(false);
    }
    setSearchParams(
      (params) => {
        if (next === '3d') params.set('view', '3d');
        else params.delete('view');
        return params;
      },
      { replace: true },
    );
  }

  function chooseTool(next: MapTool) {
    setTool(next);
    setDraft([]);
    if (next !== 'select') setPicked(null);
  }

  async function create(kind: FeatureKind, points: MapPoint[], label = '') {
    try {
      const feature = await createFeature.mutateAsync({
        kind,
        points,
        label,
        ...(kind === 'journey' ? { lineStyle: 'dashed' as const } : {}),
      });
      setPicked(feature.id);
      setNewlyCreated(feature.id);
      setTool('select');
      setDraft([]);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  function addDraftPoint(point: MapPoint) {
    // Arrows and circles take two points: the second click finishes them.
    if (isDrawing(tool) && isTwoPoint(tool) && draft.length === 1) {
      void create(tool, [draft[0]!, point]);
      return;
    }
    setDraft((points) => [...points, point]);
  }

  function finishDraft() {
    if (!drawing) return;
    const points = dedupe(draft);
    const { min } = FEATURE_POINT_LIMITS[tool];
    if (points.length < min) {
      toast.error(`A ${FEATURE_KIND_LABELS[tool].toLowerCase()} needs at least ${min} points`);
      return;
    }
    void create(tool, points);
  }

  function change(patch: FeatureUpdateInput) {
    if (!selected) return;
    updateFeature.mutate(
      { id: selected.id, ...patch },
      { onError: (error) => toast.error(errorMessage(error)) },
    );
  }

  function submitLabel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = String(new FormData(event.currentTarget).get('text') ?? '').trim();
    if (!labelAt || !text) return;
    void create('label', [labelAt], text);
    setLabelAt(null);
  }

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    // Undo and redo for the brush strokes, even with a slider focused (but not in a text field).
    if (
      heightActive &&
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.defaultPrevented &&
      ['z', 'y'].includes(event.key.toLowerCase()) &&
      !isTextEntry(target) &&
      !target?.closest('[role="dialog"]')
    ) {
      event.preventDefault();
      if (event.key.toLowerCase() === 'y' || event.shiftKey) field.redo();
      else field.undo();
      return;
    }
    // Typing in a field, or a dialog already handling Escape, isn't ours.
    if (event.defaultPrevented || target?.closest('input, textarea, select, [contenteditable]')) {
      return;
    }
    if (event.key === 'Enter' && drawing) {
      finishDraft();
    } else if (event.key === 'Escape') {
      if (draft.length > 0) setDraft([]);
      else if (tool !== 'select') setTool('select');
      else setPicked(null);
    } else if (event.key === 'Backspace' && (drawing || measuring) && draft.length > 0) {
      event.preventDefault();
      setDraft((points) => points.slice(0, -1));
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const hint =
    tool === 'pin'
      ? 'Click the map to drop a pin.'
      : tool === 'label'
        ? 'Click the map where the text should go.'
        : measuring
          ? 'Click along your route to measure it.'
          : drawing
            ? draft.length === 0
              ? `Click to start the ${FEATURE_KIND_LABELS[tool].toLowerCase()}.`
              : 'Keep clicking to add points. Double-click or press Enter to finish.'
            : null;

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] flex-col lg:h-dvh lg:flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b bg-background px-3 py-2">
          <div className="min-w-0 flex-1 basis-48">
            <Breadcrumbs map={map} maps={maps} />
          </div>
          {canEdit && !view3d ? (
            <div
              role="toolbar"
              aria-label="Map tools"
              className="flex flex-wrap items-center gap-0.5"
            >
              {TOOLS.map(({ tool: value, label, icon: Icon }) => (
                <Button
                  key={value}
                  variant={tool === value ? 'default' : 'ghost'}
                  size="sm"
                  aria-pressed={tool === value}
                  title={label}
                  onClick={() => chooseTool(value)}
                >
                  <Icon />
                  <span className="hidden sm:inline">{label}</span>
                </Button>
              ))}
            </div>
          ) : null}
          {map.heightVersion != null ? (
            <div role="group" aria-label="2D or 3D" className="flex items-center gap-0.5">
              {(['2d', '3d'] as const).map((value) => (
                <Button
                  key={value}
                  variant={(value === '3d') === view3d ? 'default' : 'ghost'}
                  size="sm"
                  aria-pressed={(value === '3d') === view3d}
                  title={value === '3d' ? 'See the land in 3D' : 'Flat map'}
                  onClick={() => chooseView(value)}
                >
                  {value.toUpperCase()}
                </Button>
              ))}
            </div>
          ) : null}
          <div className="flex items-center gap-0.5">
            <Button
              variant={measuring ? 'default' : 'ghost'}
              size="sm"
              aria-pressed={measuring}
              title="Measure distances"
              aria-label="Measure"
              disabled={view3d}
              onClick={() => chooseTool(measuring ? 'select' : 'measure')}
            >
              <Ruler />
              <span className="hidden sm:inline">Measure</span>
            </Button>
            <Button
              variant={routing ? 'default' : 'ghost'}
              size="sm"
              aria-pressed={routing}
              title="Find a route between two pins"
              aria-label="Route"
              disabled={view3d}
              onClick={() => {
                setRouting((on) => !on);
                setTool('select');
                setDraft([]);
              }}
            >
              <Waypoints />
              <span className="hidden sm:inline">Route</span>
            </Button>
            <MapAsOf
              value={asOf}
              onChange={setAsOf}
              playFrom={range?.from ?? null}
              byEntityDates={byEntityDates}
              onByEntityDates={setByEntityDates}
            />
            <LayersMenu
              mapId={map.id}
              layers={layers}
              hidden={hiddenLayers}
              canEdit={canEdit}
              onToggle={toggleLayer}
              relief={
                field.raster
                  ? {
                      settings: reliefSettings.relief,
                      shadingOn: reliefSettings.shadingOn,
                      onShadingOn: reliefSettings.setShadingOn,
                      onChange: canEditWorld ? reliefSettings.change : undefined,
                    }
                  : undefined
              }
            />
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={view3d}
              onClick={() => setFitRequest((n) => n + 1)}
            >
              <Maximize />
              <span className="sr-only">Show the whole map</span>
            </Button>
            {canEdit ? (
              <MapSettingsDialog
                map={map}
                maps={maps}
                trigger={
                  <Button variant="ghost" size="icon-sm">
                    <Settings />
                    <span className="sr-only">Map settings</span>
                  </Button>
                }
              />
            ) : null}
          </div>
        </header>

        <div className="relative min-h-0 flex-1">
          <MapTransitionStage
            className="absolute inset-0"
            mapId={map.id}
            parentId={map.parentId}
            api={spotApi}
            spotFor={spotFor}
            ready={!featuresQuery.isPending}
            enabled={!view3d}
          >
            <MapCanvas
              worldId={world.id}
              map={map}
              features={features}
              typeById={typeById}
              tool={tool}
              canEdit={canEdit}
              selectedId={selectedId ?? null}
              focus={focus}
              draft={draft}
              hiddenLayers={hiddenLayers}
              measureLabel={measureLabel}
              fitRequest={fitRequest}
              asOfDay={asOf}
              highlight={routing ? routeLine : EMPTY_POINTS}
              heightView={{
                raster: field.raster,
                rev: field.rev,
                relief: reliefSettings.relief,
                shadingOn: reliefSettings.shadingOn,
                tintOn: heightActive && field.tintOn,
              }}
              painter={field.painter}
              onSelect={setPicked}
              onPlace={(kind, point) =>
                kind === 'pin' ? void create('pin', [point]) : setLabelAt(point)
              }
              onDraftAdd={addDraftPoint}
              onDraftFinish={finishDraft}
              onMovePoints={(id, points) =>
                updateFeature.mutate(
                  { id, points },
                  { onError: (error) => toast.error(errorMessage(error)) },
                )
              }
              onOpenMap={openMap}
              onSpotApi={handleSpotApi}
            />
          </MapTransitionStage>

          {view3d ? (
            <div className="absolute inset-0 z-[5] bg-background">
              <Suspense
                fallback={
                  <div className="flex h-full items-center justify-center">
                    <Spinner className="size-6" />
                  </div>
                }
              >
                {heightQuery.data ? (
                  <ReliefView
                    worldId={world.id}
                    map={map}
                    raster={heightQuery.data}
                    features={reliefFeatures}
                    canEdit={canEdit}
                    selectedId={selectedId ?? null}
                    onSelectFeature={setPicked}
                    onReliefChange={
                      canEdit
                        ? (relief) =>
                            updateMap.mutate(
                              { id: map.id, relief },
                              { onError: (error) => toast.error(errorMessage(error)) },
                            )
                        : undefined
                    }
                  />
                ) : (
                  <div className="flex h-full items-center justify-center">
                    <Spinner className="size-6" />
                  </div>
                )}
              </Suspense>
            </div>
          ) : null}

          {asOf !== null && range ? (
            <div className="absolute inset-x-3 top-3 z-10">
              <PlaybackBar
                from={range.from}
                to={range.to}
                value={asOf}
                onChange={setAsOf}
                onClose={() => setAsOf(null)}
              />
            </div>
          ) : null}

          {hint ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center px-3">
              <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 rounded-lg border bg-card/95 px-3 py-2 text-sm shadow-lg backdrop-blur">
                <span>{hint}</span>
                {drawing && draft.length > 0 ? (
                  <>
                    <Button size="sm" onClick={finishDraft}>
                      <Check /> Finish
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setDraft((p) => p.slice(0, -1))}
                    >
                      <Undo2 /> Undo
                    </Button>
                  </>
                ) : null}
                <Button size="sm" variant="ghost" onClick={() => chooseTool('select')}>
                  <X /> Cancel
                </Button>
              </div>
            </div>
          ) : null}

          {featuresQuery.isPending ? (
            <div className="absolute right-3 top-3 z-10 rounded-full border bg-card p-1.5 shadow">
              <Spinner />
            </div>
          ) : null}
        </div>
      </div>

      <aside className="max-h-[42dvh] shrink-0 overflow-y-auto border-t bg-sidebar lg:max-h-none lg:w-[340px] lg:border-l lg:border-t-0">
        {heightActive ? (
          <HeightPanel
            brush={field.brush}
            onBrush={field.setBrush}
            tintOn={field.tintOn}
            onTint={field.setTintOn}
            hasHeight={map.heightVersion != null}
            loading={field.loading}
            status={field.status}
            canUndo={field.canUndo}
            canRedo={field.canRedo}
            onUndo={field.undo}
            onRedo={field.redo}
          />
        ) : measuring ? (
          <MeasurePanel
            map={map}
            points={draft}
            canEdit={canEdit}
            onUndo={() => setDraft((points) => points.slice(0, -1))}
            onClear={() => setDraft([])}
            onSaveAsPath={() => void create('path', dedupe(draft))}
          />
        ) : routing ? (
          <RoutePanel map={map} features={features} onRoute={setRouteLine} />
        ) : selected ? (
          <FeaturePanel
            key={selected.id}
            feature={selected}
            map={map}
            maps={maps}
            layers={layers}
            canEdit={canEdit}
            autoFocusLabel={newlyCreated === selected.id}
            onOpenMap={openMap}
            onChange={change}
            onClose={() => setPicked(null)}
            onDelete={async () => {
              try {
                await deleteFeature.mutateAsync(selected.id);
                setPicked(null);
              } catch (error) {
                toast.error(errorMessage(error));
              }
            }}
          />
        ) : (
          <MapInfoPanel
            map={map}
            maps={maps}
            features={features}
            canEdit={canEdit}
            onPick={(id) => {
              setPicked(id);
              setFocus((current) => ({ id, nonce: (current?.nonce ?? 0) + 1 }));
            }}
          />
        )}
      </aside>

      <Dialog open={labelAt !== null} onOpenChange={(open) => !open && setLabelAt(null)}>
        <DialogContent title="Text label" description="Names a sea, a kingdom, a mountain range…">
          <form onSubmit={submitLabel} className="space-y-4">
            <Input name="text" required maxLength={120} autoFocus aria-label="Label text" />
            <DialogFooter className="mt-0">
              <Button type="submit">Add label</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Unfinished({ map, maps }: { map: AtlasMap; maps: AtlasMap[] }) {
  const { world, canEdit, base } = useWorld();
  const retry = useRetryMap(world.id);
  return (
    <div className="mx-auto max-w-xl space-y-6 px-4 py-10">
      <Breadcrumbs map={map} maps={maps} />
      {map.status === 'processing' ? (
        <EmptyState icon={<Spinner className="size-8" />} title="Preparing your map">
          <p>
            {map.name} is being cut into tiles so it zooms smoothly. Large maps can take a few
            minutes. This page opens the map as soon as it is ready.
          </p>
        </EmptyState>
      ) : (
        <EmptyState icon={<RotateCcw />} title="This map could not be prepared">
          <p>{map.error || 'Something went wrong while cutting the image into tiles.'}</p>
          {canEdit ? (
            <div className="mt-4 flex justify-center gap-2">
              <Button
                disabled={retry.isPending}
                onClick={() =>
                  retry.mutate(map.id, { onError: (error) => toast.error(errorMessage(error)) })
                }
              >
                Try again
              </Button>
              <MapSettingsDialog
                map={map}
                maps={maps}
                trigger={<Button variant="outline">Settings</Button>}
              />
            </div>
          ) : null}
        </EmptyState>
      )}
      <Button asChild variant="ghost">
        <Link to={`${base}/atlas`}>Back to the Atlas</Link>
      </Button>
    </div>
  );
}

export function MapPage() {
  const { mapId = '' } = useParams();
  const { world, base } = useWorld();
  const [searchParams] = useSearchParams();
  const mapQuery = useMap(world.id, mapId);
  const { data: maps = [] } = useMaps(world.id);

  if (mapQuery.isError) {
    return (
      <div className="mx-auto max-w-md px-4 py-24">
        <EmptyState title="Map not found">
          <p>It may have been deleted.</p>
          <Button asChild variant="outline" className="mt-4">
            <Link to={`${base}/atlas`}>Back to the Atlas</Link>
          </Button>
        </EmptyState>
      </div>
    );
  }
  const map = mapQuery.data;
  if (!map) return <PageSpinner />;
  if (map.status !== 'ready') return <Unfinished map={map} maps={maps} />;

  const featureId = searchParams.get('feature');
  return (
    // A link to a different pin restarts the workspace, which selects and shows it.
    <MapWorkspace
      key={`${map.id}:${featureId ?? ''}`}
      map={map}
      maps={maps}
      initialFeatureId={featureId}
    />
  );
}

export { MapPage as Component };
