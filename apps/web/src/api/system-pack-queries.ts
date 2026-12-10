import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  SrdAddInput,
  SrdAddResult,
  SrdList,
  SystemPackRoster,
  SystemPackSetInput,
  SystemPackState,
} from '@atlas/shared';
import { api } from './client';
import { invalidateWorldContent } from './queries';

export const packKeys = {
  state: (worldId: string) => ['system-pack', worldId] as const,
  roster: (worldId: string) => ['system-pack', worldId, 'roster'] as const,
  srd: (worldId: string) => ['system-pack', worldId, 'srd'] as const,
};

/** Which game system is on. Only the GM can ask (anyone else is refused), so pass `enabled` for the GM's own view. */
export const useSystemPack = (worldId: string, enabled: boolean) =>
  useQuery({
    queryKey: packKeys.state(worldId),
    queryFn: () => api<SystemPackState>('GET', `/worlds/${worldId}/system-pack`),
    enabled,
  });

export function useSetSystemPack(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SystemPackSetInput) =>
      api<SystemPackState>('PUT', `/worlds/${worldId}/system-pack`, input),
    onSuccess: (state) => {
      qc.setQueryData(packKeys.state(worldId), state);
      // New types and fields may have appeared.
      invalidateWorldContent(qc, worldId);
    },
  });
}

/** The creatures and characters the encounter builder picks from (the GM's, while a pack is on). */
export const useRoster = (worldId: string, enabled: boolean) =>
  useQuery({
    queryKey: packKeys.roster(worldId),
    queryFn: () => api<SystemPackRoster>('GET', `/worlds/${worldId}/system-pack/roster`),
    enabled,
  });

export const useSrdList = (worldId: string, enabled: boolean) =>
  useQuery({
    queryKey: packKeys.srd(worldId),
    queryFn: () => api<SrdList>('GET', `/worlds/${worldId}/system-pack/srd`),
    enabled,
  });

export function useAddSrd(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SrdAddInput) =>
      api<SrdAddResult>('POST', `/worlds/${worldId}/system-pack/srd`, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['system-pack', worldId] });
      invalidateWorldContent(qc, worldId);
    },
  });
}
