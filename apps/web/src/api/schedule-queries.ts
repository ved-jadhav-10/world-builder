import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ScheduleFeedCreated,
  ScheduleFeedState,
  ScheduleOverview,
  ScheduleReminderInput,
  SessionPollAnswersInput,
  SessionPollCreateInput,
  SessionPollUpdateInput,
} from '@atlas/shared';
import { useLiveInterval } from '@/lib/use-world-events';
import { api } from './client';

/** Every scheduling query starts with this key, so one live hint can ask for all of them again. */
export const scheduleKey = (worldId: string) => ['schedule', worldId] as const;

const path = (worldId: string) => `/worlds/${worldId}/schedule`;

/** Polls and confirmed sessions. The world's stream says when to ask again. */
export const useSchedule = (worldId: string, enabled = true) => {
  const interval = useLiveInterval(60_000);
  return useQuery({
    queryKey: scheduleKey(worldId),
    queryFn: () => api<ScheduleOverview>('GET', path(worldId)),
    enabled,
    refetchInterval: interval,
    refetchOnWindowFocus: 'always',
  });
};

function useScheduleMutation<T>(worldId: string, run: (input: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: scheduleKey(worldId) });
    },
  });
}

export const useCreatePoll = (worldId: string) => {
  const qc = useQueryClient();
  return useScheduleMutation(worldId, async (input: SessionPollCreateInput) => {
    const made = await api<{ id: string }>('POST', `${path(worldId)}/polls`, input);
    // A new session entry may have been started with it.
    void qc.invalidateQueries({ queryKey: ['sessions', worldId] });
    return made;
  });
};

export const useUpdatePoll = (worldId: string) =>
  useScheduleMutation(worldId, ({ id, ...input }: SessionPollUpdateInput & { id: string }) =>
    api('PATCH', `${path(worldId)}/polls/${id}`, input),
  );

export const usePollAction = (worldId: string) =>
  useScheduleMutation(
    worldId,
    ({
      id,
      action,
      optionId,
    }: {
      id: string;
      action: 'close' | 'reopen' | 'cancel' | 'confirm';
      optionId?: string;
    }) =>
      api('POST', `${path(worldId)}/polls/${id}/${action}`, optionId ? { optionId } : undefined),
  );

export const useAnswerPoll = (worldId: string) =>
  useScheduleMutation(worldId, ({ id, ...input }: SessionPollAnswersInput & { id: string }) =>
    api('PUT', `${path(worldId)}/polls/${id}/answers`, input),
  );

/**
 * Turns the reminder email on or off. The checkbox flips at once, from the cached overview, and
 * goes back if the save is refused (the settled refetch then shows what the server holds).
 */
export function useSetReminder(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ScheduleReminderInput) => api('PUT', `${path(worldId)}/reminder`, input),
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: scheduleKey(worldId) });
      const before = qc.getQueryData<ScheduleOverview>(scheduleKey(worldId));
      if (before) {
        qc.setQueryData<ScheduleOverview>(scheduleKey(worldId), {
          ...before,
          me: { ...before.me, emailReminder: input.email },
        });
      }
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) qc.setQueryData(scheduleKey(worldId), context.before);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: scheduleKey(worldId) });
    },
  });
}

/** Where a confirmed session's calendar file is downloaded from. */
export const icsHref = (worldId: string, pollId: string) =>
  `/api${path(worldId)}/polls/${pollId}/ics`;

// ---- The person's own calendar feed (all their worlds) ------------------------------------------

export const feedKey = ['schedule-feed'] as const;

export const useFeedState = () =>
  useQuery({ queryKey: feedKey, queryFn: () => api<ScheduleFeedState>('GET', '/schedule/feed') });

export function useMakeFeed() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<ScheduleFeedCreated>('POST', '/schedule/feed'),
    onSuccess: () => void qc.invalidateQueries({ queryKey: feedKey }),
  });
}

export function useRevokeFeed() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api('DELETE', '/schedule/feed'),
    onSuccess: () => void qc.invalidateQueries({ queryKey: feedKey }),
  });
}
