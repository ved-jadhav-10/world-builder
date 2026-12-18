import { z } from 'zod';
import { idSchema } from './common';

/** What a Discord channel can be told about; each webhook picks the ones it wants. */
export const WEBHOOK_EVENTS = [
  'handout_shown',
  'roll_shared',
  'entry_posted',
  'board_posted',
  'session_scheduled',
  'session_reminder',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const WEBHOOK_EVENT_LABELS: Record<WebhookEvent, string> = {
  handout_shown: 'A handout is shown to players',
  roll_shared: 'A roll is shared with the table',
  entry_posted: 'I post an entry (such as a session recap)',
  board_posted: 'Someone starts a thread or replies on the party board (never GMs-only threads)',
  session_scheduled: 'A session is scheduled',
  session_reminder: 'A scheduled session is 24 hours away',
};

export const MAX_WEBHOOKS_PER_WORLD = 5;
export const MAX_WEBHOOK_URL_LENGTH = 300;

const labelSchema = z.string().trim().min(1, 'Give the channel a name').max(80);
const eventsSchema = z
  .array(z.enum(WEBHOOK_EVENTS))
  .max(WEBHOOK_EVENTS.length)
  .transform((events) => WEBHOOK_EVENTS.filter((event) => events.includes(event)));
/** The address is checked in full (see `parseDiscordWebhookUrl`) before anything is saved. */
const urlSchema = z.string().trim().min(1, 'Paste the webhook address').max(MAX_WEBHOOK_URL_LENGTH);

export const webhookCreateSchema = z.object({
  label: labelSchema,
  url: urlSchema,
  events: eventsSchema.default([...WEBHOOK_EVENTS]),
  enabled: z.boolean().default(true),
});
export type WebhookCreateInput = z.input<typeof webhookCreateSchema>;

/** Sending `url` replaces the saved address; leaving it out keeps it. */
export const webhookUpdateSchema = z.object({
  label: labelSchema.optional(),
  url: urlSchema.optional(),
  events: eventsSchema.optional(),
  enabled: z.boolean().optional(),
});
export type WebhookUpdateInput = z.input<typeof webhookUpdateSchema>;

export const webhookParamsSchema = z.object({ worldId: idSchema, id: idSchema });

/** A saved webhook as the client sees it. The real address is never sent back, only a mask. */
export interface WorldWebhook {
  id: string;
  label: string;
  maskedUrl: string;
  events: WebhookEvent[];
  enabled: boolean;
  /** The HTTP status Discord last answered with; null if it never answered or nothing was sent. */
  lastStatus: number | null;
  lastError: string | null;
  lastSentAt: string | null;
  createdAt: string;
}

/** What "Send a test" reports. */
export interface WebhookTestResult {
  ok: boolean;
  status: number | null;
  error: string | null;
}

/** What "Post to Discord" on an entry reports: how many channels it was sent to. */
export interface EntryPostResult {
  queued: number;
}
