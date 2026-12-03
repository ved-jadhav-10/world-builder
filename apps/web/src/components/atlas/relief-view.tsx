import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AtlasMap, HeightRaster, MapFeature, Relief } from '@atlas/shared';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/misc';
import { pickTileLevel } from '@/lib/relief-geometry';
import { ReliefScene, webglAvailable } from '@/lib/relief-scene';
import { composeMapPicture } from '@/lib/relief-texture';
import { useWorld } from '@/lib/world-context';

/*
 * The 3D relief view of a map: its picture draped over its height field, with pins and lines on
 * the ground. Loaded with React.lazy from the map page, so three.js stays out of the main bundle.
 * The scene itself lives in lib/relief-scene.ts; this is the React shell around it: sizing, the
 * little controls panel, and keeping the scene in step with the page's data.
 */

export interface ReliefViewProps {
  worldId: string;
  /** Has width, height, imageVersion, heightVersion and relief (defaults filled in). */
  map: AtlasMap;
  /** From useMapHeight; for players it is already flattened under fog. */
  raster: HeightRaster;
  /** Exactly what the 2D view shows: layers, as-of date and audience already applied. */
  features: MapFeature[];
  /** GM or editor: may save exaggeration and sun to the map. */
  canEdit: boolean;
  onSelectFeature: (featureId: string) => void;
  /** Saves part of the relief settings (GM/editor only). */
  onReliefChange?: (patch: Partial<Relief>) => void;
  /** The item whose panel is open, drawn with a halo. */
  selectedId?: string | null;
}

/** The longest picture asked for, whatever the graphics card could take. */
const MAX_PICTURE_SIDE = 4096;
const SAVE_DELAY_MS = 500;

export default function ReliefView({
  worldId,
  map,
  raster,
  features,
  canEdit,
  onSelectFeature,
  onReliefChange,
  selectedId = null,
}: ReliefViewProps) {
  const { typeById } = useWorld();
  const stageRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState<ReliefScene | null>(null);
  // On a phone the controls would cover the map, so they start folded away.
  const [panelOpen, setPanelOpen] = useState(() => window.innerWidth >= 640);
  const [supported] = useState(webglAvailable);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>({
    done: 0,
    total: 0,
  });

  const select = useRef(onSelectFeature);
  useEffect(() => {
    select.current = onSelectFeature;
  });

  // The scene lives as long as this map's picture and shape do.
  const { width, height, imageVersion } = map;
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !supported) return;
    let created: ReliefScene;
    try {
      created = new ReliefScene(
        stage,
        { width, height },
        {
          onSelect: (id) => select.current(id),
          onFirstFrame: (ms) =>
            rootRef.current?.setAttribute('data-first-frame-ms', String(Math.round(ms))),
        },
      );
    } catch {
      // The context could not be made after all; the page carries on without it.
      return;
    }
    const resizer = new ResizeObserver(() => created.resize());
    resizer.observe(stage);
    // The page follows the light/dark theme through an attribute on <html>.
    const themer = new MutationObserver(() => created.setTheme());
    themer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    setScene(created);
    return () => {
      resizer.disconnect();
      themer.disconnect();
      created.dispose();
      setScene(null);
    };
  }, [supported, width, height, imageVersion]);

  const { seaLevel } = map.relief;
  useEffect(() => {
    scene?.setTerrain(raster, seaLevel);
  }, [scene, raster, seaLevel]);

  useEffect(() => {
    scene?.setFeatures(features, { typeById, selectedId });
  }, [scene, features, typeById, selectedId]);

  // The picture: tiles of the map at the biggest size the graphics card is happy with.
  useEffect(() => {
    if (!scene) return;
    const controller = new AbortController();
    const level = pickTileLevel(width, height, Math.min(MAX_PICTURE_SIDE, scene.maxTextureSize));
    composeMapPicture({
      worldId,
      mapId: map.id,
      imageVersion,
      level,
      signal: controller.signal,
      onProgress: (done, total) => setProgress({ done, total }),
    })
      .then(({ canvas }) => {
        if (controller.signal.aborted) return;
        scene.setPicture(canvas);
        rootRef.current?.setAttribute('data-picture', 'ready');
        setProgress(null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setProgress(null);
      });
    return () => controller.abort();
  }, [scene, worldId, map.id, width, height, imageVersion]);

  // Height and sun: moved at once on screen; saved for everyone only by a GM or editor.
  const [exaggeration, setExaggeration] = useState(map.relief.exaggeration);
  const [sun, setSun] = useState(map.relief.sunAzimuth);
  const dirty = useRef(false);
  useEffect(() => {
    // Take the saved values when they change underneath us, unless a slider is mid-drag.
    if (dirty.current) {
      if (map.relief.exaggeration === exaggeration && map.relief.sunAzimuth === sun) {
        dirty.current = false;
      }
      return;
    }
    setExaggeration(map.relief.exaggeration);
    setSun(map.relief.sunAzimuth);
  }, [map.relief.exaggeration, map.relief.sunAzimuth, exaggeration, sun]);

  useEffect(() => {
    scene?.setExaggeration(exaggeration);
  }, [scene, exaggeration]);
  useEffect(() => {
    scene?.setSun(sun);
  }, [scene, sun]);

  const pending = useRef<Partial<Relief>>({});
  const timer = useRef(0);
  const save = useRef(onReliefChange);
  useEffect(() => {
    save.current = onReliefChange;
  });
  function flush() {
    window.clearTimeout(timer.current);
    timer.current = 0;
    const patch = pending.current;
    pending.current = {};
    if (Object.keys(patch).length > 0) save.current?.(patch);
  }
  // Leaving the view (to 2D, say) must not lose a change made a moment ago.
  useEffect(() => flush, []);

  function change(patch: Partial<Relief>) {
    if (patch.exaggeration !== undefined) setExaggeration(patch.exaggeration);
    if (patch.sunAzimuth !== undefined) setSun(patch.sunAzimuth);
    if (!canEdit || !onReliefChange) return;
    dirty.current = true;
    pending.current = { ...pending.current, ...patch };
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, SAVE_DELAY_MS);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!scene) return;
    const steps: Record<string, [number, number, number]> = {
      ArrowLeft: [-8, 0, 1],
      ArrowRight: [8, 0, 1],
      ArrowUp: [0, -5, 1],
      ArrowDown: [0, 5, 1],
      '+': [0, 0, 0.85],
      '=': [0, 0, 0.85],
      '-': [0, 0, 1.18],
      _: [0, 0, 1.18],
    };
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    scene.nudge(...step);
  }

  if (!supported) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-muted-foreground">
        Your browser can&rsquo;t show 3D here.
      </div>
    );
  }

  return (
    <div ref={rootRef} className="relative h-full w-full overflow-hidden">
      <div
        ref={stageRef}
        role="application"
        aria-label="3D view of the map. Arrow keys turn and tilt it; plus and minus zoom."
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="absolute inset-0 cursor-grab touch-none overflow-hidden outline-none active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      />

      {progress ? (
        <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center">
          <div className="flex items-center gap-2 rounded-full border bg-card/95 px-3 py-1.5 text-sm text-muted-foreground shadow">
            <Spinner />
            <span>
              Painting the map
              {progress.total > 1 ? ` (${progress.done} of ${progress.total})` : ''}
            </span>
          </div>
        </div>
      ) : null}

      {/* Top left: the bottom of the page is where the preview-as banner sits, and it would hide the toggle. */}
      <div className="absolute left-3 top-3 z-10 flex flex-col items-start gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={panelOpen ? 'bg-accent shadow' : 'bg-card/95 shadow'}
          aria-pressed={panelOpen}
          onClick={() => setPanelOpen((open) => !open)}
        >
          <SlidersHorizontal /> View
        </Button>
        {panelOpen ? (
          <div className="w-52 space-y-2 rounded-lg border bg-card/95 p-3 text-sm shadow-lg backdrop-blur">
            <label className="block">
              <span className="flex justify-between text-xs text-muted-foreground">
                <span>Height</span>
                <span className="tabular-nums">{exaggeration.toFixed(1)}&times;</span>
              </span>
              <input
                type="range"
                min={0.2}
                max={5}
                step={0.1}
                value={Math.min(5, Math.max(0.2, exaggeration))}
                onChange={(event) => change({ exaggeration: Number(event.target.value) })}
                className="h-5 w-full accent-primary"
              />
            </label>
            <label className="block">
              <span className="flex justify-between text-xs text-muted-foreground">
                <span>Sun</span>
                <span className="tabular-nums">{Math.round(sun)}&deg;</span>
              </span>
              <input
                type="range"
                min={0}
                max={360}
                step={5}
                value={sun}
                onChange={(event) => change({ sunAzimuth: Number(event.target.value) })}
                className="h-5 w-full accent-primary"
              />
            </label>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-full"
              onClick={() => scene?.resetView()}
            >
              <RotateCcw /> Reset view
            </Button>
            {canEdit ? null : (
              <p className="text-xs text-muted-foreground">Changes here are only for you.</p>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
