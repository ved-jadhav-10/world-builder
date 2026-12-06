import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Handout,
  HandoutCreateInput,
  HandoutListQuery,
  HandoutUpdateInput,
} from '@atlas/shared';
import { useLiveInterval } from '@/lib/use-world-events';
import { api, apiUpload } from './client';

export const handoutKey = (worldId: string) => ['handouts', worldId] as const;

/** A handout's picture; the version in the address makes a replaced picture show up. */
export const handoutImageUrl = (worldId: string, handout: Handout, thumbnail = false) =>
  `/api/worlds/${worldId}/handouts/${handout.id}/${thumbnail ? 'thumbnail' : 'image'}?v=${handout.imageVersion}`;

/**
 * The handouts this person can see. With `poll`, the list is asked for again every few seconds
 * while the tab is open, so a reveal reaches players without anyone reloading. While the world's
 * live stream is connected it asks only now and then, since the stream says when to ask.
 */
export const useHandouts = (
  worldId: string,
  options: { poll?: number; enabled?: boolean; tiedTo?: HandoutListQuery } = {},
) => {
  const tiedTo = options.tiedTo;
  const liveMs = useLiveInterval(options.poll ?? 0);
  const query = tiedTo ? new URLSearchParams(tiedTo as Record<string, string>).toString() : '';
  return useQuery({
    // Under the world's key, so any change to a handout refreshes every list of them.
    queryKey: query ? [...handoutKey(worldId), query] : handoutKey(worldId),
    queryFn: () => api<Handout[]>('GET', `/worlds/${worldId}/handouts${query ? `?${query}` : ''}`),
    enabled: options.enabled ?? true,
    refetchInterval: options.poll ? liveMs : false,
    refetchIntervalInBackground: false,
  });
};

export function useCreateHandout(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: HandoutCreateInput) =>
      api<Handout>('POST', `/worlds/${worldId}/handouts`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: handoutKey(worldId) }),
  });
}

export function useUpdateHandout(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: HandoutUpdateInput & { id: string }) =>
      api<Handout>('PATCH', `/worlds/${worldId}/handouts/${id}`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: handoutKey(worldId) }),
  });
}

export function useDeleteHandout(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>('DELETE', `/worlds/${worldId}/handouts/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: handoutKey(worldId) }),
  });
}

export function useUploadHandoutImage(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, image }: { id: string; image: File }) => {
      const form = new FormData();
      form.set('image', image);
      return apiUpload<Handout>(`/worlds/${worldId}/handouts/${id}/image`, form);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: handoutKey(worldId) }),
  });
}

export function useRemoveHandoutImage(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<Handout>('DELETE', `/worlds/${worldId}/handouts/${id}/image`),
    onSuccess: () => qc.invalidateQueries({ queryKey: handoutKey(worldId) }),
  });
}
