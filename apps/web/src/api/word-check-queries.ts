import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { SceneBreakdown, WordCheckResult, WordHighlights } from '@atlas/shared';
import { api } from './client';

/** Checks the whole manuscript or one part of it; `watch` is a comma-separated list of words. */
export const useWordCheck = (worldId: string, nodeId: string, watch: string) =>
  useQuery({
    queryKey: ['word-check', worldId, nodeId, watch],
    queryFn: () => {
      const search = new URLSearchParams();
      if (nodeId) search.set('nodeId', nodeId);
      if (watch) search.set('watch', watch);
      return api<WordCheckResult>('GET', `/worlds/${worldId}/manuscript/word-check?${search}`);
    },
    placeholderData: keepPreviousData,
  });

/** The words to mark while writing a scene, counted over the scene's book. */
export const useWordHighlights = (
  worldId: string,
  sceneId: string,
  watch: string,
  enabled: boolean,
) =>
  useQuery({
    queryKey: ['word-check', worldId, 'highlights', sceneId, watch],
    queryFn: () => {
      const search = new URLSearchParams({ nodeId: sceneId });
      if (watch) search.set('watch', watch);
      return api<WordHighlights>(
        'GET',
        `/worlds/${worldId}/manuscript/word-check/highlights?${search}`,
      );
    },
    enabled,
    staleTime: 60_000,
  });

/** Which scenes use each flagged word, for the whole manuscript or one part of it. */
export const useSceneBreakdown = (worldId: string, nodeId: string, watch: string) =>
  useQuery({
    queryKey: ['word-check', worldId, 'breakdown', nodeId, watch],
    queryFn: () => {
      const search = new URLSearchParams();
      if (nodeId) search.set('nodeId', nodeId);
      if (watch) search.set('watch', watch);
      return api<SceneBreakdown>(
        'GET',
        `/worlds/${worldId}/manuscript/word-check/breakdown?${search}`,
      );
    },
    placeholderData: keepPreviousData,
  });
