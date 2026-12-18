import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Board, BoardRevisionDetail, RevisionSummary } from '@atlas/shared';
import { api } from './client';

const basePath = (worldId: string, boardId: string) =>
  `/worlds/${worldId}/boards/${boardId}/revisions`;

/** Every key starts with these three, so the live "canvas" hint can ask for all of a world's. */
export const boardHistoryKey = (worldId: string, boardId: string) =>
  ['revisions', worldId, 'board', boardId] as const;

/**
 * The version number of the board on the server, for an open editor. It starts from the version
 * the page loaded and is asked for again only when the live "canvas" hint arrives (the hint
 * invalidates everything under the history key), so another tab's restore is noticed at once.
 * Only the GM side's editor turns it on, so nobody else makes the extra request.
 */
export const useBoardHeadVersion = (
  worldId: string,
  boardId: string,
  loadedVersion: number,
  enabled: boolean,
) =>
  useQuery({
    queryKey: [...boardHistoryKey(worldId, boardId), 'head'],
    queryFn: async () => (await api<Board>('GET', `/worlds/${worldId}/boards/${boardId}`)).version,
    enabled,
    initialData: loadedVersion,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });

/** A board's saved versions (GM side only). Read each time the panel opens. */
export const useBoardRevisions = (worldId: string, boardId: string, enabled: boolean) =>
  useQuery({
    queryKey: boardHistoryKey(worldId, boardId),
    queryFn: () => api<RevisionSummary[]>('GET', basePath(worldId, boardId)),
    enabled,
    staleTime: 0,
  });

/** One version laid out like the board, for looking at it read-only. */
export const useBoardRevision = (worldId: string, boardId: string, revisionId: string | null) =>
  useQuery({
    queryKey: [...boardHistoryKey(worldId, boardId), revisionId],
    queryFn: () => api<BoardRevisionDetail>('GET', `${basePath(worldId, boardId)}/${revisionId}`),
    enabled: revisionId !== null,
    // A saved version never changes.
    staleTime: Infinity,
    retry: false,
  });

export function useCreateBoardRevision(worldId: string, boardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (label: string) =>
      api<RevisionSummary>('POST', basePath(worldId, boardId), { label }),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: boardHistoryKey(worldId, boardId), exact: true }),
  });
}

export function useDeleteBoardRevision(worldId: string, boardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (revisionId: string) =>
      api<void>('DELETE', `${basePath(worldId, boardId)}/${revisionId}`),
    onSuccess: (_void, revisionId) => {
      qc.removeQueries({ queryKey: [...boardHistoryKey(worldId, boardId), revisionId] });
      return qc.invalidateQueries({ queryKey: boardHistoryKey(worldId, boardId), exact: true });
    },
  });
}

/** Brings a version back; the answer is the board as it now reads. */
export function useRestoreBoardRevision(worldId: string, boardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (revisionId: string) =>
      api<Board>('POST', `${basePath(worldId, boardId)}/${revisionId}/restore`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: boardHistoryKey(worldId, boardId), exact: true });
      void qc.invalidateQueries({ queryKey: ['boards', worldId] });
    },
  });
}
