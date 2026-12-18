import { z } from 'zod';
import { idSchema } from './common';

/**
 * Why someone was told: they were mentioned (in a comment or on the party board), or someone
 * answered a comment thread they are in, or a party board thread they follow.
 */
export const NOTIFICATION_KINDS = ['mention', 'reply'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const DEFAULT_NOTIFICATION_LIMIT = 20;
export const MAX_NOTIFICATION_LIMIT = 50;

export const notificationListQuerySchema = z.object({
  /** The `nextCursor` of the previous page. */
  before: z.string().max(200).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_NOTIFICATION_LIMIT)
    .default(DEFAULT_NOTIFICATION_LIMIT),
});
export type NotificationListQuery = z.input<typeof notificationListQuerySchema>;

export const notificationParamsSchema = z.object({ worldId: idSchema, id: idSchema });

/** One thing the signed-in person was told about, with enough to say it and link to it. */
export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  readAt: string | null;
  createdAt: string;
  /** Null once that person has left. */
  actor: { id: string; name: string } | null;
  /** Null for a notice from the party board. */
  commentId: string | null;
  /** The post that mentioned the person or answered a thread they follow; otherwise null. */
  postId: string | null;
  /** The comment that starts the thread the comment belongs to (the comment itself if it does). */
  threadId: string;
  /** The first words of the comment, with mentions as plain `@Name`. */
  excerpt: string;
  /** For the party board, the thread: its id and title. */
  /** `board` is a party-board thread; `canvas` is a comment on a board of cards (M106). */
  subject: {
    kind: 'entity' | 'scene' | 'board' | 'canvas';
    id: string;
    title: string;
    typeId: string | null;
  };
}

export interface NotificationPage {
  items: NotificationItem[];
  /** Pass as `before` for the next page; null when there are no more. */
  nextCursor: string | null;
}

/** A member who can be mentioned on one entry or scene: a name and an id, never an email. */
export interface MentionablePerson {
  id: string;
  name: string;
}
