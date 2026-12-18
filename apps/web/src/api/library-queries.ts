import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  LibraryCopyInput,
  LibraryCopyPlan,
  LibraryCopyResult,
  LibraryItem,
  LibraryItemKind,
  LibraryItemPage,
  LibraryMember,
  LibraryMemberRole,
  LibraryPerson,
  LibrarySaveInput,
  LibrarySaveResult,
  LibrarySummary,
} from '@atlas/shared';
import { api } from './client';
import { invalidateWorldContent } from './queries';
import { tableKeys } from './table-queries';
import { templateKey } from './template-queries';

export const libraryKeys = {
  all: ['libraries'] as const,
  people: ['libraries', 'people'] as const,
  deletion: ['libraries', 'deletion'] as const,
  members: (libraryId: string) => ['libraries', libraryId, 'members'] as const,
  items: (libraryId: string) => ['libraries', libraryId, 'items'] as const,
};

/** The person's libraries; the personal one is made the first time this is asked. */
export const useLibraries = (enabled = true) =>
  useQuery({
    queryKey: libraryKeys.all,
    queryFn: () => api<LibrarySummary[]>('GET', '/library'),
    enabled,
  });

export const useLibraryPeople = (enabled: boolean) =>
  useQuery({
    queryKey: libraryKeys.people,
    queryFn: () => api<LibraryPerson[]>('GET', '/library/people'),
    enabled,
  });

export const useLibraryMembers = (libraryId: string | undefined, enabled = true) =>
  useQuery({
    queryKey: libraryKeys.members(libraryId ?? ''),
    queryFn: () => api<LibraryMember[]>('GET', `/library/${libraryId}/members`),
    enabled: Boolean(libraryId) && enabled,
  });

export interface LibraryItemFilters {
  q: string;
  kind: LibraryItemKind | '';
  /** How many to show; the page grows by asking for more. */
  limit: number;
}

export const useLibraryItems = (libraryId: string | undefined, filters: LibraryItemFilters) =>
  useQuery({
    queryKey: [...libraryKeys.items(libraryId ?? ''), filters],
    queryFn: () => {
      const query = new URLSearchParams({ limit: String(filters.limit) });
      if (filters.q.trim()) query.set('q', filters.q.trim());
      if (filters.kind) query.set('kind', filters.kind);
      return api<LibraryItemPage>('GET', `/library/${libraryId}/items?${query}`);
    },
    enabled: Boolean(libraryId),
    placeholderData: (previous) => previous,
  });

export const useLibraryItem = (libraryId: string | undefined, itemId: string | null) =>
  useQuery({
    queryKey: [...libraryKeys.items(libraryId ?? ''), 'one', itemId],
    queryFn: () => api<LibraryItem>('GET', `/library/${libraryId}/items/${itemId}`),
    enabled: Boolean(libraryId) && Boolean(itemId),
  });

function useInvalidateLibraries() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: libraryKeys.all });
}

export function useCreateLibrary() {
  const refresh = useInvalidateLibraries();
  return useMutation({
    mutationFn: (name: string) => api<LibrarySummary>('POST', '/library', { name }),
    onSuccess: refresh,
  });
}

export function useRenameLibrary(libraryId: string) {
  const refresh = useInvalidateLibraries();
  return useMutation({
    mutationFn: (name: string) => api<LibrarySummary>('PATCH', `/library/${libraryId}`, { name }),
    onSuccess: refresh,
  });
}

export function useDeleteLibrary(libraryId: string) {
  const refresh = useInvalidateLibraries();
  return useMutation({
    mutationFn: () => api<void>('DELETE', `/library/${libraryId}`),
    onSuccess: refresh,
  });
}

export function useAddLibraryMember(libraryId: string) {
  const refresh = useInvalidateLibraries();
  return useMutation({
    mutationFn: (input: { userId: string; role: LibraryMemberRole }) =>
      api<LibraryMember[]>('POST', `/library/${libraryId}/members`, input),
    onSuccess: refresh,
  });
}

export function useSetLibraryMemberRole(libraryId: string) {
  const refresh = useInvalidateLibraries();
  return useMutation({
    mutationFn: (input: { userId: string; role: LibraryMemberRole }) =>
      api<LibraryMember[]>('PATCH', `/library/${libraryId}/members/${input.userId}`, {
        role: input.role,
      }),
    onSuccess: refresh,
  });
}

/** The owner removes someone, or a member leaves by removing themselves. */
export function useRemoveLibraryMember(libraryId: string) {
  const refresh = useInvalidateLibraries();
  return useMutation({
    mutationFn: (userId: string) => api<void>('DELETE', `/library/${libraryId}/members/${userId}`),
    onSuccess: refresh,
  });
}

export function useUpdateLibraryItem(libraryId: string) {
  const refresh = useInvalidateLibraries();
  return useMutation({
    mutationFn: (input: { id: string; name?: string; note?: string }) => {
      const { id, ...body } = input;
      return api<LibraryItem>('PATCH', `/library/${libraryId}/items/${id}`, body);
    },
    onSuccess: refresh,
  });
}

export function useDeleteLibraryItem(libraryId: string) {
  const refresh = useInvalidateLibraries();
  return useMutation({
    mutationFn: (id: string) => api<void>('DELETE', `/library/${libraryId}/items/${id}`),
    onSuccess: refresh,
  });
}

/** Saves something of the open world into a library. */
export function useSaveToLibrary(worldId: string) {
  const refresh = useInvalidateLibraries();
  return useMutation({
    mutationFn: (input: LibrarySaveInput) =>
      api<LibrarySaveResult>('POST', `/worlds/${worldId}/library/save`, input),
    onSuccess: refresh,
  });
}

export const useCopyPlan = (
  worldId: string,
  libraryId: string | undefined,
  itemId: string | null,
) =>
  useQuery({
    queryKey: ['library-plan', worldId, libraryId, itemId],
    queryFn: () =>
      api<LibraryCopyPlan>(
        'GET',
        `/worlds/${worldId}/library/plan?libraryId=${libraryId}&itemId=${itemId}`,
      ),
    enabled: Boolean(libraryId) && Boolean(itemId),
    // The world's types and tables may have changed since the last look.
    gcTime: 0,
  });

/** Copies a library item into the open world; the pages that list what it made ask again. */
export function useCopyFromLibrary(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: LibraryCopyInput) =>
      api<LibraryCopyResult>('POST', `/worlds/${worldId}/library/copy`, input),
    onSuccess: () => {
      invalidateWorldContent(qc, worldId);
      void qc.invalidateQueries({ queryKey: tableKeys.all(worldId) });
      void qc.invalidateQueries({ queryKey: templateKey(worldId) });
    },
  });
}

/** What deleting the account would do to the shared libraries the person owns. */
export const useLibraryDeletionPreview = () =>
  useQuery({
    queryKey: libraryKeys.deletion,
    queryFn: () =>
      api<{ handedOver: { name: string; to: string }[]; deleted: string[] }>(
        'GET',
        '/library/deletion-preview',
      ),
  });
