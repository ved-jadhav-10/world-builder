import { z } from 'zod';
import { idSchema } from './common';

/**
 * Where a saved version came from: `auto` is kept while someone writes, `manual` is a version
 * the author named, `restore` is what the text was just before an older version was brought back.
 */
export const REVISION_KINDS = ['auto', 'manual', 'restore'] as const;
export type RevisionKind = (typeof REVISION_KINDS)[number];

/** Edits within this many minutes of a version's first save are folded into it. */
export const REVISION_WINDOW_MINUTES = 10;
/** Older automatic versions beyond this many per entry or scene are dropped. */
export const MAX_AUTO_REVISIONS = 60;
/** Named versions per entry or scene; delete one to make room for another. */
export const MAX_NAMED_REVISIONS = 100;
/** Copies taken just before a restore; the oldest are dropped beyond this. */
export const MAX_RESTORE_COPIES = 30;

/**
 * A board's history keeps the whole arrangement each time, which is much bigger than an entry, so
 * a board keeps fewer versions: automatic ones, named ones, and copies taken before a restore.
 */
export const MAX_BOARD_AUTO_REVISIONS = 30;
export const MAX_BOARD_NAMED_REVISIONS = 50;
export const MAX_BOARD_RESTORE_COPIES = 10;

export const revisionCreateSchema = z.object({
  label: z.string().trim().min(1, 'Give the version a name').max(80),
});
export type RevisionCreateInput = z.input<typeof revisionCreateSchema>;

export const revisionParamsSchema = z.object({
  worldId: idSchema,
  id: idSchema,
  revisionId: idSchema,
});

/** The most changes and values one request can pick. */
const MAX_PICKS = 2000;

const hunkNumbersSchema = z.array(z.number().int().min(0)).max(MAX_PICKS).default([]);
const partKeysSchema = z.array(z.string().min(1).max(200)).max(MAX_PICKS).default([]);
const baseSchema = z.string().min(1).max(64);

/** Whether the runtime knows this time zone name ("Europe/Paris"). */
const isTimeZone = (name: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
};

/**
 * The writer's own time zone, so the dates in the labels of versions a restore makes read in
 * their time ("Restored with its chapter to Dec 7, 2026, 3:15 PM PST"). Optional: without it
 * the labels say UTC.
 */
export const timeZoneSchema = z.string().min(1).max(64).refine(isTimeZone, 'Unknown time zone');

/**
 * Bringing back only some of an older version. `base` names the text the comparison was made
 * against (from the comparison itself); if the text has changed since, nothing is applied.
 */
export const revisionPartsSchema = z
  .object({
    base: baseSchema,
    hunks: hunkNumbersSchema,
    parts: partKeysSchema,
    timeZone: timeZoneSchema.optional(),
  })
  .refine((v) => v.hunks.length + v.parts.length > 0, { message: 'Pick something to bring back' });
export type RevisionPartsInput = z.input<typeof revisionPartsSchema>;

/** A point in a chapter's history: the moment of one of its saved versions, or any other time. */
export const chapterAtSchema = z.object({ at: z.iso.datetime() });
export const chapterAtQuerySchema = chapterAtSchema;
export type ChapterAtInput = z.input<typeof chapterAtSchema>;

/** Bringing the whole chapter back to a moment. */
export const chapterRestoreSchema = chapterAtSchema.extend({ timeZone: timeZoneSchema.optional() });
export type ChapterRestoreInput = z.input<typeof chapterRestoreSchema>;

export const chapterPartsSchema = chapterRestoreSchema.extend({
  selections: z
    .array(
      z.object({
        nodeId: idSchema,
        base: baseSchema,
        hunks: hunkNumbersSchema,
        parts: partKeysSchema,
      }),
    )
    .min(1, 'Pick something to bring back')
    .max(500),
});
export type ChapterPartsInput = z.input<typeof chapterPartsSchema>;

export const chapterParamsSchema = z.object({ worldId: idSchema, id: idSchema });
