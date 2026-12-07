/*
 * Where a person has dragged nodes to on the relationship graph. There is no per-world settings
 * column to share a layout through, so positions are kept in this browser (localStorage), one
 * set per world and per focus: the whole-world picture and each entry's own picture lay out
 * differently, so each remembers its own. Positions are in the graph's own units (the view box).
 */

export interface Point {
  x: number;
  y: number;
}
export type Pins = Record<string, Point>;

/** Most pins kept for one picture; a dragged-everything graph is no more than the graph limit. */
export const MAX_PINS = 300;

/** Far enough out to leave room to lay things out, finite so nothing runs off to infinity. */
const BOUNDS = { minX: -3000, maxX: 4000, minY: -2100, maxY: 2800 };

export const clampPoint = (point: Point): Point => ({
  x: Math.min(BOUNDS.maxX, Math.max(BOUNDS.minX, point.x)),
  y: Math.min(BOUNDS.maxY, Math.max(BOUNDS.minY, point.y)),
});

/** How far an arrow key moves a focused node, in graph units; Shift moves further. */
export const nudgeStep = (shift: boolean) => (shift ? 50 : 10);

export const pinsKey = (worldId: string, focus: string | null) =>
  `atlas.graph.pins.${worldId}.${focus ?? 'world'}`;

/** Reads saved pins, ignoring anything that is not a well-formed position. */
export function parsePins(raw: string | null): Pins {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    const pins: Pins = {};
    for (const [id, at] of Object.entries(value)) {
      if (Object.keys(pins).length >= MAX_PINS) break;
      if (typeof at !== 'object' || at === null) continue;
      const { x, y } = at as Record<string, unknown>;
      if (
        typeof x === 'number' &&
        typeof y === 'number' &&
        Number.isFinite(x) &&
        Number.isFinite(y)
      ) {
        pins[id] = clampPoint({ x, y });
      }
    }
    return pins;
  } catch {
    return {};
  }
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const browserStore = (): Store | null => {
  try {
    return localStorage;
  } catch {
    return null;
  }
};

export function loadPins(key: string, store: Store | null = browserStore()): Pins {
  try {
    return parsePins(store?.getItem(key) ?? null);
  } catch {
    return {};
  }
}

/** Saves the pins, or forgets the key when there are none. Storage that will not save is fine. */
export function savePins(key: string, pins: Pins, store: Store | null = browserStore()) {
  try {
    if (Object.keys(pins).length === 0) store?.removeItem(key);
    else store?.setItem(key, JSON.stringify(pins));
  } catch {
    // Private windows may refuse; the layout still holds for this visit.
  }
}

/** The pins with one added or moved, keeping at most MAX_PINS (the newest win). */
export function withPin(pins: Pins, id: string, at: Point): Pins {
  const next: Pins = { ...pins };
  delete next[id]; // so a moved pin becomes the newest
  next[id] = clampPoint(at);
  const ids = Object.keys(next);
  for (const old of ids.slice(0, Math.max(0, ids.length - MAX_PINS))) delete next[old];
  return next;
}

export function withoutPin(pins: Pins, id: string): Pins {
  const next = { ...pins };
  delete next[id];
  return next;
}
