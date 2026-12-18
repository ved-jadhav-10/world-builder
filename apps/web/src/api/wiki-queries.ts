import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  WikiEntry,
  WikiGraph,
  WikiHome,
  WikiMaps,
  WikiMapView,
  WikiPageLock,
  WikiProgress,
  WikiSavedProgress,
  WikiSettings,
  WikiSettingsInput,
  WikiTimeline,
} from '@atlas/shared';
import { api, ApiError } from '@/api/client';

/** The wiki's front page also says where to report a page, when the server has an address. */
export type WikiHomeData = WikiHome & { reportTo: string | null };

/** Thrown when a wiki is behind a password the visitor has not given yet. */
export class WikiLockedError extends Error {
  constructor(public readonly worldName: string) {
    super('This wiki needs a password');
  }
}

/** The wiki is public, so it is read with a plain fetch: no "view as" header, no session needed. */
async function wikiGet<T>(path: string): Promise<T> {
  const response = await fetch(`/api/wiki/${path}`, { credentials: 'same-origin' });
  const data = (await response.json().catch(() => null)) as unknown;
  if (response.status === 401 && data && (data as { locked?: boolean }).locked) {
    throw new WikiLockedError((data as { world: { name: string } }).world.name);
  }
  if (!response.ok) {
    throw new ApiError(
      response.status,
      (data as { message?: string } | null)?.message ?? response.statusText,
    );
  }
  return data as T;
}

const retry = (count: number, error: unknown) =>
  !(error instanceof WikiLockedError) &&
  !(error instanceof ApiError && error.status < 500) &&
  count < 2;

export function useWikiHome(slug: string, chapter: WikiProgress, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['wiki', slug, 'home', chapter],
    queryFn: () => wikiGet<WikiHomeData>(`${slug}?chapter=${encodeURIComponent(chapter)}`),
    retry,
    placeholderData: (previous) => previous,
  });
}

export function useWikiEntry(slug: string, entryId: string, chapter: WikiProgress) {
  return useQuery({
    queryKey: ['wiki', slug, 'entry', entryId, chapter],
    queryFn: () =>
      wikiGet<WikiEntry>(`${slug}/entries/${entryId}?chapter=${encodeURIComponent(chapter)}`),
    retry,
  });
}

export function useWikiTimeline(slug: string, chapter: WikiProgress) {
  return useQuery({
    queryKey: ['wiki', slug, 'timeline', chapter],
    queryFn: () => wikiGet<WikiTimeline>(`${slug}/timeline?chapter=${encodeURIComponent(chapter)}`),
    retry,
    placeholderData: (previous) => previous,
  });
}

export function useWikiGraph(slug: string, chapter: WikiProgress) {
  return useQuery({
    queryKey: ['wiki', slug, 'graph', chapter],
    queryFn: () => wikiGet<WikiGraph>(`${slug}/graph?chapter=${encodeURIComponent(chapter)}`),
    retry,
    placeholderData: (previous) => previous,
  });
}

export function useWikiMaps(slug: string, chapter: WikiProgress) {
  return useQuery({
    queryKey: ['wiki', slug, 'maps', chapter],
    queryFn: () => wikiGet<WikiMaps>(`${slug}/maps?chapter=${encodeURIComponent(chapter)}`),
    retry,
    placeholderData: (previous) => previous,
  });
}

/** Starts loading a map, so opening it from a spot on its parent has it ready. */
export function prefetchWikiMap(
  qc: QueryClient,
  slug: string,
  mapId: string,
  chapter: WikiProgress,
) {
  void qc.prefetchQuery({
    queryKey: ['wiki', slug, 'map', mapId, chapter],
    queryFn: () =>
      wikiGet<WikiMapView>(`${slug}/maps/${mapId}?chapter=${encodeURIComponent(chapter)}`),
  });
}

export function useWikiMap(slug: string, mapId: string, chapter: WikiProgress) {
  return useQuery({
    queryKey: ['wiki', slug, 'map', mapId, chapter],
    queryFn: () =>
      wikiGet<WikiMapView>(`${slug}/maps/${mapId}?chapter=${encodeURIComponent(chapter)}`),
    retry,
    placeholderData: (previous) => (previous?.map.id === mapId ? previous : undefined),
  });
}

/**
 * The place a signed-in reader saved for this wiki (on any device). A reader who is not signed in,
 * or a wiki still behind its password, simply has none. It is asked for even when the address
 * already says where to read from, so picking a chapter on a shared link still saves.
 */
export function useSavedWikiProgress(slug: string) {
  return useQuery({
    queryKey: ['wiki', slug, 'progress'],
    queryFn: async (): Promise<WikiSavedProgress> => {
      try {
        return await wikiGet<WikiSavedProgress>(`${slug}/progress`);
      } catch {
        return { signedIn: false, chapter: null };
      }
    },
    retry: false,
    staleTime: 60_000,
  });
}

/** Saves the place a signed-in reader picked, forward or back. Never called on its own. */
export function useSaveWikiProgress(slug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (chapter: WikiProgress) =>
      api<WikiSavedProgress>('PUT', `/wiki/${slug}/progress`, { chapter }),
    onSuccess: (saved) => qc.setQueryData(['wiki', slug, 'progress'], saved),
  });
}

export function useWikiUnlock(slug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (password: string) =>
      api<{ ok: true }>('POST', `/wiki/${slug}/unlock`, { password }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wiki', slug] }),
  });
}

/** A reader gives the password of one locked page; the answer sets the pass cookie for that page. */
export function useWikiPageUnlock(slug: string, entryId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (password: string) =>
      api<{ ok: true }>('POST', `/wiki/${slug}/entries/${entryId}/unlock`, { password }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wiki', slug] }),
  });
}

export const wikiImageUrl = (slug: string, imageId: string, which: 'file' | 'thumbnail') =>
  `/api/wiki/${slug}/images/${imageId}/${which}`;

/* Settings, inside the app. */

const settingsKey = (worldId: string) => ['wiki-settings', worldId];

export function useWikiSettings(worldId: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: settingsKey(worldId),
    queryFn: () => api<WikiSettings>('GET', `/worlds/${worldId}/wiki-settings`),
  });
}

export function useUpdateWikiSettings(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: WikiSettingsInput) =>
      api<WikiSettings>('PATCH', `/worlds/${worldId}/wiki-settings`, input),
    onSuccess: (settings) => {
      qc.setQueryData(settingsKey(worldId), settings);
      // The discover page may have just gained or lost this world.
      void qc.invalidateQueries({ queryKey: ['discover'] });
    },
  });
}

/* The password on one page, set from the entry (GMs only). Only whether there is one is sent. */

const pageLockKey = (worldId: string, entityId: string) => ['wiki-page-lock', worldId, entityId];

export function useWikiPageLock(worldId: string, entityId: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: pageLockKey(worldId, entityId),
    queryFn: () =>
      api<WikiPageLock>('GET', `/worlds/${worldId}/entities/${entityId}/wiki-password`),
  });
}

export function useSetWikiPageLock(worldId: string, entityId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (password: string) =>
      api<WikiPageLock>('PUT', `/worlds/${worldId}/entities/${entityId}/wiki-password`, {
        password,
      }),
    onSuccess: (lock) => qc.setQueryData(pageLockKey(worldId, entityId), lock),
  });
}
