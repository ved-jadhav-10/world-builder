import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { MapPoint } from '@atlas/shared';
import type { MapSpotApi } from '@/lib/map-spot';
import { spotVisible, TRANSITION_MS, type FogView } from '@/lib/map-transition';
import { rememberChosenSpot, rememberRestView } from '@/lib/map-transition-store';

export interface OpenFromSpotOptions {
  api: RefObject<MapSpotApi | null>;
  mapId: string;
  /** The points of a feature on this map that the viewer can see, or null when there is none. */
  pointsOf: (featureId: string) => MapPoint[] | null;
  /** What the viewer may know of this map's fog of war. */
  fog: FogView;
  /** Off for the 3D view and while drawing. */
  enabled?: boolean;
  /** Actually changes the page. */
  go: (to: string) => void;
  /** Starts loading the next map's data while the zoom plays. */
  prefetch?: (childId: string) => void;
}

const reducedMotion = () =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Opens another map from a spot on this one: the map zooms toward the spot, then the page changes
 * (and the next screen grows the new map out of the spot; see `MapTransitionStage`). Without a
 * spot the viewer may be taken to, or with reduced motion, it changes the page straight away.
 *
 * Interrupting is safe: a second open while one plays is ignored, any key press, click, scroll or
 * touch finishes the move at once (Escape stays here instead), and leaving the page cancels it.
 */
export function useOpenFromSpot(options: OpenFromSpotOptions) {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const running = useRef<{ stop: () => void } | null>(null);

  // Leaving this map by any other route drops a move in progress without changing the page.
  useEffect(
    () => () => {
      running.current?.stop();
      running.current = null;
    },
    [],
  );

  return useCallback((featureId: string | null, childId: string, to: string) => {
    const { api, mapId, pointsOf, fog, enabled = true, go, prefetch } = latest.current;
    if (running.current) return;
    const points = featureId ? pointsOf(featureId) : null;
    const spotApi = api.current;
    const target =
      enabled && points && spotApi && !reducedMotion() && spotVisible(points, fog)
        ? spotApi.spotView(points)
        : null;
    const here = spotApi?.getView();
    if (!featureId || !target || !here || !spotApi) {
      go(to);
      return;
    }

    rememberRestView(mapId, here);
    rememberChosenSpot(mapId, childId, featureId);
    prefetch?.(childId);
    const back = here;
    const live = spotApi;
    let done = false;
    const unlisten = () => {
      for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) {
        window.removeEventListener(type, interrupt, { capture: true });
      }
    };
    const end = (navigate: boolean) => {
      if (done) return;
      done = true;
      unlisten();
      running.current = null;
      live.stop();
      if (navigate) go(to);
    };
    function interrupt(event: Event) {
      if (event instanceof KeyboardEvent && event.key === 'Tab') return;
      // Escape means "not after all" (glide back); anything else means "hurry up".
      if (event instanceof KeyboardEvent && event.key === 'Escape') {
        end(false);
        void live.flyTo(back, TRANSITION_MS.fly);
      } else {
        end(true);
      }
    }
    running.current = { stop: () => end(false) };
    for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) {
      window.addEventListener(type, interrupt, { capture: true, passive: true });
    }
    void live.flyTo(target, TRANSITION_MS.fly).then(() => end(true));
  }, []);
}
