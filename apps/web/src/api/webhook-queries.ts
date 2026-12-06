import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  EntryPostResult,
  WebhookCreateInput,
  WebhookTestResult,
  WebhookUpdateInput,
  WorldWebhook,
} from '@atlas/shared';
import { api } from './client';

export const webhookKey = (worldId: string) => ['webhooks', worldId] as const;

/** The world's Discord channels. Only a GM may ask; anyone else is refused, so skip the call. */
export const useWebhooks = (worldId: string, enabled = true) =>
  useQuery({
    queryKey: webhookKey(worldId),
    queryFn: () => api<WorldWebhook[]>('GET', `/worlds/${worldId}/webhooks`),
    enabled,
    retry: false,
  });

export function useCreateWebhook(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: WebhookCreateInput) =>
      api<WorldWebhook>('POST', `/worlds/${worldId}/webhooks`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: webhookKey(worldId) }),
  });
}

export function useUpdateWebhook(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: WebhookUpdateInput & { id: string }) =>
      api<WorldWebhook>('PATCH', `/worlds/${worldId}/webhooks/${id}`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: webhookKey(worldId) }),
  });
}

export function useDeleteWebhook(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>('DELETE', `/worlds/${worldId}/webhooks/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: webhookKey(worldId) }),
  });
}

/** Sends the test message; the answer (and the webhook's last status) are worth showing. */
export function useTestWebhook(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<WebhookTestResult>('POST', `/worlds/${worldId}/webhooks/${id}/test`),
    onSettled: () => qc.invalidateQueries({ queryKey: webhookKey(worldId) }),
  });
}

export function usePostEntryToDiscord(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (entityId: string) =>
      api<EntryPostResult>('POST', `/worlds/${worldId}/entities/${entityId}/post-to-discord`),
    // Discord's answer lands on the channel a moment later; the settings page shows it.
    onSettled: () =>
      setTimeout(() => qc.invalidateQueries({ queryKey: webhookKey(worldId) }), 2000),
  });
}
