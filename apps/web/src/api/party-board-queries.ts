import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  BoardCategory,
  BoardPerson,
  BoardPost,
  BoardPostCreateInput,
  BoardPostUpdateInput,
  BoardSearchResult,
  BoardThreadCreateInput,
  BoardThreadDetail,
  BoardThreadPage,
  BoardThreadUpdateInput,
  BoardUnread,
} from '@atlas/shared';
import { useLiveInterval } from '@/lib/use-world-events';
import { api } from './client';

/** Every party board query starts with this key, so one hint can ask for all of them again. */
export const boardKey = (worldId: string) => ['board', worldId] as const;

const path = (worldId: string) => `/worlds/${worldId}/party-board`;

export const BOARD_PAGE = 30;

/** The thread list a page at a time: pinned first, then the newest talk. */
export const useBoardThreads = (worldId: string, category: BoardCategory | null) => {
  const interval = useLiveInterval(30_000);
  return useInfiniteQuery({
    queryKey: [...boardKey(worldId), 'threads', category ?? 'all'],
    queryFn: ({ pageParam }) =>
      api<BoardThreadPage>(
        'GET',
        `${path(worldId)}/threads?limit=${BOARD_PAGE}&offset=${pageParam}${
          category ? `&category=${category}` : ''
        }`,
      ),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (last.more ? all.length * BOARD_PAGE : undefined),
    refetchInterval: interval,
  });
};

/** How much is new on the board, for the sidebar. The world's stream says when to ask again. */
export const useBoardUnread = (worldId: string, enabled: boolean) => {
  const interval = useLiveInterval(60_000);
  return useQuery({
    queryKey: [...boardKey(worldId), 'unread'],
    queryFn: () => api<BoardUnread>('GET', `${path(worldId)}/unread`),
    enabled,
    refetchInterval: interval,
    refetchOnWindowFocus: 'always',
  });
};

/** Words typed in the board's search box, among what this person may read. Waits for two letters. */
export const useBoardSearch = (worldId: string, text: string) => {
  const q = text.trim();
  return useQuery({
    queryKey: [...boardKey(worldId), 'search', q],
    queryFn: () =>
      api<BoardSearchResult[]>('GET', `${path(worldId)}/search?q=${encodeURIComponent(q)}`),
    enabled: q.length >= 2,
    staleTime: 15_000,
  });
};

export const useBoardThread = (worldId: string, threadId: string) => {
  const interval = useLiveInterval(15_000);
  return useQuery({
    queryKey: [...boardKey(worldId), 'thread', threadId],
    queryFn: () => api<BoardThreadDetail>('GET', `${path(worldId)}/threads/${threadId}`),
    refetchInterval: interval,
  });
};

/** Who can be mentioned: in one thread, or in a new one (GMs only, or everyone). */
export const useBoardPeople = (worldId: string, threadId: string | null, gmOnly = false) =>
  useQuery({
    queryKey: [...boardKey(worldId), 'people', threadId ?? (gmOnly ? 'gm' : 'new')],
    queryFn: () =>
      api<BoardPerson[]>(
        'GET',
        threadId
          ? `${path(worldId)}/threads/${threadId}/people`
          : `${path(worldId)}/people?gmOnly=${gmOnly}`,
      ),
    staleTime: 60_000,
  });

const refresh = (qc: QueryClient, worldId: string) =>
  qc.invalidateQueries({ queryKey: boardKey(worldId) });

export function useCreateThread(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: BoardThreadCreateInput) =>
      api<BoardThreadDetail>('POST', `${path(worldId)}/threads`, input),
    onSuccess: () => refresh(qc, worldId),
  });
}

export function useUpdateThread(worldId: string, threadId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: BoardThreadUpdateInput) =>
      api<BoardThreadDetail>('PATCH', `${path(worldId)}/threads/${threadId}`, input),
    onSuccess: (detail) => {
      qc.setQueryData([...boardKey(worldId), 'thread', threadId], detail);
      return refresh(qc, worldId);
    },
  });
}

export function useDeleteThread(worldId: string, threadId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>('DELETE', `${path(worldId)}/threads/${threadId}`),
    onSuccess: () => {
      qc.removeQueries({ queryKey: [...boardKey(worldId), 'thread', threadId] });
      return refresh(qc, worldId);
    },
  });
}

export function useCreatePost(worldId: string, threadId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: BoardPostCreateInput) =>
      api<BoardPost>('POST', `${path(worldId)}/threads/${threadId}/posts`, input),
    onSuccess: () => refresh(qc, worldId),
  });
}

export function useUpdatePost(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: BoardPostUpdateInput & { id: string }) =>
      api<BoardPost>('PATCH', `${path(worldId)}/posts/${id}`, input),
    onSuccess: () => refresh(qc, worldId),
  });
}

export function useDeletePost(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>('DELETE', `${path(worldId)}/posts/${id}`),
    onSuccess: () => refresh(qc, worldId),
  });
}

/** Opening a thread marks it read; only the lists and the badge need to hear about it. */
export function useMarkThreadRead(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (threadId: string) =>
      api<void>('POST', `${path(worldId)}/threads/${threadId}/read`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [...boardKey(worldId), 'threads'] });
      void qc.invalidateQueries({ queryKey: [...boardKey(worldId), 'unread'] });
    },
  });
}

/** Follow a thread (hear about replies) or mute it. */
export function useSetFollowing(worldId: string, threadId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (following: boolean) =>
      api<{ following: boolean }>('PUT', `${path(worldId)}/threads/${threadId}/follow`, {
        following,
      }),
    onSuccess: () => refresh(qc, worldId),
  });
}
