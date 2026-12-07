import { z } from 'zod';
import { idSchema } from './common';

/**
 * What a new world starts with: nothing but the built-in types, the sample world's contents, or
 * the small one-shot starter. (Copying one of your own worlds is a separate call, below.)
 */
export const WORLD_TEMPLATES = ['blank', 'sample', 'one_shot'] as const;
export type WorldTemplate = (typeof WORLD_TEMPLATES)[number];

export const worldCreateSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  description: z.string().trim().max(2000).default(''),
  template: z.enum(WORLD_TEMPLATES).default('blank'),
});
export type WorldCreateInput = z.input<typeof worldCreateSchema>;

export const worldUpdateSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120).optional(),
  description: z.string().trim().max(2000).optional(),
});
export type WorldUpdateInput = z.input<typeof worldUpdateSchema>;

/**
 * How much of one of your own worlds a copy takes. "Structure" is the shape of the world: entry
 * types and their fields, link kinds, calendars, tags, entry templates, style guide entries and
 * the beats and storylines of plot boards. "Everything" adds the contents: entries, links, maps
 * and pictures, the manuscript, boards, timelines, handouts, tables and to-dos.
 */
export const WORLD_COPY_MODES = ['structure', 'everything'] as const;
export type WorldCopyMode = (typeof WORLD_COPY_MODES)[number];

export const worldCopySchema = z.object({
  sourceWorldId: idSchema,
  name: z.string().trim().min(1, 'Name is required').max(120),
  /** Left empty, the copy takes the source world's description. */
  description: z.string().trim().max(2000).default(''),
  mode: z.enum(WORLD_COPY_MODES),
});
export type WorldCopyInput = z.input<typeof worldCopySchema>;
