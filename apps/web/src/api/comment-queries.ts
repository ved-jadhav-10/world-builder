import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Comment,
  CommentCreateInput,
  CommentUpdateInput,
  InboxThread,
  MentionablePerson,
} from '@atlas/shared';
import { getViewAs } from '@/lib/view-as';
import { api } from './client';

/** What can be discussed, and where its comments live in the API. */
export type CommentSubject = { kind: 'entity' | 'scene' | 'board'; id: string };

const SUBJECT_PATHS = { entity: 'entities', scene: 'manuscript/scenes', board: 'boards' } as const;
const subjectPath = (worldId: string, { kind, id }: CommentSubject) =>
  `/worlds/${worldId}/${SUBJECT_PATHS[kind]}/${id}/comments`;

export const commentKey = (worldId: string) => ['comments', worldId] as const;

export const useComments = (worldId: string, subject: CommentSubject, enabled = true) =>
  useQuery({
    queryKey: [...commentKey(worldId), subject.kind, subject.id],
    // Entry and scene comments are never shown in a preview; skipping the request avoids a refused
    // call while the view is switching. A board's comments are read as the previewed audience.
    queryFn: async () =>
      getViewAs() && subject.kind !== 'board'
        ? []
        : api<Comment[]>('GET', subjectPath(worldId, subject)),
    enabled,
  });

/** Who can be mentioned on this entry or scene: names and ids only. */
export const useCommentPeople = (worldId: string, subject: CommentSubject, enabled = true) =>
  useQuery({
    queryKey: [...commentKey(worldId), 'people', subject.kind, subject.id],
    queryFn: () =>
      api<MentionablePerson[]>(
        'GET',
        subjectPath(worldId, subject).replace(/\/comments$/, '/comment-people'),
      ),
    enabled,
    staleTime: 60_000,
  });

/** How many threads the inbox asks for at a time. */
export const INBOX_PAGE = 50;

/** The inbox a page at a time; a page shorter than asked for is the last. */
export const useCommentInbox = (worldId: string, status: 'open' | 'resolved' | 'all') =>
  useInfiniteQuery({
    queryKey: [...commentKey(worldId), 'inbox', status],
    queryFn: ({ pageParam }) =>
      api<InboxThread[]>(
        'GET',
        `/worlds/${worldId}/comments?status=${status}&limit=${INBOX_PAGE}&offset=${pageParam}`,
      ),
    initialPageParam: 0,
    getNextPageParam: (last, all) =>
      last.length < INBOX_PAGE ? undefined : all.length * INBOX_PAGE,
  });

export function useCreateComment(worldId: string, subject: CommentSubject) {
  const qc = useQueryClient();
  return useMutation({
    // `itemId` pins a new thread on a board to one of its items.
    mutationFn: (input: CommentCreateInput & { itemId?: string | null }) =>
      api<Comment>('POST', subjectPath(worldId, subject), input),
    onSuccess: () => qc.invalidateQueries({ queryKey: commentKey(worldId) }),
  });
}

export function useUpdateComment(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: CommentUpdateInput & { id: string }) =>
      api<Comment>('PATCH', `/worlds/${worldId}/comments/${id}`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: commentKey(worldId) }),
  });
}

export function useDeleteComment(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>('DELETE', `/worlds/${worldId}/comments/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: commentKey(worldId) }),
  });
}
