import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  moveKey,
  type Todo,
  type TodoCreateInput,
  type TodoMove,
  type TodoUpdateInput,
} from '@atlas/shared';
import { api } from './client';

export const todoKey = (worldId: string) => ['todos', worldId] as const;

export const useTodos = (worldId: string, enabled = true) =>
  useQuery({
    queryKey: todoKey(worldId),
    queryFn: () => api<Todo[]>('GET', `/worlds/${worldId}/todos`),
    enabled,
  });

export function useCreateTodo(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: TodoCreateInput) => api<Todo>('POST', `/worlds/${worldId}/todos`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: todoKey(worldId) }),
  });
}

export function useUpdateTodo(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: TodoUpdateInput & { id: string }) =>
      api<Todo>('PATCH', `/worlds/${worldId}/todos/${id}`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: todoKey(worldId) }),
  });
}

/**
 * Moves a task next to another. The list shows the new place at once (the same key the server will
 * make), and goes back to what the server says if the move is refused.
 */
export function useMoveTodo(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...move }: TodoMove & { id: string }) =>
      api<Todo>('POST', `/worlds/${worldId}/todos/${id}/move`, move),
    onMutate: async ({ id, ...move }) => {
      await qc.cancelQueries({ queryKey: todoKey(worldId) });
      const before = qc.getQueryData<Todo[]>(todoKey(worldId));
      const key = before ? moveKey(before, id, move) : null;
      if (before && key && key !== 'missing' && key !== 'crowded') {
        qc.setQueryData<Todo[]>(
          todoKey(worldId),
          before.map((t) => (t.id === id ? { ...t, sortKey: key } : t)),
        );
      }
      return { before };
    },
    onError: (_error, _vars, context) => {
      if (context?.before) qc.setQueryData(todoKey(worldId), context.before);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: todoKey(worldId) }),
  });
}

export function useDeleteTodo(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>('DELETE', `/worlds/${worldId}/todos/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: todoKey(worldId) }),
  });
}

export function useClearDoneTodos(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ removed: number }>('POST', `/worlds/${worldId}/todos/clear-done`),
    onSuccess: () => qc.invalidateQueries({ queryKey: todoKey(worldId) }),
  });
}
