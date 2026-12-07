import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import type { MapPoint } from '@atlas/shared';
import type { MapSpotApi } from '@/lib/map-spot';
import {
  chooseMotion,
  coverAspect,
  parseMapPath,
  rectTransform,
  transformCss,
  transitionDirection,
  TRANSITION_MS,
  type Size,
} from '@/lib/map-transition';
import {
  clearDeparture,
  peekDeparture,
  restViewOf,
  setDeparture,
  type Departure,
} from '@/lib/map-transition-store';

/** A feature on a map that opens another map, as far as the transition may use it. */
export interface Spot {
  featureId: string;
  points: MapPoint[];
}

export interface MapTransitionStageProps {
  mapId: string;
  /** The map this one sits inside, if any. */
  parentId: string | null;
  /** What the map component offers for moving around; see `createSpotApi`. */
  api: RefObject<MapSpotApi | null>;
  /**
   * The spot on this map that opens `childId`, or null when there is none or the viewer may not
   * be taken toward it (fog of war, a hidden layer). Called when leaving and arriving.
   */
  spotFor: (childId: string) => Spot | null;
  /** True once `spotFor` can be trusted (the map's items have arrived). */
  ready: boolean;
  /** Off for the 3D view, which has no transition. */
  enabled?: boolean;
  /** Layout of the stage itself; it must have a size of its own. */
  className?: string;
  children: ReactNode;
}

const reducedMotion = () =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A copy of what is on screen, with canvases (relief shading) painted in, since cloning loses them. */
function snapshotOf(source: HTMLElement): HTMLElement {
  const copy = source.cloneNode(true) as HTMLElement;
  const from = source.querySelectorAll('canvas');
  const to = copy.querySelectorAll('canvas');
  from.forEach((canvas, index) => {
    const target = to[index];
    try {
      if (target && canvas.width > 0 && canvas.height > 0)
        target.getContext('2d')?.drawImage(canvas, 0, 0);
    } catch {
      // A canvas that will not copy is simply left blank in the picture.
    }
  });
  // Nothing in a picture may take focus, be read out or react to the pointer.
  copy.setAttribute('inert', '');
  copy.setAttribute('aria-hidden', 'true');
  copy.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  return copy;
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Wraps a map and plays the drill-down transition between a map and the map inside one of its
 * spots. It does two jobs, both without the map component knowing:
 *  - Leaving: when the next address is another map that is connected to this one, it keeps a
 *    picture of this map (and where the spot was) for the next screen.
 *  - Arriving: when it finds such a picture meant for this map, it plays the move. Going down,
 *    the new map grows out of the spot on the picture; going up, the picture shrinks into the
 *    spot while this map zooms back out to where it was before.
 * A reload, a link from outside or a map that is not connected finds no picture, so nothing plays.
 */
export function MapTransitionStage({
  mapId,
  parentId,
  api,
  spotFor,
  ready,
  enabled = true,
  className = 'relative',
  children,
}: MapTransitionStageProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ mapId, parentId, spotFor, ready, enabled, api });
  useEffect(() => {
    latest.current = { mapId, parentId, spotFor, ready, enabled, api };
  });

  // Leaving. Layout cleanups run before the old screen's elements leave the page, so the map is
  // still there to copy.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const content = contentRef.current;
    return () => {
      try {
        const now = latest.current;
        const next = parseMapPath(window.location.pathname);
        // Staying on this map (a dev-mode remount, another pin in the link) is not leaving it.
        if (!next || next.id === now.mapId || !now.enabled || !root || !content) return;
        const spot = now.ready ? now.spotFor(next.id) : null;
        const goingUp = now.parentId === next.id;
        if (!spot && !goingUp) return;
        const size = { width: root.clientWidth, height: root.clientHeight };
        if (size.width === 0 || size.height === 0) return;
        const rect = spot ? now.api.current?.rectOf(spot.points) : null;
        setDeparture({
          fromId: now.mapId,
          fromParentId: now.parentId,
          toId: next.id,
          scope: next.scope,
          at: Date.now(),
          clone: snapshotOf(content),
          size,
          spot: spot && rect ? { featureId: spot.featureId, rect } : null,
        });
      } catch {
        // A transition is a nicety: if copying the map goes wrong, the page just changes.
      }
    };
  }, []);

  // Arriving.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const content = contentRef.current;
    const here = parseMapPath(window.location.pathname);
    const departure =
      enabled && here && here.id === mapId
        ? peekDeparture(mapId, here.scope, TRANSITION_MS.maxAge)
        : null;
    if (!root || !content || !departure || typeof content.animate !== 'function') return;
    const run = playArrival({
      root,
      content,
      departure,
      mapId,
      parentId,
      api,
      latest,
    });
    return run.cancel;
    // The arrival belongs to this screen's first moment only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div ref={rootRef} className={className}>
      <div ref={contentRef} className="relative h-full w-full">
        {children}
      </div>
    </div>
  );
}

interface ArrivalOptions {
  root: HTMLElement;
  content: HTMLElement;
  departure: Departure;
  mapId: string;
  parentId: string | null;
  api: RefObject<MapSpotApi | null>;
  latest: RefObject<{
    ready: boolean;
    spotFor: (childId: string) => Spot | null;
  }>;
}

function playArrival(options: ArrivalOptions): { cancel: () => void } {
  const { root, content, departure, mapId, parentId, api, latest } = options;
  // Going up cannot be confirmed until this map's items are in, so it is assumed for now.
  const direction = transitionDirection({
    fromId: departure.fromId,
    fromParentId: departure.fromParentId,
    toId: mapId,
    toParentId: parentId,
    leavingSpot: departure.spot !== null,
    arrivingSpot: true,
  });
  if (!direction) {
    clearDeparture(departure);
    return { cancel: () => undefined };
  }
  const reduced = chooseMotion({ direction, reducedMotion: reducedMotion() }) === 'fade';
  const goingDown = direction === 'down';
  const goingUp = !goingDown;

  const size = (): Size => ({ width: root.clientWidth, height: root.clientHeight });
  const animations: Animation[] = [];
  let finished = false;

  // The picture of the map that was left, laid over (or, going down, under) this one.
  const overlay = document.createElement('div');
  overlay.style.cssText = `position:absolute;left:0;top:0;width:100%;height:100%;overflow:hidden;pointer-events:none;transform-origin:0 0;`;
  overlay.setAttribute('aria-hidden', 'true');
  overlay.append(departure.clone);
  if (goingDown && !reduced) root.insertBefore(overlay, content);
  else root.append(overlay);
  if (!goingDown) overlay.style.zIndex = '20';
  content.style.pointerEvents = 'none';

  const play = (el: HTMLElement, keyframes: Keyframe[], ms: number, easing: string) => {
    const animation = el.animate(keyframes, { duration: ms, easing, fill: 'both' });
    animations.push(animation);
    return animation.finished.catch(() => undefined);
  };

  const interrupt = (event: Event) => {
    if (event instanceof KeyboardEvent && event.key === 'Tab') return;
    finish();
  };
  const listen = () => {
    for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) {
      window.addEventListener(type, interrupt, { capture: true, passive: true });
    }
  };
  const unlisten = () => {
    for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) {
      window.removeEventListener(type, interrupt, { capture: true });
    }
  };

  let restView = restViewOf(mapId);
  /** Ends everything at once and leaves the map at its normal place. */
  function finish(movePlace = true) {
    if (finished) return;
    finished = true;
    unlisten();
    for (const animation of animations) animation.cancel();
    api.current?.stop();
    if (movePlace && goingUp) {
      restView ??= api.current?.fitView() ?? null;
      if (restView) api.current?.jumpTo(restView);
    }
    overlay.remove();
    content.style.pointerEvents = '';
    clearDeparture(departure);
    // Focus was on something that has gone; put it on the map so the keyboard can carry on.
    const active = document.activeElement;
    if (!active || active === document.body) {
      api.current?.element()?.focus({ preventScroll: true });
    }
  }

  const ease = 'cubic-bezier(0.22, 0.61, 0.36, 1)';
  listen();

  const fadeOut = async () => {
    await play(overlay, [{ opacity: 1 }, { opacity: 0 }], TRANSITION_MS.fade, 'linear');
    finish();
  };

  void (async () => {
    try {
      if (goingDown && !reduced) {
        // The new map grows out of the spot, as the old one fades back behind it.
        const rect = coverAspect(departure.spot!.rect, size());
        const from = transformCss(rectTransform(rect, size()));
        await Promise.all([
          play(
            content,
            [
              { transformOrigin: '0 0', transform: from, opacity: 0, offset: 0 },
              { transformOrigin: '0 0', opacity: 1, offset: 0.6 },
              { transformOrigin: '0 0', transform: 'none', opacity: 1, offset: 1 },
            ],
            TRANSITION_MS.grow,
            ease,
          ),
          play(
            overlay,
            [
              { opacity: 1, transform: 'none' },
              { opacity: 0, transform: 'scale(1.06)' },
            ],
            TRANSITION_MS.grow,
            ease,
          ),
        ]);
        finish();
        return;
      }
      if (goingDown) {
        await fadeOut();
        return;
      }

      // Going up needs this map drawn and its items known, to find the spot to shrink into.
      const waitUntil = Date.now() + TRANSITION_MS.wait;
      while (!finished && !(latest.current.ready && api.current?.size())) {
        if (Date.now() > waitUntil) break;
        await nextFrame();
      }
      if (finished) return;
      const spot = latest.current.ready ? latest.current.spotFor(departure.fromId) : null;
      const target = spot ? (api.current?.spotView(spot.points) ?? null) : null;
      const confirmed = transitionDirection({
        fromId: departure.fromId,
        fromParentId: departure.fromParentId,
        toId: mapId,
        toParentId: parentId,
        leavingSpot: false,
        arrivingSpot: spot !== null,
      });
      if (confirmed !== 'up' || !spot || !target || !api.current) {
        finish(); // Not drawable or not for this viewer's eyes: a plain page change.
        return;
      }
      restView ??= api.current.fitView();
      if (reduced) {
        if (restView) api.current.jumpTo(restView);
        await fadeOut();
        return;
      }
      // Start from the close-up of the spot, so the picture has somewhere to shrink to.
      api.current.jumpTo(target);
      const spotRect = api.current.rectOf(spot.points);
      if (!spotRect || !restView) {
        finish();
        return;
      }
      const rect = coverAspect(spotRect, size());
      await Promise.all([
        play(
          overlay,
          [
            { transformOrigin: '0 0', transform: 'none', opacity: 1, offset: 0 },
            { transformOrigin: '0 0', opacity: 1, offset: 0.45 },
            {
              transformOrigin: '0 0',
              transform: transformCss(rectTransform(rect, size())),
              opacity: 0,
              offset: 1,
            },
          ],
          TRANSITION_MS.up,
          ease,
        ),
        api.current.flyTo(restView, TRANSITION_MS.up),
      ]);
      finish(false);
    } catch {
      finish();
    }
  })();

  return {
    // Unmounting mid-way (the user went elsewhere) just tidies up.
    cancel: () => {
      if (finished) return;
      finished = true;
      unlisten();
      for (const animation of animations) animation.cancel();
      api.current?.stop();
      overlay.remove();
      content.style.pointerEvents = '';
    },
  };
}
