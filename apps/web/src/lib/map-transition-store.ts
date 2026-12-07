import { TRANSITION_MS, type Rect, type Size } from '@/lib/map-transition';
import type { SavedView } from '@/lib/map-spot';

/*
 * What one map screen leaves behind for the next. Both screens are separate components (the page
 * swaps one map for another), so the hand-over goes through here: a picture of the map that was
 * left, where its spot was, and where each map was last looking. Held in memory only; a reload
 * or a link opened from outside the app finds it empty, which is why those never animate.
 */

export interface Departure {
  fromId: string;
  fromParentId: string | null;
  /** The map being opened, and the part of the address before it (which world's maps). */
  toId: string;
  scope: string;
  at: number;
  /** A copy of the map that was left, as it looked when it went. */
  clone: HTMLElement;
  size: Size;
  /** The feature on the left map that opens `toId`, and where it was on screen. */
  spot: { featureId: string; rect: Rect } | null;
}

let departure: Departure | null = null;

export function setDeparture(next: Departure | null) {
  departure = next;
  // An unused picture (the next screen never asked for it) is let go, so it holds nothing for long.
  if (next) setTimeout(() => clearDeparture(next), TRANSITION_MS.maxAge + 1000);
}

/** The hand-over meant for this map, if it is still fresh. It stays put so a remount can use it. */
export function peekDeparture(toId: string, scope: string, maxAge: number): Departure | null {
  if (!departure) return null;
  if (departure.toId !== toId || departure.scope !== scope) return null;
  if (Date.now() - departure.at > maxAge) return null;
  return departure;
}

export function clearDeparture(value: Departure) {
  if (departure === value) departure = null;
}

const restViews = new Map<string, SavedView>();

/** Where a map was looking before the user went into one of its spots. */
export const rememberRestView = (mapId: string, view: SavedView) => restViews.set(mapId, view);
export const restViewOf = (mapId: string) => restViews.get(mapId) ?? null;

const chosenSpots = new Map<string, string>();

/** The feature the user opened `childId` from, when several on `mapId` lead there. */
export const rememberChosenSpot = (mapId: string, childId: string, featureId: string) =>
  chosenSpots.set(`${mapId}>${childId}`, featureId);
export const chosenSpotOf = (mapId: string, childId: string) =>
  chosenSpots.get(`${mapId}>${childId}`) ?? null;
