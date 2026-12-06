import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { newestActivityBy, type ActivityPage } from '@atlas/shared';
import { useSession } from '@/lib/auth-client';
import { isNewerThan, markActivitySeen, useActivitySeen } from '@/lib/activity-seen';
import { api } from './client';

export const activityKey = (worldId: string, audience: string) =>
  ['activity', worldId, audience] as const;

const PAGE = 30;

/** The feed, a page at a time, newest first. `audience` is in the key so a preview refetches. */
export const useActivity = (worldId: string, audience: string) =>
  useInfiniteQuery({
    queryKey: [...activityKey(worldId, audience), 'pages'],
    queryFn: ({ pageParam }) =>
      api<ActivityPage>(
        'GET',
        `/worlds/${worldId}/activity?limit=${PAGE}${
          pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''
        }`,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

/**
 * Whether anything new, by someone else, has happened since this browser last looked. One small
 * request when the world opens (and when the window comes back), no polling. The first visit
 * counts what is there as seen, so a new member is not greeted by a dot.
 */
export function useActivityDot(worldId: string, audience: string): boolean {
  const { data: session } = useSession();
  const me = session?.user.id ?? null;
  const seen = useActivitySeen(worldId);
  const { data } = useQuery({
    queryKey: [...activityKey(worldId, audience), 'latest'],
    queryFn: () => api<ActivityPage>('GET', `/worlds/${worldId}/activity?limit=10`),
    staleTime: 60_000,
  });
  const loaded = data !== undefined;
  const first = data?.items[0]?.at;
  useEffect(() => {
    // A first visit counts what is already there as seen.
    if (loaded && seen === null) markActivitySeen(worldId, first ?? new Date().toISOString());
  }, [loaded, seen, first, worldId]);
  // A handout shown carries no actor, so the GM's own Show would light their dot: skip those.
  const newest = data
    ? newestActivityBy(
        data.items.filter((item) => !(audience === 'gm' && item.kind === 'handout_shown')),
        me,
      )
    : null;
  return newest !== null && isNewerThan(newest.at, seen);
}
