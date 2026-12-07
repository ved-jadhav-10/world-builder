import { useEffect, useState } from 'react';
import { localToday, TODO_SORTS, type TodoSort } from '@atlas/shared';

/*
 * How one person likes the to-do list: its sort and which tasks it shows. Remembered per world in
 * this browser, like other list preferences, and never sent to the server.
 */

export const TODO_FILTERS = ['all', 'open', 'done', 'overdue'] as const;
export type TodoFilter = (typeof TODO_FILTERS)[number];

export interface TodoPrefs {
  sort: TodoSort;
  filter: TodoFilter;
}

export const DEFAULT_TODO_PREFS: TodoPrefs = { sort: 'order', filter: 'all' };

const key = (worldId: string) => `atlas.todos.${worldId}`;

/** Reads saved preferences, ignoring anything that is not a known value. */
export function parseTodoPrefs(raw: string | null): TodoPrefs {
  try {
    const value = raw ? (JSON.parse(raw) as Partial<Record<keyof TodoPrefs, unknown>>) : {};
    return {
      sort: TODO_SORTS.find((s) => s === value.sort) ?? DEFAULT_TODO_PREFS.sort,
      filter: TODO_FILTERS.find((f) => f === value.filter) ?? DEFAULT_TODO_PREFS.filter,
    };
  } catch {
    return DEFAULT_TODO_PREFS;
  }
}

function read(worldId: string): TodoPrefs {
  try {
    return parseTodoPrefs(localStorage.getItem(key(worldId)));
  } catch {
    return DEFAULT_TODO_PREFS;
  }
}

export function useTodoPrefs(worldId: string) {
  const [prefs, setPrefs] = useState<TodoPrefs>(() => read(worldId));
  function update(patch: Partial<TodoPrefs>) {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try {
      localStorage.setItem(key(worldId), JSON.stringify(next));
    } catch {
      // Storage that will not save only means the choice lasts for this visit.
    }
  }
  return [prefs, update] as const;
}

/** Today's date in this browser's time zone, refreshed so a page left open past midnight is right. */
export function useToday(): string {
  const [today, setToday] = useState(() => localToday());
  useEffect(() => {
    const refresh = () => setToday(localToday());
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return today;
}
