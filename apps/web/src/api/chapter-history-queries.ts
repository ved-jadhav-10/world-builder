import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ChapterComparison,
  ChapterHistoryEntry,
  ChapterPartsInput,
  ChapterRestoreResult,
} from '@atlas/shared';
import { browserTimeZone } from '@/lib/utils';
import { api } from './client';
import { manuscriptKeys } from './manuscript-queries';

const chapterKeys = {
  history: (worldId: string, chapterId: string) => ['chapter-history', worldId, chapterId] as const,
  compare: (worldId: string, chapterId: string, at: string) =>
    ['chapter-history', worldId, chapterId, 'compare', at] as const,
};

const base = (worldId: string, chapterId: string) =>
  `/worlds/${worldId}/manuscript/chapters/${chapterId}`;

/** Every saved version of a chapter and of its scenes, newest first. */
export const useChapterHistory = (worldId: string, chapterId: string, enabled: boolean) =>
  useQuery({
    queryKey: chapterKeys.history(worldId, chapterId),
    queryFn: () => api<ChapterHistoryEntry[]>('GET', `${base(worldId, chapterId)}/history`),
    enabled,
    staleTime: 0,
    gcTime: 0,
  });

/** The chapter as it read at a moment, against now. */
export const useChapterComparison = (worldId: string, chapterId: string, at: string | null) =>
  useQuery({
    queryKey: chapterKeys.compare(worldId, chapterId, at ?? ''),
    queryFn: () =>
      api<ChapterComparison>(
        'GET',
        `${base(worldId, chapterId)}/compare?at=${encodeURIComponent(at ?? '')}`,
      ),
    enabled: at !== null,
    staleTime: 0,
    gcTime: 0,
  });

/**
 * After a restore the scenes that changed are put straight into the cache, and the epoch is
 * bumped so a scene open in the editor starts again from the restored text rather than saving
 * its old text over it.
 */
function useAfterRestore(worldId: string, chapterId: string) {
  const qc = useQueryClient();
  return (result: ChapterRestoreResult) => {
    for (const scene of result.restoredScenes) {
      qc.setQueryData(manuscriptKeys.scene(worldId, scene.id), scene);
    }
    qc.setQueryData<number>(manuscriptKeys.restoreEpoch(worldId), (n) => (n ?? 0) + 1);
    void qc.invalidateQueries({ queryKey: chapterKeys.history(worldId, chapterId) });
    void qc.invalidateQueries({ queryKey: ['revisions', worldId] });
    void qc.invalidateQueries({ queryKey: manuscriptKeys.tree(worldId), exact: true });
    void qc.invalidateQueries({ queryKey: ['appearances', worldId] });
    void qc.invalidateQueries({ queryKey: ['timeline', worldId] });
  };
}

/** Brings the whole chapter back to how it read at a moment. */
export function useRestoreChapter(worldId: string, chapterId: string) {
  const after = useAfterRestore(worldId, chapterId);
  return useMutation({
    mutationFn: (at: string) =>
      api<ChapterRestoreResult>('POST', `${base(worldId, chapterId)}/restore`, {
        at,
        timeZone: browserTimeZone(),
      }),
    onSuccess: after,
  });
}

/** Brings back picked passages and values of the chapter's scenes, or its title or synopsis. */
export function useRestoreChapterParts(worldId: string, chapterId: string) {
  const after = useAfterRestore(worldId, chapterId);
  return useMutation({
    mutationFn: (input: ChapterPartsInput) =>
      api<ChapterRestoreResult>('POST', `${base(worldId, chapterId)}/restore-parts`, {
        ...input,
        timeZone: browserTimeZone(),
      }),
    onSuccess: after,
  });
}
