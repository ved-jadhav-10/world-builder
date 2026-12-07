import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { NotificationPage } from '@atlas/shared';
import { useLiveInterval } from '@/lib/use-world-events';
import { api } from './client';

export const notificationKey = (worldId: string) => ['notifications', worldId] as const;

const PAGE = 15;

/** How many of your notifications are unread. The world's stream says when to ask again. */
export const useUnreadNotifications = (worldId: string, enabled: boolean) => {
  const interval = useLiveInterval(30_000);
  return useQuery({
    queryKey: [...notificationKey(worldId), 'unread'],
    queryFn: () =>
      api<{ count: number }>('GET', `/worlds/${worldId}/notifications/unread-count`).then(
        (r) => r.count,
      ),
    enabled,
    refetchInterval: interval,
    // The badge is right when the tab comes back, without waiting for the next check.
    refetchOnWindowFocus: 'always',
  });
};

/**
 * Your notifications a page at a time, newest first; only asked for while the list is open. The
 * world's stream makes an open list ask again when someone writes to you (the hint invalidates
 * this key). There is no polling: the list also asks again when the tab becomes visible or the
 * window gets focus (always, not only once it is stale, so a list left open in a background tab
 * is right when you look back), and each time it is opened.
 */
export const useNotifications = (worldId: string, enabled: boolean) =>
  useInfiniteQuery({
    queryKey: [...notificationKey(worldId), 'pages'],
    queryFn: ({ pageParam }) =>
      api<NotificationPage>(
        'GET',
        `/worlds/${worldId}/notifications?limit=${PAGE}${
          pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''
        }`,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  });

export function useMarkNotificationRead(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>('POST', `/worlds/${worldId}/notifications/${id}/read`),
    onSuccess: () => qc.invalidateQueries({ queryKey: notificationKey(worldId) }),
  });
}

export function useMarkAllNotificationsRead(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>('POST', `/worlds/${worldId}/notifications/read-all`),
    onSuccess: () => qc.invalidateQueries({ queryKey: notificationKey(worldId) }),
  });
}
