import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { GmScreen, GmWidget, SharedInitiative } from '@atlas/shared';
import { useLiveInterval } from '@/lib/use-world-events';
import { api } from './client';

export const gmScreenKey = (worldId: string) => ['gm-screen', worldId] as const;

export const useGmScreen = (worldId: string) =>
  useQuery({
    queryKey: gmScreenKey(worldId),
    queryFn: () => api<GmScreen>('GET', `/worlds/${worldId}/gm-screen`),
    // The page keeps its own working copy; it should not be replaced when the window refocuses.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

/** Saves the whole arrangement. The answer carries the pinned entries, resolved. */
export function useSaveGmScreen(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (widgets: GmWidget[]) =>
      api<GmScreen>('PUT', `/worlds/${worldId}/gm-screen`, { widgets }),
    onSuccess: (screen) => qc.setQueryData(gmScreenKey(worldId), screen),
  });
}

export const initiativeKey = (worldId: string) => ['initiative', worldId] as const;

/**
 * The order of play the GM chose to share, or null. The world's live stream says when it
 * changes; without it (or as a safety net) it asks every few seconds.
 */
export const useSharedInitiative = (worldId: string, enabled = true) => {
  const refetchInterval = useLiveInterval(8000);
  return useQuery({
    queryKey: initiativeKey(worldId),
    queryFn: async () =>
      (await api<{ initiative: SharedInitiative | null }>('GET', `/worlds/${worldId}/initiative`))
        .initiative,
    enabled,
    refetchInterval,
  });
};
