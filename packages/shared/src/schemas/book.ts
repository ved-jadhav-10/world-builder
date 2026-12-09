import { z } from 'zod';
import { idSchema } from './common';

/*
 * "Publish as a book": the choices behind a printable book of a world's entries. They are sent
 * with the request that makes the PDF, and the web app remembers the last ones per world.
 */

export const BOOK_STYLES = ['rulebook', 'plain'] as const;
export type BookStyle = (typeof BOOK_STYLES)[number];
export const BOOK_STYLE_LABELS: Record<BookStyle, string> = {
  rulebook: 'Rulebook: two columns, serif headings, boxed details like a stat block',
  plain: 'Plain: one column, simple details list',
};

/** Who the book is for: what the GM sees, or only what players see. */
export const BOOK_AUDIENCES = ['gm', 'player'] as const;
export type BookAudience = (typeof BOOK_AUDIENCES)[number];
export const BOOK_AUDIENCE_LABELS: Record<BookAudience, string> = {
  gm: 'As the GM sees it (secrets and conditional text kept, marked)',
  player: 'As players see it (secrets removed, conditional text decided by the variables)',
};

export const BOOK_PAPERS = ['a4', 'letter'] as const;
export type BookPaper = (typeof BOOK_PAPERS)[number];

export const MAX_BOOK_ENTRIES = 400;
export const MAX_BOOK_WORKS = 20;

const line = (max: number) => z.string().trim().max(max).default('');

/** A work under a Creative Commons licence that the book uses, credited by title, author and link. */
export const bookCcWorkSchema = z.object({
  /** CC BY lets others use it freely; CC BY-SA also asks that what you make from it be shared alike. */
  licence: z.enum(['cc_by', 'cc_by_sa']),
  title: z.string().trim().min(1, 'Give the work a title').max(200),
  author: line(200),
  link: line(300),
  /** Whether the book changes the work (the licence asks to say so). */
  modified: z.boolean().default(false),
});
export type BookCcWork = z.infer<typeof bookCcWorkSchema>;

/** A work used under the ORC License, credited with its copyright notice. */
export const bookOrcWorkSchema = z.object({
  title: z.string().trim().min(1, 'Give the work a title').max(200),
  copyright: line(200),
  author: line(200),
});
export type BookOrcWork = z.infer<typeof bookOrcWorkSchema>;

/** What the book uses, ticked by the GM; each choice adds its required statement to the Legal page. */
export const bookLicencesSchema = z.object({
  /** Wizards of the Coast's SRD 5.2 (published as 5.2.1) under CC BY 4.0. */
  srd52: z.boolean().default(false),
  /** Wizards of the Coast's SRD 5.1 under CC BY 4.0. */
  srd51: z.boolean().default(false),
  orc: z.boolean().default(false),
  orcWorks: z.array(bookOrcWorkSchema).max(MAX_BOOK_WORKS).default([]),
  /** What the book itself reserves under the ORC License (names, places, art); optional. */
  orcReserved: line(500),
  ccWorks: z.array(bookCcWorkSchema).max(MAX_BOOK_WORKS).default([]),
  /** The GM's own copyright line, such as "© 2026 Pippa Quill. All rights reserved." */
  copyrightLine: line(300),
});
export type BookLicences = z.infer<typeof bookLicencesSchema>;

export const bookSettingsSchema = z.object({
  title: z.string().trim().min(1, 'Give the book a title').max(200),
  subtitle: line(200),
  author: line(200),
  /** A picture from the gallery for the cover. */
  coverImageId: idSchema.nullable().default(null),
  style: z.enum(BOOK_STYLES).default('rulebook'),
  audience: z.enum(BOOK_AUDIENCES).default('gm'),
  paper: z.enum(BOOK_PAPERS).default('a4'),
  /** The entries, in the order they are printed. */
  entryIds: z.array(idSchema).min(1, 'Pick at least one entry').max(MAX_BOOK_ENTRIES),
  /** Start a new chapter for each kind of entry (in order of first appearance). */
  groupByType: z.boolean().default(true),
  licences: bookLicencesSchema.default(() => bookLicencesSchema.parse({})),
});
export type BookSettings = z.infer<typeof bookSettingsSchema>;
export type BookSettingsInput = z.input<typeof bookSettingsSchema>;

/** What is remembered between visits: everything but the picking of particular entries. */
export const bookLastChoicesSchema = bookSettingsSchema.partial();
