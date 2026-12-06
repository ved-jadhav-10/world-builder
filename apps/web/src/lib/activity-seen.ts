import { useSyncExternalStore } from 'react';

/*
 * The newest activity this browser has been shown for a world, so the sidebar can say when there
 * is something newer. Kept per world in localStorage, like the handout alert's list.
 */

const key = (worldId: string) => `atlas.activity.seen.${worldId}`;
const listeners = new Set<() => void>();
// Remembered here too, so storage that will not save still clears the dot for this visit.
const memory = new Map<string, string>();

export function getActivitySeen(worldId: string): string | null {
  const fromMemory = memory.get(worldId);
  if (fromMemory) return fromMemory;
  try {
    return localStorage.getItem(key(worldId));
  } catch {
    return null;
  }
}

/** Records that everything up to this moment (an ISO time) has been seen. */
export function markActivitySeen(worldId: string, at: string) {
  const current = getActivitySeen(worldId);
  if (current && new Date(current).getTime() >= new Date(at).getTime()) return;
  memory.set(worldId, at);
  try {
    localStorage.setItem(key(worldId), at);
  } catch {
    // Not remembered in a private window; it still counts for this visit.
  }
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useActivitySeen = (worldId: string) =>
  useSyncExternalStore(subscribe, () => getActivitySeen(worldId));

/** Whether something happened after the last moment that was seen. */
export function isNewerThan(at: string, seen: string | null): boolean {
  return seen !== null && new Date(at).getTime() > new Date(seen).getTime();
}
