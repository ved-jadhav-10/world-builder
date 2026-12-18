import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ChallengeCreateInput,
  ChallengeDetail,
  ChallengeSummary,
  ChallengeUpdateInput,
  FeaturedWorldAdminItem,
  MeResponse,
  MyChallenge,
  PromptInput,
  PromptsPayload,
  WritingPrompt,
} from '@atlas/shared';
import { api } from '@/api/client';

/* Prompts, challenges, featured worlds and the site administrator (M110). See modules/challenges. */

/**
 * Who is signed in, and whether they are a site administrator. The page only uses `isAdmin` to
 * show buttons; every administrator route checks again on the server (and answers 404 to anyone
 * else).
 */
export function useMe(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['me'],
    queryFn: () => api<MeResponse>('GET', '/account/me'),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export const useIsAdmin = (signedIn: boolean) => useMe(signedIn).data?.isAdmin === true;

/* Prompts. */

async function open<T>(path: string): Promise<T> {
  const response = await fetch(`/api${path}`, { credentials: 'same-origin' });
  if (!response.ok) throw new Error('Could not load that');
  return (await response.json()) as T;
}

export function usePrompts() {
  return useQuery({
    queryKey: ['prompts'],
    queryFn: () => open<PromptsPayload>('/prompts'),
    // The prompt of the day only changes at midnight UTC; an hour is plenty.
    staleTime: 60 * 60_000,
  });
}

export function useAddPrompt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PromptInput) => api<WritingPrompt>('POST', '/admin/prompts', input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['prompts'] }),
  });
}

export function useDeletePrompt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>('DELETE', `/admin/prompts/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['prompts'] }),
  });
}

/* Challenges. */

export function useChallenges() {
  return useQuery({
    queryKey: ['challenges', 'list'],
    queryFn: () => open<{ items: ChallengeSummary[] }>('/challenges'),
  });
}

export function useChallenge(id: string | undefined) {
  return useQuery({
    enabled: Boolean(id),
    queryKey: ['challenges', 'one', id],
    queryFn: () => open<ChallengeDetail>(`/challenges/${id}`),
  });
}

export function useMyChallenges(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['challenges', 'mine'],
    queryFn: () => api<{ items: MyChallenge[] }>('GET', '/me/challenges'),
  });
}

const refreshChallenges = (qc: ReturnType<typeof useQueryClient>) =>
  qc.invalidateQueries({ queryKey: ['challenges'] });

export function useJoinChallenge(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (worldId: string) => api<void>('POST', `/challenges/${id}/join`, { worldId }),
    onSuccess: () => refreshChallenges(qc),
  });
}

export function useLeaveChallenge(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>('DELETE', `/challenges/${id}/join`),
    onSuccess: () => refreshChallenges(qc),
  });
}

export function useSetChallengeAnswer(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { promptId: string; entityId: string | null }) =>
      input.entityId
        ? api<void>('PUT', `/challenges/${id}/answers/${input.promptId}`, {
            entityId: input.entityId,
          })
        : api<void>('DELETE', `/challenges/${id}/answers/${input.promptId}`),
    onSuccess: () => refreshChallenges(qc),
  });
}

export function useCreateChallenge() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ChallengeCreateInput) =>
      api<ChallengeDetail>('POST', '/admin/challenges', input),
    onSuccess: () => refreshChallenges(qc),
  });
}

export function useUpdateChallenge(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ChallengeUpdateInput) =>
      api<ChallengeDetail>('PATCH', `/admin/challenges/${id}`, input),
    onSuccess: () => refreshChallenges(qc),
  });
}

export function useDeleteChallenge(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>('DELETE', `/admin/challenges/${id}`),
    onSuccess: () => refreshChallenges(qc),
  });
}

/* Featured worlds. */

/** An administrator's picks, including any that no longer show (by address only). */
export function useFeaturedPicks(enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: ['featured-picks'],
    queryFn: () => api<{ items: FeaturedWorldAdminItem[] }>('GET', '/admin/featured-worlds'),
  });
}

/** Feature a world (or change its note), or take it off the row. The discover page is refreshed. */
export function useSetFeatured() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { slug: string; featured: boolean; note?: string }) =>
      input.featured
        ? api<void>('PUT', `/admin/featured-worlds/${input.slug}`, { note: input.note ?? '' })
        : api<void>('DELETE', `/admin/featured-worlds/${input.slug}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['discover'] });
      void qc.invalidateQueries({ queryKey: ['featured-picks'] });
      void qc.invalidateQueries({ queryKey: ['wiki-settings'] });
    },
  });
}
