import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DiscoverPage,
  DiscoverSort,
  WikiFollowState,
  WikiStats,
  WikiUnsubscribeResult,
  WikiUpdatesPage,
  WikiViewInput,
} from '@atlas/shared';
import { api } from '@/api/client';

/* Readers (World settings), following, the discover page. See modules/wiki on the server. */

export function useWikiStats(worldId: string, days: number, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['wiki-stats', worldId, days],
    queryFn: () => api<WikiStats>('GET', `/worlds/${worldId}/wiki-stats?days=${days}`),
    placeholderData: (previous) => previous,
  });
}

/**
 * Tells the server a wiki page was shown, so the owner can see how many people read it. It sends
 * the kind of page and nothing else, sets no cookie and waits for no answer. The same page twice
 * in a row (a refetch, a double effect) is sent once.
 */
let lastView = '';
let lastViewAt = 0;
export function reportWikiView(slug: string, view: WikiViewInput) {
  const key = `${slug}|${view.kind}|${view.target ?? ''}`;
  const now = Date.now();
  if (key === lastView && now - lastViewAt < 3000) return;
  lastView = key;
  lastViewAt = now;
  void fetch(`/api/wiki/${slug}/view`, {
    method: 'POST',
    keepalive: true,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(view),
  }).catch(() => undefined);
}

/* Following. */

const followKey = (slug: string) => ['wiki', slug, 'follow'];

export function useWikiFollow(slug: string) {
  return useQuery({
    queryKey: followKey(slug),
    queryFn: async (): Promise<WikiFollowState> => {
      const response = await fetch(`/api/wiki/${slug}/follow`, { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Could not read the follow state');
      return (await response.json()) as WikiFollowState;
    },
    retry: false,
    staleTime: 60_000,
  });
}

export function useFollowWiki(slug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { emailDigest?: boolean }) =>
      api<WikiFollowState>('PUT', `/wiki/${slug}/follow`, input),
    onSuccess: (state) => {
      qc.setQueryData(followKey(slug), state);
      void qc.invalidateQueries({ queryKey: ['wiki-updates'] });
    },
  });
}

export function useUnfollowWiki() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slug: string) => api<void>('DELETE', `/me/wiki-follows/${slug}`),
    onSuccess: (_data, slug) => {
      qc.setQueryData(followKey(slug), (state: WikiFollowState | undefined) =>
        state ? { ...state, following: false, emailDigest: false } : state,
      );
      void qc.invalidateQueries({ queryKey: ['wiki-updates'] });
    },
  });
}

export function useSetFollowEmail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { slug: string; emailDigest: boolean }) =>
      api<void>('PATCH', `/me/wiki-follows/${input.slug}`, { emailDigest: input.emailDigest }),
    onSuccess: (_data, input) => {
      qc.setQueryData(followKey(input.slug), (state: WikiFollowState | undefined) =>
        state ? { ...state, emailDigest: input.emailDigest } : state,
      );
      void qc.invalidateQueries({ queryKey: ['wiki-updates'] });
    },
  });
}

export function useWikiUpdates(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['wiki-updates', 'list'],
    queryFn: () => api<WikiUpdatesPage>('GET', '/me/wiki-updates'),
  });
}

export function useWikiUnreadCount(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['wiki-updates', 'count'],
    queryFn: () => api<{ count: number }>('GET', '/me/wiki-updates/unread-count'),
    staleTime: 60_000,
  });
}

export function useMarkWikiUpdatesRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>('POST', '/me/wiki-updates/read-all'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wiki-updates'] }),
  });
}

export function useUnsubscribeWiki() {
  return useMutation({
    mutationFn: (input: { token: string; unfollow: boolean }) =>
      api<WikiUnsubscribeResult>('POST', '/wiki-follows/unsubscribe', input),
  });
}

/* Discover. */

export function useDiscover(query: { sort: DiscoverSort; q: string; offset: number }) {
  const params = new URLSearchParams({ sort: query.sort, offset: String(query.offset) });
  if (query.q) params.set('q', query.q);
  return useQuery({
    queryKey: ['discover', query.sort, query.q, query.offset],
    queryFn: async (): Promise<DiscoverPage> => {
      const response = await fetch(`/api/discover?${params}`, { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Could not load the discover page');
      return (await response.json()) as DiscoverPage;
    },
    placeholderData: (previous) => previous,
  });
}
