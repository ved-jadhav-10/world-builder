import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CurrencySet, CurrencySetInput } from '@atlas/shared';
import { api } from './client';

export const currenciesKey = (worldId: string) => ['currencies', worldId] as const;

/**
 * The world's currencies as this viewer may see them: a player never gets a hidden one, so a
 * price can only be shown in a currency they are allowed to know about.
 */
export const useCurrencies = (worldId: string) =>
  useQuery({
    queryKey: currenciesKey(worldId),
    queryFn: () => api<CurrencySet>('GET', `/worlds/${worldId}/currencies`),
    staleTime: 5 * 60_000,
  });

export function useSaveCurrencies(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CurrencySetInput) =>
      api<CurrencySet>('PUT', `/worlds/${worldId}/currencies`, input),
    onSuccess: (saved) => qc.setQueryData(currenciesKey(worldId), saved),
  });
}
