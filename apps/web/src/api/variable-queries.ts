import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  VariableCreateInput,
  VariableList,
  VariableUpdateInput,
  WorldVariable,
} from '@atlas/shared';
import { getViewAs } from '@/lib/view-as';
import { api } from './client';

export const variableKey = (worldId: string) => ['variables', worldId] as const;

/**
 * The world's variables. Only a GM may ask (anyone else is refused), so pass `enabled` false
 * wherever the person is not one.
 */
export const useVariables = (worldId: string, enabled = true) =>
  useQuery({
    queryKey: variableKey(worldId),
    // A preview is never shown them; skipping the request avoids a refused call while the view is
    // switching.
    queryFn: async (): Promise<VariableList> =>
      getViewAs()
        ? { variables: [], missing: [] }
        : api<VariableList>('GET', `/worlds/${worldId}/variables`),
    enabled,
    retry: false,
  });

/** A change to a variable changes what the articles that read it show, so those are asked for again. */
function refreshAfterChange(qc: ReturnType<typeof useQueryClient>, worldId: string) {
  void qc.invalidateQueries({ queryKey: variableKey(worldId) });
  void qc.invalidateQueries({ queryKey: ['entities', worldId] });
}

export function useCreateVariable(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: VariableCreateInput) =>
      api<WorldVariable>('POST', `/worlds/${worldId}/variables`, input),
    onSuccess: () => refreshAfterChange(qc, worldId),
  });
}

export function useUpdateVariable(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: VariableUpdateInput & { id: string }) =>
      api<WorldVariable>('PATCH', `/worlds/${worldId}/variables/${id}`, input),
    onSuccess: () => refreshAfterChange(qc, worldId),
  });
}

export function useDeleteVariable(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>('DELETE', `/worlds/${worldId}/variables/${id}`),
    onSuccess: () => refreshAfterChange(qc, worldId),
  });
}
