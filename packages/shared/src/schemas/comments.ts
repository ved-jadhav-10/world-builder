import { z } from 'zod';
import { ANCHOR_CONTEXT, MAX_ANCHOR_QUOTE } from '../comment-anchor';
import { idSchema } from './common';

export const MAX_COMMENT_LENGTH = 4_000;
/** Comments and replies together, on one entry or scene. */
export const MAX_COMMENTS_PER_SUBJECT = 500;

const bodySchema = z.string().trim().min(1, 'Write something first').max(MAX_COMMENT_LENGTH);

/** The passage a new thread is about, as made by `makeAnchor`. */
export const commentAnchorSchema = z.object({
  quote: z.string().min(1).max(MAX_ANCHOR_QUOTE),
  before: z.string().max(ANCHOR_CONTEXT).default(''),
  after: z.string().max(ANCHOR_CONTEXT).default(''),
  offset: z.number().int().min(0).max(10_000_000).default(0),
});

export const commentCreateSchema = z.object({
  body: bodySchema,
  /** The words this thread is about. Only a comment that starts a thread can have one. */
  anchor: commentAnchorSchema.nullable().default(null),
  /** The comment being answered. Threads are one level deep, so it must itself start a thread. */
  parentId: idSchema.nullable().default(null),
});
export type CommentCreateInput = z.input<typeof commentCreateSchema>;

/**
 * A comment on a board. `itemId` pins a new thread to one card or item on the board; a reply
 * takes the pin of the thread it answers.
 */
export const boardCommentCreateSchema = z.object({
  body: bodySchema,
  itemId: z.string().min(1).max(40).nullable().default(null),
  parentId: idSchema.nullable().default(null),
});
export type BoardCommentCreateInput = z.input<typeof boardCommentCreateSchema>;

export const commentUpdateSchema = z
  .object({
    body: bodySchema.optional(),
    /** Marks a whole thread as dealt with, or opens it again. Only for the comment that starts one. */
    resolved: z.boolean().optional(),
  })
  .refine((value) => value.body !== undefined || value.resolved !== undefined, {
    message: 'Nothing to change',
  });
export type CommentUpdateInput = z.input<typeof commentUpdateSchema>;

export const commentParamsSchema = z.object({ worldId: idSchema, id: idSchema });

export const COMMENT_STATUSES = ['open', 'resolved', 'all'] as const;
export const commentInboxQuerySchema = z.object({
  status: z.enum(COMMENT_STATUSES).default('open'),
  /** A page of threads, newest first; a short page is the last one. */
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
