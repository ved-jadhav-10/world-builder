import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DiceRollInput,
  Entity,
  RollLogEntry,
  PlayerRollInput,
  RollTable,
  RollTableCreateInput,
  RollTableSummary,
  RollTableUpdateInput,
  RollToEntryInput,
  StatBlockRollInput,
  TableQuestion,
  TableRollInput,
} from '@atlas/shared';
import { useLiveInterval } from '@/lib/use-world-events';
import { api } from './client';
import { invalidateWorldContent } from './queries';

export const tableKeys = {
  all: (worldId: string) => ['tables', worldId] as const,
  one: (worldId: string, tableId: string) => ['tables', worldId, tableId] as const,
  rolls: (worldId: string) => ['rolls', worldId] as const,
};

export const useTables = (worldId: string) =>
  useQuery({
    queryKey: tableKeys.all(worldId),
    queryFn: () => api<RollTableSummary[]>('GET', `/worlds/${worldId}/tables`),
  });

export const useTable = (worldId: string, tableId: string | undefined) =>
  useQuery({
    queryKey: tableKeys.one(worldId, tableId ?? ''),
    queryFn: () => api<RollTable>('GET', `/worlds/${worldId}/tables/${tableId}`),
    enabled: Boolean(tableId),
  });

export function useCreateTable(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: RollTableCreateInput) =>
      api<RollTable>('POST', `/worlds/${worldId}/tables`, input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: tableKeys.all(worldId) }),
  });
}

export function useUpdateTable(worldId: string, tableId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: RollTableUpdateInput) =>
      api<RollTable>('PATCH', `/worlds/${worldId}/tables/${tableId}`, input),
    onSuccess: (table) => {
      qc.setQueryData(tableKeys.one(worldId, tableId), table);
      void qc.invalidateQueries({ queryKey: tableKeys.all(worldId), exact: true });
    },
  });
}

export function useDeleteTable(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (tableId: string) => api<void>('DELETE', `/worlds/${worldId}/tables/${tableId}`),
    // Only the list is refreshed: the deleted table's own page is still on screen until the
    // caller navigates away, and refetching it would just report it missing.
    onSuccess: () => void qc.invalidateQueries({ queryKey: tableKeys.all(worldId), exact: true }),
  });
}

/**
 * The latest rolls. Refreshed every few seconds so a player sees what the GM shares; while the
 * world's live stream is connected, only now and then, as the stream says when to ask.
 */
export function useRolls(worldId: string, limit = 30) {
  const refetchInterval = useLiveInterval(5000);
  return useQuery({
    queryKey: [...tableKeys.rolls(worldId), limit],
    queryFn: () => api<RollLogEntry[]>('GET', `/worlds/${worldId}/rolls?limit=${limit}`),
    refetchInterval,
  });
}

export function useRollDice(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: DiceRollInput) =>
      api<RollLogEntry>('POST', `/worlds/${worldId}/dice/roll`, input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: tableKeys.rolls(worldId) }),
  });
}

/** A player's own roll: logged for the table, or for the GM alone. */
export function usePlayerRoll(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PlayerRollInput) =>
      api<RollLogEntry>('POST', `/worlds/${worldId}/dice/player-roll`, input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: tableKeys.rolls(worldId) }),
  });
}

/**
 * Rolls a table. A player's roll goes to their own route (it reads only what they can see); a
 * "try" by the GM comes back without being logged, so the log is not asked again.
 */
export function useRollTable(worldId: string, asPlayer = false) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tableId, ...input }: TableRollInput & { tableId: string }) =>
      api<RollLogEntry>(
        'POST',
        `/worlds/${worldId}/tables/${tableId}/${asPlayer ? 'player-roll' : 'roll'}`,
        input,
      ),
    onSuccess: (_entry, input) => {
      if (!input.test) void qc.invalidateQueries({ queryKey: tableKeys.rolls(worldId) });
    },
  });
}

/** A player's roll from a stat block they can see: logged as theirs, labelled with the creature. */
export function useStatBlockRoll(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ entityId, ...input }: StatBlockRollInput & { entityId: string }) =>
      api<RollLogEntry>('POST', `/worlds/${worldId}/entities/${entityId}/stat-roll`, input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: tableKeys.rolls(worldId) }),
  });
}

export function useClearRolls(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>('DELETE', `/worlds/${worldId}/rolls`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: tableKeys.rolls(worldId) }),
  });
}

/** What a table asks before it is rolled, fetched when the GM presses Roll. */
export function useFetchQuestions(worldId: string) {
  const qc = useQueryClient();
  return (tableId: string) =>
    qc.fetchQuery({
      queryKey: [...tableKeys.one(worldId, tableId), 'questions'],
      queryFn: () => api<TableQuestion[]>('GET', `/worlds/${worldId}/tables/${tableId}/questions`),
      // The table may have been edited since the last time: always ask the server.
      staleTime: 0,
    });
}

/** A table roll from the log becomes a new entry of the chosen type. */
export function useSaveRollAsEntry(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ rollId, ...input }: RollToEntryInput & { rollId: string }) =>
      api<Entity>('POST', `/worlds/${worldId}/rolls/${rollId}/entry`, input),
    onSuccess: () => invalidateWorldContent(qc, worldId),
  });
}

export interface TableExampleSummary {
  key: string;
  title: string;
  summary: string;
  tables: string[];
}

export const useTableExamples = (worldId: string, enabled: boolean) =>
  useQuery({
    queryKey: [...tableKeys.all(worldId), 'examples'],
    queryFn: () => api<TableExampleSummary[]>('GET', `/worlds/${worldId}/tables/examples`),
    enabled,
    staleTime: Infinity,
  });

export function useAddTableExample(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (key: string) =>
      api<{ created: RollTableSummary[]; reused: string[] }>(
        'POST',
        `/worlds/${worldId}/tables/examples/${key}`,
      ),
    onSuccess: () => void qc.invalidateQueries({ queryKey: tableKeys.all(worldId), exact: true }),
  });
}
