import { z } from 'zod';
import { isValidDueDate } from '../todo-due';
import { TODO_PRIORITIES, TODO_SORTS } from '../todo-order';
import { idSchema } from './common';

export const MAX_TODOS = 500;

const titleSchema = z.string().trim().min(1, 'Write what needs doing').max(200);
const notesSchema = z.string().trim().max(2_000);

/** A real calendar date, "YYYY-MM-DD", between 2000 and 2100. It has no time and no zone. */
export const dueDateSchema = z
  .string()
  .refine(isValidDueDate, 'Use a real date between 2000 and 2100, written YYYY-MM-DD');
export const todoPrioritySchema = z.enum(TODO_PRIORITIES);

export const todoCreateSchema = z.object({
  title: titleSchema,
  notes: notesSchema.default(''),
  /** An entry this task is about, if any. */
  entityId: idSchema.nullable().default(null),
  /** The real-world day it is due, if any. */
  dueOn: dueDateSchema.nullable().default(null),
  priority: todoPrioritySchema.default('normal'),
});
export type TodoCreateInput = z.input<typeof todoCreateSchema>;

export const todoUpdateSchema = z.object({
  title: titleSchema.optional(),
  notes: notesSchema.optional(),
  done: z.boolean().optional(),
  entityId: idSchema.nullable().optional(),
  dueOn: dueDateSchema.nullable().optional(),
  priority: todoPrioritySchema.optional(),
});
export type TodoUpdateInput = z.input<typeof todoUpdateSchema>;

export const todoParamsSchema = z.object({ worldId: idSchema, id: idSchema });

/** Put a task next to another one; the server works out the new key, the client never sends one. */
export const todoMoveSchema = z
  .object({
    afterId: idSchema.nullable().optional(),
    beforeId: idSchema.nullable().optional(),
  })
  .refine((m) => Boolean(m.afterId) !== Boolean(m.beforeId), 'Name one task to go after or before');
export type TodoMoveInput = z.input<typeof todoMoveSchema>;

export const todoListQuerySchema = z.object({ sort: z.enum(TODO_SORTS).default('order') });
