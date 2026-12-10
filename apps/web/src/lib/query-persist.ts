import { dehydrate, hydrate, type DehydratedState, type QueryClient } from '@tanstack/react-query';
import { kvGet, kvSet } from '@/lib/offline-kv';
import { queryCacheKey } from '@/lib/offline-keys';
import { readCachedUser } from '@/lib/offline-session';
import { getViewAs } from '@/lib/view-as';

/*
 * The lists and pages the person has looked at are kept on the device (per person), so that a page
 * opened with no network can still show what was last seen, next to the text kept by the live
 * document (offline-room.ts). They are only for reading: every restored answer is marked out of
 * date, so with a network it is fetched again at once, and the text of a scene or an article is
 * the text being edited is owned by the live document and the server, not by this copy. Optional by design: if the
 * device cannot store it, the app works as before and simply needs the network to open pages.
 *
 * Cleared on sign-out and when a different person signs in (offline-cleanup.ts).
 */

/** Answers older than this are not kept. */
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Most kept, so the store stays small; the most recently updated win. */
export const MAX_QUERIES = 400;
const SAVE_EVERY_MS = 5000;

/** What of a client's answers is worth keeping, newest first, as a state to store. */
export function selectToKeep(state: DehydratedState, now: number): DehydratedState {
  const queries = state.queries
    .filter(
      (query) =>
        query.state.status === 'success' &&
        query.state.data !== undefined &&
        now - query.state.dataUpdatedAt < MAX_AGE_MS,
    )
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
    .slice(0, MAX_QUERIES);
  return { mutations: [], queries };
}

/** A stored state, with every answer marked out of date so it is fetched again when it can be. */
export function markStale(state: DehydratedState): DehydratedState {
  return {
    mutations: [],
    queries: state.queries.map((query) => ({
      ...query,
      state: { ...query.state, isInvalidated: true },
    })),
  };
}

export async function restoreQueries(client: QueryClient): Promise<void> {
  const user = readCachedUser();
  if (!user) return;
  const stored = await kvGet<DehydratedState>(queryCacheKey(user.id));
  if (stored?.queries) hydrate(client, markStale(selectToKeep(stored, Date.now())));
}

/** Keeps the client's answers on the device, now and then, for the signed-in person. */
export function persistQueries(client: QueryClient): void {
  let timer: number | undefined;
  const save = () => {
    timer = undefined;
    const user = readCachedUser();
    // A preview as someone else is not what this person's own pages hold.
    if (!user || getViewAs()) return;
    const state = selectToKeep(dehydrate(client), Date.now());
    void kvSet(queryCacheKey(user.id), state);
  };
  client.getQueryCache().subscribe(() => {
    timer ??= window.setTimeout(save, SAVE_EVERY_MS);
  });
}
