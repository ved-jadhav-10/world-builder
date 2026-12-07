import { useCallback, useSyncExternalStore } from 'react';

/*
 * Which currency one person likes prices shown in, remembered per world in this browser and never
 * sent to the server. An empty choice means "as written".
 */

const key = (worldId: string) => `atlas.priceCurrency.${worldId}`;

/** The saved choice, or "" for none; anything that is not a short plain id is ignored. */
export function parsePriceCurrency(raw: string | null): string {
  return raw && /^[A-Za-z0-9_-]{1,40}$/.test(raw) ? raw : '';
}

/** The remembered currency only counts while the world still has it; otherwise prices stay as written. */
export function activePriceCurrency(saved: string, availableIds: readonly string[]): string {
  return saved !== '' && availableIds.includes(saved) ? saved : '';
}

/** Kept here too, so a browser that refuses storage still remembers for this visit. */
const memory = new Map<string, string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
};

function read(worldId: string): string {
  try {
    return parsePriceCurrency(localStorage.getItem(key(worldId)));
  } catch {
    return memory.get(worldId) ?? '';
  }
}

/** The saved choice and a way to change it; every list on the page follows a change at once. */
export function useSavedPriceCurrency(worldId: string) {
  const saved = useSyncExternalStore(
    subscribe,
    () => read(worldId),
    () => '',
  );
  const set = useCallback(
    (id: string) => {
      memory.set(worldId, id);
      try {
        if (id) localStorage.setItem(key(worldId), id);
        else localStorage.removeItem(key(worldId));
      } catch {
        // Without storage the choice lasts for this visit only (see `memory`).
      }
      listeners.forEach((listener) => listener());
    },
    [worldId],
  );
  return [saved, set] as const;
}
